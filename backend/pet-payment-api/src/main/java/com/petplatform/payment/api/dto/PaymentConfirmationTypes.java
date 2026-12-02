package com.petplatform.payment.api.dto;

import com.petplatform.common.CommandContext;
import java.math.BigDecimal;
import java.time.OffsetDateTime;

/** Internal payment-result confirmation (HTTP contract 10 §3.6.1): the buyer's single confirm call. */
public final class PaymentConfirmationTypes {
    private PaymentConfirmationTypes() {}

    /**
     * Query the channel for the ORDER payment bound to {@code orderId}. The actor is the buyer
     * (OperatorType.USER); the kernel re-proves ownership against the ORDER payment row before any
     * network I/O.
     */
    public record ConfirmChannelResultCommand(CommandContext context, String orderId) {}

    /** What the channel/receipts said, or what the local row already proves. */
    public enum Outcome {
        /** A verified SUCCESS is on record (channel or signed notification); the ORDER is paid. */
        PAID,
        /** Nothing terminal yet: no preorder was sent, the channel answered non-terminal, or the query was indeterminate. */
        PENDING,
        /** The channel proved the payment is closed (expired or user-closed); no money moved. */
        CLOSED,
        /** A refund/reversal or inconsistent state needs the reconciliation owner; never surfaced as paid. */
        RECONCILIATION_REQUIRED
    }

    /**
     * The channel's success claim as PAYMENT recorded it — the same fields the PaymentSucceeded
     * event carries. Non-null only for {@link Outcome#PAID}. It is a claim, not a proof: ORDER
     * re-proves the guarded PAYMENT fact itself before applying anything.
     */
    public record SuccessClaim(String paymentId, String orderId, String successEventId,
            String channelTradeNo, BigDecimal paidAmount, OffsetDateTime paidAt) {}

    /**
     * The confirm verdict. {@code paymentId} is null exactly when {@code outcome} is {@code PENDING}
     * because the order never had a payment; {@code successClaim} is non-null only for
     * {@link Outcome#PAID}.
     */
    public record ConfirmedResult(String paymentId, Outcome outcome, SuccessClaim successClaim) {}
}
