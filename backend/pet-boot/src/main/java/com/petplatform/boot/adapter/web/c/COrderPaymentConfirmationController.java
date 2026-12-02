package com.petplatform.boot.adapter.web.c;

import static com.petplatform.boot.adapter.web.c.CShared.trace;

import com.petplatform.boot.config.CBearerSessionFilter;
import com.petplatform.common.ApiException;
import com.petplatform.common.ApiResponse;
import com.petplatform.common.CommandContext;
import com.petplatform.common.CommonApiCodes;
import com.petplatform.common.OperatorType;
import com.petplatform.common.QueryContext;
import com.petplatform.merchant.api.dto.MerchantStoreContactDTO;
import com.petplatform.merchant.api.query.MerchantStoreContactQueryApi;
import com.petplatform.merchant.api.query.StoreIdQuery;
import com.petplatform.order.api.command.OrderPaymentResultApi;
import com.petplatform.order.api.dto.OrderPaymentResultTypes.ConsumePaymentResult;
import com.petplatform.order.api.dto.OrderPaymentResultTypes.ConsumePaymentSucceededCommand;
import com.petplatform.order.api.query.OrderQueryApi.OrderIdQuery;
import com.petplatform.order.biz.apiimpl.OrderQueryApiImpl;
import com.petplatform.order.biz.application.OrderSnapshotWire;
import com.petplatform.payment.api.command.PaymentConfirmationApi;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.ConfirmChannelResultCommand;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.ConfirmedResult;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.Outcome;
import com.petplatform.payment.api.dto.PaymentConfirmationTypes.SuccessClaim;
import com.petplatform.user.biz.application.UserAuthService.MiniSessionView;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * POST /api/v1/c/orders/{orderId}/payment-confirmation (HTTP contract 10 §3.6.1; OpenAPI11
 * confirmOrderPayment): the merchant-side order query the WeChat Pay mini-program route calls
 * once after wx.requestPayment returns ("前端回调并不保证可靠…订单状态需以后端查询订单和支付成功
 * 回调通知为准"). The controller only assembles: (1) PAYMENT queries the channel for the original
 * payment and records the verified answer through the shared receipt writer; (2) when a verified
 * SUCCESS is on record, ORDER applies it right now through the same idempotent command the
 * PaymentSucceeded consumer runs — ORDER re-proves PAYMENT's guarded fact under the store lock
 * itself, so a later outbox delivery replays as a no-op and the buyer sees the settled order in
 * this one round trip; (3) the owner-scoped detail projection is returned with the confirmation
 * outcome. The client never supplies a payment result, so it can never forge a success. Strict
 * no body, no query string, terminal X-Request-Id per supplement 23, Cache-Control: no-store.
 */
@RestController
@RequestMapping("/api/v1/c/orders")
@ConditionalOnProperty(prefix = "pet.auth.c", name = "enabled", havingValue = "true")
public class COrderPaymentConfirmationController {

    private final ObjectProvider<PaymentConfirmationApi> confirmations;
    private final ObjectProvider<OrderPaymentResultApi> results;
    private final OrderQueryApiImpl orders;
    private final ObjectProvider<MerchantStoreContactQueryApi> storeContacts;

    public COrderPaymentConfirmationController(ObjectProvider<PaymentConfirmationApi> confirmations,
            ObjectProvider<OrderPaymentResultApi> results, OrderQueryApiImpl orders,
            ObjectProvider<MerchantStoreContactQueryApi> storeContacts) {
        this.confirmations = confirmations;
        this.results = results;
        this.orders = orders;
        this.storeContacts = storeContacts;
    }

    @ModelAttribute
    public void responseHeaders(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    @PostMapping(path = "/{orderId}/payment-confirmation", produces = MediaType.APPLICATION_JSON_VALUE)
    public ApiResponse<Map<String, Object>> confirm(@PathVariable String orderId, HttpServletRequest req) {
        if (!req.getParameterMap().isEmpty()) throw invalid();
        MiniSessionView session = session(req);
        String target = id(orderId);
        CommandContext context = new CommandContext(CShared.requestId(req), trace(req), OperatorType.USER,
                session.userId(), "MINIAPP");
        // Ownership first, through the owner-scoped read: an absent or foreign order is the same 404
        // as the detail read, and no channel call is ever made for it.
        orders.getOrder(new OrderIdQuery(target,
                new QueryContext(context.traceId(), OperatorType.USER, session.userId())));
        ConfirmedResult confirmed = confirmation().confirm(new ConfirmChannelResultCommand(context, target));
        boolean applied = false;
        if (confirmed.outcome() == Outcome.PAID) applied = apply(confirmed.successClaim(), context);
        Map<String, Object> body = detail(target, session);
        body.put("paymentConfirmation", confirmationSection(confirmed.outcome(), applied));
        return ApiResponse.success(body, trace(req));
    }

    /**
     * Hands PAYMENT's success claim to ORDER's own idempotent command. ORDER re-proves the guarded
     * PAYMENT fact inside its transaction, so a stale or mismatched claim is simply rejected there;
     * any rejection leaves the outbox delivery as the authority and the detail read reports what
     * ORDER currently says. True only when THIS call moved the order: an order that was already
     * paid (by the signed callback or an earlier confirm) replays as a no-op and reports false.
     */
    private boolean apply(SuccessClaim claim, CommandContext context) {
        if (claim == null || results.getIfAvailable() == null) return false;
        try {
            ConsumePaymentResult result = results.getObject().consumePaymentSucceeded(new ConsumePaymentSucceededCommand(
                    new CommandContext("EVENT:PAYMENT_SUCCEEDED:" + claim.successEventId(),
                            context.traceId(), OperatorType.SYSTEM, null, "OUTBOX"),
                    claim.successEventId(), claim.paymentId(), claim.orderId(), claim.channelTradeNo(),
                    claim.paidAmount(), claim.paidAt()));
            return result != null && result != ConsumePaymentResult.NOOP;
        } catch (RuntimeException notApplied) {
            return false;
        }
    }

    private Map<String, Object> detail(String orderId, MiniSessionView session) {
        var value = orders.getOrder(new OrderIdQuery(orderId,
                new QueryContext(null, OperatorType.USER, session.userId())));
        Map<String, Object> body = OrderSnapshotWire.fields(value);
        body.put("priceSource", value.priceSource());
        body.put("originalPrice", amount(value.originalPrice()));
        body.put("flashDiscount", amount(value.flashDiscount()));
        body.put("merchantContact", merchantContact(value.storeId()));
        return body;
    }

    private Map<String, Object> merchantContact(String storeId) {
        MerchantStoreContactQueryApi contacts = storeContacts.getIfAvailable();
        if (contacts == null) return null;
        try {
            MerchantStoreContactDTO contact = contacts.getStoreContact(new StoreIdQuery(storeId, null));
            if (contact.phone() == null && contact.phoneMasked() == null) return null;
            Map<String, Object> section = new LinkedHashMap<>();
            section.put("phoneMasked", contact.phoneMasked());
            section.put("phone", contact.phone());
            return section;
        } catch (RuntimeException unavailable) {
            return null;
        }
    }

    private static Map<String, Object> confirmationSection(Outcome outcome, boolean applied) {
        Map<String, Object> section = new LinkedHashMap<>();
        section.put("outcome", outcome.name());
        section.put("applied", applied);
        return section;
    }

    private static String amount(java.math.BigDecimal value) {
        return value == null ? null
                : value.setScale(2, java.math.RoundingMode.UNNECESSARY).toPlainString();
    }

    private PaymentConfirmationApi confirmation() {
        PaymentConfirmationApi kernel = confirmations.getIfAvailable();
        if (kernel == null) {
            throw new ApiException(CommonApiCodes.DEPENDENCY_UNAVAILABLE, "支付内核未装配");
        }
        return kernel;
    }

    private static MiniSessionView session(HttpServletRequest req) {
        Object view = req.getAttribute(CBearerSessionFilter.VIEW);
        if (!(view instanceof MiniSessionView session)) {
            throw new ApiException(CommonApiCodes.UNAUTHORIZED, "登录已失效，请重新登录");
        }
        return session;
    }

    private static String id(String value) {
        if (value == null || !value.matches("[1-9][0-9]{0,18}")) throw invalid();
        try {
            Long.parseLong(value);
        } catch (NumberFormatException overflow) {
            throw invalid();
        }
        return value;
    }

    private static ApiException invalid() {
        return new ApiException(CommonApiCodes.INVALID_ARGUMENT, "请求参数不合法");
    }
}
