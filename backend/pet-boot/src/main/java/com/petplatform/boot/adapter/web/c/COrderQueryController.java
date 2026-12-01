package com.petplatform.boot.adapter.web.c;

import static com.petplatform.boot.adapter.web.c.CShared.trace;

import com.petplatform.boot.config.CBearerSessionFilter;
import com.petplatform.common.ApiException;
import com.petplatform.merchant.api.dto.MerchantStoreContactDTO;
import com.petplatform.merchant.api.query.MerchantStoreContactQueryApi;
import com.petplatform.merchant.api.query.StoreIdQuery;
import com.petplatform.common.ApiResponse;
import com.petplatform.common.CommonApiCodes;
import com.petplatform.common.OperatorType;
import com.petplatform.common.PageResult;
import com.petplatform.common.QueryContext;
import com.petplatform.order.api.query.OrderQueryApi.MyOrderListQuery;
import com.petplatform.order.biz.apiimpl.OrderQueryApiImpl;
import com.petplatform.service.api.dto.ServiceSnapshotDTO;
import com.petplatform.service.api.query.ServiceQueryApi;
import com.petplatform.service.api.query.ServiceSnapshotQuery;
import com.petplatform.user.biz.application.UserAuthService.MiniSessionView;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpHeaders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * GET /api/v1/c/orders, GET /api/v1/c/orders/{orderId} (HTTP contract 10 §3.7, C-004 read
 * slice; OpenAPI11 listMyOrders/getMyOrder). Read-only: the caller's own orders only, the sole
 * selectable filter is the domain-computed display tab, the fixed sort is created_at DESC then
 * id DESC, and a non-owner or absent order is a uniform 404 (anti-enumeration). Field
 * projection and the display derivation both stay inside the order module (ARCH-005);
 * Cache-Control: no-store on every reply. §3.7 amendment (CCR-C-ORDER-LIST-CARD-001): the
 * placement-time snapshot labels come from the order projection, and the service cover joins
 * as a per-request enrichment through the consumer visibility rule — a service that is no
 * longer visible, a missing service module or a failed read yields null cover keys only.
 */
@RestController
@RequestMapping("/api/v1/c/orders")
@ConditionalOnProperty(prefix = "pet.auth.c", name = "enabled", havingValue = "true")
public class COrderQueryController {

    private final OrderQueryApiImpl orders;
    private final ObjectProvider<MerchantStoreContactQueryApi> storeContacts;
    private final ObjectProvider<ServiceQueryApi> services;

    public COrderQueryController(
            OrderQueryApiImpl orders,
            ObjectProvider<MerchantStoreContactQueryApi> storeContacts,
            ObjectProvider<ServiceQueryApi> services) {
        this.orders = orders;
        this.storeContacts = storeContacts;
        this.services = services;
    }

    @org.springframework.web.bind.annotation.ModelAttribute
    public void responseHeaders(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    @GetMapping
    public ApiResponse<Map<String, Object>> list(
            @RequestParam(required = false) String displayStatus,
            @RequestParam(required = false) String page,
            @RequestParam(required = false) String pageSize,
            HttpServletRequest req) {
        rejectUnknownParameters(req);
        if (displayStatus != null
                && !com.petplatform.order.biz.application.OrderDisplayStatus.VALUES.contains(displayStatus)) {
            throw invalid();
        }
        MiniSessionView session = session(req);
        QueryContext context = new QueryContext(trace(req), OperatorType.USER, session.userId());
        PageResult<com.petplatform.order.api.dto.OrderSnapshotDTO> value = orders.listMyOrders(
                new MyOrderListQuery(displayStatus, parsePage(page), parsePageSize(pageSize), context));
        // One visibility read per distinct service per page; null results are cached too.
        Map<String, ServiceSnapshotDTO> covers = new HashMap<>();
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("items", value.items().stream().map(item -> {
            Map<String, Object> row =
                    com.petplatform.order.biz.application.OrderSnapshotWire.fields(item);
            putCover(row, item.serviceId(), context, covers);
            return row;
        }).toList());
        data.put("page", value.page());
        data.put("pageSize", value.pageSize());
        data.put("total", value.total());
        return ApiResponse.success(data, trace(req));
    }

    @GetMapping("/{orderId}")
    public ApiResponse<Map<String, Object>> detail(@PathVariable String orderId, HttpServletRequest req) {
        if (!req.getParameterMap().isEmpty()) throw invalid();
        MiniSessionView session = session(req);
        if (orderId == null || !orderId.matches("[1-9][0-9]{0,18}")) throw invalid();
        // PublicId: the lexical pattern plus the positive-Long bound are both 400-level shape.
        try {
            Long.parseLong(orderId);
        } catch (NumberFormatException overflow) {
            throw invalid();
        }
        com.petplatform.order.api.dto.OrderSnapshotDTO value = orders.getOrder(
                new com.petplatform.order.api.query.OrderQueryApi.OrderIdQuery(
                        orderId,
                        new QueryContext(trace(req), OperatorType.USER, session.userId())));
        Map<String, Object> body =
                com.petplatform.order.biz.application.OrderSnapshotWire.fields(value);
        // Contract 77 §6.5 flash-price snapshot tail (CCR-SVC-FLASH-PRICE-001): detail-only raw
        // facts; LIST orders also report the fields (originalPrice = effective price, zero
        // discount) so the C face never guesses whether a column is absent or unflashable.
        body.put("priceSource", value.priceSource());
        body.put("originalPrice", amount(value.originalPrice()));
        body.put("flashDiscount", amount(value.flashDiscount()));
        // §3.7 contact supplement (2026-10-19 ruling, PRD 5.1.17 "联系电话唤起拨号"): the
        // store's business line joins the owner-scoped detail projection. Enrichment only —
        // a missing/ineligible contact source degrades to a null section; order facts never
        // fail because merchant facts fail.
        body.put("merchantContact", merchantContact(value.storeId()));
        putCover(body, value.serviceId(),
                new QueryContext(trace(req), OperatorType.USER, session.userId()), new HashMap<>());
        return ApiResponse.success(body, trace(req));
    }

    /**
     * Figma 129:9946 card cover: the service's presigned cover under the consumer visibility
     * rule (HTTP10 3.3.1). Enrichment only — both keys are always present and null when the
     * service is not visible any more, the service module is absent or its read fails.
     */
    private void putCover(
            Map<String, Object> row, String serviceId, QueryContext context,
            Map<String, ServiceSnapshotDTO> cache) {
        ServiceSnapshotDTO cover = null;
        if (serviceId != null) {
            if (cache.containsKey(serviceId)) {
                cover = cache.get(serviceId);
            } else {
                cover = visibleCover(serviceId, context);
                cache.put(serviceId, cover);
            }
        }
        row.put("coverUrl", cover == null ? null : cover.coverUrl());
        row.put("coverUrlExpiresAt", coverExpiry(cover == null ? null : cover.coverUrlExpiresAt()));
    }

    private ServiceSnapshotDTO visibleCover(String serviceId, QueryContext context) {
        ServiceQueryApi query = services.getIfAvailable();
        if (query == null) return null;
        try {
            return query.getVisibleService(new ServiceSnapshotQuery(serviceId, context));
        } catch (RuntimeException unavailable) {
            // NOT_FOUND (delisted/hidden) and DEPENDENCY_UNAVAILABLE alike: the order facts
            // above already succeeded and must never fail because a cover could not be read.
            return null;
        }
    }

    private static final java.time.format.DateTimeFormatter INSTANT =
            new java.time.format.DateTimeFormatterBuilder().appendInstant(3).toFormatter();

    /**
     * The signer hands over a whole-minute UTC instant ("…T08:00:00Z"); the §3.7 wire renders
     * every instant at millisecond precision, so the same instant is rendered the same way as
     * the order timestamps. A value that cannot be read degrades to null (the client then
     * ignores the cover) rather than shipping a timestamp the strict C decoder would reject.
     */
    private static String coverExpiry(String value) {
        if (value == null) return null;
        try {
            return INSTANT.format(java.time.Instant.parse(value));
        } catch (java.time.format.DateTimeParseException unreadable) {
            return null;
        }
    }

    /** Masked display number plus the dialable line; null when absent or unavailable. */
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
            // ApiException is a RuntimeException: one catch covers both; the order read above
            // already succeeded and must never fail because merchant facts failed.
            return null;
        }
    }

    /** Two-decimal money string, the same rendering rule as the order module's wire projection. */
    private static String amount(java.math.BigDecimal value) {
        return value == null ? null
                : value.setScale(2, java.math.RoundingMode.UNNECESSARY).toPlainString();
    }

    private static MiniSessionView session(HttpServletRequest req) {
        Object view = req.getAttribute(CBearerSessionFilter.VIEW);
        if (!(view instanceof MiniSessionView session)) {
            throw new ApiException(CommonApiCodes.UNAUTHORIZED, "登录已失效，请重新登录");
        }
        return session;
    }

    /** Page has no contract upper bound; the digit guard only keeps it a sane integer. */
    private static int parsePage(String raw) {
        if (raw == null || raw.isEmpty()) return 1;
        if (!raw.matches("[0-9]{1,10}")) throw invalid();
        long value = Long.parseLong(raw);
        if (value < 1 || value > Integer.MAX_VALUE) throw invalid();
        return (int) value;
    }

    /** PageSize follows the OpenAPI 11 PageSize parameter: 1..100, default 20. */
    private static int parsePageSize(String raw) {
        if (raw == null || raw.isEmpty()) return 20;
        if (!raw.matches("[0-9]{1,3}")) throw invalid();
        int value = Integer.parseInt(raw);
        if (value < 1 || value > 100) throw invalid();
        return value;
    }

    private static void rejectUnknownParameters(HttpServletRequest req) {
        for (String name : new String[] {"displayStatus", "page", "pageSize"}) {
            String[] values = req.getParameterValues(name);
            if (values != null && values.length > 1) throw invalid();
        }
        for (String name : req.getParameterMap().keySet()) {
            if (!"displayStatus".equals(name) && !"page".equals(name) && !"pageSize".equals(name)) {
                throw invalid();
            }
        }
    }

    private static ApiException invalid() {
        return new ApiException(CommonApiCodes.INVALID_ARGUMENT, "请求参数不合法");
    }
}
