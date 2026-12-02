// 支付结果回查（2026-12-02 产品负责人验收：微信支付完成点「返回商家」后，页面停在「待付款」，
// 必须手动刷新）。根因：支付窗口关闭后页面只向服务端重读一次订单，而支付结果是渠道异步通知给
// 后端的，返回那一刻多半还没到。本文件是 orders 模块内的纯轮询驱动（不依赖 Taro，供单测直接引用），页面接入见
// pages/orders/detail.tsx。事实→展示的判断（是否已出结果 / 提示文案）归 orders/model.ts。
import { paymentResultSettled, type OrderDetailView } from './model'

/** 回查间隔与总时长（毫秒）：2 秒一次，最长 60 秒；超时后提示稍后再看，不无限轮询。 */
export const PAY_CONFIRM_INTERVAL_MS = 2000
export const PAY_CONFIRM_WINDOW_MS = 60000
/** 回查进行中的页面提示。 */
export const PAY_CONFIRMING_HINT = '正在确认支付结果，请稍候…'
/** 回查超时的页面提示：不推断结果，引导稍后查看或联系客服。 */
export const PAY_CONFIRM_TIMEOUT_HINT = '支付结果暂未确认。如已扣款，请稍后在订单详情查看；长时间未更新可联系客服。'

export type PayConfirmOutcome = 'settled' | 'timeout' | 'aborted'

export type PayConfirmDeps = Readonly<{
  /** 读一次订单；返回 null 或抛错都按「暂未读到」处理，单次失败不中止回查。 */
  read: () => Promise<OrderDetailView | null>
  /** 为真（页面卸载 / 会话切换）立即退出。 */
  shouldStop?: () => boolean
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  intervalMs?: number
  windowMs?: number
  /** 每读到一次订单就回调（页面据此刷新展示）。 */
  onRead?: (detail: OrderDetailView) => void
}>

/**
 * 窗口关闭后的回查：先等一个间隔再读（刚关闭时服务端多半还没收到渠道通知），读到结果或超时即停。
 * 不本地推断支付结果——「已出结果」只认服务端返回的订单状态。
 */
export async function pollPaymentResult(deps: PayConfirmDeps): Promise<PayConfirmOutcome> {
  const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const now = deps.now ?? Date.now
  const intervalMs = deps.intervalMs ?? PAY_CONFIRM_INTERVAL_MS
  const windowMs = deps.windowMs ?? PAY_CONFIRM_WINDOW_MS
  const stopped = () => deps.shouldStop?.() === true
  const deadline = now() + windowMs
  while (!stopped()) {
    if (now() >= deadline) return 'timeout'
    await sleep(intervalMs)
    if (stopped()) return 'aborted'
    let detail: OrderDetailView | null = null
    try { detail = await deps.read() } catch { detail = null }
    if (stopped()) return 'aborted'
    if (detail !== null) {
      deps.onRead?.(detail)
      if (paymentResultSettled(detail)) return 'settled'
    }
  }
  return 'aborted'
}
