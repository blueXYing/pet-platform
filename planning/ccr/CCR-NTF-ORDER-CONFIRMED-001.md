# CCR-NTF-ORDER-CONFIRMED-001 订单确认后向顾客发送站内通知

- 状态：APPROVED（2026-12-02 产品负责人在对话中裁决：「订单确认后应该给顾客发出通知」）
- 范围：`OrderConfirmedEvent.v1` 载荷增补下单顾客 `userId`（两个生产者）、通知域新增消费者 `OrderConfirmedCustomerConsumer`、C 端消息页跳转白名单、Event08 / 44号 / 45号 / 本 CCR 的登记
- 关联：[Event08](../../docs/05-events/08-Integration-Event-Catalog-v0.6.md)、[44号契约](../../docs/04-api/44-Auto-Confirm-Execution-Recovery-Contract-v0.1.md)、[45号契约](../../docs/04-api/45-Merchant-Order-Actions-Contract-v0.1.md)、[CCR-W2-NOTIFICATION-001](CCR-W2-NOTIFICATION-001.md)（§5 消息类型登记）、SSOT §16.4 强制通知规则
- 是否涉及产品裁决：**NO**——SSOT §16.4 已规定「订单、退款、核销、售后、审核必须保留站内消息」；本 CCR 是把其中「订单确认」一项落到位，产品负责人同日明确了触发时机

## 1. 背景

Event08 把 `OrderConfirmedEvent.v1` 的消费方登记为 notification（"通知消费后续交付"），自 2026-09-29 起一直没有消费者。2026-12-02 排查「待付款订单无法二次付款」时发现：这条无消费者的事件会把 Outbox 分发器堵死（已由 PR #248 修复），并请产品负责人裁决该事件去向；产品负责人指示：**订单确认后应给顾客发出通知**。

## 2. 决定

1. **触发**：订单被确认时——商家（主账号）确认，或 30 分钟内未处理的系统自动确认（44号）。两者都发。
2. **渠道**：站内通知（顾客 USER 收件箱，`mandatory_inbox=1`，不可关闭）。微信侧外部推送仍受既有开关 `pet.notification.delivery.enabled` 控制，本次不开启、不新增模板。
3. **内容**：标题「订单已确认」；正文按确认方式区分——商家确认：「商家已确认您的订单，将按预约时间为您服务。」；自动确认：「商家未在30分钟内处理，系统已自动确认您的订单，将按预约时间为您服务。」正文为固定文案，不把事件载荷的任意字段拼进用户可见消息。
4. **接收人**：事件载荷携带的下单顾客 `userId`。消费者自包含，不读 ORDER 表（ARCH-002，与 ServiceReviewedConsumer 同一口径）。
5. **跳转**：C 端消息页对 `ORDER_CONFIRMED`（biz_type=`ORDER`，biz_id=orderId）开放白名单跳转 `/consumer/pages/orders/detail?orderId=<bizId>`，按钮文案「查看订单」。跳转只是导航，目标页自行执行本人鉴权。
6. **幂等与重放**：按 (eventId, consumerName) 记消费日志，同一事件重放不重复发（与其它通知消费者一致）。
7. **存量事件**：增补前写入的七字段事件没有顾客 id，不补发通知，只标记已消费（事后再通知是错的，且接收人无从得知）。

## 3. 事实披露

- **Event 变更**：`OrderConfirmedEvent.v1` 载荷由七项增为八项，追加 `userId`；eventVersion 仍为 1（此前无任何消费者，沿用 2026-09-29 对 confirmRound 的原地增补先例）。44号原写「客户信息不输出」，本次是经裁决的例外：仅输出顾客账号标识这一项，金额与其它客户信息仍不输出。
- **两个生产者同步修改**：商家确认（`MerchantOrderService`）与自动确认（`OrderAutoConfirmService`）；自动确认的执行证明（`ORDER_AUTO_CONFIRMED` 日志的证明 JSON = 事件载荷 + eventId）随之由八项增为九项，订单域三处证明校验（`OrderAutoConfirmService`、`OrderVerificationCredentialFactsApiImpl`、`OrderRefundApplicationApiImpl`）同步放宽：九项证明须带顾客 `userId` 且等于订单下单顾客，增补前写入的八项证明仍被接受。
- **无 Schema / HTTP 契约变化**：复用既有 `notification` 表与 §3.15 收件箱读侧；小程序解码器对 `messageType` 是通用大写词校验，新类型不会让旧版小程序失败（旧版只是不显示跳转按钮）。
- **与 PR #248 的关系**：没有 #248，这条事件在消费者上线前会堵死队列；两者需一起部署（或先合 #248）。
- **顺带发现（未处理）**：Outbox 分发器读回的 `occurredAt` 经 JDBC 连接时区转换（`serverTimezone=Asia/Shanghai`），与载荷里带明确偏移的时间串不是同一时区口径；通知落库时间以载荷为准。其它消费 `event.occurredAt()` 当时间戳用的消费者可能同样受影响，需单独核查。

## 4. 验证

- 通知域 `OrderConfirmedCustomerConsumerMySqlTest`：商家/自动两种确认各写一条且重放不重复；增补前的七字段事件不写通知但记消费；畸形载荷（多字段、未知确认方式、轮次越界、顾客 id 非串、时间格式非法、聚合不符）在认领前拒绝且不留任何行、异常信息不夹带载荷内容；收件箱写入失败时消费认领回滚、并发重试恰好一条；信封发生时间与载荷确认时间时区偏移不同不影响落库（回归：2026-12-02 本机实测曾因跨路径比对时刻而拒收真实事件）。
- 生产者侧：`AutoConfirmExecutionAcceptanceTest`、`MerchantOrderAcceptanceTest` 断言事件载荷里的 `userId` 等于订单的下单顾客。
- 小程序：`messages.test.ts` 覆盖 `ORDER_CONFIRMED` 的跳转与按钮文案、非 ORDER 资源不跳转。
- 本机实测：见 PR 描述。

## 5. 遗留

- 其它订单类事件（支付成功、商家拒单、改期、核销、退款与售后结果）的顾客通知尚未做，Event08 仍把它们登记为后续交付。
- 微信订阅消息（外部推送）模板与开关未接入本类型。
