package com.petplatform.notification.biz;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.petplatform.event.api.DispatchedEvent;
import com.petplatform.event.core.JdbcOutboxConsumeGuard;
import com.petplatform.notification.biz.event.OrderConfirmedCustomerConsumer;
import com.petplatform.notification.biz.infrastructure.persistence.OrderConfirmedNotificationStore;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

/**
 * Customer "order confirmed" inbox notification (CCR-NTF-ORDER-CONFIRMED-001): strict payload
 * validation over the amended eight-field OrderConfirmedEvent.v1, receiver taken from the
 * event-carried buyer, consume-log idempotency, legacy seven-field events consumed silently, and
 * nothing persisted for a malformed event. Runs on the authoritative Schema 06 over real MySQL.
 */
class OrderConfirmedCustomerConsumerMySqlTest {
  private static final OffsetDateTime CONFIRMED_AT = OffsetDateTime.parse("2026-12-02T02:30:00.000Z");
  private final AtomicLong ids = new AtomicLong(980000);

  private OrderConfirmedCustomerConsumer consumer(MySqlNotificationTestDatabase db) {
    var guard = new JdbcOutboxConsumeGuard(db.dataSource(), ids::incrementAndGet);
    return new OrderConfirmedCustomerConsumer(
        new OrderConfirmedNotificationStore(db.dataSource(), guard::tryClaim), ids::incrementAndGet);
  }

  private Map<String, Object> payload(String mode) {
    var body = new LinkedHashMap<String, Object>();
    body.put("orderId", "5001");
    body.put("reservationId", "5002");
    body.put("storeId", "3101");
    body.put("confirmRound", 0);
    body.put("confirmMode", mode);
    body.put("confirmDeadline", "2026-12-02T03:00:00.000Z");
    body.put("confirmedAt", CONFIRMED_AT.toString());
    body.put("userId", "1001");
    return body;
  }

  private DispatchedEvent event(String id, Map<String, Object> payload) throws Exception {
    return new DispatchedEvent(
        id,
        OrderConfirmedCustomerConsumer.TYPE,
        1,
        CONFIRMED_AT,
        "ORDER",
        5001,
        "test-trace",
        new ObjectMapper().writeValueAsString(payload));
  }

  private int count(MySqlNotificationTestDatabase db, String sql) {
    return db.jdbc().queryForObject(sql, Integer.class);
  }

  @Test
  void merchantAndAutoConfirmationsNotifyTheBuyerOnceAndRedeliveryDoesNotDuplicate()
      throws Exception {
    try (var db = new MySqlNotificationTestDatabase()) {
      var consumer = consumer(db);
      for (String mode : new String[] {"MERCHANT", "AUTO"}) {
        var event = event(Long.toString(ids.incrementAndGet()), payload(mode));
        consumer.consume(event);
        consumer.consume(event);
      }
      assertEquals(2, count(db, "SELECT COUNT(*) FROM notification"));
      assertEquals(2, count(db, "SELECT COUNT(*) FROM integration_event_consume_log"));
      var merchant =
          db.jdbc()
              .queryForMap(
                  "SELECT receiver_type, receiver_id, category, message_type, biz_type, biz_id,"
                      + " title, content, mandatory_inbox, read_at, created_at FROM notification"
                      + " WHERE content LIKE '%商家已确认%'");
      assertEquals("USER", merchant.get("receiver_type"));
      assertEquals(1001L, ((Number) merchant.get("receiver_id")).longValue());
      assertEquals("SYSTEM", merchant.get("category"));
      assertEquals("ORDER_CONFIRMED", merchant.get("message_type"));
      assertEquals("ORDER", merchant.get("biz_type"));
      assertEquals(5001L, ((Number) merchant.get("biz_id")).longValue());
      assertEquals("订单已确认", merchant.get("title"));
      assertEquals(OrderConfirmedCustomerConsumer.CONTENT_MERCHANT, merchant.get("content"));
      // SSOT 16.4: order notifications cannot be switched off.
      assertEquals(Boolean.TRUE, merchant.get("mandatory_inbox"));
      assertNull(merchant.get("read_at"));
      // created_at is the confirmation instant, stored as UTC wall time (read as text so the
      // test session's time zone does not reinterpret it).
      assertEquals(
          "2026-12-02 02:30:00.000",
          db.jdbc().queryForObject(
              "SELECT CAST(created_at AS CHAR) FROM notification WHERE content LIKE '%商家已确认%'",
              String.class));
      assertEquals(
          OrderConfirmedCustomerConsumer.CONTENT_AUTO,
          db.jdbc()
              .queryForObject(
                  "SELECT content FROM notification WHERE content LIKE '%自动确认%'", String.class));
    }
  }

  @Test
  void legacyEventWithoutTheBuyerIsConsumedSilentlyAndNeverDuplicated() throws Exception {
    try (var db = new MySqlNotificationTestDatabase()) {
      var consumer = consumer(db);
      var legacy = payload("MERCHANT");
      legacy.remove("userId");
      var event = event("98101", legacy);
      consumer.consume(event);
      consumer.consume(event);
      assertEquals(0, count(db, "SELECT COUNT(*) FROM notification"));
      // Consumed on purpose: a redelivery must not turn into a late notification either.
      assertEquals(1, count(db, "SELECT COUNT(*) FROM integration_event_consume_log"));
    }
  }

  @Test
  void rejectsMalformedEventsBeforeAnyClaimAndKeepsSecretsOutOfTheMessage() throws Exception {
    try (var db = new MySqlNotificationTestDatabase()) {
      var consumer = consumer(db);
      var extra = payload("MERCHANT");
      extra.put("internalNote", "MUST_NOT_REACH_INBOX");
      var exception = assertThrows(IllegalArgumentException.class, () -> consumer.consume(event("98201", extra)));
      assertFalse(exception.getMessage().contains("MUST_NOT_REACH_INBOX"));
      assertNull(exception.getCause());
      // The legacy shape plus anything else is neither legacy nor amended.
      var legacyPlus = payload("MERCHANT");
      legacyPlus.remove("userId");
      legacyPlus.put("internalNote", "x");
      assertThrows(IllegalArgumentException.class, () -> consumer.consume(event("98202", legacyPlus)));
      for (Map<String, Object> bad :
          java.util.List.<Map<String, Object>>of(
              mutated("confirmMode", "SYSTEM"),
              mutated("confirmRound", 2),
              mutated("confirmRound", "0"),
              mutated("userId", 1001),
              mutated("userId", "0"),
              mutated("storeId", 3101),
              mutated("confirmedAt", "2026-12-02T02:30:00"))) {
        assertThrows(IllegalArgumentException.class, () -> consumer.consume(event("98203", bad)));
      }
      var base = event("98210", payload("MERCHANT"));
      var wrongAggregate =
          new DispatchedEvent(base.eventId(), base.eventType(), 1, CONFIRMED_AT, "ORDER", 5002,
              base.traceId(), base.payloadJson());
      assertThrows(IllegalArgumentException.class, () -> consumer.consume(wrongAggregate));
      var wrongType =
          new DispatchedEvent(base.eventId(), base.eventType(), 1, CONFIRMED_AT, "SERVICE", 5001,
              base.traceId(), base.payloadJson());
      assertThrows(IllegalArgumentException.class, () -> consumer.consume(wrongType));
      var trailing =
          new DispatchedEvent(base.eventId(), base.eventType(), 1, CONFIRMED_AT, "ORDER", 5001,
              base.traceId(), base.payloadJson() + " {}");
      assertThrows(IllegalArgumentException.class, () -> consumer.consume(trailing));
      // A legacy event whose order id disagrees with the envelope is not consumed silently either.
      var legacy = payload("MERCHANT");
      legacy.remove("userId");
      legacy.put("orderId", "5999");
      assertThrows(IllegalArgumentException.class, () -> consumer.consume(event("98211", legacy)));
      assertEquals(0, count(db, "SELECT COUNT(*) FROM notification"));
      assertEquals(0, count(db, "SELECT COUNT(*) FROM integration_event_consume_log"));
    }
  }

  private Map<String, Object> mutated(String key, Object value) {
    var body = payload("MERCHANT");
    body.put(key, value);
    return body;
  }

  @Test
  void envelopeInstantIsNotComparedWithThePayloadInstant() throws Exception {
    // The dispatcher reads occurredAt back through the JDBC connection zone (e.g. +08:00 on a
    // serverTimezone=Asia/Shanghai connection) while the payload carries a UTC string; an
    // equality check rejected every real event on 2026-12-02. Only the null envelope is invalid.
    try (var db = new MySqlNotificationTestDatabase()) {
      var consumer = consumer(db);
      var shifted =
          new DispatchedEvent(
              "98401", OrderConfirmedCustomerConsumer.TYPE, 1, CONFIRMED_AT.withOffsetSameInstant(java.time.ZoneOffset.ofHours(8)),
              "ORDER", 5001, "test-trace",
              new ObjectMapper().writeValueAsString(payload("MERCHANT")));
      consumer.consume(shifted);
      assertEquals(1, count(db, "SELECT COUNT(*) FROM notification"));
    }
  }

  @Test
  void failedInboxWriteRollsBackTheClaimAndRetryPersistsExactlyOne() throws Exception {
    try (var db = new MySqlNotificationTestDatabase()) {
      var consumer = consumer(db);
      var event = event("98301", payload("AUTO"));
      db.jdbc().execute("RENAME TABLE notification TO unavailable_notification");
      assertThrows(RuntimeException.class, () -> consumer.consume(event));
      assertEquals(0, count(db, "SELECT COUNT(*) FROM integration_event_consume_log"));
      db.jdbc().execute("RENAME TABLE unavailable_notification TO notification");
      try (var pool = Executors.newFixedThreadPool(2)) {
        Callable<Void> deliver =
            () -> {
              consumer.consume(event);
              return null;
            };
        for (var result : pool.invokeAll(java.util.List.of(deliver, deliver))) result.get();
      }
      assertEquals(1, count(db, "SELECT COUNT(*) FROM notification"));
    }
  }
}
