# CCR-PAY-CONFIRM-001 支付结果确认改为微信官方路线（后端查单，一次往返）

- 状态：APPROVED（2026-12-02 产品负责人在对话中裁决：「别人都是毫秒级的……我感觉循环读是根本不符合企业级小程序的设计思路的」）
- 范围：新增 C 端接口 `POST /api/v1/c/orders/{orderId}/payment-confirmation`（HTTP 契约 10 §3.6.1、OpenAPI11 `confirmOrderPayment`）、支付域内部 `PaymentConfirmationApi` / `PaymentConfirmationService`、小程序订单详情页由「2 秒循环读」改为「调一次确认接口」
- 关联：[10号契约](../../docs/04-api/10-HTTP-API-Contract-v0.4.md) §3.6.1、[OpenAPI11](../../docs/04-api/11-OpenAPI-Core-v0.4.yaml)、[41号契约](../../docs/04-api/41-Payment-Dispatch-Contract-v0.1.md) §3、[CCR-PAY-CENTER-001](CCR-PAY-CENTER-001.md)、[43号裁决](../../docs/01-prd/43-去支付直接拉起微信支付裁决补充-v1.0.md)（去支付直接拉起微信支付）
- 是否涉及产品裁决：**技术路线由产品负责人裁决**（否决前端循环读，按微信支付官方路线办）；不改任何产品规则（支付金额、期限、可支付性、退款规则均不变）

## 1. 背景

2026-12-02 验收发现：微信支付完成点「返回商家」后，订单详情停在「待付款」，必须手动刷新。当时用「前端每 2 秒重读订单、最长 60 秒」修（PR #247 首版）。产品负责人否决该做法，要求按企业级小程序的通行路线做。

微信支付官方文档给出的路线（《小程序调起支付》《支付回调和查单实现指引》）：

> 「前端回调并不保证它绝对可靠，不可只依赖前端回调判断订单支付状态，订单状态需以后端查询订单和支付成功回调通知为准。」
> 小程序前端回调返回成功/报错后 → 调商户查单接口确认；成功 → 展示成功页；未支付 → 提醒用户稍后进入订单管理页核实订单状态，**不要重复发起支付**。

前端定时轮询查单只用于 Native 扫码支付；后台另有定时查单兜底。我们的缺口是**没有给小程序用的「商户查单接口」**——后端向拉卡拉查单并落账的能力早就有（超时关单、异常恢复在用），只是没有暴露成 C 端接口。

## 2. 决定

1. **新增接口** `POST /api/v1/c/orders/{orderId}/payment-confirmation`：无请求体、拒绝 query 参数、`X-Request-Id` 终态 UUID。仅订单本人可调；不存在或非本人与详情读同样 404（防枚举），且不发起任何渠道调用。
2. **后端查单**：用原付款号 + 原交易日期向拉卡拉查单（不重新预下单、不换号、不延长期限）。首次答非终态时等 1 秒再查一次（最多两次，对小程序仍是一次往返，最坏约 2 秒）。
3. **落账走原路**：渠道结果只交给原 PAYMENT 成功写入器（与签名回调共用），通知与查单竞争只产生一次成功事件。客户端不携带任何支付结果，无法伪造成功。
4. **当场推进订单**：查到成功后，ORDER 通过与 `PaymentSucceededEvent.v1` 消费者相同的幂等命令当场把订单推进到「待确认」；其后事件分发器投递同一事件时重放为空操作，结算等其它消费方不受影响。
5. **响应** = §3.7 订单详情同构 + `paymentConfirmation{outcome, applied}`，`outcome` 四值 `PAID | PENDING | CLOSED | RECONCILIATION_REQUIRED`。
6. **小程序**：支付窗口正常结束后调一次本接口，用返回的订单详情刷新页面；`PENDING` 或查询失败时按官方口径提示「暂未确认到支付结果，请稍后在订单详情查看，无需重复支付」并提供「重新查询」（用户触发，非定时）。**删除前端 2 秒循环读。**

## 3. 事实披露

- **HTTP 契约变化**：新增 10号 §3.6.1 与 OpenAPI11 路径 `confirmOrderPayment`，新增 schema `PaymentConfirmationData` / `OrderPaymentConfirmationData` / `OrderPaymentConfirmationResponseEnvelope`（后者 = `OrderDetailData` + `paymentConfirmation`，不引入新的时间字段）。
- **无 Schema 变化**：复用 `payment_order` / `payment_dispatch` / `payment_channel_receipt` 与 ORDER 侧既有表。
- **无 Event 变化**：`PaymentSucceededEvent.v1`、`OrderPaidEvent.v1` 载荷与版本不变；只是 `OrderPaidEvent.v1` 与自动确认任务可能比事件分发器早 1 秒左右入队（同一订单事务内）。
- **内部 API 变化**：`pet-payment-api` 新增 `PaymentConfirmationApi` 与 `PaymentConfirmationTypes`；`pet-payment-biz` 新增 `PaymentConfirmationService`。
- **装配变化**：`PaymentDispatchConfiguration` 把原来在 bean 方法内构造的 `PaymentDispatchService.Settings` 提为 bean `paymentDispatchChannelSettings`（派发服务与新内核共用同一份配置，密钥仍只在构造时读一次并立即擦除），新增 bean `paymentConfirmationApi`；两者都随既有开关 `pet.payment.enabled`，**没有新开关**，启动时不做任何网络调用。配置不可用时的失败信息由「Payment dispatch settings unavailable」变为「Payment dispatch channel settings unavailable」。
- **安全链两处**：`CBearerSessionFilter` 把新路径归入需 MINIAPP 会话的路由；`CSessionSecurityConfiguration` 对该路径 permitAll（鉴权由前者完成）。
- **替代 PR #247 的轮询部分**：#247 首版的前端轮询（`pollPaymentResult`、2 秒/60 秒）被本次删除；其余接线（预约弹层/兜底支付页跳转带 `paySubmitted=1`、确认期间隐藏「去支付」、提示与「重新查询」）保留。
- **渠道调用量**：每次确认最多两次查单。预下单从未发出、或支付单已是终态时不查渠道。没有新增限流；理论上在途支付（最长 10 分钟）内可被重复调用触发多次查单，属已知残余风险（见 §5）。

## 4. 验证

- 支付域验收（真实 MySQL + 脚本化渠道）：见 PR 描述。
- 小程序：`pay-confirm.test.ts`（响应解码失败关闭、结论判断、页面接线无轮询）、`pay-launch.test.ts`、类型检查、四步门禁。
- 契约：`S1ContractMappingTest`、`e2e/contract_smoke.py`、OpenAPI YAML 可解析且 schema 链路可解析到底。
- 静态门禁：持久层风格 / 模块依赖 / DisplayOrderStatus / 架构门禁。
- **未验证**：真实拉卡拉渠道下「付完款立即调本接口」的首查命中率与端到端时延——需要产品负责人本人真实支付一笔；本机只能用脚本化渠道验证逻辑。

## 5. 遗留

- ORDER 支付（非支付中心单）没有独立的后台定时查单任务：渠道签名回调是主路径，到期协调在关单时会查。若回调迟到且用户不再点「重新查询」，订单会停在「待付款」直到回调到达或到期处理。是否给 ORDER 支付也挂一个短周期查单兜底（对齐微信官方「后台定时查单」），待产品负责人决定。
- 确认接口未做限流（见 §3）。
