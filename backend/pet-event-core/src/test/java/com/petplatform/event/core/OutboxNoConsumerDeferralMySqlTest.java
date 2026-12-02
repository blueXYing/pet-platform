package com.petplatform.event.core;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.petplatform.event.api.DispatchedEvent;
import com.petplatform.event.api.IntegrationEventConsumer;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 2026-12-02: an event type with no registered consumer on this node must not starve the events
 * behind it. The dispatcher used to release such a row back to NEW at once and re-claim the same
 * oldest row in a tight loop; in the local environment an OrderConfirmedEvent (no production
 * consumer) parked a PaymentSucceededEvent behind it, so a paid order never advanced.
 */
class OutboxNoConsumerDeferralMySqlTest {
    private final AtomicLong ids = new AtomicLong(910_000);
    private final OffsetDateTime occurredAt = OffsetDateTime.of(2026, 12, 1, 9, 37, 36, 750_000_000, ZoneOffset.UTC);

    private void publish(MySqlEventTestDatabase db, String eventId, String eventType, long aggregateId) {
        var publisher = new TransactionalOutboxPublisher(db.dataSource(), ids::incrementAndGet, new ObjectMapper());
        var tx = new TransactionTemplate(new DataSourceTransactionManager(db.dataSource()));
        tx.executeWithoutResult(status -> publisher.publish(new com.petplatform.event.api.IntegrationEvent<>(
                eventId, eventType, 1, occurredAt, "PAYMENT", Long.toUnsignedString(aggregateId),
                null, Map.of("amount", "0.01"))));
    }

    /** Minimal real consumer: claims the consume log in its own transaction, like production ones. */
    private static final class RecordingConsumer implements IntegrationEventConsumer {
        private final String name;
        private final JdbcOutboxConsumeGuard guard;
        private final TransactionTemplate tx;
        final AtomicInteger executions = new AtomicInteger();

        RecordingConsumer(String name, javax.sql.DataSource dataSource, AtomicLong ids) {
            this.name = name;
            this.guard = new JdbcOutboxConsumeGuard(dataSource, ids::incrementAndGet);
            this.tx = new TransactionTemplate(new DataSourceTransactionManager(dataSource));
        }

        @Override public String consumerName() { return name; }
        @Override public Set<String> eventTypes() { return Set.of("PaymentSucceededEvent.v1"); }

        @Override public void consume(DispatchedEvent event) {
            tx.executeWithoutResult(status -> { if (guard.tryClaim(name, event)) executions.incrementAndGet(); });
        }
    }

    private String status(MySqlEventTestDatabase db, String eventId) {
        return db.jdbc().queryForObject(
                "SELECT status FROM integration_event_outbox WHERE event_id=?", String.class, eventId);
    }

    @Test void eventWithoutConsumerIsDeferredAndTheNextEventStillDispatches() throws Exception {
        RecordingConsumer payment;
        try (var db = new MySqlEventTestDatabase()) {
            // Oldest first: the undispatchable event sits at the head of the queue.
            publish(db, "evt-no-consumer", "OrderConfirmedEvent.v1", 910_001);
            publish(db, "evt-paid", "PaymentSucceededEvent.v1", 910_002);
            payment = new RecordingConsumer("order-payment-result", db.dataSource(), ids);
            try (var dispatcher = new OutboxDispatcher(new JdbcOutboxRepository(db.dataSource()), "dispatch-1",
                    new OutboxDispatchSettings(Duration.ofMillis(600), Duration.ofMillis(100), Duration.ofMillis(20), 4),
                    new OutboxRetryDelays(java.util.List.of(Duration.ofMillis(150))), java.util.List.of(payment))) {
                // Round 1: the head has no consumer → deferred (still NEW, not FAILED, not claimable yet).
                assertEquals(OutboxDispatcher.Outcome.NO_CONSUMERS, dispatcher.dispatchOne());
                Map<String, Object> head = db.jdbc().queryForMap(
                        "SELECT status,next_retry_at,retry_count FROM integration_event_outbox WHERE event_id=?",
                        "evt-no-consumer");
                assertEquals("NEW", head.get("status"));
                assertNotNull(head.get("next_retry_at"), "deferral must hold the row back from re-claim");
                assertEquals(0, ((Number) head.get("retry_count")).intValue(), "not a consumer failure");
                // Round 2: the payment event behind it is dispatched in the same batch.
                assertEquals(OutboxDispatcher.Outcome.COMPLETED, dispatcher.dispatchOne());
                assertEquals(1, payment.executions.get());
                assertEquals("PUBLISHED", status(db, "evt-paid"));
                // Round 3: nothing claimable until the deferral elapses.
                assertEquals(OutboxDispatcher.Outcome.EMPTY, dispatcher.dispatchOne());
                assertEquals("NEW", status(db, "evt-no-consumer"));
            }
        }
    }

    @Test void deferredEventBecomesClaimableAgainOnceTheDeferElapses() throws Exception {
        try (var db = new MySqlEventTestDatabase()) {
            publish(db, "evt-no-consumer", "OrderConfirmedEvent.v1", 910_011);
            try (var dispatcher = new OutboxDispatcher(new JdbcOutboxRepository(db.dataSource()), "dispatch-1",
                    new OutboxDispatchSettings(Duration.ofMillis(600), Duration.ofMillis(100), Duration.ofMillis(20), 4),
                    new OutboxRetryDelays(java.util.List.of(Duration.ofMillis(150))), java.util.List.of())) {
                // Only the undispatchable event exists: the registry is not empty for the dispatcher
                // to run, so drive the deferral through the repository directly.
                var repository = new JdbcOutboxRepository(db.dataSource());
                var lease = repository.claim("dispatch-1", Duration.ofSeconds(30)).orElseThrow();
                assertTrue(repository.deferWithoutConsumers(lease, Duration.ofMillis(150)));
                assertTrue(repository.claim("dispatch-1", Duration.ofSeconds(30)).isEmpty(), "held back while deferred");
                assertEquals("NEW", status(db, "evt-no-consumer"));
                Thread.sleep(300);
                // Another owner picks it up once the deferral elapsed...
                var again = repository.claim("dispatch-2", Duration.ofSeconds(30));
                assertTrue(again.isPresent(), "claimable once the deferral elapsed");
                assertEquals("evt-no-consumer", again.orElseThrow().eventId());
                // ...and the previous lease can no longer defer (fenced like every other completion).
                assertFalse(repository.deferWithoutConsumers(lease, Duration.ofSeconds(1)));
                assertTrue(repository.deferWithoutConsumers(again.orElseThrow(), Duration.ofSeconds(1)));
                assertEquals("NEW", status(db, "evt-no-consumer"));
            }
        }
    }
}
