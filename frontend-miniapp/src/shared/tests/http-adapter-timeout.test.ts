import test from 'node:test'
import assert from 'node:assert/strict'
import { createHttpAdapter, requestTimeoutMs } from '../http-adapter'

// 2026-11-30：后端重启后的第一笔发起支付约 16 秒才返回，旧的全局 15 秒上限让小程序先放弃。
test('payment launch waits longer than ordinary requests', async () => {
  assert.equal(requestTimeoutMs('/api/v1/c/orders/120824120890888192/payments'), 30000)
  assert.equal(requestTimeoutMs('/api/v1/c/orders/9001/payments'), 30000)
  // Everything else keeps the ordinary limit: order creation, other order paths, other workspaces.
  assert.equal(requestTimeoutMs('/api/v1/c/orders'), 15000)
  assert.equal(requestTimeoutMs('/api/v1/c/orders/9001'), 15000)
  assert.equal(requestTimeoutMs('/api/v1/c/orders/9001/payments/close'), 15000)
  assert.equal(requestTimeoutMs('/api/v1/merchant/orders/9001/payments'), 15000)

  const seen: number[] = []
  const adapter = createHttpAdapter('https://pet.example', async options => {
    seen.push(options.timeout)
    return { statusCode: 200, data: null }
  })
  await adapter({ path: '/api/v1/c/orders/9001/payments', method: 'POST', headers: {} })
  await adapter({ path: '/api/v1/c/orders', method: 'POST', headers: {} })
  assert.deepEqual(seen, [30000, 15000])
})
