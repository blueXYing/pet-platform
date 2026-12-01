import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  actionFor, decodeCredentialView, decodeIssueReceipt, formatInstant, isDefiniteVerifyConflict,
  isOrderVerifyScenario, statusHints, statusLabels, verifyMessage,
  OrderVerifyController, PreviewOrderVerifyRepository, credentialStatuses,
  type CredentialStatus, type CredentialView, type OrderVerifyDeps,
} from '../order-verify/model'
import { RealOrderVerifyRepository } from '../order-verify/repository'
import { ConsumerApi, type LocalStore } from '../../shared/consumer-api'
import { ApiError } from '../../shared/request'
import { WorkspaceScope } from '../../shared/workspace'

// ---- 解码：线上形状（47号 §4：恰七键、仅 ACTIVE 回显码；45号 2026-12-01：长期有效的码两键为 null）。

const ORDER = '900101001990001'
const CODE = '7QF3K2M9ZH5T8W1XR4B6YC9D2GH0J3A5'
const wireActive = {
  orderId: ORDER, credentialVersion: '1', status: 'ACTIVE', code: CODE,
  expiresAt: null, refreshAfter: null, lockedUntil: null,
}
// 历史旧码：带 5 分钟有效期（ACTIVE 尚可用 / EXPIRED 已过期）。
const wireLegacy = { ...wireActive, expiresAt: '2026-10-06T09:20:00.000Z', refreshAfter: '2026-10-06T09:20:00.000Z' }

test('view decoder accepts the wire projection for all five statuses (45号: a permanent code carries no expiry)', () => {
  const active = decodeCredentialView(JSON.parse(JSON.stringify(wireActive)))
  assert.equal(active.code, CODE)
  assert.deepEqual([active.expiresAt, active.refreshAfter, active.lockedUntil], [null, null, null])
  // 历史旧码：ACTIVE 仍带截止；EXPIRED 码不回显但旧截止仍在。
  assert.equal(decodeCredentialView(wireLegacy).expiresAt, wireLegacy.expiresAt)
  const expired = decodeCredentialView({ ...wireLegacy, status: 'EXPIRED', code: null })
  assert.equal(expired.code, null); assert.equal(expired.expiresAt, wireLegacy.expiresAt)
  for (const status of ['NONE', 'INVALIDATED'] as const) {
    const view = decodeCredentialView({ ...wireActive, status, code: null })
    assert.equal(view.status, status); assert.equal(view.code, null); assert.equal(view.lockedUntil, null)
  }
  // LOCKED：不回显码，必带 lockedUntil（后端 locked(st,now) 判定即解除时间存在）。
  const locked = decodeCredentialView({ ...wireActive, status: 'LOCKED', code: null, lockedUntil: '2026-10-06T09:35:00.000Z' })
  assert.equal(locked.lockedUntil, '2026-10-06T09:35:00.000Z')
  assert.equal(credentialStatuses.length, 5)
  for (const status of credentialStatuses) { assert.ok(statusLabels[status]); assert.ok(statusHints[status].length > 4) }
})

test('view decoder fails closed on contract violations', () => {
  for (const mutate of [
    (v: Record<string, unknown>) => { v.extra = 1 },
    (v: Record<string, unknown>) => { delete v.lockedUntil },
    (v: Record<string, unknown>) => { v.status = 'FROZEN' },
    (v: Record<string, unknown>) => { v.status = 'EXPIRED' },                               // 没有有效期的码不可能 EXPIRED
    (v: Record<string, unknown>) => { v.code = null },                                      // ACTIVE 无码
    (v: Record<string, unknown>) => { v.code = '7QF3K2M9ZH5T8W1XR4B6YC9D2GH0J3A5I' },         // 字母表含 I
    (v: Record<string, unknown>) => { v.code = '7qf3k2m9zh5t8w1xr4b6yc9d2gl0hj3a' },          // 小写
    (v: Record<string, unknown>) => { v.expiresAt = '2026-10-06T09:20:00Z' },                 // 缺毫秒
    (v: Record<string, unknown>) => { v.expiresAt = '2026-10-06T09:20:00.000Z' },             // 只有一键为空
    (v: Record<string, unknown>) => { v.refreshAfter = '2026-10-06T09:18:00.000Z' },        // refreshAfter≠expiresAt
    (v: Record<string, unknown>) => { v.status = 'NONE', v.code = null, v.expiresAt = wireLegacy.expiresAt, v.refreshAfter = wireLegacy.expiresAt }, // 无码状态不带时间
    (v: Record<string, unknown>) => { v.credentialVersion = '01' },
    (v: Record<string, unknown>) => { v.orderId = '0' },
    (v: Record<string, unknown>) => { v.status = 'LOCKED', v.code = null },                  // LOCKED 无 lockedUntil
  ]) {
    const value = JSON.parse(JSON.stringify(wireActive)) as Record<string, unknown>
    mutate(value)
    assert.throws(() => decodeCredentialView(value), /INVALID_RESPONSE/, JSON.stringify(mutate))
  }
})

const wireReceipt = {
  orderId: ORDER, credentialId: '910101001990002', credentialVersion: '2',
  code: '4TBM8Q2XK7RN3WZH5JD9PF6VWSAYC2GE',
  issuedAt: '2026-10-06T09:15:00.000Z', expiresAt: null, refreshAfter: null,
}
test('issue receipt decoder enforces the seven-key shape; the expiry keys are both null or equal instants', () => {
  assert.equal(decodeIssueReceipt(JSON.parse(JSON.stringify(wireReceipt))).credentialVersion, '2')
  assert.deepEqual([decodeIssueReceipt(wireReceipt).expiresAt, decodeIssueReceipt(wireReceipt).refreshAfter], [null, null])
  const legacy = decodeIssueReceipt({ ...wireReceipt, expiresAt: '2026-10-06T09:20:00.000Z', refreshAfter: '2026-10-06T09:20:00.000Z' })
  assert.equal(legacy.expiresAt, '2026-10-06T09:20:00.000Z')
  for (const mutate of [
    (v: Record<string, unknown>) => { v.issuedAt = null },
    (v: Record<string, unknown>) => { delete v.credentialId },
    (v: Record<string, unknown>) => { v.refreshAfter = '2026-10-06T09:20:00.000Z' },           // 只有一键有值
    (v: Record<string, unknown>) => { v.expiresAt = '2026-10-06T09:20:00.000Z'; v.refreshAfter = '2026-10-06T09:18:00.000Z' },
    (v: Record<string, unknown>) => { v.code = '4TBM8Q2XK7RN3WZH5JD9PF6VWSAYC2GELO' },         // 33 位
    (v: Record<string, unknown>) => { v.credentialId = '0' },
  ]) {
    const value = JSON.parse(JSON.stringify(wireReceipt)) as Record<string, unknown>
    mutate(value)
    assert.throws(() => decodeIssueReceipt(value), /INVALID_RESPONSE/, JSON.stringify(mutate))
  }
})

// ---- 状态 → 自动取码种类与文案（45号：没有可用码时自动取码；ACTIVE 长期有效，没有刷新）。

test('action mapping: codes are obtained automatically only when unusable; ACTIVE and LOCKED have no write', () => {
  assert.equal(actionFor('NONE'), 'INITIAL')
  assert.equal(actionFor('INVALIDATED'), 'INITIAL')
  assert.equal(actionFor('EXPIRED'), 'AUTO')
  assert.equal(actionFor('ACTIVE'), null)
  assert.equal(actionFor('LOCKED'), null)
})

test('status hints state the permanent rule and never promise a refresh or a countdown', () => {
  assert.match(statusHints.ACTIVE, /长期有效/)
  assert.match(statusHints.ACTIVE, /二维码/)
  for (const hint of Object.values(statusHints)) assert.ok(!/刷新|5分钟|有效期至/.test(hint), hint)
})

test('verify message maps the 47号/12号 error surface for the page', () => {
  assert.equal(verifyMessage(new ApiError('COMMON_UNAUTHORIZED', 401)), '登录已失效，请重新登录后查看')
  assert.equal(verifyMessage(new ApiError('VERIFICATION_BLOCKED_BY_REFUND', 409)), '该订单已创建退款单，核销码不可用')
  assert.equal(verifyMessage(new ApiError('VERIFICATION_ALREADY_DONE', 409)), '该订单已核销完成，无需再出示核销码')
  assert.equal(verifyMessage(new ApiError('COMMON_RATE_LIMITED', 429)), '操作太频繁，请稍后重试')
  assert.equal(verifyMessage(new ApiError('VERIFICATION_RISK_LOCKED', 409)), '多次无效尝试已触发安全锁定，暂时无法获取核销码，请稍后重试')
  assert.equal(verifyMessage(new ApiError('COMMON_CONFLICT', 409)), '核销码状态已变化（可能已改期），请重新进入查看')
  assert.equal(verifyMessage(new ApiError('COMMON_FORBIDDEN', 403)), '仅订单本人可查看核销码，或订单不存在')
  assert.equal(verifyMessage(new ApiError('COMMON_NOT_FOUND', 404)), '核销码服务未开放或订单不存在，请稍后再试')
  assert.equal(verifyMessage(new ApiError('COMMON_DEPENDENCY_UNAVAILABLE', 503)), '服务暂不可用，请稍后重试')
  assert.equal(verifyMessage(new Error('PENDING_WRITE_CHANGED')), '上次获取核销码的结果尚未确认，请先重试')
  assert.equal(isDefiniteVerifyConflict(new ApiError('COMMON_CONFLICT', 409)), true)
  assert.equal(isDefiniteVerifyConflict(new ApiError('VERIFICATION_RISK_LOCKED', 409)), false)
  assert.equal(isDefiniteVerifyConflict(new ApiError('COMMON_CONFLICT', 500)), false)
})

test('UTC+8 display and the scenario guard are deterministic', () => {
  assert.equal(formatInstant('2026-10-06T09:20:00.000Z'), '2026-10-06 17:20:00（北京时间）')
  assert.equal(formatInstant(null), '—')
  assert.equal(isOrderVerifyScenario('locked'), true)
  assert.equal(isOrderVerifyScenario('frozen'), false)
})

// ---- preview 夹具通道：本地状态机模拟内核规则（设计验收不发网络请求）。

test('preview repository: a new code never expires and cannot be rotated by AUTO (45号)', async () => {
  let clock = Date.parse('2026-10-06T09:00:00.000Z')
  const repository = new PreviewOrderVerifyRepository('none', () => clock)
  const none = await repository.view(ORDER)
  assert.equal(none.status, 'NONE'); assert.equal(none.credentialVersion, '0')
  // INITIAL 仅无当前码：先按错误版本发 → 版本冲突；正确版本 → 取码成功，回执没有有效期。
  await assert.rejects(repository.issue(ORDER, '1', 'INITIAL'), /COMMON_CONFLICT/)
  const first = await repository.issue(ORDER, '0', 'INITIAL')
  assert.equal(first.credentialVersion, '1'); assert.ok(/^[0-9A-HJKMNP-TVWXYZ]{32}$/.test(first.code))
  assert.deepEqual([first.expiresAt, first.refreshAfter], [null, null])
  // 一年后仍是在用码：长期有效；INITIAL 与 AUTO 都被内核拒绝。
  clock += 365 * 24 * 3600 * 1000
  const later = await repository.view(ORDER)
  assert.equal(later.status, 'ACTIVE'); assert.equal(later.code, first.code); assert.equal(later.expiresAt, null)
  await assert.rejects(repository.issue(ORDER, '1', 'INITIAL'), /COMMON_CONFLICT/)
  await assert.rejects(repository.issue(ORDER, '1', 'AUTO'), /COMMON_CONFLICT/)
  // 内核仍认 MANUAL（滚动 60 秒最多 5 次，第 6 次 429）；页面不再调用，这里只钉住模拟与内核一致。
  for (let round = 0; round < 5; round++) {
    clock += 1000
    await repository.issue(ORDER, String(1 + round), 'MANUAL')
  }
  clock += 1000
  await assert.rejects(repository.issue(ORDER, '6', 'MANUAL'), (error: unknown) => error instanceof ApiError && error.code === 'COMMON_RATE_LIMITED')
  // 非订单号形状按同一失败路径拒绝。
  await assert.rejects(repository.view('not-an-id'), /COMMON_NOT_FOUND/)
})

test('preview scenarios: an expired legacy code rotates by AUTO, locked hides the code, invalidated reissues', async () => {
  const legacy = new PreviewOrderVerifyRepository('expired')
  const expired = await legacy.view(ORDER)
  assert.equal(expired.status, 'EXPIRED'); assert.equal(expired.code, null); assert.ok(expired.expiresAt)
  const renewed = await legacy.issue(ORDER, '1', 'AUTO')
  assert.equal(renewed.credentialVersion, '2'); assert.equal(renewed.expiresAt, null)
  assert.equal((await legacy.view(ORDER)).status, 'ACTIVE')
  const locked = new PreviewOrderVerifyRepository('locked', () => Date.parse('2026-10-06T09:00:00.000Z'))
  const lockedView = await locked.view(ORDER)
  assert.equal(lockedView.status, 'LOCKED'); assert.equal(lockedView.code, null); assert.ok(lockedView.lockedUntil)
  await assert.rejects(locked.issue(ORDER, '3', 'INITIAL'), (error: unknown) => error instanceof ApiError && error.code === 'VERIFICATION_RISK_LOCKED')
  const invalidated = new PreviewOrderVerifyRepository('invalidated')
  const view = await invalidated.view(ORDER)
  assert.equal(view.status, 'INVALIDATED'); assert.equal(view.code, null)
  // 改期后的新 epoch：INITIAL 重新取码。
  const reissued = await invalidated.issue(ORDER, '2', 'INITIAL')
  assert.equal(reissued.credentialVersion, '3')
})

// ---- 控制器：只读在用码、没有可用码时自动取码一次、失败后显式重试、未确认命令只按原命令重试。

type ScriptedDeps = OrderVerifyDeps & { issued: { orderId: string; version: string; kind: string }[]; retired: unknown[]; views: number }

function controllerHarness(script: { view: CredentialView; afterIssue?: CredentialView; viewError?: unknown; issueError?: unknown }) {
  const scope = new WorkspaceScope()
  scope.replace({ userId: '957001', workspace: 'consumer', merchantId: null, storeId: null })
  let pendingIssue: { expectedCredentialVersion: string; refreshKind: 'INITIAL' | 'AUTO' | 'MANUAL' } | null = null
  let retired = false
  let issuedOnce = false
  const deps: ScriptedDeps = {
    views: 0,
    issued: [],
    retired: [],
    async view(orderId) {
      deps.views++
      if (script.viewError) throw script.viewError
      return { ...(issuedOnce ? script.afterIssue ?? script.view : script.view), orderId } as CredentialView
    },
    async issue(orderId, expectedCredentialVersion, refreshKind) {
      deps.issued.push({ orderId, version: expectedCredentialVersion, kind: refreshKind })
      if (script.issueError) {
        if (isDefiniteVerifyConflict(script.issueError) && !retired) throw script.issueError
        throw script.issueError
      }
      pendingIssue = null
      issuedOnce = true
      return { orderId, credentialId: '910101001990002', credentialVersion: String(Number(expectedCredentialVersion) + 1),
        code: '4TBM8Q2XK7RN3WZH5JD9PF6VWSAYC2GE', issuedAt: '2026-10-06T09:15:00.000Z', expiresAt: null, refreshAfter: null }
    },
    pendingIssue: () => pendingIssue,
    retireConflict(orderId, error) {
      if (retired || !isDefiniteVerifyConflict(error)) throw new Error('UNCONFIRMED_WRITE')
      retired = true; deps.retired.push(error); pendingIssue = null
    },
  }
  // 模拟 ConsumerApi.write：发起写即挂起未确认命令，直到成功/退槽。
  const originalIssue = deps.issue
  deps.issue = async (orderId, version, kind) => {
    pendingIssue = { expectedCredentialVersion: version, refreshKind: kind }
    return originalIssue(orderId, version, kind)
  }
  const controller = new OrderVerifyController(deps, scope)
  return { controller, deps, scope }
}

const permanentView: CredentialView = { ...wireActive } as CredentialView
const noneView: CredentialView = { orderId: ORDER, credentialVersion: '0', status: 'NONE', code: null, expiresAt: null, refreshAfter: null, lockedUntil: null }
const invalidatedView: CredentialView = { orderId: ORDER, credentialVersion: '2', status: 'INVALIDATED', code: null, expiresAt: null, refreshAfter: null, lockedUntil: null }
const legacyExpiredView: CredentialView = { orderId: ORDER, credentialVersion: '1', status: 'EXPIRED', code: null,
  expiresAt: '2026-10-06T09:20:00.000Z', refreshAfter: '2026-10-06T09:20:00.000Z', lockedUntil: null }

test('controller: a live code is only read — no write is ever sent for ACTIVE (45号: no refresh)', async () => {
  const { controller, deps } = controllerHarness({ view: permanentView })
  await controller.load(ORDER)
  assert.equal(controller.getSnapshot().phase, 'ready')
  assert.equal(controller.getSnapshot().view!.code, permanentView.code)
  assert.deepEqual(deps.issued, [])
  assert.equal(deps.views, 1)
  // 显式重试入口对在用码同样什么都不发。
  await controller.issue()
  assert.deepEqual(deps.issued, [])
  controller.dispose()
})

test('controller: no usable code → obtained automatically once (INITIAL / AUTO for a legacy expiry / INITIAL after reschedule) and re-read', async () => {
  for (const [view, expected] of [[noneView, '0:INITIAL'], [legacyExpiredView, '1:AUTO'], [invalidatedView, '2:INITIAL']] as const) {
    const { controller, deps } = controllerHarness({ view, afterIssue: permanentView })
    await controller.load(ORDER)
    assert.deepEqual(deps.issued.map(entry => `${entry.version}:${entry.kind}`), [expected])
    // 成功后自动重读完整视图（no-store）展示新码，且不再触发第二次写。
    assert.equal(deps.views, 2)
    assert.equal(controller.getSnapshot().view!.code, permanentView.code)
    assert.equal(controller.getSnapshot().view!.status, 'ACTIVE')
    assert.equal(controller.getSnapshot().pending, null)
    assert.equal(controller.getSnapshot().notice, '')
    controller.dispose()
  }
})

test('controller: a failed automatic obtain surfaces the message, never loops, and retries the same command on request', async () => {
  const unavailable = controllerHarness({ view: noneView, issueError: new ApiError('COMMON_DEPENDENCY_UNAVAILABLE', 503) })
  await unavailable.controller.load(ORDER)
  assert.equal(unavailable.deps.issued.length, 1)
  assert.equal(unavailable.controller.getSnapshot().phase, 'ready')
  // 未知结果：原命令保留，页面给出「重试取码」；显式重试按原版本、原种类重发（同 X-Request-Id 语义）。
  assert.deepEqual(unavailable.controller.getSnapshot().pending, { expectedCredentialVersion: '0', refreshKind: 'INITIAL' })
  assert.equal(unavailable.controller.getSnapshot().notice, '服务暂不可用，请稍后重试')
  await unavailable.controller.issue()
  assert.deepEqual(unavailable.deps.issued.map(entry => `${entry.version}:${entry.kind}`), ['0:INITIAL', '0:INITIAL'])
  unavailable.controller.dispose()

  const limited = controllerHarness({ view: noneView, issueError: new ApiError('COMMON_RATE_LIMITED', 429) })
  await limited.controller.load(ORDER)
  assert.deepEqual(limited.controller.getSnapshot().pending, { expectedCredentialVersion: '0', refreshKind: 'INITIAL' })
  assert.equal(limited.controller.getSnapshot().notice, '操作太频繁，请稍后重试')
  limited.controller.dispose()
})

test('controller: a definite conflict retires the journal and reloads without a second automatic attempt', async () => {
  const conflict = controllerHarness({ view: noneView, issueError: new ApiError('COMMON_CONFLICT', 409) })
  await conflict.controller.load(ORDER)
  // 终局 409：退槽 + 重新读取，页面不再卡在「重试取码」；重读发现仍没有码也不会自动再发（避免循环）。
  assert.equal(conflict.deps.retired.length, 1)
  assert.equal(conflict.controller.getSnapshot().pending, null)
  assert.equal(conflict.deps.views, 2)
  assert.equal(conflict.deps.issued.length, 1)
  assert.match(conflict.controller.getSnapshot().notice, /核销码状态已变化/)
  // 此后由用户点「重新获取核销码」才会再发一次。
  await conflict.controller.issue()
  assert.equal(conflict.deps.issued.length, 2)
  conflict.controller.dispose()
})

test('controller fails closed on read errors and 401 routes to login state', async () => {
  const forbidden = controllerHarness({ view: permanentView, viewError: new ApiError('COMMON_FORBIDDEN', 403) })
  await forbidden.controller.load(ORDER)
  assert.equal(forbidden.controller.getSnapshot().phase, 'load-error')
  assert.equal(forbidden.controller.getSnapshot().notice, '仅订单本人可查看核销码，或订单不存在')
  const unauthorized = controllerHarness({ view: permanentView, viewError: new ApiError('COMMON_UNAUTHORIZED', 401) })
  await unauthorized.controller.load(ORDER)
  assert.equal(unauthorized.controller.getSnapshot().phase, 'unauthorized')
  forbidden.controller.dispose(); unauthorized.controller.dispose()
})

test('controller: a journaled command blocks any automatic issue and is retried as-is', async () => {
  const scope = new WorkspaceScope()
  scope.replace({ userId: '957001', workspace: 'consumer', merchantId: null, storeId: null })
  const calls: string[] = []
  let pending: { expectedCredentialVersion: string; refreshKind: 'MANUAL' } | null = { expectedCredentialVersion: '3', refreshKind: 'MANUAL' }
  const deps: ScriptedDeps = {
    views: 0, issued: [], retired: [],
    async view() { deps.views++; return noneView },
    async issue(orderId, version, kind) { calls.push(`${version}:${kind}`); pending = null; return decodeIssueReceipt(JSON.parse(JSON.stringify(wireReceipt))) },
    pendingIssue: () => pending,
    retireConflict() { throw new Error('UNCONFIRMED_WRITE') },
  }
  const controller = new OrderVerifyController(deps, scope)
  await controller.load(ORDER)
  controller.restore(ORDER)
  assert.deepEqual(controller.getSnapshot().pending, { expectedCredentialVersion: '3', refreshKind: 'MANUAL' })
  // 有未确认命令时不自动取码；issue() 退化为重试原操作（版本 3，而非视图版本 0）。
  assert.deepEqual(deps.issued, [])
  await controller.issue()
  assert.deepEqual(calls, ['3:MANUAL'])
  controller.dispose()
})

// ---- 真实 repository：经 ConsumerApi 白名单/会话门禁/幂等槽的 47号 §4 两条路由。

const sessionView = { userId: '957001', sessionId: '957101', audience: 'MINIAPP', expiresAt: '2099-01-01T00:00:00.000Z' }
const ok = (data: unknown) => ({ statusCode: 200, data: { code: 'SUCCESS', message: 'ok', data, traceId: 'test' } })
const failure = (statusCode: number, code: string) => ({ statusCode, data: { code, message: 'x', data: null, traceId: 'test' } })

function authenticatedApi(transport: (request: { method: string; path: string; data?: Record<string, unknown>; requestId?: string; headers: Record<string, string> }) => Promise<{ statusCode: number; data: unknown }>) {
  const values = new Map<string, unknown>()
  const store: LocalStore = { get: key => values.get(key), set: (key, value) => values.set(key, JSON.parse(JSON.stringify(value))), remove: key => { values.delete(key) } }
  store.set('pet.c.session.v1', { ...sessionView, accessToken: 'test-only', tokenType: 'Bearer' })
  const api = new ConsumerApi(transport, store, async () => randomUUID())
  return { api, restore: () => api.restore() }
}

test('real repository reads the view without query and posts the strict two-field body', async () => {
  const seen: { method: string; path: string; data?: Record<string, unknown>; requestId?: string; headers: Record<string, string> }[] = []
  const { api, restore } = authenticatedApi(async request => {
    seen.push({ method: request.method, path: request.path, data: request.data, requestId: request.requestId, headers: request.headers })
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    if (request.method === 'GET') return ok(JSON.parse(JSON.stringify(noneView)))
    return ok(JSON.parse(JSON.stringify(wireReceipt)))
  })
  await restore()
  const repository = new RealOrderVerifyRepository(api)
  const view = await repository.view(ORDER)
  assert.equal(view.status, 'NONE')
  assert.deepEqual([view.expiresAt, view.refreshAfter], [null, null])
  const read = seen.find(entry => entry.path === '/api/v1/c/orders/900101001990001/verification-code' && entry.method === 'GET')!
  assert.equal(read.data, undefined)           // GET 不带 query（带参 400）
  assert.equal(read.requestId, undefined)      // GET 无 X-Request-Id
  assert.ok(read.headers.Authorization!.startsWith('Bearer '))
  const receipt = await repository.issue(ORDER, '0', 'INITIAL')
  assert.equal(receipt.credentialVersion, '2')
  assert.deepEqual([receipt.expiresAt, receipt.refreshAfter], [null, null])
  const write = seen.find(entry => entry.method === 'POST')!
  assert.deepEqual(write.data, { expectedCredentialVersion: '0', refreshKind: 'INITIAL' }) // 严格 JSON 恰两键
  assert.match(write.requestId!, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
  assert.equal(write.headers['X-Request-Id'], write.requestId)
  // 成功后幂等槽清空。
  assert.equal(repository.pendingIssue(ORDER), null)
})

test('real repository journals the write, replays the same key, and rejects changed payloads', async () => {
  const writes: { requestId: string }[] = []
  let attempts = 0
  const { api, restore } = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    if (request.method === 'GET') return ok(JSON.parse(JSON.stringify(noneView)))
    writes.push({ requestId: request.requestId! }); attempts++
    if (attempts === 1) throw new Error('test-only lost ACK after real commit')
    return ok(JSON.parse(JSON.stringify(wireReceipt)))
  })
  await restore()
  const repository = new RealOrderVerifyRepository(api)
  await assert.rejects(repository.issue(ORDER, '0', 'INITIAL'), /lost ACK/)
  // 未确认结果：槽内保留原命令；异参（版本变化）不允许换 payload 重试。
  assert.deepEqual(repository.pendingIssue(ORDER), { expectedCredentialVersion: '0', refreshKind: 'INITIAL' })
  await assert.rejects(repository.issue(ORDER, '1', 'INITIAL'), /PENDING_WRITE_CHANGED/)
  // 同参重试复用同一 X-Request-Id（五元组幂等）；成功后槽清空。
  await repository.issue(ORDER, '0', 'INITIAL')
  assert.equal(writes.length, 2)
  assert.equal(writes[1]!.requestId, writes[0]!.requestId)
  assert.equal(repository.pendingIssue(ORDER), null)
})

test('real repository retires the journaled command on a definite 409 with proof only', async () => {
  let attempts = 0
  const { api, restore } = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    if (request.method === 'GET') return ok(JSON.parse(JSON.stringify(noneView)))
    attempts++
    return failure(409, attempts === 1 ? 'COMMON_CONFLICT' : 'VERIFICATION_BLOCKED_BY_REFUND')
  })
  await restore()
  const repository = new RealOrderVerifyRepository(api)
  const conflict = await repository.issue(ORDER, '0', 'INITIAL').catch(error => error)
  assert.ok(conflict instanceof ApiError && conflict.code === 'COMMON_CONFLICT')
  // 未经该错误实例（无证据）不得退槽。
  assert.throws(() => repository.retireConflict(ORDER, new ApiError('COMMON_CONFLICT', 409)), /UNCONFIRMED_WRITE/)
  repository.retireConflict(ORDER, conflict)
  assert.equal(repository.pendingIssue(ORDER), null)
  // 退槽后可按新版本重发（新 UUID 新命令）。
  const blocked = await repository.issue(ORDER, '1', 'INITIAL').catch(error => error)
  assert.ok(blocked instanceof ApiError && blocked.code === 'VERIFICATION_BLOCKED_BY_REFUND')
  // 退款单 409 同为终局：可凭证据退槽。
  repository.retireConflict(ORDER, blocked)
  assert.equal(repository.pendingIssue(ORDER), null)
})

test('real repository surfaces the switched-off route and dependency failures as-is', async () => {
  const switchedOff = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    return failure(404, 'COMMON_NOT_FOUND') // 路由未挂载（开关默认关）
  })
  await switchedOff.restore()
  const missing = await new RealOrderVerifyRepository(switchedOff.api).view(ORDER).catch(error => error)
  assert.ok(missing instanceof ApiError && missing.statusCode === 404)
  const degraded = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    return failure(503, 'COMMON_DEPENDENCY_UNAVAILABLE')
  })
  await degraded.restore()
  const unavailable = await new RealOrderVerifyRepository(degraded.api).view(ORDER).catch(error => error)
  assert.ok(unavailable instanceof ApiError && unavailable.statusCode === 503)
  // 视图回执不回显路径订单号 → 解码失败关闭。
  const mismatched = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    return ok({ ...wireActive, orderId: '900101001990999' })
  })
  await mismatched.restore()
  const rejected = await new RealOrderVerifyRepository(mismatched.api).view(ORDER).catch(error => error)
  assert.ok(/INVALID_RESPONSE/.test(String((rejected as Error)?.message)))
})

test('status hint for the C-004 gap keeps the entry honest (no invented order fields)', () => {
  // 页面仅核销码视图：不出现任何订单服务/门店/金额字段（订单详情属 C-004 后续切片）。
  const hints = Object.values(statusHints).join('')
  for (const status of credentialStatuses) assert.ok(status in statusLabels)
  assert.ok(!/门店|服务名|金额/.test(hints))
})
