package com.petplatform.notification.biz.event;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.petplatform.common.SnowflakeIdGenerator;
import com.petplatform.event.api.DispatchedEvent;
import com.petplatform.event.api.IntegrationEventConsumer;
import com.petplatform.notification.biz.infrastructure.persistence.OrderConfirmedNotificationStore;
import java.time.OffsetDateTime;
import java.util.HashSet;
import java.util.Objects;
import java.util.Set;

/**
 * Customer inbox notification for OrderConfirmedEvent.v1 (CCR-NTF-ORDER-CONFIRMED-001, product
 * owner ruling 2026-12-02: the customer is told once the order is confirmed — by the merchant or
 * by the 30-minute auto-confirm). The receiver is the buyer carried by the event itself (payload
 * field {@code userId}, Event08 amendment), so the consumer stays self-contained and never reads
 * the ORDER tables (ARCH-002). Never propagates arbitrary payload fields into a user-visible
 * message: the copy is fixed per confirmMode.
 *
 * <p>Events written before the amendment carry the seven original fields and no buyer. Notifying
 * days after the fact would be wrong and the receiver is unknowable here, so those are marked
 * consumed without an inbox row.
 */
public final class OrderConfirmedCustomerConsumer implements IntegrationEventConsumer {
  public static final String TYPE = "OrderConfirmedEvent.v1";
  public static final String NAME = "notification.order-confirmed-customer.v1";
  public static final String TITLE = "订单已确认";
  public static final String CONTENT_MERCHANT = "商家已确认您的订单，将按预约时间为您服务。";
  public static final String CONTENT_AUTO = "商家未在30分钟内处理，系统已自动确认您的订单，将按预约时间为您服务。";
  /** The frozen seven-field payload (Event08 v0.6 / Contract 44) — pre-amendment shape. */
  private static final Set<String> LEGACY_FIELDS =
      Set.of("orderId", "reservationId", "storeId", "confirmRound", "confirmMode", "confirmDeadline", "confirmedAt");
  /** The amended payload: the frozen seven plus the buyer. */
  private static final Set<String> FIELDS =
      Set.of("orderId", "reservationId", "storeId", "confirmRound", "confirmMode", "confirmDeadline", "confirmedAt", "userId");
  private static final ObjectMapper JSON =
      new ObjectMapper(
              JsonFactory.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build())
          .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
  private final OrderConfirmedNotificationStore store;
  private final SnowflakeIdGenerator ids;
  private final com.petplatform.notification.biz.delivery.WechatDeliveryTaskProducer delivery;

  public OrderConfirmedCustomerConsumer(OrderConfirmedNotificationStore store, SnowflakeIdGenerator ids) {
    this(store, ids, null);
  }

  /** NTF-002: nullable delivery producer; null (switch off) keeps the consumer behavior identical. */
  public OrderConfirmedCustomerConsumer(
      OrderConfirmedNotificationStore store,
      SnowflakeIdGenerator ids,
      com.petplatform.notification.biz.delivery.WechatDeliveryTaskProducer delivery) {
    this.store = Objects.requireNonNull(store);
    this.ids = Objects.requireNonNull(ids);
    this.delivery = delivery;
  }

  public OrderConfirmedCustomerConsumer(
      javax.sql.DataSource source,
      SnowflakeIdGenerator ids,
      java.util.function.BiPredicate<String, DispatchedEvent> consumeGuard) {
    this(new OrderConfirmedNotificationStore(source, consumeGuard), ids);
  }

  public OrderConfirmedCustomerConsumer(
      javax.sql.DataSource source,
      SnowflakeIdGenerator ids,
      java.util.function.BiPredicate<String, DispatchedEvent> consumeGuard,
      com.petplatform.notification.biz.delivery.WechatDeliveryTaskProducer delivery) {
    this(new OrderConfirmedNotificationStore(source, consumeGuard), ids, delivery);
  }

  @Override
  public String consumerName() {
    return NAME;
  }

  @Override
  public Set<String> eventTypes() {
    return Set.of(TYPE);
  }

  @Override
  public void consume(DispatchedEvent event) {
    if (event == null
        || !TYPE.equals(event.eventType())
        || event.eventVersion() != 1
        || !"ORDER".equals(event.aggregateType())
        || event.occurredAt() == null) throw invalid();
    publicId(event.eventId());
    JsonNode payload;
    try {
      payload = JSON.readTree(event.payloadJson());
    } catch (Exception failure) {
      throw invalid(); // Do not retain a parser exception carrying raw sensitive input.
    }
    if (payload == null || !payload.isObject()) throw invalid();
    Set<String> fields = new HashSet<>();
    payload.fieldNames().forEachRemaining(fields::add);
    if (fields.equals(LEGACY_FIELDS)) {
      // Still shape-check the order identity so a malformed legacy event is not silently consumed.
      if (publicId(text(payload, "orderId")) != event.aggregateId()) throw invalid();
      store.claimOnly(NAME, event);
      return;
    }
    if (!fields.equals(FIELDS)) throw invalid();
    long orderId = publicId(text(payload, "orderId"));
    if (orderId != event.aggregateId()) throw invalid();
    publicId(text(payload, "reservationId")); // shape-checked only
    publicId(text(payload, "storeId"));
    // Required recipient: the buyer's account as a positive decimal String ID.
    long userId = publicId(text(payload, "userId"));
    JsonNode round = payload.get("confirmRound");
    if (round == null || !round.isIntegralNumber() || round.intValue() < 0 || round.intValue() > 1) throw invalid();
    String mode = text(payload, "confirmMode");
    String content;
    if ("MERCHANT".equals(mode)) content = CONTENT_MERCHANT;
    else if ("AUTO".equals(mode)) content = CONTENT_AUTO;
    else throw invalid();
    instant(text(payload, "confirmDeadline"));
    // Event08: occurredAt is the confirmation instant itself, but the envelope instant is read
    // back through the JDBC connection zone while the payload carries an explicit offset — the
    // two are not comparable here (2026-12-02: an equality check rejected every real event on a
    // serverTimezone=Asia/Shanghai connection). The payload instant is the record of truth.
    OffsetDateTime confirmedAt = instant(text(payload, "confirmedAt"));
    long id = ids.nextId();
    if (id <= 0) throw new IllegalStateException("notification ID unavailable");
    store.recordOnce(
        NAME,
        event,
        id,
        userId,
        orderId,
        TITLE,
        content,
        confirmedAt,
        delivery == null ? null : () -> delivery.enqueueAfterInboxInsert(id, userId));
  }

  private static OffsetDateTime instant(String value) {
    // Producers serialize with OffsetDateTime.toString(), which drops zero seconds/fraction
    // (2026-12-02T02:30Z is a valid confirmation instant).
    if (!value.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\\.[0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})"))
      throw invalid();
    try {
      return OffsetDateTime.parse(value);
    } catch (RuntimeException failure) {
      throw invalid();
    }
  }

  private static String text(JsonNode node, String field) {
    JsonNode value = node.get(field);
    if (value == null || !value.isTextual()) throw invalid();
    return value.textValue();
  }

  private static long publicId(String value) {
    try {
      if (value == null || !value.matches("[1-9][0-9]{0,18}")) throw invalid();
      long id = Long.parseLong(value);
      if (id <= 0) throw invalid();
      return id;
    } catch (RuntimeException failure) {
      throw invalid();
    }
  }

  private static IllegalArgumentException invalid() {
    return new IllegalArgumentException("invalid order confirmed event");
  }
}
