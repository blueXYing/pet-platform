// 支付结果确认（微信支付官方路线；2026-12-02 产品负责人裁决：支付完成后点「返回商家」要立刻
// 响应，不要前端循环读）。微信官方指引《支付回调和查单实现指引》：wx.requestPayment 的前端回调
// 并不保证可靠，订单状态需以后端查询订单和支付成功回调通知为准——前端回调返回后，调一次商户
// 查单接口确认，成功则展示成功页，未支付则提醒稍后核实、不要重复发起支付。
// 本文件是 orders 模块内的纯函数（不依赖 Taro，供单测直接引用）；接口调用见 orders/repository.ts，
// 页面接入见 pages/orders/detail.tsx。事实→展示的判断（是否已出结果 / 提示文案）归 orders/model.ts。

/** 确认进行中的页面提示。 */
export const PAY_CONFIRMING_HINT = '正在确认支付结果…'
/** 服务端尚未确认到支付结果的提示：按官方指引提醒稍后核实，不本地推断、不重复发起支付。 */
export const PAY_UNCONFIRMED_HINT = '暂未确认到支付结果。如已完成付款，请稍后在订单详情查看，无需重复支付。'
/** 查询本身失败的提示（网络/服务不可用）：结果未知，引导稍后查看。 */
export const PAY_CONFIRM_FAILED_HINT = '支付结果查询失败。如已完成付款，请稍后在订单详情查看，无需重复支付。'

/** 服务端查单结论（10号 §3.6.1 PaymentConfirmation.outcome）。 */
export type PaymentConfirmationOutcome = 'PAID' | 'PENDING' | 'CLOSED' | 'RECONCILIATION_REQUIRED'

export type PaymentConfirmation = Readonly<{
  outcome: PaymentConfirmationOutcome
  /** 服务端是否已把支付成功当场应用到订单上。 */
  applied: boolean
}>

const outcomes: readonly PaymentConfirmationOutcome[] = ['PAID', 'PENDING', 'CLOSED', 'RECONCILIATION_REQUIRED']

/**
 * 剥离并校验确认接口响应里的 paymentConfirmation 节，返回其余部分（订单详情投影）。
 * 节缺失或取值非法一律失败关闭（INVALID_RESPONSE）。
 */
export function splitPaymentConfirmation(value: unknown): { confirmation: PaymentConfirmation; order: unknown } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_RESPONSE')
  const record = value as Record<string, unknown>
  const section = record.paymentConfirmation
  if (!section || typeof section !== 'object' || Array.isArray(section)) throw new Error('INVALID_RESPONSE')
  const { outcome, applied } = section as Record<string, unknown>
  if (typeof outcome !== 'string' || !outcomes.includes(outcome as PaymentConfirmationOutcome)) throw new Error('INVALID_RESPONSE')
  if (typeof applied !== 'boolean') throw new Error('INVALID_RESPONSE')
  const order = { ...record }
  delete order.paymentConfirmation
  return { confirmation: { outcome: outcome as PaymentConfirmationOutcome, applied }, order }
}

/** 确认结论是否算「已出结果」（不再需要用户重查）：已支付、已关闭、需人工核对都算。 */
export function paymentConfirmationSettled(confirmation: PaymentConfirmation): boolean {
  return confirmation.outcome !== 'PENDING'
}
