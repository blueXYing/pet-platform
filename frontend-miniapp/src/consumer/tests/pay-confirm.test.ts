import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  PAY_CONFIRM_INTERVAL_MS, PAY_CONFIRM_TIMEOUT_HINT, PAY_CONFIRM_WINDOW_MS, pollPaymentResult,
} from '../orders/payment-confirm'
import { paymentResultNotice, paymentResultSettled, PreviewOrderReadRepository, type OrderDetailView } from '../orders/model'

// 2026-12-02 产品负责人验收：微信支付完成点「返回商家」后，页面停在「待付款」，必须手动刷新。
// 根因：支付窗口关闭后页面只向服务端重读一次订单，而支付结果是渠道异步通知给后端的。
// 修法：订单详情页在窗口关闭后回查订单（每 2 秒一次、最长 60 秒），只认服务端状态，不本地推断。

/** 假时钟：sleep 直接拨快表并记录等待序列，不真等。 */
function fakeClock(start = 1_000_000) {
  let now = start
  const waits: number[] = []
  return {
    now: () => now,
    sleep: async (ms: number) => { waits.push(ms); now += ms },
    waits,
  }
}

test('polling waits one interval before the first read and stops on the first settled order', async () => {
  const clock = fakeClock()
  const pending = await new PreviewOrderReadRepository('normal').detail('900101001990000')
  const paid = await new PreviewOrderReadRepository('normal').detail('900101001990002')
  assert.equal(paymentResultSettled(pending), false)
  assert.equal(paymentResultSettled(paid), true)
  const reads: number[] = []
  const seen: OrderDetailView[] = []
  const outcome = await pollPaymentResult({
    read: async () => { reads.push(clock.now()); return reads.length < 3 ? pending : paid },
    sleep: clock.sleep, now: clock.now, onRead: detail => { seen.push(detail) },
  })
  assert.equal(outcome, 'settled')
  // 第一次读在一个间隔之后（窗口刚关闭时服务端多半还没收到渠道通知），之后每轮一个间隔。
  assert.deepEqual(clock.waits, [PAY_CONFIRM_INTERVAL_MS, PAY_CONFIRM_INTERVAL_MS, PAY_CONFIRM_INTERVAL_MS])
  assert.deepEqual(reads, [1_000_000 + PAY_CONFIRM_INTERVAL_MS, 1_000_000 + 2 * PAY_CONFIRM_INTERVAL_MS, 1_000_000 + 3 * PAY_CONFIRM_INTERVAL_MS])
  assert.deepEqual(seen.map(detail => detail.orderId), [pending!.orderId, pending!.orderId, paid!.orderId])
})

test('polling gives up after the window and never reads past the deadline', async () => {
  const clock = fakeClock()
  const pending = await new PreviewOrderReadRepository('normal').detail('900101001990000')
  let reads = 0
  const outcome = await pollPaymentResult({ read: async () => { reads++; return pending }, sleep: clock.sleep, now: clock.now })
  assert.equal(outcome, 'timeout')
  assert.equal(reads, PAY_CONFIRM_WINDOW_MS / PAY_CONFIRM_INTERVAL_MS)
  assert.equal(clock.now(), 1_000_000 + PAY_CONFIRM_WINDOW_MS)
})

test('polling stops as soon as the page is gone and never reads after that', async () => {
  const clock = fakeClock()
  const pending = await new PreviewOrderReadRepository('normal').detail('900101001990000')
  let stop = false
  let reads = 0
  const outcome = await pollPaymentResult({
    read: async () => { reads++; return pending },
    sleep: async ms => { await clock.sleep(ms); stop = true }, // 等待期间页面卸载
    now: clock.now,
    shouldStop: () => stop,
  })
  assert.equal(outcome, 'aborted')
  assert.equal(reads, 0)
  // 一开始就已卸载：直接退出，不读不等。
  assert.equal(await pollPaymentResult({ read: async () => { reads++; return pending }, sleep: clock.sleep, now: clock.now, shouldStop: () => true }), 'aborted')
  assert.equal(reads, 0)
})

test('a failed read is tolerated and polling keeps going', async () => {
  const clock = fakeClock()
  const paid = await new PreviewOrderReadRepository('normal').detail('900101001990002')
  let reads = 0
  const outcome = await pollPaymentResult({
    read: async () => { reads++; if (reads === 1) throw new Error('NETWORK'); if (reads === 2) return null; return paid },
    sleep: clock.sleep, now: clock.now,
  })
  assert.equal(outcome, 'settled')
  assert.equal(reads, 3)
})

test('payment result notices come from the server state only', async () => {
  const repository = new PreviewOrderReadRepository('normal')
  const paid = await repository.detail('900101001990002')
  const pending = await repository.detail('900101001990000')
  const canceled = await repository.detail('900101001990005')
  assert.equal(paymentResultNotice(paid), '支付成功，订单已更新。')
  // 待付款（尚未出结果）与已取消（超时关闭等）都不提示「支付成功」。
  assert.equal(paymentResultNotice(pending), '')
  assert.equal(paymentResultNotice(canceled), '')
  assert.equal(paymentResultSettled(canceled), true)
  for (const notice of [PAY_CONFIRM_TIMEOUT_HINT]) assert.doesNotMatch(notice, /支付成功|已支付|付款成功/)
})

test('order detail page polls after the pay window closes; the other two pay entries hand over to it', () => {
  const source = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  const detail = source('../pages/orders/detail.tsx')
  // 本页发起的支付：窗口关闭后回查，不弹「请前往订单详情」toast（本页自己呈现确认中）。
  assert.match(detail, /onSubmitted: afterPaySubmitted, onLoginRequired: goLogin, submittedNotice: null/)
  assert.match(detail, /if \(preview\) \{ void load\(\); return \}\s+void confirmPayment\(\)/)
  // 从预约弹层 / 兜底支付页跳进来：带 paySubmitted=1，首读仍是待付款才回查。
  assert.match(detail, /const confirmOnMount = !preview && route\.params\.paySubmitted === '1'/)
  assert.match(detail, /if \(first !== null && confirmOnMount && !preview && !paymentResultSettled\(first\)\) void confirmPayment\(\)/)
  // 回查期间不展示「去支付」（避免结果未明时重复发起）；确认中 / 超时各有提示与「重新查询」。
  assert.match(detail, /id='ord-go-pay' className='ordd-action ordd-action-primary' disabled=\{payLaunching\}/)
  assert.match(detail, /\{canInitiatePayment\(detail\) && !confirming && <Button id='ord-go-pay'/)
  assert.match(detail, /id='ord-pay-confirming' className='ord-pay-confirm-text'>\{PAY_CONFIRMING_HINT\}/)
  assert.match(detail, /id='ord-pay-timeout' className='ord-pay-confirm-text'>\{PAY_CONFIRM_TIMEOUT_HINT\}/)
  assert.match(detail, /id='ord-pay-recheck' className='ord-pay-confirm-action'/)
  // 回查是静默重读：不切 loading 态，页面不闪；卸载时中止。
  assert.match(detail, /read: \(\) => load\(orderId, \{ silent: true \}\)/)
  assert.match(detail, /shouldStop: \(\) => !mounted\.current \|\| run !== confirmRun\.current/)
  // 页面不读原始事实字段：是否出结果 / 提示文案都来自 orders/model。ARCH-005 门禁按文本扫描
  // 「事实字段直读 + 展示字段 + 判断」，这里断言的是页面没有这种形态——模式由片段拼出，
  // 免得测试文件自身被当成违例。
  const factProperty = ['payment', 'Status'].join('')
  const displayProperty = ['display', 'Status'].join('')
  assert.doesNotMatch(detail, new RegExp(`detail\\.${factProperty}|\\.${displayProperty} (?:===|!==)`))
  for (const page of ['../pages/booking/pay.tsx', '../components/booking-sheet/booking-sheet.tsx']) {
    assert.match(source(page), /orders\/detail\?\$\{preview \? 'preview=1&' : 'paySubmitted=1&'\}orderId=/, page)
  }
})
