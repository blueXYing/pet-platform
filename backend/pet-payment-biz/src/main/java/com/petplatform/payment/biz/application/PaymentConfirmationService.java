package com.petplatform.payment.biz.application;

import com.petplatform.common.ApiException;
import com.petplatform.common.CommandContext;
import com.petplatform.common.CommonApiCodes;
import com.petplatform.common.DecimalPublicIdCodec;
import com.petplatform.common.OperatorType;
import com.petplatform.common.PublicContractChecks;
import com.petplatform.payment.api.command.PaymentConfirmationApi;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.ConfirmChannelResultCommand;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.ConfirmedResult;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.Outcome;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.SuccessClaim;
import com.petplatform.payment.biz.infrastructure.persistence.PaymentFoundationStore;
import com.petplatform.payment.biz.infrastructure.provider.LakalaHttpClient.RequestNonce;
import com.petplatform.payment.biz.infrastructure.provider.LakalaProtocol;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Objects;
import java.util.Set;
import javax.sql.DataSource;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The buyer's payment confirmation (WeChat Pay official route, HTTP contract 10 §3.6.1): after
 * wx.requestPayment returns, the mini program calls the merchant's order-query once and the server
 * asks the channel for the truth. One ORDER payment has one original payment number; this never
 * sends a preorder, never infers a result from a timeout, and hands every verified answer to the
 * same receipt writer the signed notification uses, so the two can only produce one success event.
 * Network I/O happens outside any database transaction.
 */
public final class PaymentConfirmationService implements PaymentConfirmationApi {
    private static final System.Logger LOG = System.getLogger(PaymentConfirmationService.class.getName());
    private static final DecimalPublicIdCodec IDS = new DecimalPublicIdCodec();
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final char[] NONCE_ALPHABET =
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".toCharArray();
    private static final Set<String> TERMINAL = Set.of("PAID", "FAILED", "CLOSED");
    /** Wait before the one bounded second channel attempt (see confirmInternal). */
    public static final Duration SECOND_ATTEMPT_DELAY = Duration.ofSeconds(1);
    private final DataSource source;
    private final PaymentChannel channel;
    private final PaymentNotificationService notifications;
    private final PaymentDispatchService.Settings settings;
    private final Clock clock;
    private final PaymentFoundationStore payments;
    private final TransactionTemplate tx;

    public PaymentConfirmationService(DataSource source, PaymentChannel channel,
            PaymentNotificationService notifications, PaymentDispatchService.Settings settings,
            Clock clock) {
        this.source = Objects.requireNonNull(source);
        this.channel = Objects.requireNonNull(channel);
        this.notifications = Objects.requireNonNull(notifications);
        this.settings = Objects.requireNonNull(settings);
        this.clock = Objects.requireNonNull(clock);
        this.payments = new PaymentFoundationStore(source);
        this.tx = new TransactionTemplate(new DataSourceTransactionManager(source));
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        tx.setTimeout(15);
    }

    @Override public ConfirmedResult confirm(ConfirmChannelResultCommand command) {
        if (TransactionSynchronizationManager.isActualTransactionActive()
                || TransactionSynchronizationManager.isSynchronizationActive()) throw unavailable();
        if (command == null || command.context() == null
                || command.context().operatorType() != OperatorType.USER) throw forbidden();
        try { PublicContractChecks.requireCommandRequestId(command.context()); }
        catch (IllegalArgumentException invalid) {
            throw new ApiException(CommonApiCodes.INVALID_ARGUMENT, "invalid payment confirmation requestId");
        }
        long orderId = id(command.orderId());
        try { return confirmInternal(orderId, command.context().operatorId()); }
        catch (ApiException known) { throw known; }
        catch (RuntimeException failure) { throw unavailable(); }
    }

    private ConfirmedResult confirmInternal(long orderId, String userId) {
        // One short transaction: the ORDER payment row (locked, one per order) and its dispatch facts
        // are read together, then the lock is released before any network I/O.
        record Binding(PaymentFoundationStore.Row payment, PaymentFoundationStore.Dispatch dispatch) {}
        Binding binding = tx.execute(status -> {
            payments.session();
            PaymentFoundationStore.Row row = payments.byOrder(orderId);
            if (row == null) return null;
            return new Binding(row, payments.mapper.selectDispatchForUpdate(row.id()));
        });
        if (binding == null) {
            // No payment was ever created for this order: nothing to confirm and nothing that could
            // have been charged — the honest answer is "not confirmed", never a permission failure.
            return new ConfirmedResult(null, Outcome.PENDING, null);
        }
        // The buyer may only confirm their own payment; a foreign payment is forbidden here.
        if (binding.payment().orderId() != orderId || binding.payment().userId() != id(userId)) {
            throw forbidden();
        }
        PaymentFoundationStore.Row payment = binding.payment();
        if ("RECONCILIATION_REQUIRED".equals(payment.dispatchState())) {
            return result(payment, Outcome.RECONCILIATION_REQUIRED);
        }
        if (TERMINAL.contains(payment.status())) return settled(payment);
        PaymentFoundationStore.Dispatch dispatch = binding.dispatch();
        if (dispatch == null || dispatch.mayHaveSentAt() == null || dispatch.tradeRequestDate() == null) {
            // Never sent to the channel: there is nothing to query and no money can have moved yet.
            return result(payment, Outcome.PENDING);
        }
        // The front-end callback returns right after the cashier closes, and the channel may still be
        // recording that success. One bounded second attempt keeps the answer inside this round trip
        // instead of sending the buyer back to a manual re-check; it is still at most two queries.
        long started = System.nanoTime();
        int[] attempts = {0};
        PaymentFoundationStore.Row current = attempt(payment, dispatch, attempts);
        if (local(current) == Outcome.PENDING) {
            pause();
            current = attempt(payment, dispatch, attempts);
        }
        ConfirmedResult result = settled(current);
        LOG.log(System.Logger.Level.INFO,
                "Payment confirmation finished paymentId={0} outcome={1} channelAttempts={2} elapsedMs={3}",
                payment.id(), result.outcome(), attempts[0], (System.nanoTime() - started) / 1_000_000);
        return result;
    }

    /** One verified channel query for the ORIGINAL payment number, then the row as the receipts left it. */
    private PaymentFoundationStore.Row attempt(PaymentFoundationStore.Row payment,
            PaymentFoundationStore.Dispatch dispatch, int[] attempts) {
        attempts[0]++;
        try {
            var input = new LakalaProtocol.QueryInput(settings.outOrgCode(), channelNow(), payment.merchantNo(),
                    payment.termNo(), Long.toString(payment.no()), dispatch.tradeRequestDate());
            var expected = new LakalaProtocol.ExpectedPayment(payment.merchantNo(),
                    Long.toString(payment.no()), payment.amount().movePointRight(2).longValueExact());
            PaymentChannel.VerifiedQuery verified = channel.lookup(input, expected, nonce());
            notifications.receiveQuery(Long.toString(payment.id()), verified);
        } catch (RuntimeException uncertain) {
            // Indeterminate (network, signature, protocol): never a failure and never a success here —
            // and never silent: this line is the only trace of why a buyer's confirm stayed pending.
            LOG.log(System.Logger.Level.WARNING,
                    "Payment confirmation attempt left the payment unconfirmed paymentId={0} attempt={1}: {2}",
                    payment.id(), attempts[0], String.valueOf(uncertain.getMessage()));
        }
        // Re-read after the query: the receipt writer (or a racing signed notification) owns the truth.
        PaymentFoundationStore.Row current =
                tx.execute(status -> { payments.session(); return payments.byId(payment.id(), false); });
        return current == null ? payment : current;
    }

    private static void pause() {
        try {
            Thread.sleep(SECOND_ATTEMPT_DELAY.toMillis());
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    private static ConfirmedResult settled(PaymentFoundationStore.Row row) {
        Outcome outcome = local(row);
        SuccessClaim claim = outcome != Outcome.PAID ? null : new SuccessClaim(Long.toString(row.id()),
                Long.toString(row.orderId()), Long.toString(row.successEventId()), row.tradeNo(),
                row.paidAmount(), row.paidAt().atOffset(ZoneOffset.UTC));
        return new ConfirmedResult(Long.toString(row.id()), outcome, claim);
    }

    private static Outcome local(PaymentFoundationStore.Row row) {
        if ("RECONCILIATION_REQUIRED".equals(row.dispatchState())) return Outcome.RECONCILIATION_REQUIRED;
        return switch (row.status()) {
            case "PAID" -> Outcome.PAID;
            case "FAILED", "CLOSED" -> Outcome.CLOSED;
            default -> Outcome.PENDING;
        };
    }

    private static ConfirmedResult result(PaymentFoundationStore.Row payment, Outcome outcome) {
        return new ConfirmedResult(Long.toString(payment.id()), outcome, null);
    }

    private LocalDateTime channelNow() {
        return LocalDateTime.ofInstant(clock.instant(), settings.channelTimeZone()).withNano(0);
    }

    private RequestNonce nonce() {
        char[] chars = new char[12];
        for (int i = 0; i < chars.length; i++) chars[i] = NONCE_ALPHABET[RANDOM.nextInt(NONCE_ALPHABET.length)];
        return new RequestNonce(Long.toString(clock.instant().getEpochSecond()), new String(chars));
    }

    private static long id(String value) {
        try { return IDS.fromApi(value); }
        catch (RuntimeException invalid) { throw new ApiException(CommonApiCodes.INVALID_ARGUMENT, "invalid payment ID"); }
    }

    private static ApiException forbidden() {
        return new ApiException(CommonApiCodes.FORBIDDEN, "payment confirmation actor forbidden");
    }

    private static ApiException unavailable() {
        return new ApiException(CommonApiCodes.DEPENDENCY_UNAVAILABLE, "payment confirmation requires reconciliation");
    }
}
