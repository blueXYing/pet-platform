package com.petplatform.boot.booking;

import static org.junit.jupiter.api.Assertions.*;

import com.petplatform.boot.adapter.web.c.COrderPaymentConfirmationController;
import com.petplatform.boot.config.CBearerSessionFilter;
import com.petplatform.common.ApiException;
import com.petplatform.common.ApiResponse;
import com.petplatform.common.CommandContext;
import com.petplatform.common.CommonApiCodes;
import com.petplatform.common.OperatorType;
import com.petplatform.event.api.DispatchedEvent;
import com.petplatform.order.api.dto.OrderCreationTypes.CreateOrderResult;
import com.petplatform.order.biz.apiimpl.OrderPaymentFactsApiImpl;
import com.petplatform.order.biz.apiimpl.OrderQueryApiImpl;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.ConfirmChannelResultCommand;
import com.petplatform.payment.api.dto.PaymentPreparationTypes.PreparePaymentCommand;
import com.petplatform.payment.api.dto.PaymentPreparationTypes.PreparedPayment;
import com.petplatform.payment.biz.application.PaymentChannel;
import com.petplatform.payment.biz.application.PaymentChannel.VerifiedClose;
import com.petplatform.payment.biz.application.PaymentChannel.VerifiedPreorder;
import com.petplatform.payment.biz.application.PaymentChannel.VerifiedQuery;
import com.petplatform.payment.biz.application.PaymentConfirmationService;
import com.petplatform.payment.biz.application.PaymentDispatchService;
import com.petplatform.payment.biz.infrastructure.provider.LakalaHttpClient.RequestNonce;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.CloseAcknowledgement;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.CloseInput;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.ExpectedPayment;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.PreorderInput;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.PreorderResult;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.QueryInput;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.QueryResult;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol.TradeState;
import com.petplatform.user.biz.apiimpl.PaymentIdentityApiImpl;
import com.petplatform.user.biz.application.UserAuthService.MiniSessionView;
import java.security.SecureRandom;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.mock.web.MockHttpServletRequest;

/**
 * HTTP contract 10 §3.6.1 (CCR-PAY-CONFIRM-001): the buyer's payment confirmation over real
 * isolated MySQL and real owner kernels; only the external channel is scripted. The one round
 * trip must (1) query the ORIGINAL payment and record the verified answer through the shared
 * receipt writer, (2) apply a recorded success to ORDER right now through the same idempotent
 * command the PaymentSucceeded consumer runs, and (3) never invent a result or query for a
 * payment that is not the caller's own.
 */
class PaymentConfirmationAcceptanceTest {
    private static final AtomicLong IDS = new AtomicLong(9_913_000_000_000_000L);
    /** Seeded by the booking fixture as another active customer (OrderCreateHttpAcceptanceTest USER_B). */
    private static final String USER_B = "710101";
    private static final String PAY_SIGN = "S".repeat(344);
    private static final String TRADE_NO = "qa-channel-trade-1";

    @Test
    void channelSuccessIsAppliedToTheOrderInTheSameRoundTripAndTheLaterDeliveryReplaysAsNoop()
            throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            fixture.channel.queryState = TradeState.SUCCESS;
            Map<String, Object> data = fixture.confirm(booking.orderId(), booking.userId()).data();
            Map<String, Object> verdict = verdict(data);
            assertEquals("PAID", verdict.get("outcome"));
            assertEquals(true, verdict.get("applied"));
            // The ORDER projection in the same response is already the settled one.
            assertEquals("PENDING_CONFIRM", data.get("displayStatus"));
            assertEquals("PAID", data.get("paymentStatus"));
            assertEquals(booking.orderId(), data.get("orderId"));
            // Answered on the first channel attempt: exactly one query, no second-attempt pause.
            assertEquals(1, fixture.channel.queries.get());
            assertEquals("PAID", fixture.text("SELECT status FROM payment_order WHERE order_id=?", booking.orderId()));
            assertEquals("OBSERVED", fixture.text("SELECT dispatch_state FROM payment_order WHERE order_id=?", booking.orderId()));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM payment_channel_receipt WHERE receipt_source='QUERY'"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='PaymentSucceededEvent.v1'"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='OrderPaidEvent.v1'"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM order_payment_result"));
            assertEquals("CONFIRMED", fixture.text("SELECT status FROM schedule_reservation WHERE order_id=?",
                    booking.orderId()));

            // The dispatcher delivers the same event afterwards: the ORDER consumer replays it as a
            // no-op (it only claims the delivery) and nothing is written twice — settlement and the
            // other consumers still get their own copy of the event.
            fixture.foundation.result.consume(fixture.succeededEvent());
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM integration_event_consume_log "
                    + "WHERE consumer_name='ORDER_PAYMENT_SUCCEEDED'"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM order_payment_result"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='OrderPaidEvent.v1'"));
            // A repeated confirm is a pure read of the recorded terminal state: no further channel
            // call, and the order was not moved by this request.
            Map<String, Object> again = fixture.confirm(booking.orderId(), booking.userId()).data();
            assertEquals("PAID", verdict(again).get("outcome"));
            assertEquals(false, verdict(again).get("applied"));
            assertEquals(1, fixture.channel.queries.get());
        }
    }

    @Test
    void anOrderThatNeverHadAPaymentIsPendingNotForbidden() throws Exception {
        try (Fixture fixture = new Fixture()) {
            CreateOrderResult booking = fixture.foundation.book();
            String orderId = booking.orderId();
            assertEquals(0L, fixture.count("SELECT COUNT(*) FROM payment_order WHERE order_id=?", orderId));
            Map<String, Object> data = fixture.confirm(orderId, fixture.owner(orderId)).data();
            assertEquals("PENDING", verdict(data).get("outcome"));
            assertEquals(false, verdict(data).get("applied"));
            assertEquals("PENDING_PAYMENT", data.get("displayStatus"));
            assertEquals(0, fixture.channel.queries.get());
            assertEquals(0L, fixture.count("SELECT COUNT(*) FROM payment_channel_receipt"));
        }
    }

    @Test
    void aNonTerminalFirstAnswerGetsOneBoundedSecondAttempt() throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            fixture.channel.querySequence = List.of(TradeState.UNKNOWN, TradeState.SUCCESS);
            long started = System.nanoTime();
            Map<String, Object> data = fixture.confirm(booking.orderId(), booking.userId()).data();
            long elapsedMs = (System.nanoTime() - started) / 1_000_000;
            assertEquals("PAID", verdict(data).get("outcome"));
            assertEquals(true, verdict(data).get("applied"));
            assertEquals("PENDING_CONFIRM", data.get("displayStatus"));
            assertEquals(2, fixture.channel.queries.get());
            // Exactly the bounded pause separates the two attempts — a second chance, never a polling loop.
            assertTrue(elapsedMs >= PaymentConfirmationService.SECOND_ATTEMPT_DELAY.toMillis() - 50,
                    "the second attempt must wait the bounded pause: " + elapsedMs);
            // Both verified answers are on record, and there is still exactly one success event.
            assertEquals(2L, fixture.count("SELECT COUNT(*) FROM payment_channel_receipt WHERE receipt_source='QUERY'"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='PaymentSucceededEvent.v1'"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM order_payment_result"));
        }
    }

    @Test
    void anUnpaidOrderStaysUnpaidAndNothingIsInvented() throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            fixture.channel.queryState = TradeState.UNKNOWN;
            Map<String, Object> data = fixture.confirm(booking.orderId(), booking.userId()).data();
            Map<String, Object> verdict = verdict(data);
            assertEquals("PENDING", verdict.get("outcome"));
            assertEquals(false, verdict.get("applied"));
            assertEquals("PENDING_PAYMENT", data.get("displayStatus"));
            assertEquals("INIT", data.get("paymentStatus"));
            assertEquals(2, fixture.channel.queries.get());
            assertEquals("PAYING", fixture.text("SELECT status FROM payment_order WHERE order_id=?", booking.orderId()));
            assertEquals(0L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='PaymentSucceededEvent.v1'"));
            assertEquals(0L, fixture.count("SELECT COUNT(*) FROM order_payment_result"));
            assertEquals("TEMP_LOCKED", fixture.text("SELECT status FROM schedule_reservation WHERE order_id=?",
                    booking.orderId()));
        }
    }

    @Test
    void aSignedNotificationThatArrivedFirstSkipsTheChannelEntirely() throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            // The channel's signed callback is recorded first, before the dispatcher delivered it.
            var notice = fixture.foundation.notice(booking.prepared(), "SUCCESS", TRADE_NO,
                    booking.prepared().amount(), booking.prepared().amount());
            assertTrue(fixture.foundation.notification.receive(notice.headers(), notice.body()).paid());
            assertEquals("PENDING_PAYMENT", fixture.text("SELECT order_stage FROM pet_order WHERE id=?", booking.orderId()));
            Map<String, Object> data = fixture.confirm(booking.orderId(), booking.userId()).data();
            assertEquals("PAID", verdict(data).get("outcome"));
            assertEquals(true, verdict(data).get("applied"));
            assertEquals("PENDING_CONFIRM", data.get("displayStatus"));
            assertEquals(0, fixture.channel.queries.get(), "a recorded success needs no channel answer");
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='PaymentSucceededEvent.v1'"));
            assertEquals(1L, fixture.count("SELECT COUNT(*) FROM order_payment_result"));
        }
    }

    @Test
    void aPaymentNeverSentToTheChannelIsPendingWithoutAQuery() throws Exception {
        try (Fixture fixture = new Fixture()) {
            CreateOrderResult booking = fixture.foundation.book();
            String orderId = booking.orderId();
            fixture.foundation.prepare(orderId, UUID.randomUUID().toString());
            assertEquals("PREPARED", fixture.text("SELECT state FROM payment_dispatch"));
            Map<String, Object> data = fixture.confirm(orderId, fixture.owner(orderId)).data();
            assertEquals("PENDING", verdict(data).get("outcome"));
            assertEquals(false, verdict(data).get("applied"));
            assertEquals("PENDING_PAYMENT", data.get("displayStatus"));
            assertEquals(0, fixture.channel.queries.get());
            assertEquals(0L, fixture.count("SELECT COUNT(*) FROM payment_channel_receipt"));
        }
    }

    @Test
    void aClosedPaymentIsReportedAsClosedAndNeverPaid() throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            fixture.channel.queryState = TradeState.CLOSE;
            Map<String, Object> data = fixture.confirm(booking.orderId(), booking.userId()).data();
            assertEquals("CLOSED", verdict(data).get("outcome"));
            assertEquals(false, verdict(data).get("applied"));
            assertEquals("PENDING_PAYMENT", data.get("displayStatus"));
            assertEquals("CLOSED", fixture.text("SELECT status FROM payment_order WHERE order_id=?", booking.orderId()));
            assertEquals(1, fixture.channel.queries.get(), "a terminal answer ends the confirmation");
            assertEquals(0L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='PaymentSucceededEvent.v1'"));
        }
    }

    @Test
    void aReversalAnswerIsReconciliationRequiredAndNeverPaid() throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            fixture.channel.queryState = TradeState.PART_REFUND;
            Map<String, Object> data = fixture.confirm(booking.orderId(), booking.userId()).data();
            assertEquals("RECONCILIATION_REQUIRED", verdict(data).get("outcome"));
            assertEquals(false, verdict(data).get("applied"));
            assertEquals("PENDING_PAYMENT", data.get("displayStatus"));
            assertEquals("RECONCILIATION_REQUIRED",
                    fixture.text("SELECT dispatch_state FROM payment_order WHERE order_id=?", booking.orderId()));
            assertEquals(0L, fixture.count("SELECT COUNT(*) FROM integration_event_outbox "
                    + "WHERE event_type='PaymentSucceededEvent.v1'"));
        }
    }

    @Test
    void aForeignOrAbsentOrderIsTheDetailReadsNotFoundAndNeverReachesTheChannel() throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            fixture.channel.queryState = TradeState.SUCCESS;
            assertEquals(CommonApiCodes.NOT_FOUND, assertThrows(ApiException.class,
                    () -> fixture.confirm(booking.orderId(), USER_B)).code());
            assertEquals(CommonApiCodes.NOT_FOUND, assertThrows(ApiException.class,
                    () -> fixture.confirm(Long.toString(IDS.incrementAndGet()), booking.userId())).code());
            // The kernel is owner-scoped by itself, independent of the controller's pre-check.
            assertEquals(CommonApiCodes.FORBIDDEN, assertThrows(ApiException.class,
                    () -> fixture.confirmation.confirm(new ConfirmChannelResultCommand(
                            fixture.context(USER_B, UUID.randomUUID().toString()), booking.orderId()))).code());
            assertEquals(0, fixture.channel.queries.get());
            assertEquals("PENDING_PAYMENT", fixture.text("SELECT order_stage FROM pet_order WHERE id=?", booking.orderId()));
            assertEquals("INIT", fixture.text("SELECT status FROM payment_order WHERE order_id=?", booking.orderId()));
        }
    }

    @Test
    void requestShapeIsStrictAndTheUnassembledKernelFailsClosed() throws Exception {
        try (Fixture fixture = new Fixture()) {
            PaidBooking booking = fixture.bookedAndDispatched();
            // No session.
            MockHttpServletRequest anonymous = new MockHttpServletRequest("POST",
                    "/api/v1/c/orders/" + booking.orderId() + "/payment-confirmation");
            anonymous.addHeader("X-Request-Id", UUID.randomUUID().toString());
            assertEquals(CommonApiCodes.UNAUTHORIZED, assertThrows(ApiException.class,
                    () -> fixture.controller.confirm(booking.orderId(), anonymous)).code());
            // Missing or malformed X-Request-Id.
            for (String bad : new String[] {null, "TASK:X:1:0", "1-1-1-1-1"}) {
                MockHttpServletRequest request = fixture.request(booking.orderId(), booking.userId());
                if (bad != null) request.addHeader("X-Request-Id", bad);
                assertEquals(CommonApiCodes.INVALID_ARGUMENT, assertThrows(ApiException.class,
                        () -> fixture.controller.confirm(booking.orderId(), request)).code());
            }
            // Any query parameter, and a malformed orderId, are rejected before the kernel runs.
            MockHttpServletRequest withQuery = fixture.request(booking.orderId(), booking.userId());
            withQuery.addHeader("X-Request-Id", UUID.randomUUID().toString());
            withQuery.setParameter("channel", "WECHAT_MINI_PROGRAM");
            assertEquals(CommonApiCodes.INVALID_ARGUMENT, assertThrows(ApiException.class,
                    () -> fixture.controller.confirm(booking.orderId(), withQuery)).code());
            MockHttpServletRequest malformed = fixture.request("1x", booking.userId());
            malformed.addHeader("X-Request-Id", UUID.randomUUID().toString());
            assertEquals(CommonApiCodes.INVALID_ARGUMENT, assertThrows(ApiException.class,
                    () -> fixture.controller.confirm("1x", malformed)).code());
            assertEquals(0, fixture.channel.queries.get());
            // Kernel not assembled (pet.payment.enabled=false): 503, and ORDER is untouched.
            COrderPaymentConfirmationController bare = new COrderPaymentConfirmationController(
                    empty(), provider(fixture.foundation.result),
                    new OrderQueryApiImpl(fixture.foundation.db.source), empty());
            MockHttpServletRequest request = fixture.request(booking.orderId(), booking.userId());
            request.addHeader("X-Request-Id", UUID.randomUUID().toString());
            assertEquals(CommonApiCodes.DEPENDENCY_UNAVAILABLE, assertThrows(ApiException.class,
                    () -> bare.confirm(booking.orderId(), request)).code());
            assertEquals("PENDING_PAYMENT", fixture.text("SELECT order_stage FROM pet_order WHERE id=?", booking.orderId()));
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> verdict(Map<String, Object> data) {
        return (Map<String, Object>) data.get("paymentConfirmation");
    }

    private record PaidBooking(String orderId, String userId, PreparedPayment prepared) {}

    private static final class Fixture implements AutoCloseable {
        final PaymentFoundationAcceptanceTest.Fixture foundation;
        final ScriptedChannel channel = new ScriptedChannel();
        final PaymentConfirmationService confirmation;
        final PaymentDispatchService dispatch;
        final COrderPaymentConfirmationController controller;

        Fixture() throws Exception {
            foundation = new PaymentFoundationAcceptanceTest.Fixture(java.time.Clock.systemUTC());
            PaymentConfirmationService confirmationService;
            PaymentDispatchService dispatchService;
            COrderPaymentConfirmationController controllerInstance;
            try {
                byte[] rawKey = new byte[32];
                new SecureRandom().nextBytes(rawKey);
                PaymentDispatchService.Settings settings = new PaymentDispatchService.Settings(
                        "OP123", "Pet service", "127.0.0.1", "https://example.test/payment-notify",
                        ZoneId.of("Asia/Shanghai"), new SecretKeySpec(rawKey, "AES"), true);
                confirmationService = new PaymentConfirmationService(foundation.db.source, channel,
                        foundation.notification, settings, java.time.Clock.systemUTC());
                dispatchService = new PaymentDispatchService(foundation.db.source, IDS::incrementAndGet,
                        foundation.guard,
                        new OrderPaymentFactsApiImpl(foundation.db.source, foundation.guard),
                        new PaymentIdentityApiImpl(foundation.db.source, foundation.guard),
                        foundation.preparation, channel, foundation.notification, settings,
                        java.time.Clock.systemUTC());
                controllerInstance = new COrderPaymentConfirmationController(provider(confirmationService),
                        provider(foundation.result), new OrderQueryApiImpl(foundation.db.source), empty());
            } catch (Exception failure) {
                foundation.close();
                throw failure;
            }
            confirmation = confirmationService;
            dispatch = dispatchService;
            controller = controllerInstance;
        }

        /** Books, then sends exactly one preorder so there is an ORIGINAL payment to query. */
        PaidBooking bookedAndDispatched() {
            CreateOrderResult booking = foundation.book();
            String orderId = booking.orderId();
            String userId = owner(orderId);
            String requestId = UUID.randomUUID().toString();
            // The payment intent first: it fixes the original payment number and the channel AppID.
            PreparedPayment prepared = foundation.prepare(orderId, requestId);
            // The buyer's current WECHAT_MINI identity under the payment's AppID (contract 41 §1).
            foundation.db.jdbc.update("INSERT INTO user_auth_identity"
                            + " (id,user_id,identity_type,app_id,open_id,created_at,updated_at)"
                            + " VALUES (?,?,?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))",
                    IDS.incrementAndGet(), Long.parseLong(userId), "WECHAT_MINI",
                    text("SELECT sub_appid FROM payment_order WHERE order_id=?", orderId),
                    "qa-payment-confirmation-openid");
            dispatch.create(new PreparePaymentCommand(context(userId, requestId), orderId));
            assertEquals(1, channel.preorders.get());
            assertEquals("PARAMETERS_READY", text("SELECT state FROM payment_dispatch"));
            return new PaidBooking(orderId, userId, prepared);
        }

        String owner(String orderId) {
            return Long.toString(foundation.db.jdbc.queryForObject(
                    "SELECT user_id FROM pet_order WHERE id=?", Long.class, Long.parseLong(orderId)));
        }

        CommandContext context(String userId, String requestId) {
            return new CommandContext(requestId, "pay-confirmation-qa", OperatorType.USER, userId, "MINIAPP");
        }

        MockHttpServletRequest request(String orderId, String userId) {
            MockHttpServletRequest request = new MockHttpServletRequest("POST",
                    "/api/v1/c/orders/" + orderId + "/payment-confirmation");
            request.setAttribute(CBearerSessionFilter.VIEW,
                    new MiniSessionView("session-1", userId, Instant.now(), "138****0000", "ACTIVE"));
            return request;
        }

        ApiResponse<Map<String, Object>> confirm(String orderId, String userId) {
            MockHttpServletRequest request = request(orderId, userId);
            request.addHeader("X-Request-Id", UUID.randomUUID().toString());
            return controller.confirm(orderId, request);
        }

        /** The recorded PaymentSucceededEvent as the dispatcher would hand it to the ORDER consumer. */
        DispatchedEvent succeededEvent() {
            return foundation.db.jdbc.queryForObject("SELECT event_id,event_version,occurred_at,aggregate_id,"
                            + "trace_id,payload FROM integration_event_outbox WHERE event_type='PaymentSucceededEvent.v1'",
                    (rs, row) -> new DispatchedEvent(rs.getString("event_id"), "PaymentSucceededEvent.v1",
                            rs.getInt("event_version"),
                            rs.getTimestamp("occurred_at").toInstant().atOffset(ZoneOffset.UTC),
                            "PAYMENT", rs.getLong("aggregate_id"), rs.getString("trace_id"),
                            rs.getString("payload")));
        }

        String text(String sql, Object... args) {
            return foundation.db.jdbc.queryForObject(sql, String.class, args);
        }

        long count(String sql, Object... args) {
            return foundation.db.jdbc.queryForObject(sql, Long.class, args);
        }

        @Override public void close() { foundation.close(); }
    }

    /** Answers are signed stand-ins; every response carries its own digest like a real channel body. */
    private static final class ScriptedChannel implements PaymentChannel {
        final AtomicInteger preorders = new AtomicInteger();
        final AtomicInteger queries = new AtomicInteger();
        volatile TradeState queryState = TradeState.UNKNOWN;
        volatile List<TradeState> querySequence = List.of();

        @Override public VerifiedPreorder submitPreorder(PreorderInput input, RequestNonce nonce) {
            preorders.incrementAndGet();
            PreorderResult result = new PreorderResult(input.merchantNo(), input.outTradeNo(), TRADE_NO,
                    input.subAppId(), "qa-prepay-1", PAY_SIGN, nonce.timestampSeconds(), nonce.nonce(),
                    "prepay_id=qa-prepay-1", "RSA");
            return new VerifiedPreorder(result, String.format("%064x", 0xAL));
        }

        @Override public VerifiedQuery lookup(QueryInput input, ExpectedPayment expected, RequestNonce nonce) {
            int call = queries.incrementAndGet();
            TradeState state = call <= querySequence.size() ? querySequence.get(call - 1) : queryState;
            // The channel's success time is "now" in the channel zone, at whole seconds.
            LocalDateTime tradeTime = LocalDateTime.now(ZoneId.of("Asia/Shanghai")).withNano(0);
            QueryResult result = new QueryResult(input.merchantNo(), input.outTradeNo(), TRADE_NO, state,
                    expected.expectedTotalCents(),
                    state == TradeState.SUCCESS ? expected.expectedTotalCents() : null,
                    state == TradeState.SUCCESS ? tradeTime : null, "WECHAT");
            return new VerifiedQuery(result, String.format("%064x", (long) state.ordinal() * 1_000L + call));
        }

        @Override public VerifiedClose requestClose(CloseInput input, RequestNonce nonce) {
            return new VerifiedClose(new CloseAcknowledgement(input.originOutTradeNo(), TRADE_NO,
                    LocalDateTime.of(2026, 9, 28, 12, 0)), "c".repeat(64));
        }
    }

    private static <T> ObjectProvider<T> provider(T value) {
        return new ObjectProvider<>() {
            @Override public T getObject() { return value; }
            @Override public T getObject(Object... args) { return value; }
            @Override public T getIfAvailable() { return value; }
            @Override public T getIfUnique() { return value; }
        };
    }

    private static <T> ObjectProvider<T> empty() {
        return new ObjectProvider<>() {
            @Override public T getObject() { throw new IllegalStateException("not assembled"); }
            @Override public T getObject(Object... args) { throw new IllegalStateException("not assembled"); }
            @Override public T getIfAvailable() { return null; }
            @Override public T getIfUnique() { return null; }
        };
    }
}
