# 宠物平台 V1.0 内部 API Contract v0.6

> 文档定位：定义模块化单体阶段的跨模块 Java API 契约。当前由 `LocalXxxApiImpl` 实现；未来拆分微服务时，由 `FeignXxxApiAdapter` 实现同一契约。  
> 优先级：产品 SSOT > 技术基线 > 本 API Contract > 具体实现。  
> 强制约束：`xxx-biz` 只能依赖其他模块 `yyy-api`，禁止 `biz -> biz`。

---

## 1. API 层边界原则

1. API 层只暴露“业务能力”，不暴露 Repository、Mapper、DO/Entity。
2. API DTO 不允许引用 MyBatis/JPA 实体。
3. API 契约中所有 ID 均使用 `String`；模块内部落库使用 `BIGINT/Long`。
4. 写操作全部携带 `requestId`，用于幂等。
5. API 方法不返回数据库实体；返回稳定 DTO / Result。
6. 查询接口不改变业务状态；命令接口必须有明确业务动词。
7. 不设计 `updateOrder(OrderDTO)`、`saveXxx()` 这类通用修改接口。
8. Feign、HTTP、序列化细节不进入核心 Contract；未来由 Adapter 负责。
9. 跨模块 API 不依赖一个“大事务”；跨模块后置动作优先通过 Integration Event。
10. 产品展示状态 `DisplayOrderStatus` 由 order 模块统一计算，前端及其他模块不得重复实现。

---

## 2. 公共契约

### 2.1 CommandContext

公共字段细化按[23号补充§1～3](23-公共接口与幂等契约补充-v0.1.md)。本record保持五字段；可信actor/scope由真实适配器解析，source不授予权限。S1仅具备字段检查，未实现认证、授权或持久化幂等。

```java
public record CommandContext(
    String requestId,
    String traceId,
    OperatorType operatorType,
    String operatorId,
    String source
) {}
```

`OperatorType`：

```java
USER,
MERCHANT_STAFF,
PLATFORM_OPERATOR,
SYSTEM
```

说明：

- `requestId`：业务幂等键，必填。
- `traceId`：链路追踪 ID。
- `operatorId`：API 传输为 String。
- `source`：`MINI_PROGRAM / MERCHANT_APP / ADMIN / JOB / EVENT_CONSUMER` 等技术来源，不参与产品状态判断。

### 2.2 QueryContext

```java
public record QueryContext(
    String traceId,
    OperatorType operatorType,
    String operatorId
) {}
```

### 2.3 时间与金额

```java
OffsetDateTime  // API 时间语义
BigDecimal      // 金额
String          // 所有 ID
```

金额禁止 `double/float`。

ID按ASCII正Long十进制String传输；Money定点输入/两位输出与无舍入规则、Clock注入及时间毫秒精度见23号补充§1～2。内部BigDecimal可精确格式化，不把HTTP字符串词法与已解析数值混同。业务负数/零资格、比例与积分舍入不由公共Codec决定。

### 2.4 本地调用与未来 Feign

当前：

```text
refund-biz
   ↓ compile dependency
order-api
   ↓ runtime bean
LocalOrderQueryApiImpl
   ↓
order-biz
```

未来：

```text
refund-service
   ↓
order-api
   ↓
FeignOrderQueryApiAdapter
   ↓ HTTP
order-service
```

调用业务代码仍依赖 `OrderQueryApi`，不直接依赖 Feign Client。

---

## 3. pet-user-api

### 3.1 UserQueryApi

```java
public interface UserQueryApi {

    UserBasicDTO getUser(UserIdQuery query);

    PetSnapshotDTO getPetSnapshot(PetSnapshotQuery query);

    boolean existsEnabledUser(UserIdQuery query);

    // 2026-10 合同 69 批量投影；2026-11-06 CCR 批准后 DTO 补 avatarUrl（见下）
    default List<UserBasicDTO> listUsers(UserBasicsQuery query);
}
```

DTO：

```java
public record UserBasicDTO(
    String userId,
    String mobileMasked,
    String nickname,
    UserStatus status,
    String avatarUrl // 2026-11-06 CCR-M-ORDER-CARD-001/REVIEW-VIEW-001：可空微信头像外链，
                     // 仅 https 且 ≤512 才允许出域投影；asset: 等内部形式留在 user 域
) {}

public record PetSnapshotDTO(
    String petId,
    String ownerUserId,
    String name,
    String categoryCode,
    String breedName,
    String genderCode,
    BigDecimal weightKg,
    String healthRemark
) {}
```

边界：

- order 模块只能拿创建订单需要的宠物快照字段。
- 不允许 order 模块查询 `user_pet` 表。
- 健康备注属于订单快照时，只保存下单时的必要副本。
- getPetSnapshot（CCR-W2-API-001用户域0.1已批）：PetSnapshotQuery必须携带ownerUserId做归属校验；
  不存在/DISABLED/归属不符统一抛稳定码PET_NOT_FOUND；返回即时副本，调用方须自行持久化快照，
  后续主数据变化不影响已存副本。existsEnabledUser：FROZEN/CANCELED返回false。

---

## 4. pet-merchant-api

### 4.1 MerchantQueryApi

```java
public interface MerchantQueryApi {

    MerchantStoreDTO getStore(StoreIdQuery query);

    MerchantOrderEligibilityDTO checkOrderEligibility(
        MerchantOrderEligibilityQuery query
    );

    MerchantStaffDTO getStaff(MerchantStaffQuery query);
}
```

```java
public record MerchantOrderEligibilityDTO(
    String merchantId,
    String storeId,
    boolean merchantEnabled,
    boolean storeEnabled,
    boolean acceptsNewOrders
) {}
```

技术规则：

- 商家下线后 `acceptsNewOrders=false`。
- 已存在存量订单继续履约，不由此接口否决存量订单处理。
- “商家下线但存量订单继续履约”属于订单侧按订单快照与存量关系判断。


### 4.2 MerchantDisplayEligibilityApi（CCR-W2-API-001 服务域 SVC-D5，2026-09-22 已批）

```java
public interface MerchantDisplayEligibilityApi {

    MerchantDisplayEligibilityDTO checkDisplayEligibility(
        MerchantDisplayEligibilityQuery query
    );
}
```

```java
public record MerchantDisplayEligibilityQuery(
    String merchantId, String storeId, QueryContext context
) {}

public record MerchantDisplayEligibilityDTO(
    String merchantId, String storeId,
    boolean merchantEnabled, boolean storeEnabled, boolean acceptsNewOrders
) {}
```

- 仅供 C 端展示聚合消费：只读布尔事实，不授予任何商家操作权限（权威面仍是 4.1 三查询）。
- 不做所有者前提过滤；QueryContext 仅承载 requestId/traceId 链路信息，调用方不得借其冒充商家主体（自报 DTO 不构成 Principal）。
- 与 4.1 使用同一资格策略与同一 repeatable-read 事务快照，语义一致（含失败关闭）。
- 错误语义：确认不存在的商家/门店对 → NOT_FOUND（调用方按不可见处理）；事实源故障、读取失败或状态未知 → DEPENDENCY_UNAVAILABLE（调用方 503）；两者不得混同。

### 4.3 MerchantStoreDisplayApi（CCR-W2-API-001 门店读侧 STR-D6，2026-09-22 已批；第五查询）

```java
public interface MerchantStoreDisplayApi {

    MerchantStoreDisplayPageDTO pageDisplayStores(
        MerchantStoreDisplayPageQuery query
    );

    MerchantStoreDisplayDTO getDisplayStore(MerchantStoreDisplayQuery query);
}
```

```java
public record MerchantStoreDisplayPageQuery(
    List<String> cityCodes, int page, int pageSize, QueryContext context
) {}

public record MerchantStoreDisplayQuery(
    String storeId, QueryContext context
) {}

public record MerchantStoreDisplayDTO(
    String merchantId, String storeId,
    String merchantName, String storeName, String address,
    String longitude, String latitude,   // 可空，≤7位小数
    String phoneMasked,                  // 可空，掩码
    String cityCode
) {}

public record MerchantStoreDisplayPageDTO(
    List<MerchantStoreDisplayDTO> items, int page, int pageSize, long total
) {}
```

- 仅供 C 端展示聚合消费：只读门店档案投影，不授予任何商家操作权限（权威面仍是 4.1 三查询）；无所有者前提，QueryContext 仅承载链路信息；匿名浏览（STR-D8，PRD"所有用户浏览"）时主体字段为空，可见性与主体无关。
- 可见性 = 三条件合取（merchantEnabled ∧ storeEnabled ∧ acceptsNewOrders，**不含"服务 ACTIVE"**：有店无服务仍可见），与 4.1 同一 `MerchantOrderEligibilityPolicy`、同一只读 repeatable-read 快照；`pageDisplayStores` 整页一次资格判定（一次快照内按页内去重 merchant/store 对求值，同一商家多店共享一次事实读取），`total` 只计可见门店（诚实 total，不把不可见门店计入）。
- `cityCodes` 是调用方（boot 适配层）从服务端开放城市目录解析的闭合集合；biz 不判断何为"开放"。城市事实来自 `merchant_profile_compat.city_code`；**通过资格合取但缺 compat 行或 city_code 词法损坏 = 完整性损坏 → DEPENDENCY_UNAVAILABLE（整页 503）**，不得静默隐藏或归入任何城市；确认开放城市无可见门店 = 正常空页。
- 错误语义（同 4.2 两分，不得混同）：确认不存在/无资格 → `getDisplayStore` NOT_FOUND（调用方 404 `STORE_NOT_FOUND`）、`pageDisplayStores` 隐藏；事实源故障、读取失败、状态未知、compat 完整性损坏 → DEPENDENCY_UNAVAILABLE（调用方 503，列表整页失败关闭）。

---

### 4.4 MerchantStoreStaffFactsApi（SCH2-D2，2026-09-24 已批准；第六查询）

批准依据：SSOT §29、[联合裁决回执](../../planning/ccr/CCR-W2-API-001/schedule-review-decisions.md)及本轮用户“开始推进”。本节冻结SCH-002实现所需形状，不改变已有五查询、员工写接口或公开HTTP面。

```java
// com.petplatform.merchant.api.query
public interface MerchantStoreStaffFactsApi {
    StoreStaffFactsDTO listActiveStoreStaffFacts(StoreStaffFactsQuery query);
}
public record StoreStaffFactsQuery(String storeId, QueryContext context) {}
// com.petplatform.merchant.api.dto
public record StoreStaffFactsDTO(String storeId, java.util.List<String> activeStaffIds) {}
```

- 仅后端SCH消费，无owner前置；QueryContext只承载链路事实，不授予商家权限。ID为正Long十进制String，不返回姓名/手机号。
- MER自有只读repeatable-read查询确认门店存在，读取该store_id全部员工，再校验原始employment_status∈{ACTIVE,INACTIVE}、service_enabled∈{0,1}及merchant_id与门店所属商家一致；异常503，不通过SQL状态过滤或归属JOIN静默隐藏坏行。
- 校验后筛选ACTIVE且service_enabled=1，返回不可变、去重、按数值升序的staffId列表。无员工/交集为空是明确0，不是故障。其他store_id的员工不进入本店查询。
- 非法query/storeId沿用COMMON_INVALID_ARGUMENT；门店明确不存在COMMON_NOT_FOUND；读取失败、未知状态或归属事实损坏COMMON_DEPENDENCY_UNAVAILABLE。SCH将门店NOT_FOUND映射SERVICE_NOT_FOUND；依赖失败仍503。
- SCH以第六查询名单与目标service_id的ENABLED能力求交，再按同店候选员工的AVAILABLE排班区间并集是否完整覆盖整个[from,to)计人。先校验查询相关能力/排班行状态，不得SQL只筛ENABLED/AVAILABLE以隐去未知状态；CLOSED不形成覆盖，悬挂但状态合法的能力行不扩大员工名单。
- 本查询校验范围：能力为目标service_id的全部行，当前唯一已定义状态为ENABLED，其余包括DISABLED均503；无行表示不具备资格。合法悬挂行不加人但未知状态仍503；排班为目标store_id、MER名单与合法能力交集中的候选员工、与本次区间相交的行。候选员工同店排班的空/倒置/零长区间不得经SQL过滤隐去，按损坏事实503；其他店或合法且不相交的排班不影响本次结果。
- 两段相邻排班可拼接，有一分钟空档不能跨越；同员工重复能力/排班不得重复计数；跨店排班不能补足覆盖。无排班/能力=0；能力/排班事实读失败、状态未知、无效区间/ID等损坏事实503。
- 窗口、占用、能力、排班在同一次SCH只读RR快照；提供器加入当前事务，不能再调用REQUIRES_NEW另起SCH快照。独立模块调用时可新建只读RR入口。MER查询保持自己的只读快照；此为多个连续事实快照（人员查询可能逐窗口执行），不是预约授权租约。
- 返回计数用于min(configuredCapacity,qualifiedAvailableStaffCount)，不改变既有占用扣减、不实现跨服务共享员工的并发预留。SCH-003在hold时负责权威复核；不得由本读切片宣称全链防超卖。
- 外部HTTP字段、错误码、Schema及Event不变；默认关闭不变。本实现切片接通并经过定向测试后，OpenAPI状态更新为IMPLEMENTED_DEFAULT_OFF；不代表生产启用或完整预约链验收。

---

## 5. pet-service-api

### 5.1 ServiceQueryApi

```java
public interface ServiceQueryApi {

    ServiceSnapshotDTO getServiceSnapshot(ServiceSnapshotQuery query);

    ServiceBookabilityDTO checkBookable(ServiceBookabilityQuery query);

    // CCR-W2-API-001 服务域（2026-09-22 已批）新增两条：
    ServiceSnapshotPageDTO getStoreServiceSnapshots(StoreServiceSnapshotQuery query);

    ServiceSnapshotDTO getVisibleService(ServiceSnapshotQuery query);
}
```

```java
public record ServiceSnapshotDTO(
    String serviceId,
    String merchantId,
    String storeId,
    String serviceName,
    String categoryId,
    String categoryName,
    BigDecimal salePrice,
    Integer durationMinutes,
    FulfillmentType fulfillmentType,
    String description
) {}
```

`FulfillmentType` 仅允许：

```java
IN_STORE,
PICKUP_DELIVERY
```

V1.0 API 契约不包含套餐、次卡、普通商品或无需履约类型。


#### 5.1.1 查询与资格形状（CCR-W2-API-001 服务域 v0.2 已批，2026-09-22）

```java
public record ServiceSnapshotQuery(String serviceId, QueryContext context) {}

public record StoreServiceSnapshotQuery(
    String storeId, int page, int pageSize, QueryContext context
) {}


public record ServiceBookabilityQuery(
    String serviceId, String storeId, QueryContext context
) {}
```

```java
public record ServiceBookabilityDTO(
    String serviceId, String merchantId, String storeId,
    boolean bookable,
    java.util.List<String> reasonCodes
) {}
```

```java
public record ServiceSnapshotPageDTO(
    java.util.List<ServiceSnapshotDTO> items, int page, int pageSize, long total
) {}
```

`getStoreServiceSnapshots`：门店分页（created_at DESC, id DESC；page 1..10000、pageSize 1..50），仅返回可见门店的 ACTIVE 服务；门店隐藏（四条件任一不满足或确认不存在）返回空页。`getVisibleService`：C 可见性规则，不可见一律 NOT_FOUND。

- `bookable = service.status=ACTIVE ∧ merchantEnabled ∧ storeEnabled ∧ acceptsNewOrders`；商家/门店事实经 §4.2 展示资格查询在同一 repeatable-read 事务内读取。
- `reasonCodes` ∈ {MERCHANT_DISABLED, STORE_DISABLED, MERCHANT_NOT_ACCEPTING_ORDERS, SERVICE_OFFLINE}，多项可并列；仅供内部 ORD/SCH 消费，C 端 HTTP 响应不携带 bookability（可见性规则见 10 号 §3.3.1）。
- 快照为查询时值拷贝：主数据后续修改不改变已返回副本。
- 失败关闭：事实源故障、读取失败或状态未知 → DEPENDENCY_UNAVAILABLE；确认不存在 → NOT_FOUND；不得混同。
- 此判断仅为服务侧基本资格，不代表所选时间有空位或下单成功。

#### 5.1.2 写入方同步（CCR-W2-API-001 服务写入方 v0.2，2026-09-22 已批）

已知状态集合扩为 `DRAFT/REVIEWING/ACTIVE/OFFLINE/REJECTED`：REVIEWING/REJECTED 是写入方产生的合法已存状态——对 C 端仍不可见（`getVisibleService` 404、列表不出现），但不得按"状态未知"触发 503；`reasonCodes` 对非 ACTIVE 维持 SERVICE_OFFLINE，不新增码。

`ServiceSnapshotDTO` 增补封面展示三字段（消费者封面展示裁决）：

```java
public record ServiceSnapshotDTO(
    String serviceId, String merchantId, String storeId, String serviceName,
    String categoryId, String categoryName,
    BigDecimal salePrice, Integer durationMinutes, FulfillmentType fulfillmentType,
    String description,
    String coverAssetId,     // 存量绑定时返回（33号列），无绑定为 null
    String coverUrl,         // 仅消费端可见读（visibleService/storePage）经签名端口填充；内部快照为 null
    String coverUrlExpiresAt // 签名过期时间 ISO-8601；无封面为 null
) {}
```

签名 URL 授权规则：仅当行已通过四条件可见性判定且存在封面绑定才签发；签名端口不可用且有封面 → DEPENDENCY_UNAVAILABLE（失败关闭，不返回未签名 URL）；无封面行三字段为 null。SERVICE_COVER 上传/扫描/注册管线为 31 号增补（MER 域 Writer：角色B）。

#### 5.1.3 服务限时价格内部增量（契约 77 / CCR-SVC-FLASH-PRICE-001，2026-11-18）

`ServiceSnapshotDTO` 增补闪价读字段（无闪价/开关 `pet.service.flash-price.enabled=false` 时为 null、`priceSource=LIST`；生效规则与展示见 74 号 §3.8）：

```java
public record ServiceSnapshotDTO(
    // …既有字段不变…
    String priceSource,      // LIST/FLASH；null 视同 LIST（旧调用方兼容）
    BigDecimal listPrice,    // 闪价生效时的服务原价；否则 null
    BigDecimal flashPrice,   // 生效闪价；否则 null（salePrice 同值）
    OffsetDateTime flashStartAt, OffsetDateTime flashEndAt,
    Integer flashRemaining   // totalQuota−soldCount；无总量 null
) {}
```

`BookingServiceFacts`（38 号下单内核消费）增补价格权威字段：

```java
public record BookingServiceFacts(
    // …既有字段不变…
    BigDecimal price,        // = 生效价（闪价生效时即闪价）
    BigDecimal listPrice,    // 原价；闪价时非空
    String priceSource,      // LIST/FLASH；null 视同 LIST
    String flashPriceId,     // 闪价记录；LIST 时 null
    BigDecimal flashDiscount // 原价−生效价；LIST 时 0
) {}
```

新增内部预占接口（order 在下单事务内调用；仅预占，消费走 `OrderPaidEvent.v1`，释放走 SERVICE durable task `FLASH_PRICE_RELEASE_EXPIRED`）：

```java
public interface ServiceFlashPriceReservationApi {
    ReservationResult reserve(ReserveCommand command);
    // ReserveCommand(CommandContext context, String flashPriceId, String orderId,
    //                String userId, OffsetDateTime expireAt)
    // ReservationResult(String flashPriceId, BigDecimal price, BigDecimal listPrice,
    //                   BigDecimal flashDiscount, String status)
}
```

订单快照内部 DTO/读取增加 `originalPrice/flashDiscount/priceSource/flashPriceId`（契约 77 §6.5）；`priceSource=LIST` 时闪价字段为零值/null，既有消费方无需变更。

### 5.2 ServiceCommandApi（CCR-W2-API-001 服务写入方 v0.2，2026-09-22 已批）

```java
public interface ServiceCommandApi {
    ServiceItemResult createDraft(CreateServiceItemCommand command);      // merchant.service.create
    ServiceItemResult update(UpdateServiceItemCommand command);           // merchant.service.update
    ServiceItemResult submitForReview(SubmitServiceItemCommand command);  // merchant.service.submit
    ServiceItemResult takeOffline(TakeServiceOfflineCommand command);     // merchant.service.offline
    ServiceItemResult decideReview(DecideServiceReviewCommand command);   // admin.service.review.decide
    ServiceItemResult forceOffline(ForceOfflineServiceCommand command);   // admin.service.forceOffline
}
```

状态机：`DRAFT/REJECTED/OFFLINE --submit--> REVIEWING --APPROVE--> ACTIVE / --REJECT(opinion 10-500 必填)--> REJECTED`；`ACTIVE --商家 offline / 运营 force-offline(reason 10-500)--> OFFLINE`；编辑仅限 DRAFT/REJECTED/OFFLINE。商家任何动作不产生 ACTIVE（上架仅运营审核通过产生）；OFFLINE/REJECTED 重新上架一律过审（防绕审改价）。

- 幂等：六命令按 23 号 §3～§7 绑定 `command_idempotency`（14号表），命令名 + operatorType + operatorId + 目标 scope + requestId 入 request_key；同 requestId 异参 → IDEMPOTENCY_KEY_CONFLICT。
- 门禁：商家命令经已批所有者准入事实（27 号 §5 admission 族）——无归属 404（防枚举）、事实不可读 503、DENIED/LIMITED（未批/未签/OFFLINE/FROZEN）→ 409 `SERVICE_STATE_NOT_ALLOWED`。运营决定/强制下架携带 AdminAuthorization（sessionId+sessionGeneration），在事务内做数据库权威复核。
- 提交审核前置校验（运营端 §5.2 第二步）：serviceName 2-50、ENABLED 类目、fulfillmentType、price>0 两位小数、durationMinutes 1..10080、applicablePetTypes ⊆{DOG,CAT,EXOTIC} 或=[ALL]、coverAssetId 必填且属提交主账号（READY、image/jpeg|png、≤10MiB、purpose=SERVICE_COVER）。
- 乐观锁：update/submit/offline/decide/force-offline 带 expectedVersion（service_item.version），失配 409 COMMON_CONFLICT。
- 审核事件：APPROVE/REJECT 决定在同一事务写 `ServiceReviewedEvent.v1` 到 Outbox（Event08 增补）；幂等重放不产生第二条事件；强制下架不发事件（是否通知列剩余问题）。
- 错误码：12 号 §12 新增 `SERVICE_STATE_NOT_ALLOWED`(409)、`SERVICE_REVIEW_REASON_REQUIRED`(400)。

命令形状（ServiceWriteTypes）：Create/Update 带 ServiceItemFields（草稿宽松可空）；Submit/TakeOffline 为 (serviceId, expectedVersion, context)；Decide 为 (serviceId, expectedVersion, decisionType APPROVE|REJECT, opinion?, authorization, context)；ForceOffline 为 (serviceId, expectedVersion, reason, authorization, context)。回执 `ServiceItemResult(serviceId, merchantId, storeId, status, version, decisionId?, actionId?)`。

### 5.3 ServiceReviewQueryApi / ServiceManagementQueryApi（同批已批）

```java
public interface ServiceReviewQueryApi {
    ServiceReviewPage listForReview(ServiceReviewListQuery query);   // 运营审核列表（status/categoryId/merchantId 筛选、SLA 剩余分钟、重提次数）
    ServiceReviewDetail getForReview(ServiceReviewDetailQuery query); // 详情 + 历史驳回记录
}
public interface ServiceManagementQueryApi {
    ServiceManagementPage listManaged(ServiceManagementListQuery query); // 商家工作台本店全状态分页（latestRejection）
    ServiceManagementItem getManaged(ServiceManagementDetailQuery query);
    ServiceCategoryPage listEnabledCategories(ServiceCategoryQuery query); // 平台字典只读（M-002 表单事实源）
}
```

语义：运营读经真实 admin 会话 + `service.review.read` 动作码（V1 单运营，无资源范围过滤）；工作台读经所有者准入门禁（404 防枚举/503 失败关闭）。两者均为全状态投影，不改变 C 端可见性。

---

## 6. pet-schedule-api

### 6.1 ScheduleQueryApi

```java
public interface ScheduleQueryApi {

    AvailabilityResult queryAvailability(AvailabilityQuery query);

    ReservationDTO getReservation(ReservationQuery query);
}
```

交付状态（CCR-W2-API-001 排期域，2026-09-23 批准）：`queryAvailability` 已随 SCH-001 交付（`AvailabilityQuery` 形状与窗口列表 DTO 见 §6.1.1）；`getReservation` 与 §6.2 命令族随 SCH-003 交付，此前不实现、不声明。

### 6.1.1 AvailabilityQuery 与窗口列表（SCH-001，2026-09-23 已批）

```java
public record AvailabilityQuery(
    String serviceId, String storeId,
    java.time.LocalDate startDate, java.time.LocalDate endDate,
    QueryContext context) {}

/** 单窗口字段沿用 §6.3 AvailabilityResult（list 化，字段与语义不变）。 */
public record AvailabilityWindowDTO(
    String storeId, String serviceId,
    OffsetDateTime start, OffsetDateTime end,
    int configuredCapacity, int qualifiedAvailableStaffCount,
    int effectiveCapacity, int occupiedCount, int remainingCapacity,
    boolean available) {}

public record AvailabilityPageDTO(
    String storeId, String serviceId,
    java.time.LocalDate startDate, java.time.LocalDate endDate,
    java.util.List<AvailabilityWindowDTO> items) {}
```

规则（SCH-D1～D11，[决定回执](../../planning/ccr/CCR-W2-API-001/schedule-availability-decisions.md)）：

- 日期为平台业务时区（Asia/Shanghai，23 号 §2）的日历日，解释为 `[startDate 00:00, endDate+1 00:00)`；跨度 ≤31 天；`endDate>=startDate`。
- 可见性先行：经 pet-service-api `checkBookable`（四条件合取，store 不一致/不存在/不可见 → NOT_FOUND 404 `SERVICE_NOT_FOUND` 投影）；事实源故障/状态未知 → 503 `COMMON_DEPENDENCY_UNAVAILABLE`。
- **容量公式=SSOT §12.2 `min(configuredCapacity, qualifiedAvailableStaffCount)`；SCH-002已接入§4.4真实MER员工及SCH能力/排班提供器，默认关闭不变。明确空事实=0；提供器缺席、读取失败或未知状态仍503，禁止伪容量/默认可约。** SCH-001早期“真实装配恒503”的交付状态由本切片接通解除。SQL播种仅证明模块/HTTP查询，不代替真实维护人员和预约占位链。
- `occupiedCount` 读 `schedule_reservation` 权威表（TEMP_LOCKED/CONFIRMED 与窗口半开区间重叠计数）。
- 过滤与排序：仅 `status='OPEN'` 窗口（CLOSED/未知值不返回，向不可约方向关闭）；已结束（end≤now）窗口不返回；进行中窗口返回且 `available=false`；跨天窗口与查询区间部分相交时整体返回不切割；items 按 `start` 升序；空结果为正常空列表。
- 上门接送型窗口集不区分上门/送回候选（`window_kind` Schema 增补由写入方切片 SCH-004 届时裁决；120 分钟约束归 SCH-003 服务端校验）。
- 本查询为展示投影，不构成预约授权租约；SCH-001为服务资格与SCH窗口/占用两个连续快照；SCH-002按§4.4接入后，能力/排班必须加入同一个SCH快照，MER员工查询另有独立只读快照（可能逐窗口执行）。跨快照漂移由SCH-003 hold权威复核兜底。

### 6.2 ScheduleCommandApi

```java
public interface ScheduleCommandApi {

    ReservationHoldResult hold(ReservationHoldCommand command);

    ReservationConfirmResult confirm(ReservationConfirmCommand command);

    ReservationReleaseResult release(ReservationReleaseCommand command);

    RescheduleResult swap(RescheduleCommand command);

    StaffAssignmentResult assignStaff(AssignStaffCommand command);
}
```

关键 Command：

```java
public record ReservationHoldCommand(
    CommandContext context,
    String userId,
    String merchantId,
    String storeId,
    String serviceId,
    OffsetDateTime appointmentStart,
    OffsetDateTime appointmentEnd,
    OffsetDateTime pickupStart,
    OffsetDateTime returnStart
) {}
```

规则：

- 时间精确到分钟。
- 不引入固定 60 分钟 slot contract。
- `PICKUP_DELIVERY` 时必须满足 `returnStart >= pickupStart + 120min`。
- 容量校验：`min(merchantConfiguredCapacity, qualifiedAvailableStaffCount)`。
- `hold` 成功后返回 reservationId + holdExpireAt。
- `swap` 必须保证新预约成功后才释放原预约；失败保留原预约。
- 退款申请、退款待确认、退款单创建、退款处理中均不释放预约。
- 仅 `RefundSucceededEvent` 后由 schedule 模块执行最终释放。

### 6.3 AvailabilityResult

```java
public record AvailabilityResult(
    String storeId,
    String serviceId,
    OffsetDateTime start,
    OffsetDateTime end,
    int configuredCapacity,
    int qualifiedAvailableStaffCount,
    int effectiveCapacity,
    int occupiedCount,
    int remainingCapacity,
    boolean available
) {}
```

（SCH-001 按 §6.1.1 以 `AvailabilityWindowDTO` 逐窗口 list 化落地，单窗口字段与语义与本 record 一致。）

---

## 7. pet-order-api

order API 拆为 Query / Command / OperationGuard 三类。

### 7.1 OrderQueryApi

> **实现状态（2026-10-07，C-004 读取切片）**：已实现 `getOrder`（§7.4 `OrderSnapshotDTO`，
> 防枚举 404）并新增登记 `listMyOrders(MyOrderListQuery) -> PageResult<OrderSnapshotDTO>`
> （本人订单分页，固定排序 created_at DESC, id DESC；`displayStatus` 过滤与技术基线 §5
> 的 ORDER 域统一计算同源）。实现为 pet-order-api `OrderQueryApi` + pet-order-biz
> `OrderQueryApiImpl`（只读 MyBatis 查询，主体固定为 QueryContext 会话用户），
> 服务 HTTP Contract 10 §3.7。下方 `checkRefundEligibility`/`checkVerificationEligibility`/
> `checkReviewEligibility` 仍为文档形态，待各自切片实现。
>
> **增补（2026-10-13，58 号积分任务切片）**：新增登记
> `firstPaidAt(UserOrderFactQuery) -> OffsetDateTime`——指定用户全部自有订单中最早的成功
> 支付时刻（`MIN(paid_at)`，payment_status='PAID'），无则 null。纯跨域事实读：供 points 域
> 拉新保守口径使用（被邀请人"注册并下单"= 首付事实，绑定后首付才算拉新成立，CCR
> POINTS-TASK-001 P3/R3）；无会话主体冒充，仅暴露时刻不暴露任何订单字段，无枚举面。
> biz→api 只读模式与 `checkReviewEligibility` 同一先例（ARCH-002：事件路径读订单持久层
> 被禁，PaymentSucceeded/OrderPaid 载荷无 userId）。

```java
public interface OrderQueryApi {

    // 已实现（C-004 读取切片，2026-10-07）
    OrderSnapshotDTO getOrder(OrderIdQuery query);

    PageResult<OrderSnapshotDTO> listMyOrders(MyOrderListQuery query);

    // 已实现（58 号积分任务切片增补，2026-10-13；纯跨域事实读）
    OffsetDateTime firstPaidAt(UserOrderFactQuery query);

    // 待实现
    RefundEligibilityDTO checkRefundEligibility(
        RefundEligibilityQuery query
    );

    VerificationEligibilityDTO checkVerificationEligibility(
        VerificationEligibilityQuery query
    );

    ReviewEligibilityDTO checkReviewEligibility(
        ReviewEligibilityQuery query
    );

    DisplayOrderStatusDTO getDisplayStatus(
        DisplayOrderStatusQuery query
    );
}
```

#### 7.1.1 OrderFirstPaidFactsApi（2026-10-16 增补，积分首付事实 O(1) 收口，CCR POINTS-ORDER-001）

> **已实现**：独立只读事实端口 `OrderFirstPaidFactsApi`（`com.petplatform.order.api.query`）
> ——`firstPaidOrder(UserOrderFactQuery) -> OrderFirstPaidFact`（`orderId` 为 pet_order id
> 的规范十进制字符串 + `paidAt`）。指定用户全部自有订单中最早的成功支付订单：与
> `firstPaidAt` 同一付费集（payment_status='PAID' 且 paid_at 非空，含迟到支付保持关闭但
> 标记 PAID 的订单），最早 paid_at 取胜，同一时刻以最小规范 orderId 稳定决胜；无付费则
> null，非法 userId 与"无订单"同样读 null（不报错、不区分）。单条索引行读（O(1)），替代
> PR#170 boot 侧 `listMyOrders` 全量分页解析及其 5000 单防御上限——该上限属分页实现而非
> 事实本身，新端口无无界扫描，上限随实现一并移除（60 号 §7 同步收口披露）。纯跨域事实读：
> order 拥有事实与读侧投影（ARCH-005），boot 只搬运；仅暴露订单标识与时刻，不暴露其余
> 订单字段，无会话主体、无枚举面、零新 HTTP 路由（11 号 operations 计数不变）。实现为
> pet-order-biz `OrderFirstPaidFactsApiImpl` + 本模块 `OrderQueryMapper.xml`（生产 SQL
> 纪律）。

```java
public interface OrderFirstPaidFactsApi {

    // 已实现（2026-10-16，CCR POINTS-ORDER-001；纯跨域事实读，O(1)）
    OrderFirstPaidFact firstPaidOrder(UserOrderFactQuery query);

    // userId 为 pet_order.user_id 的规范十进制字符串形态
    record UserOrderFactQuery(String userId) {}
}

// orderId：pet_order id 规范十进制字符串；paidAt：该笔成功支付时刻
public record OrderFirstPaidFact(String orderId, OffsetDateTime paidAt) {}
```

### 7.2 OrderCommandApi

2026-09-29：正常付款原子任务和SYSTEM只读排查见[43号契约](43-Auto-Confirm-Task-Preparation-Contract-v0.1.md)。已批准 A 与 B 剩余内部执行见[44号契约](44-Auto-Confirm-Execution-Recovery-Contract-v0.1.md)：实际 Java 入口为独立 `OrderAutoConfirmApi.autoConfirm`、`OrderAutoConfirmRepairApi.repairMissingTask` 和 `RefundOrderFactsApi.findByOrder`。下方原聚合接口中的 `autoConfirmOrder` 是概念索引，不是额外实现入口；首轮0、默认关闭、不含商家确认/拒单和改期1。

```java
public interface OrderCommandApi {

    OrderCreateResult create(OrderCreateCommand command);

    void markPaid(MarkOrderPaidCommand command);

    void confirmOrder(ConfirmOrderCommand command);

    void autoConfirmOrder(AutoConfirmOrderCommand command);

    void rejectOrder(RejectOrderCommand command);

    void markRefundApplicationPending(
        MarkRefundApplicationPendingCommand command
    );

    void restoreAfterRefundRejected(
        RestoreAfterRefundRejectedCommand command
    );

    void markRefundOrderCreated(
        MarkRefundOrderCreatedCommand command
    );

    void markVerified(MarkOrderVerifiedCommand command);

    void markRefundSucceeded(MarkRefundSucceededCommand command);

    void markPartialRefundSucceeded(
        MarkPartialRefundSucceededCommand command
    );

    void markAfterSaleActive(MarkAfterSaleActiveCommand command);

    void markAfterSaleInvalidated(
        MarkAfterSaleInvalidatedCommand command
    );
}
```

### 7.3 OrderOperationGuardApi

```java
public interface OrderOperationGuardApi {

    OperationGuardToken acquire(
        OrderOperationGuardCommand command
    );

    void commit(OperationGuardCommitCommand command);

    void release(OperationGuardReleaseCommand command);
}
```

`OrderOperationType`：

```java
VERIFY,
CREATE_REFUND
```

### 7.4 OrderSnapshotDTO

> **增补（2026-10-07，C-004 读取切片返工）**：`OrderSnapshotDTO` 追加尾字段
> `Actions actions`（嵌套 record：`canPay/canReschedule/canApplyRefund/canShowVerificationCode/canReview/canApplyAfterSale` 六布尔，
> 对应 OpenAPI11 `OrderActions`）。actions 与 displayStatus 同由 ORDER 域单点计算（依据逐条见
> HTTP Contract 10 §3.7 实现注记：40/46/47/48/49/50号与本号 §7.7），为读侧 UI 入口投影，
> 写命令仍在各自内核守卫内复验。追加为尾部字段，既有调用方按位兼容。

> **增补（2026-12-01，[CCR-C-ORDER-LIST-CARD-001](../../planning/ccr/CCR-C-ORDER-LIST-CARD-001.md)）**：
> `OrderSnapshotDTO` 再追加尾字段 `String serviceName / String categoryName / String storeName`
> ——下单时写入 `order_service_snapshot` 的展示标签，由 ORDER 域的 C 端两条读取
> （`getOrder`/`listMyOrders`）随同一投影读出；订单没有快照行时为 `null`，商家/运营读取保持 `null`。
> 不回读目录（服务事后改名不影响历史订单）。服务封面不在订单域内：由 HTTP 适配层经
> `ServiceQueryApi.getVisibleService` 增补到 §3.7 线上（HTTP Contract 10 §3.7），不进入本 DTO。

```java
public record OrderSnapshotDTO(
    String orderId,
    String orderNo,
    String userId,
    String merchantId,
    String storeId,
    String serviceId,
    String reservationId,

    OrderStage orderStage,
    PaymentStatus paymentStatus,
    RefundApplicationStatus refundApplicationStatus,
    RefundStatus refundStatus,
    AfterSaleStatus afterSaleStatus,
    VerificationStatus verificationStatus,
    DisplayOrderStatus displayStatus,

    BigDecimal originalAmount,
    BigDecimal discountAmount,
    BigDecimal payAmount,
    BigDecimal refundedAmount,

    OffsetDateTime appointmentStart,
    OffsetDateTime appointmentEnd,
    OffsetDateTime paidAt,
    OffsetDateTime confirmedAt,
    OffsetDateTime verifiedAt,

    int rescheduleCount,
    long version
) {}
```

### 7.5 RefundEligibilityDTO

```java
public record RefundEligibilityDTO(
    boolean eligible,
    RefundRoute route,
    BigDecimal maxRefundAmount,
    String rejectCode,
    OffsetDateTime merchantDeadline
) {}
```

`RefundRoute`：

```java
AUTO_FULL_BEFORE_SERVICE,
MERCHANT_CONFIRM_AFTER_SERVICE,
AFTERSALE_DECISION
```

补充强制语义：

```text
verificationStatus=VERIFIED 不是一个通用“禁止退款”条件。

refund_order 已创建
→ 永久禁止后续核销。

核销已成功
→ 当前未履约型售后必须失效；
→ 但不阻止核销后的合法全额退款或新的核销后售后裁决退款。
```

因此所有 `RefundEligibility` / `RefundCreate` 实现都必须结合 `RefundRoute + sourceBizId + aftersale 状态` 判断，不得只按 `verificationStatus` 单字段拒绝。

### 7.6 VerificationEligibilityDTO

```java
public record VerificationEligibilityDTO(
    boolean eligible,
    String rejectCode,
    String guardRequiredOperation
) {}
```

核销必须拒绝以下事实：

```text
refund_order 已创建
refund_status = CREATED / PROCESSING / SUCCESS
verification_status = VERIFIED
订单不是可履约阶段
```

售后处理中本身不是核销拒绝条件。

### 7.7 ReviewEligibilityDTO

```java
public record ReviewEligibilityDTO(
    boolean eligible,
    boolean scoreIncluded,
    OffsetDateTime reviewDeadline,
    String rejectCode
) {}
```

规则：

```text
必须已核销
reviewDeadline = verifiedAt + 30 days

已核销 + 后续部分退款
→ eligible=true（若仍在30天内）
→ scoreIncluded=false

未核销 + 部分退款
→ eligible=false
```

---

## 8. pet-payment-api

支付渠道由 payment 模块统一隔离，业务模块不能直接调用拉卡拉 SDK/HTTP。

### 8.1 PaymentApi

```java
public interface PaymentApi {

    PaymentCreateResult createPayment(PaymentCreateCommand command);

    PaymentDTO queryPayment(PaymentQuery query);

    PaymentCloseResult closePayment(PaymentCloseCommand command);
}
```

### 8.2 PaymentRefundApi

```java
public interface PaymentRefundApi {

    ChannelRefundSubmitResult submitRefund(
        ChannelRefundSubmitCommand command
    );

    ChannelRefundQueryResult queryRefund(
        ChannelRefundQuery query
    );
}
```

说明：

- `refund-biz` 可以依赖 `payment-api`，但不能依赖 `payment-biz`。
- `PaymentRefundApi` 是“支付渠道退款能力”，不等于业务 `RefundApi`。
- 拉卡拉退款成功后先由 refund 模块确认本地退款事实，再发布 `RefundSucceededEvent`。
- 渠道回调必须以渠道交易号 + 业务退款单号做幂等。

---

## 9. pet-refund-api

退款分为“退款申请”与“业务退款单”。

### 9.1 RefundQueryApi

```java
public interface RefundQueryApi {

    RefundApplicationDTO getApplication(
        RefundApplicationQuery query
    );

    RefundOrderDTO getRefund(RefundQuery query);

    boolean hasBusinessRefund(OrderRefundExistQuery query);
}
```

### 9.2 RefundCommandApi

```java
public interface RefundCommandApi {

    RefundApplicationResult apply(RefundApplyCommand command);

    RefundApplicationResult approveByMerchant(
        MerchantApproveRefundCommand command
    );

    RefundApplicationResult rejectByMerchant(
        MerchantRejectRefundCommand command
    );

    RefundOrderDTO createRefund(
        RefundCreateCommand command
    );

    RefundOrderDTO retryChannelRefund(
        RefundRetryCommand command
    );
}
```

### 9.3 RefundApplyCommand

```java
public record RefundApplyCommand(
    CommandContext context,
    String orderId,
    String userId,
    String reasonCode,
    String reasonText
) {}
```

说明：

- `reasonCode` 使用可配置字典，当前 Contract 不定义具体产品分类值。
- 服务开始前：自动审批，进入创建全额退款单流程。
- 服务开始后：创建 `PENDING_MERCHANT` 退款申请。
- 商家拒绝必须有 `reasonText`。
- 商家 24 小时未处理，由系统 Job 使用确定性 requestId 自动审批。
- 普通退款商家只能全额同意或拒绝。

### 9.4 RefundCreateCommand

```java
public record RefundCreateCommand(
    CommandContext context,
    String orderId,
    RefundType refundType,
    BigDecimal refundAmount,
    RefundSource source,
    String sourceBizId
) {}
```

`RefundType`：

```java
FULL,
PARTIAL
```

`RefundSource` 至少包含：

```java
USER_BEFORE_SERVICE,
MERCHANT_APPROVED,
MERCHANT_TIMEOUT_AUTO,
MERCHANT_REJECT_ORDER,
AFTERSALE_DECISION,
ADMIN_ABNORMAL_CLOSE,
LATE_PAYMENT_TIMEOUT
```

`LATE_PAYMENT_TIMEOUT`：

```text
订单已因 PAYMENT_TIMEOUT 关闭
后续才确认渠道真实支付成功
只允许 FULL
refundAmount = 渠道实际支付金额
原订单保持关闭
```

`PARTIAL` 只允许合法的运营售后裁决来源。

### 9.5 一单一次业务退款

`refund_order.order_id` 建唯一约束。

渠道重试不新建业务退款单，只追加 `refund_transaction`。

---

## 10. pet-verification-api

```java
public interface VerificationApi {

    VerificationEligibilityDTO check(
        VerificationCheckQuery query
    );

    VerificationResult verify(
        VerifyOrderCommand command
    );
}
```

### 10.1 VerifyOrderCommand

```java
public record VerifyOrderCommand(
    CommandContext context,
    String orderId,
    String storeId,
    String staffId,
    String verificationCode
) {}
```

强制流程：

```text
1. acquire order guard: VERIFY
2. 重新读取订单事实
3. 校验 refund_order 未创建
4. 校验当前可履约
5. 写 verification_record
6. order.markVerified
7. commit guard
8. 发布 OrderVerifiedEvent
```

如果存在“未履约类售后处理中”：

```text
OrderVerifiedEvent
→ aftersale 模块将当前未履约售后置 INVALIDATED
→ 不允许再基于该旧售后执行退款
→ 核销后重新开启 7 天正常售后窗口
```

---

## 11. pet-aftersale-api

### 11.1 AfterSaleQueryApi

```java
public interface AfterSaleQueryApi {

    AfterSaleDTO getCase(AfterSaleQuery query);

    AfterSaleEligibilityDTO checkEligibility(
        AfterSaleEligibilityQuery query
    );
}
```

### 11.2 AfterSaleCommandApi

```java
public interface AfterSaleCommandApi {

    AfterSaleDTO create(AfterSaleCreateCommand command);

    AfterSaleDTO requestSupplement(
        AfterSaleSupplementRequestCommand command
    );

    AfterSaleDTO submitEvidence(
        AfterSaleEvidenceCommand command
    );

    AfterSaleDecisionResult decide(
        AfterSaleDecisionCommand command
    );

    AfterSaleDTO invalidate(
        AfterSaleInvalidateCommand command
    );

    AfterSaleDTO withdraw(
        AfterSaleWithdrawCommand command
    );
}
```

`AfterSaleDecisionType`：

```java
FULL_REFUND,
PARTIAL_REFUND,
REJECT,
RESERVICE,
OTHER
```

没有售后复审 API。

### 11.3 决策退款

```text
运营 decide(FULL_REFUND / PARTIAL_REFUND)
→ aftersale-biz 调用 refund-api
→ refund-api 获取 CREATE_REFUND guard
→ refund_order 创建成功
→ 售后记录保存对应 refundOrderId
```

如果此时核销已经先成功，并使当前“未履约售后”失效，则必须拒绝基于旧售后创建退款。

---

## 12. pet-coupon-api

### 12.1 CouponQueryApi

> **实现状态（2026-10-06，CCR-C006 P1 批准切片）**：C 端只读查询面已实现
> （pet-coupon-api `CouponQueryApi` + pet-coupon-biz `CouponQueryApiImpl`，只读 MyBatis 查询，
> 主体固定为 QueryContext 会话用户）。形状按 CCR-C006 P1 落地为 `listMyCoupons`（三态分桶分页，
> 仅 AVAILABLE/USED/EXPIRED，D2 冻结态永不返回）与 `getMyCoupon`（防枚举 404），
> `CouponInstanceDTO` 为 D1 展示投影（amountOff/thresholdAmount/scopeSummary/typeLabel 为
> rule_json 服务端投影，结构待 CPN-001 冻结，缺失返回 null）。下方预订侧
> `listAvailable`（仅 AVAILABLE 视图，服务 CPN-002 下单选券）维持文档形态待实现。

```java
public interface CouponQueryApi {

    // 已实现（CCR-C006 P1，C 端"我的优惠券"）
    PageResult<CouponInstanceDTO> listMyCoupons(MyCouponListQuery query);

    CouponInstanceDTO getMyCoupon(MyCouponQuery query);

    // 以下为预订侧文档形态（CPN-002 解阻塞后落地）
    List<CouponAvailableDTO> listAvailable(
        CouponAvailableQuery query
    );

    CouponInstanceDTO getCoupon(CouponQuery query);
}
```

### 12.2 CouponCommandApi

> **实现状态（2026-10-14，61 号券生命周期切片）**：已实现（pet-coupon-api `CouponCommandApi` +
> pet-coupon-biz `CouponCommandApiImpl`，冻结/消费/释放内联于 ORDER 既有 guard 事务，幂等台账
> `CPN:FREEZE|CONSUME|RELEASE:{orderId}`；命令/结果 record 形状以 61 号 §3-§5 为准）。装配开关
> `pet.coupon.lifecycle.enabled` 默认 false，未装配时 38 号内核维持"券冻结提供器未实现"503 失败关闭。

```java
public interface CouponCommandApi {

    CouponFreezeResult freeze(CouponFreezeCommand command);

    CouponConsumeResult consume(CouponConsumeCommand command);

    CouponReleaseResult release(CouponReleaseCommand command);
}
```

退款成功返券通过 `RefundSucceededEvent` 消费：

```text
FULL REFUND
→ 原券仍在有效规则范围：恢复
→ 剩余有效期 < 24h：延至 refundSucceededAt + 24h

PARTIAL REFUND
→ 不返券
```

V1.0 不存在积分抵扣，因此 coupon contract 不与 points 抵扣混合。

---

## 13. pet-points-api

V1.0 积分仅“赚取 + 余额 + 流水”，无订单抵扣。

### 13.1 PointsQueryApi

> **实现状态（2026-10-06，CCR-C006 P1 批准切片）**：已实现（pet-points-api `PointsQueryApi` +
> pet-points-biz `PointsQueryApiImpl`，只读 MyBatis 查询，主体固定为 QueryContext 会话用户）。
> `getBalance` 返回非负整数 String（无账户行读作 "0"）；`queryLedger` 固定 `created_at DESC`
> 排序，`delta` 带符号非零（REFUND_CLAWBACK 为负）。13.2 奖励/扣回命令维持文档形态（PTS-001/PTS-002）。

```java
public interface PointsQueryApi {

    PointsBalanceDTO getBalance(PointsBalanceQuery query);

    PageResult<PointsLedgerDTO> queryLedger(
        PointsLedgerQuery query
    );
}
```

### 13.2 PointsRewardApi

```java
public interface PointsRewardApi {

    PointsChangeResult reward(PointsRewardCommand command);

    PointsChangeResult clawback(PointsClawbackCommand command);
}
```

订单奖励优先通过事件触发。

退款成功：

```text
FULL
→ 扣回本订单全部奖励积分

PARTIAL
→ rewardPoints × refundRatio
→ 四舍五入
→ 扣回
```

必须基于“本订单奖励流水”扣回，不允许直接按账户余额猜算。

---

## 14. pet-review-api

### 14.1 ReviewQueryApi

```java
public interface ReviewQueryApi {

    ReviewEligibilityDTO checkEligibility(
        ReviewEligibilityQuery query
    );

    ReviewDTO getByOrder(ReviewByOrderQuery query);
}
```

> **实现状态（2026-10-10，CCR-REVIEW-APPEAL-001 / REV-002 切片）**：`checkEligibility` 已实现；
> 本切片另落地商家/运营申诉读面（listStoreReviews / getStoreReview / listAppeals / getAppeal，
> 挂 pet-review.enabled 之上的 pet.review.appeal.enabled）。`getByOrder` 仍未实现（无调用方）。
> 读面字段以 [56号](56-Review-Appeal-Contract-v0.1.md) 为准。

### 14.2 ReviewCommandApi

```java
public interface ReviewCommandApi {

    ReviewCreateResult create(ReviewCreateCommand command);

    ReviewAppealResult appeal(ReviewAppealCommand command);
}
```

> **实现状态（2026-10-10，CCR-REVIEW-APPEAL-001 / REV-002 切片）**：`create` 已实现（pet-review-api
> `ReviewCommandApi` + pet-review-biz `ReviewApiImpl`）。`appeal` 本切片实现为
> `appealWithOutcome(ReviewAppealCommand)`（HTTP 201/200 边界沿 createWithOutcome 先例），
> `ReviewAppealCommand(context, reviewId, reason)`；另增同批裁决命令
> `decide(ReviewAppealDecisionCommand)`（context, appealId, decisionType APPROVED/REJECTED, reason）
> 与 §14.1 商家/运营读面（listStoreReviews/getStoreReview/listAppeals/getAppeal）。字段与
> HTTP 口径以 [56号 评价申诉契约](56-Review-Appeal-Contract-v0.1.md) 为准；SSOT §11.3
> 一次性申诉与「非售后复审」边界不变。

评价创建前必须调用 `OrderQueryApi.checkReviewEligibility()`。

评价记录保留：

```java
boolean scoreIncluded;
```

`RefundSucceededEvent(PARTIAL)` 消费逻辑：

```text
若订单已核销：
  已存在评价 → scoreIncluded=false
  尚未评价 → 后续创建时 scoreIncluded=false
```

评价申诉每条最多一次；该机制与售后复审无关。

---

## 15. pet-notification-api

通知模块以事件消费为主，交易模块不应同步拼装站内消息正文。

### 15.1 NotificationApi

```java
public interface NotificationApi {

    NotificationCreateResult createStationNotification(
        StationNotificationCommand command
    );

    NotificationPreferenceDTO getPreference(
        NotificationPreferenceQuery query
    );
}
```

强制站内通知类别：

```text
ORDER
REFUND
VERIFICATION
AFTERSALE
AUDIT
```

这些类别不得因用户关闭外部推送而停止生成站内消息。

外部微信通知通过 Provider Adapter：

```java
public interface ExternalNotificationProvider {
    DeliveryResult send(ExternalNotificationMessage message);
}
```

具体使用公众号、订阅消息或其他微信能力不进入本 Contract，等待账号能力确认。

---

## 16. pet-thirdparty-api

第三方团购与平台订单完全隔离。

```java
public interface ThirdPartyGroupBuyVerificationApi {

    ThirdPartyCouponQueryResult queryCoupon(
        ThirdPartyCouponQuery query
    );

    ThirdPartyVerificationResult verify(
        ThirdPartyVerifyCommand command
    );
}
```

技术边界：

- 不创建 `pet_order`。
- 不创建平台 `payment_order`。
- 不创建平台 `refund_order`。
- 不计入平台 GMV / 平台收入。
- 上游结果为事实来源。
- 需要独立幂等 requestId、渠道流水、查询补偿机制。

---

## 17. Customer Service 边界

V1.0 产品确定“人工客服要做”，但具体承载方式仍未确定。

因此当前只冻结模块边界：

```text
pet-customer-service-api
pet-customer-service-biz
```

暂不冻结供应商/会话协议/API 方法，避免技术文档替产品决定“自建聊天、第三方客服、企微或其他承载方式”。

确定承载方式后再补充该模块 Contract。

---

## 18. 核心事件契约

事件统一采用 Envelope：

```java
public record IntegrationEvent<T>(
    String eventId,
    String eventType,
    int eventVersion,
    OffsetDateTime occurredAt,
    String aggregateType,
    String aggregateId,
    String traceId,
    T payload
) {}
```

首批事件：

```text
PaymentSucceededEvent.v1
PaymentFailedEvent.v1
OrderPaidEvent.v1
OrderConfirmedEvent.v1
OrderRejectedEvent.v1
OrderVerifiedEvent.v1
RefundOrderCreatedEvent.v1
RefundSucceededEvent.v1
RefundFailedEvent.v1
AfterSaleCreatedEvent.v1
AfterSaleResolvedEvent.v1
AfterSaleInvalidatedEvent.v1
MerchantDisabledEvent.v1
ReviewCreatedEvent.v1
```

事件消费者必须以：

```text
(event_id, consumer_name)
```

做唯一幂等。

---

## 19. 核心流程调用图

### 19.1 创建订单

```text
C端
↓
order-biz
├─ user-api.getPetSnapshot
├─ merchant-api.checkOrderEligibility
├─ service-api.getServiceSnapshot
├─ schedule-api.hold
├─ coupon-api.freeze（有券时）
├─ 写 pet_order + snapshots
└─ payment-api.createPayment
```

失败补偿：

```text
订单创建失败
→ release schedule hold
→ release coupon freeze
```

不允许依赖跨模块全局事务。

### 19.2 支付成功

```text
拉卡拉回调
↓
payment-biz 本地事务
├─ 更新 payment
└─ outbox: PaymentSucceededEvent
     ↓
order consumer
├─ markPaid
├─ 订单 → PENDING_CONFIRM
├─ confirm schedule reservation
└─ 触发/消费 coupon consume
```

商家确认截止：

```text
confirmDeadline = paidAt + 30min
```

### 19.3 服务开始前退款

```text
refund.apply
↓
order.checkRefundEligibility
↓ AUTO_FULL_BEFORE_SERVICE
refund application AUTO_APPROVED
↓
acquire CREATE_REFUND guard
↓
创建 FULL refund_order
↓
order.markRefundOrderCreated
↓
commit guard
↓
payment-refund-api.submitRefund
```

槽位此时仍不释放。

### 19.4 服务开始后退款

```text
refund.apply
↓
PENDING_MERCHANT
↓
24h
├─ merchant approve → FULL refund_order
├─ merchant reject → 恢复原订单状态
└─ timeout job → AUTO_APPROVED → FULL refund_order
```

### 19.5 售后处理中核销

```text
aftersale = PROCESSING
order = PENDING_SERVICE
refund_order = NONE

商家 verify
↓
acquire VERIFY guard
↓
核销成功
↓
OrderVerifiedEvent
↓
当前未履约型 aftersale INVALIDATED
```

### 19.6 售后退款与核销竞态

```text
线程 A：VERIFY
线程 B：CREATE_REFUND

同一 order guard
↓
只允许一个业务事实先提交成功
```

退款单创建先成功：

```text
核销拒绝
```

核销先成功：

```text
当前未履约售后失效
旧售后不得再创建退款单
```

---

## 20. 事务边界

### 20.1 允许本地强事务

同模块内部：

```text
order + order_status_log + order_operation_guard
refund_order + refund_transaction + outbox
verification_record + verification_attempt + outbox
aftersale_case + aftersale_status_log + outbox
```

### 20.2 禁止依赖跨模块数据库事务

禁止：

```java
@Transactional
orderApi.xxx();
couponApi.xxx();
pointsApi.xxx();
notificationApi.xxx();
// 假设所有远程调用都能一起 rollback
```

正确模式：

```text
本模块事实提交
+
Outbox
↓
可靠事件
↓
其他模块幂等消费
```

### 20.3 必须同步的跨模块能力

以下仍允许同步 API，因为当前操作必须马上知道成功/失败：

```text
预约 hold
退款/核销 operation guard
支付下单
必要资格校验
退款渠道提交
```

---

## 21. 幂等规范

本节按已接受CCR-W2-IDEMP-001同步，完整作用域/摘要/事务/保留与实现门禁见[23号补充§3～9](23-公共接口与幂等契约补充-v0.1.md)。规范生效不代表旧Schema已兼容或服务已实现。

所有写接口必须有 `requestId`。

建议来源：

```text
用户点击提交：客户端生成 UUID
支付回调：channel + channelTradeNo + eventType
退款回调：refundNo + channelRefundNo + eventType
定时任务：jobName + businessId + deadlineVersion
事件消费：eventId + consumerName
```

数据库必须有对应唯一键或幂等表，不仅依赖 Redis。

重复请求处理原则：

```text
相同 requestId + 相同业务参数
→ 返回第一次成功结果

相同 requestId + 不同业务参数
→ IDEMPOTENCY_KEY_CONFLICT
```

上面requestId须在`(commandNamespace, actorType, actorId, authorityScope)`中比较，主体来自可信身份。内部确定性串不强制终端UUID；requestId最多512 UTF-8字节、禁止控制字符、不trim/改大小写。规范参数含写入相关路径/查询/body、用途与敏感业务码，排除追踪/身份传输凭证；旧绑定按旧schema/canonical版本解释，不覆盖摘要。

先无业务副作用的Admission短独立事务绑定RESERVED与参数，再由Execution持记录锁，把本模块业务/首次成功回执/必要后置意图同顶层本地commit；失败整笔回滚业务但保留绑定，同参可重新检查重试、异参仍冲突。RESERVED不是租约，不按TTL删除；成功最终commit后才返回。并发忙有界等待（默认建议2秒）后COMMON_CONFLICT；commit未知查主库原key，不盲重做。

成功重放每次仍检查当前权限、结果资源范围与脱敏，不重跑已消耗的一次性业务执行资格；V1不自动删除去重事实。不同requestId仍受业务unique/CAS/guard约束。五处旧全局request_id及事务表64字符映射未迁移前不宣称可直接接入。Provider同步成功（如createPayment支付参数）不能替为受理回执；未完成23号§7分阶段映射的命令不接入公共成功重放。不扩五字段Context或跨模块大事务。

---

## 22. Feign 迁移规范

未来拆服务时禁止把核心 API Interface 直接改成：

```java
@FeignClient
public interface OrderApi { ... }
```

推荐：

```java
public interface OrderQueryApi {
    OrderSnapshotDTO getOrder(OrderIdQuery query);
}
```

调用方 Adapter：

```java
@Component
public class FeignOrderQueryApiAdapter implements OrderQueryApi {

    private final OrderFeignClient client;

    @Override
    public OrderSnapshotDTO getOrder(OrderIdQuery query) {
        return client.getOrder(query.orderId());
    }
}
```

Feign Client 属于 infrastructure/adapter：

```java
@FeignClient(name = "order-service")
interface OrderFeignClient {
    @GetMapping("/internal/v1/orders/{orderId}")
    ApiResponse<OrderSnapshotDTO> getOrder(
        @PathVariable String orderId
    );
}
```

核心 `*-api` 模块因此不依赖 Spring Cloud。

---

## 23. 编译期依赖约束

Maven 规则：

```text
*-api
→ 仅依赖 pet-common / 必要 contract 模块

*-biz
→ 可依赖自身 api + 其他模块 api

任何 *-biz
→ 禁止依赖其他 *-biz
```

建议后续使用：

```text
Maven Enforcer
+
ArchUnit
```

自动检查：

```text
Repository 不可跨模块访问
DO/Entity 不可出 biz 包
controller 不可直接调用其他模块 repository
biz 间不得直接依赖
```

---

## 24. 本版本未做产品裁决的内容

以下内容只建立技术扩展点，不在本 Contract 擅自确定产品规则：

```text
1. 商家退款拒绝“原因分类”的具体字典值
2. 微信外部通知最终使用公众号、订阅消息还是组合方式
3. 人工客服具体承载方式
4. 黑名单未来具体限制行为
5. 分钟级排期快速生成工具的具体交互
```

---

## 25. 下一步

完成本内部 API Contract 后，继续输出：

```text
1. Error Code Registry
2. Integration Event Catalog
3. HTTP/OpenAPI Controller Contract
4. 定时任务与补偿任务清单
5. 测试矩阵
6. Maven 多模块工程骨架
```
---

## 26. 迟到支付自动退款契约

该场景没有 C 端恢复订单 API，也没有预约重选 API。

前置事实：

```text
order_stage = CANCELED
cancel_reason = PAYMENT_TIMEOUT
payment 渠道确认 SUCCESS
```

order 模块处理 `PaymentSucceededEvent` 时：

```text
不执行正常支付成功履约转移
不调用 schedule.confirm
不发布正常 OrderPaidEvent
```

而是发布：

```text
LatePaymentSucceededAfterTimeoutEvent.v1
```

refund 模块消费后使用已有 `RefundCommandApi.createRefund(...)`：

```text
refundType   = FULL
refundSource = LATE_PAYMENT_TIMEOUT
refundAmount = channelPaidAmount
sourceBizId  = paymentId
```

优惠券：

```text
支付超时关闭时已释放。
迟到支付自动退款不再次恢复、不抢回。
```

预约：

```text
不恢复。
```

积分：

```text
不进入正常 OrderPaidEvent，正常情况下不奖励本单积分。
```

以下旧设计全部废弃：

```text
LatePaymentRecoveryApi
RestoreAfterLatePaymentCommand
LatePaymentReselectAppointmentCommand
late_payment_recovery 表
预约重选恢复流程
```


## 27. AUTH-001已接受语义同步候选

状态：ACCEPTED_MAPPING / SYNC_CANDIDATE_NOT_IMPLEMENTED；尚未合并或实现。来源：已接受2963e391/draft-v2与PR14合并643f05cd，SSOT§24/25及22/24号补充。D1/D2不重新审批。

### 27.1 信任与模块边界

CommandContext仍为requestId/traceId/operatorType/operatorId/source五字段，QueryContext与OperatorType不扩展；source、客户端userId/staffId/workspace/角色名均不授予权限。认证适配器用真实会话解析可信主体，API调用方不能用HTTP自报DTO冒充Principal。pet-user只拥有小程序用户、认证尝试/凭据及会话；pet-admin拥有运营账号、角色/extra授予/scope、Web账号密码凭据/会话及审计。商家成员及申请/签约资格由merchant模块API提供，不能跨Repository。

需要的内部能力仅同步已批准职责：解析当前会话身份；列本人商家/门店成员关系；检查正常/受限/拒绝准入；执行动作或读取旧成功回执时检查当前身份、动作、资源范围和用途。主账号到可执行员工身份、Principal引用、ResourceScope、versions完整结构及新方法签名尚未在原方案逐字段冻结，具体新字段仅放[planning映射附录](../../planning/ccr/AUTH-001/contract-sync-handoff.md)，本节不伪造Java接口定义。

### 27.2 当前授权与并发边界

入口初检后，23号业务Admission及Execution锁规则保持；未成功写入须在取得业务/幂等锁后、首个业务修改前检查当前权威授权。Owner在自己的短只读事务原子读取事实与单调版本；跨Owner收集后按相同顺序复核版本，变化最多重取3次/总2秒，不能稳定则503关闭，版本不能回退或ABA，不借业务RR旧快照/缓存allow降级放行。最终检查完成后发生长等待、失锁或事务重试，必须重新检查；检查到首写预算2秒。相关Owner未提供原子快照/版本能力前保持实现门禁。

撤权先于最终检查的权威观察时点提交则拒绝；检查先通过的短本地事务可以完成，不承诺撤权追溯取消所有在途commit，不跨biz持锁。审计记录实际采用的版本与检查时点。成功回执、敏感数据发送/下载另检查当前身份/动作/结果范围/用途并脱敏；无权401/403/防枚举404不带旧data，依赖失败503。重放不再次检查已消耗的一次性执行业务资格，也不把旧actions当授权。可靠已受理退款等SYSTEM任务按原业务承诺继续，不因原操作员撤权取消渠道退款。

### 27.3 准入及认证专用幂等

MerchantOrderEligibilityDTO及checkOrderEligibility仍只管新订单；OFFLINE禁止新单但保持存量履约/售后，不能把新单资格当全工作台准入。冻结明确读取/处罚申诉保持，冻结核销/退款处理/补证写动作仍待明确。Provider未知绝不当签约成功；客户端phone/userId不生成staff授权。

认证前没有USER主体，AuthAttempt为认证模块专用证明交换与幂等边界，不假冒SYSTEM或扩OperatorType，也不直接复用通用业务执行器。真实证明完成后的会话/账号事实与最小回执由所属Owner原子提交；短期秘密恢复需原attempt秘密或refresh秘密与原key且满足当前身份/期限，永不只凭requestId重放token。具体加密存储/物理Schema/迁移在planning存储提案待审，不因本节而成为已批准DDL。

V1无额外MFA，所有运营角色仅普通主认证；图形captcha/原短信主登录/手机号校验和密码重置证明、RBAC/用途/审计/同人业务确认保留。


## 28. AUTH最小Web内部字段与B1实现映射

本段基于已接受D1/D2、A/B1/C及Admin/QA团队字段复核，只定稿本Owner的Web查询边界。C/M成员、签约、跨Owner ResourceScope与通用versions新结构仍按planning具体待定，不被本节泛化。

- AdminSessionQueryApi.resolveSession(String accessToken)为本地可信适配入口，返回AdminSessionView；原始秘密不进入Context/Principal、日志或异常。返回只是当次权威解析结果，调用者不能构造一个Principal来代替检查。
- AdminSessionPrincipal：audience固定ADMIN_WEB，sessionId/operatorId为正Long十进制String，sessionGeneration为非负long；映射已有CommandContext时operatorType固定PLATFORM_OPERATOR，不增加第六字段。
- AdminDataScope：mode=ALL/CITY/MERCHANT/NONE，cityCodes/merchantIds非null防御复制、去重约束并稳定排序；ALL/NONE空集合，CITY非空≤100且无merchant，MERCHANT非空≤1000且无city；NONE仅计算响应，不授予。词法不证明资源存在。
- AdminPermissionSnapshot：operatorId、authzVersion=epoch:revision、checkedAt毫秒OffsetDateTime、roles(roleId/roleCode/displayName)、dataScope、actionCodes；全部在同一Owner短读事务取得。AdminSessionView包含principal、expiresAt和permissions；HTTP按原CurrentSession或PermissionSnapshot明确投影，不泄露token或更名dataScope。
- 第一切片只有本人主认证/会话/权限自查询，生产可执行领域动作目录为空，仍返回真实角色及范围；超管也不被赋予未实现订单/退款占位动作。

B1秘密回执：以最终成功SQL事务提交前DB时间锚点固定anchor+60秒，commit确认后按剩余TTL不可覆盖发布；缓存I/O后用新事务核当前身份/generation/证明消费/同一resultRef及截止，禁止沿用旧RR快照。缓存/密钥不可用503不重签，已过期/撤销401；窗口不改变Web30分钟idle等原会话期限。

## 商家域已批准同步（2026-09-17）

MerchantQueryApi三查询的参数/DTO、原五字段资格DTO、新成员事实API与普通主账号USER操作者映射，以[27号商家域契约](27-Merchant-Domain-Contract-v0.1.md)§4～5为准。新单资格不替代存量资格。原外部签约Provider依赖被SSOT §26电子协议裁决覆盖；冻结写动作与主账号核销staff映射仍未解除。

## 商家申请审核接口同步候选（2026-09-17）

申请查询/草稿/提交/领取/核验/决定按[30号补充](30-Merchant-Application-Contract-v0.1.md)定义，当前无业务实现。申请业务DTO只由merchant-api拥有；admin-api的最终授权查询必须采用自身通用AdminResourceScope，不依赖merchant-api类型。

AdminResourceScope字段为resourceType、resourceId、merchantId、cityCode、scopeVersion，均为String；对申请资源type固定MERCHANT_APPLICATION、merchantId为服务端reservedMerchantId，cityCode来自已提交revision。AdminActionCheckQuery的sessionId/sessionGeneration/operatorId来自真实AdminSessionPrincipal，actionCode取服务端动作，phase=EXECUTE/READ_RESULT；权限快照不是长期执行许可。每次检查当前会话、动作和scope，依赖失败关闭。此为跨模块兼容增量审阅定义，不注册新生产授权端点。


## 2026-09-21 已批准：提交版本材料引用

[CCR-A002-MATERIAL-REF-001](../../planning/ccr/CCR-A002-MATERIAL-REF-001.md)已由用户批准。运营详情新增必需的`submittedRevision.materialReferences`数组（4～10项）。元素严格包含`materialId`、`assetId`（十进制String）、`materialSha256`（登记的标准化对象摘要，小写64位十六进制）、`materialType`（STORE_PHOTO/BUSINESS_LICENSE/ID_CARD_FRONT/ID_CARD_BACK/INDUSTRY_LICENSE）、`position`（版本槽位非负整数）。按类型字典序、position、materialId数值序稳定排序；不能用资产编号或动态水印摘要替代登记材料引用。

内部`MerchantApplicationReviewDetail`新增不可变`List<MaterialReference>`。同一事务快照读取提交版本、任务及材料集合，拒绝不一致的引用，不混入之后尚未提交的补正草稿。沿用read权限、数据范围及核验命令锁内最终检查；元数据不授予原件读取权限，也不证明操作者已查看材料。

C端详情、列表、写入回执、Schema/DDL、迁移和Event均不变。运营端严格解码客户端需协调此响应字段扩展；缺引用时保持人工核验提交禁用。身份证正反面都应查看，但仅以ID_CARD_BACK引用提交一条IDENTITY_NUMBER证据。默认生产门禁不解除。


## 2026-09-24 已批准：SERVICE_COVER 内部签名

批准依据：[封面签名补充CCR](../../planning/ccr/CCR-W2-API-001/service-cover-signing-amendment.md)。
thirdparty-api 新增独立 ServiceCoverSigningApi.signServiceCover(String assetId, QueryContext context)，返回 SignedServiceCover(assetId, signedUrl, Instant expiresAt)。仅后端内部调用，不新增任意assetId签名的外部路由。

调用方服务域先核验服务四条件可见性与绑定素材，再调用。第三方模块同事务核对素材 purpose=SERVICE_COVER、READY、有效标准化图片事实及精确对象版本；不接受证照purpose，不返回独立objectKey/version字段。签名URL本身自然含访问对象所需的签名信息，不得记录其全文。

依赖/素材事实异常返回 COMMON_DEPENDENCY_UNAVAILABLE；对外服务不存在/不可见仍在签发前使用 SERVICE_NOT_FOUND。签名 GET 只针对 versionId，不为 ETag-only 对象退回签最新版本。老证照 PrivateAssetApi 接口与水印授权保持原样。
生产装配默认关闭，显式配置签名有效期；2026-09-24用户随后开启mtxoss2版本控制，新上传对象的VERSION_ID签名GET已通过真实OSS复验；旧ETag对象未迁移，完整页面/真机验收独立保留。Schema/Event及现有HTTP响应字段不变。


## 2026-09-24 员工管理内部命令补充

员工基础五操作的已批Java接口/DTO、读写准入、幂等/CAS及SQL35审计见[35号契约](35-Merchant-Staff-Management-Contract-v0.1.md)。复用MerchantStaffDTO/Query，新增management list/get与create/update/enable命令，不开放disable。当前状态ACCEPTED_CONTRACT_NOT_IMPLEMENTED；HTTP保持27/11既有字段。

## 2026-09-24 已批准：SCH-003 / ORDER 联合保护契约

[36号预约与订单人员保护契约](36-Reservation-Order-Protection-Contract-v0.1.md)经用户批准 ROC-1～6，状态 `ACCEPTED_CONTRACT_NOT_IMPLEMENTED`。跨服务完整员工可行性、接送最终同人、到店单 GENERAL 原窗、预生成 orderId 的 hold/create 同事务绑定、ORDER 按预约及员工/门店完整当前指派事实、改期保留原指派失败留旧，以 36 号为后续实现合同；本文件 §6.2 和 §19.1 的既有签名/流程尚未据此改造成可调用接口，`assignStaff` 草案不转移 ORDER 当前指派所有权。后续唯一 Writer 同步具体 Java DTO/方法、事务装配和测试前，相关写入维持已批失败关闭，不声称 SCH-003 已实现。


## 预约保护基础实施切片（2026-09-27）

已批36号的guard、SCH当前事实、MER当前员工、ORDER完整性及新候选资源证明，具体Java/SQL冻结见[37号](37-Reservation-Protection-Foundation-Contract-v0.1.md)。内部实现默认关闭；没有开放HTTP或实现hold/create/swap/停用。

## 占位与订单原子创建内部实现（2026-09-27）

[38号](38-Atomic-Booking-Create-Contract-v0.1.md)落实OrderCreationApi.create与ReservationHoldApi.hold：同guard主库RC事务写预约/claim/订单/快照/审计/首回执，并在commit前校验双向绑定。只交内部默认关闭能力，不表示本文件原OrderCommandApi其他命令或ScheduleCommandApi全部方法已实现；后续能力按39～45号独立交付。

## 商家首轮确认、拒单与成功退款释放（2026-09-29）

用户批准D1/D2/D3，[45号契约](45-Merchant-Order-Actions-Contract-v0.1.md)冻结MerchantOrderCommandApi.decide、MerchantOrderAuthorityApi.requireOwner、OrderMerchantRejectFactsApi、MerchantRejectRefundApi.create、ReservationRefundReleaseApi.release。ORDER独立幂等占号，后续同店guard及同DataSource事务原子决定/建退款/Outbox/Task/回执；不传调用方金额授权退款。PAYMENT、REFUND按sourceType/sourceEventId区分正常拒单和迟到付款，RefundExecutionFact保留旧构造器兼容。SCH只凭REFUND最终成功和原预约归属释放。新命令默认关闭；员工、round1、公开读侧及其他退款来源不因本切片实现。


## Approved reschedule extension (2026-09-29)

[Contract 46](46-Order-Reschedule-Contract-v0.1.md) defines OrderRescheduleApi, ReservationSwapApi, OrderRescheduleCommitApi, mandatory VerificationRescheduleFenceApi, TASK transactional cancellation and round-1 confirmation/refund proof. No C route is delivered.

## Verification credential V1/V2 amendment
[Contract 47](47-Verification-Credential-Contract-v0.1.md) freezes VerificationCredentialApi, ORDER credential eligibility and real transactional reschedule fences; no merchant completion or public route is delivered.
## 2026-09-30 K1/K2 内部核销接续

已批准 [48号契约](48-Verification-Completion-Contract-v0.1.md)接续旧核销接口：`VerificationCompletionApi.verify(Command)` 只提供默认关闭 OWNER/SCAN 命令；新命令含 confirmed 与 expectedCredentialVersion，独立五元组准入和不可变首回执。`OrderVerificationCommitApi` 提供同事务 acquire/requirePending/release/markVerified/requireCommitted；`AfterSaleVerificationApi` 提供 invalidateCurrent/requireCommitted；`VerificationCommitProofApi` 提供 VER 本域持久化证明。接口源码为当前冻结签名。

这些接口通过公共 API 组合，各域只访问自身 SQL。VERIFY token 绑定当前 DataSource/事务资源、订单/门店/操作人/命令/版本，不是可缓存授权。成功使用 OrderVerifiedEvent.v2，v1不变；真实STAFF成员授权、通用CREATE_REFUND、AFS创建/裁决和HTTP仍后续交付，旧接口草图不得当作当前实现。

## 2026-09-30 R1/R2 普通退款申请与来源接续

用户已批准 R1/R2，执行 [49号契约](49-Refund-Application-Contract-v0.1.md)、[SSOT §39](../00-ssot/01-SSOT-宠物平台V1.0-最终业务基线.md)及 [SQL49](../03-database/49-Refund-Application-Schema-v0.1.sql)。以下接口只属于本次普通全额退款内部切片，不将原 `RefundCommandApi.createRefund` 草图变为任意来源建单入口。

| Owner / API | 本次公开的模块间能力 |
|---|---|
| REFUND / `RefundApplicationCommandApi` | `apply(Apply)`、`decide(Decide)`；本人 ACTIVE USER 申请、当前真实 OWNER 同意/拒绝。参数、String ID/版本、不可变首回执、说明保护及五元组幂等见 49 号。 |
| REFUND / `RefundApplicationTimeoutApi` | `handle(Timeout)` 返回完成或真实下次执行时间；`createApproved(Create)` 恢复已批准来源。只接受已登记 ASYNC_TASK 的 SYSTEM 上下文与确定性 requestId。 |
| REFUND / `RefundApplicationApprovalFactsApi` | `requireApplication(applicationId,storeId,context)`、`requireDecision(applicationId,decisionId,storeId,context)`、`requireApproved(...)`、`requireCreated(applicationId,decisionId,refundOrderId,storeId,context)`；读取本域真实准入绑定、申请、不可变决定、原付款与执行证明。 |
| ORDER / `OrderRefundApplicationApi` | `locate(orderId,context)`、`requireEligible(orderId,storeId,context,transactionSource)`、`bindApplication`、`recordDecision`、`requireApplicationBound`、`requireDecisionRecorded`；本域正常付款及履约资格、当前轮投影与证明。 |
| ORDER / `OrderRefundApplicationApi` | `acquireCreate(applicationId,decisionId,orderId,storeId,commandId,context,transactionSource)` 返回 `Permit`；`commitCreated(token,orderId,storeId,refundOrderId,createdAt,transactionSource)`；`requireCreated(orderId,storeId,refundOrderId,transactionSource)`。 |
| ORDER / `OrderRefundApplicationFactsApi` | `requireApprovedRefund(orderId,paymentId,storeId,context)` 返回真实正常付款与本域已提交普通来源证明，供 PAYMENT 首次发送及 ORDER 成功投影核验。 |
| SCHEDULE / `ReservationRefundReleaseApi` | 既有 `release` 签名不变；原商家拒单外增加三种普通来源（`MERCHANT_APPROVED`/`MERCHANT_TIMEOUT_AUTO`，及 2026-10-05 用户裁决新增的服务前 `PRESTART_AUTO`），仅在 REFUND 公共成功事实通过、原订单/门店/预约一致时释放。 |

除 `locate` 路由提示外，ORDER/REFUND 证明能力要求当前同 DataSource、可写 READ_COMMITTED 事务和共同门店 guard。涉及跨域写入时，调用方必须通过双方公开证明接口在提交前复核，不跨读 Mapper。异常标记当前事务回滚，不能捕获后提交孤立申请、决定或退款单。

`CREATE_REFUND` 与 `VERIFY` 共享门店串行保护但资格不同：普通申请及批准未建单不阻止 VERIFY；已核销仍可获得普通退款能力，资格来自正常付款/确认/真实核销证明，不复用“只允许未核销”的接口。Permit 由 ORDER 签发并绑定活跃事务资源、命令、申请、决定、订单/门店及本次当前版本；伪造、跨事务重用、未提交完成的 token 或绕过 token 的裸 commit 均拒绝。批准后核销增加版本时，新的建单事务必须重新 acquire；不得使用批准时版本。历史核销证明允许后续合法版本增长，同时保持原核销身份、时间、状态及 AFS 证明一致；新核销写入提交仍核验本次精确版本。

`OrderRefundOriginFact` 和 `RefundExecutionFact` 增加 `sourceBizId`/`sourceDecisionId`，旧构造器保留 null 的旧来源语义。普通来源固定为 `MERCHANT_APPROVED` 或 `MERCHANT_TIMEOUT_AUTO`，上述两 ID 对应 application/decision，sourceEventId/lateEventId 为 null；不得把业务 ID 填进事件字段。PAYMENT 首次发送同时复核 REFUND 决定及 ORDER 来源，之后原号查询按持久发送绑定恢复，不重新要求当前支付状态为 PAID。默认关闭；AFS/PARTIAL、STAFF、HTTP 和通知实际送达未由本切片交付。


## 2026-09-30 AFS工作流正式增量

用户已批准P1～P4推荐及A1–A3，执行[50号契约](50-AfterSale-Workflow-Contract-v0.1.md)。AFS真实命令/证据/终局、ORDER当前和历史事实、REFUND申请历史与AFS原子退款、PARTIAL资金来源及默认关闭适配由50号具体化；旧普通49号保持。50号为内部能力；后续非出款HTTP按51号独立交付，OD-W0-001真实资金依据仍必需。


## 2026-09-30 售后 HTTP 读侧与端别增量（Contract51）

执行 [51号契约](51-AfterSale-Http-Contract-v0.1.md)，沿SSOT40，无新产品规则。

- AfterSaleQueryApi.RouteParty=USER/MERCHANT/OPS；getCase(context,id,party)、listMine(context,ListQuery)、listForStore(context,party,merchantId,storeId,ListQuery)。ListQuery(Integer page,Integer pageSize,String status,String orderId)空默认1/20，上限10000/50；CasePage(page,pageSize,total,items)，CaseSummary仅结构化摘要，全部字段见51号。
- AfterSaleCommandApi.createWithOutcome(Create)返回CreationResult(Receipt receipt,boolean created)，只首次实际提交为true；旧create取receipt兼容。submitEvidence(SubmitEvidence,RouteParty)明确入卷端别并绑定原幂等namespace/scope参数；旧方法格式不变。
- AfterSaleEvidenceAccessApi.proveAccess(CommandContext,RouteParty,String caseId,String batchId,String assetId,DataSource)明确端别证明；旧泛化方法仅内部兼容，HTTP不调用。Authority新增requireBuyerRead(context)、requireStoreRead(context,party,merchantId,storeId)、requireRead(context,Resource,party)，所有新增default失败关闭。查询前及提交/返回前重验相同当前会话/权限版本。
- MER MerchantOrderAuthorityApi.requireOwnerRead(merchantId,storeId,QueryContext)在真实shared store guard内验证OWNER关联，允许ACTIVE/OFFLINE/FROZEN资源读取；requireOwner写口不变。ADMIN集合入口先checkCollection，再用真实STORE与当前MER城市/范围核验aftersale.read，不能造case ID或信创建城市。
- THIRD_PARTY EvidencePrincipal封装可信route party和真实session/audience/generation；Issue/Consume新typed构造与authorizer明确party。端别入proof_hash，签发/消费/最终返回复验；旧内部调用兼容，不作为HTTP绕过入口。

公开退款类型始终关闭，原A2内部能力不受影响。所有生产分页SQL在AFS MyBatis XML，授权先于COUNT/LIMIT；无biz依赖biz或跨域表SQL。

## 2026-10-01 售后目录与确定冲突增量（人工批准CCR）

执行 [Contract51](51-AfterSale-Http-Contract-v0.1.md) 中已批准 CCR-AFS-PAGE-OPTIONS-001 / CCR-AFS-CONFLICT-001，无 Schema/Event/Scheduler/Product 增量。AfterSaleQueryApi.options(CommandContext) 返回 Options(List<Option> typeOptions,List<Option> demandOptions)，Option(String code,String label)，仅真实当前USER，首尾复验当前会话权限；列表/label/code界限和排序见51号。ReasonPolicy.options() 与 requireCodes 使用同一完整不可变目录；缺适配default失败关闭。新Create在原成功回执重放之后校验同目录，缺完整code+label则失败关闭；历史成功重放不依赖目录可用。

AFS新命令在当前动作授权之后比较expectedVersion，明确不匹配返回 AFTERSALE_VERSION_CONFLICT；P4合法历史集合hash不匹配返回 AFTERSALE_FINAL_SET_CONFLICT。两种比较失败复验当前动作授权且没有业务写入，独立Admission保留原参数。成功首回执重放先于CAS/目录。授权修订变化和争锁忙保留COMMON_CONFLICT，不归并为这两种确定错误；缺失P4核对材料为参数错误。前端刷新事实后重新人工确认，才创建新UUID命令。
