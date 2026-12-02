package com.petplatform.boot.config;

import com.petplatform.common.CommonApiCodes;
import com.petplatform.user.biz.application.UserAuthService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Set;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Protects the session-bearing /api/v1/c/** endpoints: resolves the MINIAPP Bearer into a {@code
 * MiniSessionView} request attribute before the controller runs. Anonymous auth routes (attempts,
 * wechat-login, phone-binding) and the convergent logout are not matched here. The four catalog
 * browse routes (stores list/detail, store services, service detail) accept an anonymous GET per
 * the approved STR-D8 ruling: no Authorization header passes through, a carried bearer is still
 * validated (invalid/expired stays 401), and every non-GET method keeps the mandatory session.
 * Authorization headers and tokens are never logged.
 */
public final class CBearerSessionFilter extends OncePerRequestFilter {

  public static final String VIEW = "cSessionView";
  private static final Set<String> PROTECTED_EXACT =
      Set.of("/api/v1/c/pets", "/api/v1/c/profile", "/api/v1/c/auth/session",
          "/api/v1/c/addresses");

  private final ObjectProvider<UserAuthService> services;

  public CBearerSessionFilter(ObjectProvider<UserAuthService> services) {
    this.services = services;
  }

  /** Authorization: Bearer extraction with the same shape rules as the admin filter. */
  public static String bearer(HttpServletRequest request) {
    String header = request.getHeader("Authorization");
    if (header == null || !header.startsWith("Bearer ") || header.length() > 1100) return null;
    String token = header.substring(7);
    if (token.isBlank() || token.contains(" ")) return null;
    return token;
  }

  static boolean protectedPath(String path) {
    return PROTECTED_EXACT.contains(path)
        || path.startsWith("/api/v1/c/pets/")
        // Address book (contract 59): MINIAPP Bearer enforced for list/detail and every write,
        // including the bodyless set-default decision route.
        || path.startsWith("/api/v1/c/addresses/")
        || path.matches("/api/v1/c/orders/[^/]+/(aftersales|aftersale-eligibility|verification-code|refund-applications|reschedule|review-eligibility|reviews)")
        || path.equals("/api/v1/c/aftersales") || path.startsWith("/api/v1/c/aftersales/")
        || path.equals("/api/v1/c/aftersale-options")
        || path.equals("/api/v1/merchant/aftersales") || path.startsWith("/api/v1/merchant/aftersales/")
        || path.equals("/api/v1/c/aftersale-evidence-assets")
        || path.startsWith("/api/v1/c/aftersale-evidence-read-grants/")
        || path.startsWith("/api/v1/merchant/aftersale-evidence-read-grants/")
        || path.equals("/api/v1/c/merchant-application-cities")
        || path.equals("/api/v1/c/private-assets")
        || path.equals("/api/v1/c/merchant-applications")
        || path.startsWith("/api/v1/c/merchant-applications/")
        || path.equals("/api/v1/merchant/agreement")
        || path.equals("/api/v1/merchant/agreement/consent")
        || path.equals("/api/v1/c/auth/merchant-memberships")
        || path.equals("/api/v1/merchant/auth/admission")
        || path.equals("/api/v1/c/notifications")
        || path.startsWith("/api/v1/c/notifications/")
        // Notification preferences (SSOT §16.4 slice): MINIAPP Bearer enforced, GET and PUT.
        || path.equals("/api/v1/c/notification-preferences")
        // Coupon/points C-side read surface (CCR-C006 P1): MINIAPP Bearer enforced.
        || path.equals("/api/v1/c/coupons")
        || path.startsWith("/api/v1/c/coupons/")
        || path.equals("/api/v1/c/points/balance")
        || path.equals("/api/v1/c/points/ledger")
        // Points earn family (contract 58 / 32号 ruling): sign-in status/command, task-center
        // read, reward claims and referral bindings — all session-scoped, Bearer enforced.
        || path.equals("/api/v1/c/points/sign-in")
        || path.equals("/api/v1/c/points/sign-in/status")
        || path.equals("/api/v1/c/points/tasks")
        || path.equals("/api/v1/c/points/claims")
        || path.equals("/api/v1/c/points/referral-bindings")
        // Favorite/footprint surface (contract 58): MINIAPP Bearer enforced on every method —
        // user-private data, no anonymous route in this family.
        || path.equals("/api/v1/c/favorites")
        || path.startsWith("/api/v1/c/favorites/")
        || path.equals("/api/v1/c/footprints")
        || path.startsWith("/api/v1/c/footprints/")
        // C order routes (contract 10 §3.5/§3.6/§3.7): MINIAPP Bearer enforced; reads, creation
        // and payment initiation all need the session; the deeper order subpaths keep their own
        // explicit patterns below.
        || path.equals("/api/v1/c/orders")
        || path.matches("/api/v1/c/orders/[^/]+")
        || path.matches("/api/v1/c/orders/[^/]+/payments")
        // Contract 10 §3.6.1: the buyer's payment confirmation — only the owner may confirm an order's payment.
        || path.matches("/api/v1/c/orders/[^/]+/payment-confirmation")
        // Merchant workbench service management (ADM-001 write slice): MINIAPP Bearer enforced.
        || path.equals("/api/v1/merchant/services")
        || path.startsWith("/api/v1/merchant/services/")
        || path.equals("/api/v1/merchant/service-categories")
        // Merchant schedule maintenance (SCH-004 write slice): MINIAPP Bearer enforced.
        || path.startsWith("/api/v1/merchant/stores/")
        // Merchant order routes (contract 45 commands + contract 10 §4.1 list read): the exact
        // list path carries no trailing segment, so it joins the deeper prefix rule here.
        || path.equals("/api/v1/merchant/orders")
        || path.startsWith("/api/v1/merchant/orders/")
        // Merchant refund application face (contract 57 / HTTP10 §4.4-§4.6): MINIAPP Bearer
        // enforced for the pending list, the detail read and both OWNER decisions.
        || path.equals("/api/v1/merchant/refund-applications")
        || path.startsWith("/api/v1/merchant/refund-applications/")
        // Merchant verification-record list (CCR-M-VERIFY-RECORD-001): MINIAPP Bearer enforced;
        // the read kernel re-proves the store guard + OWNER coordinate on every call.
        || path.equals("/api/v1/merchant/verifications")
        // Storefront read/write slices (contracts 27 §6.4/69/70, IMPLEMENTED_DEFAULT_OFF):
        // the filter must resolve the MINIAPP session so the service's OWNER guard can see it;
        // the HTTP switch still gates assembly and the security chain's permit rules. The
        // avatar-url signing read (27 §6.4 2026-11-06 supplement) rides the same family.
        || path.equals("/api/v1/merchant/store-profile")
        || path.equals("/api/v1/merchant/store-profile/avatar-url")
        || path.startsWith("/api/v1/merchant/stats/")
        || path.equals("/api/v1/merchant/customers")
        || path.startsWith("/api/v1/merchant/customers/")
        // Review appeal M face (contract 56 / REV-002): MINIAPP Bearer enforced; the OWNER
        // admission over the review's merchant/store is re-proven by the review kernel.
        || path.equals("/api/v1/merchant/reviews")
        || path.startsWith("/api/v1/merchant/reviews/")
        || path.equals("/api/v1/merchant/staff")
        || path.startsWith("/api/v1/merchant/staff/")
        || path.equals("/api/v1/merchant/staff-members")
        || path.startsWith("/api/v1/merchant/staff-members/")
        || path.equals("/api/v1/c/staff/invitations")
        || path.startsWith("/api/v1/c/staff/invitations/")
        || path.matches("/api/v1/c/stores/[^/]+/services")
        || path.startsWith("/api/v1/c/services/")
        // Contract-71 marketing center M face and C coupon claim: the MINIAPP session is
        // mandatory; the marketing kernel re-proves store ownership server-side.
        || path.startsWith("/api/v1/merchant/marketing/")
        || path.matches("/api/v1/c/coupon-campaigns/[^/]+/claims")
        // CCR-COM-001 writes: all non-GET community paths carry the MINIAPP Bearer. GET paths
        // are optional-session above and never reach this branch.
        || path.startsWith("/api/v1/c/community/");
  }


  /**
   * STR-D8 (store-read v0.2, PRD "all users browse"): the four browse routes accept an anonymous
   * GET. A request without an Authorization header passes through anonymously; a carried bearer is
   * still validated (invalid/expired stays 401 — anonymity never masks a bad credential). GET-only:
   * every other method and path keeps the mandatory-session behaviour above.
   */
  static boolean optionalSessionPath(String path, String method) {
    if (!"GET".equals(method)) return false;
    return path.equals("/api/v1/c/services")
        // Contract 74 §3.1 C category list: same STR-D8 browse discipline — anonymous GET
        // passes, a carried bearer is validated.
        || path.equals("/api/v1/c/service-categories")
        // Contract 74 §3.4 featured store cards: same discipline — anonymous GET passes,
        // a carried bearer is validated (the /c/stores/[^/]+ rule also covers this path;
        // the explicit entry documents the featured read's own contract).
        || path.equals("/api/v1/c/stores/featured")
        // C catalog keyword search (HTTP10 §3.3.3, 2026-10-19 search ruling): same STR-D8
        // discipline as the per-store page — anonymous GET passes, a carried bearer validates.
        || path.equals("/api/v1/c/stores")
        || path.matches("/api/v1/c/stores/[^/]+")
        || path.matches("/api/v1/c/stores/[^/]+/services")
        || path.matches("/api/v1/c/services/[^/]+")
        // Encyclopedia public reads (contract 62, PRD "所有用户；未登录用户可浏览"): same
        // anonymous-GET semantics — no bearer passes through, a carried bearer is validated.
        || path.equals("/api/v1/c/encyclopedia/categories")
        || path.equals("/api/v1/c/encyclopedia/breeds")
        || path.matches("/api/v1/c/encyclopedia/breeds/[^/]+")
        // Contract-71 marketing public reads + contract-72 coupon campaign detail + contract-79
        // §5 per-store merchant coupon list: anonymous GET passes; a carried bearer is still
        // validated (coupon claimed state).
        || path.startsWith("/api/v1/c/marketing/")
        || path.equals("/api/v1/c/coupon-campaigns")
        || path.matches("/api/v1/c/coupon-campaigns/[^/]+")
        // CCR-COM-001 public community reads (feed/detail/comments/topics/hot/profile/media):
        // anonymous GET passes; writes remain mandatory-session through protectedPath.
        || path.startsWith("/api/v1/c/community/");
  }

  @Override
  protected void doFilterInternal(
      HttpServletRequest req, HttpServletResponse res, FilterChain chain)
      throws ServletException, IOException {
    boolean optional = optionalSessionPath(req.getRequestURI(), req.getMethod());
    if (!optional && !protectedPath(req.getRequestURI())) {
      chain.doFilter(req, res);
      return;
    }
    String token = bearer(req);
    if (token == null && optional) {
      // Anonymous browse: no session attribute is set; visibility never depends on a subject.
      chain.doFilter(req, res);
      return;
    }
    try {
      if (token == null) throw new IllegalArgumentException("missing bearer");
      UserAuthService service = services.getIfAvailable();
      if (service == null) throw new IllegalArgumentException("auth disabled");
      req.setAttribute(VIEW, service.resolveSession(token));
    } catch (RuntimeException invalid) {
      res.setStatus(401);
      res.setContentType("application/json");
      res.setHeader("Cache-Control", "no-store, private");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("X-Content-Type-Options", "nosniff");
      String success = merchantPath(req.getRequestURI()) ? "\"success\":false," : "";
      res.getWriter()
          .write(
              "{"
                  + success
                  + "\"code\":\""
                  + CommonApiCodes.UNAUTHORIZED
                  + "\","
                  + "\"message\":\"登录已失效，请重新登录\",\"data\":null,"
                  + "\"traceId\":"
                  + traceJson(req)
                  + "}");
      return;
    }
    chain.doFilter(req, res);
  }

  private static boolean merchantPath(String path) {
    return path.equals("/api/v1/c/merchant-application-cities")
        || path.equals("/api/v1/c/private-assets")
        || path.startsWith("/api/v1/c/merchant-applications")
        || path.startsWith("/api/v1/merchant/agreement")
        || path.equals("/api/v1/merchant/orders")
        || path.startsWith("/api/v1/merchant/orders/")
        // CCR-M-VERIFY-RECORD-001: the verification-record list answers the merchant envelope.
        || path.equals("/api/v1/merchant/verifications")
        || path.equals("/api/v1/merchant/store-profile")
        || path.equals("/api/v1/merchant/store-profile/avatar-url")
        || path.startsWith("/api/v1/merchant/stats/")
        || path.equals("/api/v1/merchant/customers")
        || path.startsWith("/api/v1/merchant/customers/")
        || path.equals("/api/v1/merchant/staff")
        || path.startsWith("/api/v1/merchant/staff/")
        || path.equals("/api/v1/merchant/staff-members")
        || path.startsWith("/api/v1/merchant/staff-members/")
        || path.startsWith("/api/v1/merchant/marketing/");
  }

  private static String traceJson(HttpServletRequest req) {
    Object trace = req.getAttribute("cTraceId");
    String value = org.slf4j.MDC.get(TraceContextFilter.TRACE_MDC_KEY);
    if (value == null) value = trace instanceof String text ? text : req.getHeader("X-Trace-Id");
    if (value == null || !value.matches("[A-Za-z0-9._:-]{1,64}"))
      value = java.util.UUID.randomUUID().toString();
    req.setAttribute("cTraceId", value);
    return "\"" + value + "\"";
  }
}
