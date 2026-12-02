import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  PAY_CONFIRM_FAILED_HINT, PAY_UNCONFIRMED_HINT, paymentConfirmationSettled, splitPaymentConfirmation,
  type PaymentConfirmation,
} from '../orders/payment-confirm'
import { paymentResultNotice, paymentResultSettled, PreviewOrderReadRepository } from '../orders/model'
import { PAY_SUBMITTED_NOTICE } from '../booking/pay-launch'

// 2026-12-02 产品负责人裁决：付完点微信「返回商家」要立刻响应，不要前端循环读（不符合企业级小程序
// 设计）。微信官方路线：wx.requestPayment 前端回调返回后调一次商户查单接口，服务端向渠道查单并
// 给准话；未支付则提醒稍后核实、不要重复发起支付。本文件覆盖：响应解码、结论判断、页面接线。

/** 夹具订单在本文件是 CommonJS 输出（不支持顶层 await），按需在各用例里加载。 */
async function fixtures() {
  const repository = new PreviewOrderReadRepository('normal')
  return {
    pending: await repository.detail('900101001990000'),
    paid: await repository.detail('900101001990002'),
    canceled: await repository.detail('900101001990005'),
  }
}

/** 夹具订单转成服务端回执形状（普通对象），再挂上 paymentConfirmation 节。 */
function receipt(confirmation: unknown, order: Record<string, unknown>) {
  return { ...order, paymentConfirmation: confirmation }
}

test('the confirmation receipt is split into the verdict and the order projection', async () => {
  const { paid } = await fixtures()
  const split = splitPaymentConfirmation(receipt({ outcome: 'PAID', applied: true }, { ...paid }))
  assert.deepEqual(split.confirmation, { outcome: 'PAID', applied: true })
  // 订单投影里不再带 paymentConfirmation 节，可直接喂给 decodeOrderDetail（exact-key）。
  assert.equal('paymentConfirmation' in (split.order as object), false)
  assert.equal((split.order as { orderId: string }).orderId, paid.orderId)
})

test('a malformed confirmation section fails closed', async () => {
  const { paid } = await fixtures()
  for (const bad of [undefined, null, 'PAID', {}, { outcome: 'PAID' }, { outcome: 'paid', applied: true },
    { outcome: 'SUCCESS', applied: true }, { outcome: 'PENDING', applied: 'yes' }, { outcome: 'PENDING', applied: null }]) {
    assert.throws(() => splitPaymentConfirmation(receipt(bad, { ...paid })), /INVALID_RESPONSE/)
  }
  assert.throws(() => splitPaymentConfirmation(null), /INVALID_RESPONSE/)
  assert.throws(() => splitPaymentConfirmation([{}]), /INVALID_RESPONSE/)
})

test('only PENDING keeps the user in the re-check loop', () => {
  const verdict = (outcome: PaymentConfirmation['outcome']): PaymentConfirmation => ({ outcome, applied: false })
  assert.equal(paymentConfirmationSettled(verdict('PENDING')), false)
  for (const settled of ['PAID', 'CLOSED', 'RECONCILIATION_REQUIRED'] as const) {
    assert.equal(paymentConfirmationSettled(verdict(settled)), true)
  }
})

test('payment result notices come from the server state only', async () => {
  const { pending, paid, canceled } = await fixtures()
  assert.equal(paymentResultNotice(paid), '支付成功，订单已更新。')
  // 待付款（尚未出结果）与已取消（超时关闭等）都不提示「支付成功」。
  assert.equal(paymentResultNotice(pending), '')
  assert.equal(paymentResultNotice(canceled), '')
  assert.equal(paymentResultSettled(canceled), true)
  assert.equal(paymentResultSettled(pending), false)
  for (const text of [PAY_UNCONFIRMED_HINT, PAY_CONFIRM_FAILED_HINT, PAY_SUBMITTED_NOTICE]) {
    assert.doesNotMatch(text, /支付成功|已支付|付款成功/)
  }
  // 官方指引口径：未确认时提醒稍后核实、不要重复发起支付。
  assert.match(PAY_UNCONFIRMED_HINT, /无需重复支付/)
})

test('order detail page confirms once after the pay window closes; the other two pay entries hand over to it', () => {
  const source = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  const detail = source('../pages/orders/detail.tsx')
  // 本页发起的支付：窗口关闭后确认一次，不弹「请前往订单详情」toast（本页自己呈现确认中）。
  assert.match(detail, /onSubmitted: afterPaySubmitted, onLoginRequired: goLogin, submittedNotice: null/)
  assert.match(detail, /if \(preview\) \{ void load\(\); return \}\s+void confirmPayment\(\)/)
  // 从预约弹层 / 兜底支付页跳进来：带 paySubmitted=1，首读仍是待付款才确认。
  assert.match(detail, /const confirmOnMount = !preview && route\.params\.paySubmitted === '1'/)
  assert.match(detail, /if \(first !== null && confirmOnMount && !preview && !paymentResultSettled\(first\)\) void confirmPayment\(\)/)
  // 确认 = 调一次服务端查单接口（10号 §3.6.1），用返回的订单详情刷新页面；没有前端轮询。
  assert.match(detail, /realRepository\.confirmPayment\(orderId\)/)
  assert.doesNotMatch(detail, /pollPaymentResult|setInterval|PAY_CONFIRM_INTERVAL_MS/)
  // 确认期间不展示「去支付」（避免结果未明时重复发起）；确认中 / 未确认 / 失败各有提示与「重新查询」。
  assert.match(detail, /id='ord-go-pay' className='ordd-action ordd-action-primary' disabled=\{payLaunching\}/)
  assert.match(detail, /\{canInitiatePayment\(detail\) && !confirming && <Button id='ord-go-pay'/)
  assert.match(detail, /id='ord-pay-confirming' className='ord-pay-confirm-text'>\{PAY_CONFIRMING_HINT\}/)
  assert.match(detail, /id='ord-pay-unconfirmed' className='ord-pay-confirm-text'/)
  assert.match(detail, /id='ord-pay-recheck' className='ord-pay-confirm-action'/)
  // 仓库：POST /c/orders/{id}/payment-confirmation，无请求体，终态 X-Request-Id。
  const repositorySource = source('../orders/repository.ts')
  assert.match(repositorySource, /method: 'POST', path: `\/api\/v1\/c\/orders\/\$\{target\}\/payment-confirmation`, requestId: await this\.api\.uuid\(\)/)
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
