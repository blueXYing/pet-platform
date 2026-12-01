// 核销码（47号 §4 C 端凭证路由 + 45号 2026-12-01：核销码长期有效、只以二维码出示、不提供刷新）。
// 本文件是核销码 C 端投影契约口径的唯一替换点，字段事实全部来自契约与后端实现：
// - GET /api/v1/c/orders/{orderId}/verification-code 完整视图恰七键：
//   orderId/credentialVersion/status(NONE|ACTIVE|EXPIRED|INVALIDATED|LOCKED)/code?/expiresAt?/
//   refreshAfter?/lockedUntil?；仅 ACTIVE 回显码。45号：长期有效的码 expiresAt 与 refreshAfter
//   为 null；只有历史上带 5 分钟有效期的旧码两值仍在（ACTIVE 尚可用 / EXPIRED 已过期），且
//   refreshAfter=expiresAt。时间一律 appendInstant(3) —— UTC 毫秒 ISO 串。GET 不带任何 query 参数。
// - POST 同路径签发：严格 JSON {expectedCredentialVersion, refreshKind}。页面只在没有可用码时
//   自动发起——NONE/INVALIDATED 用 INITIAL，历史旧码已过期用 AUTO；ACTIVE（长期有效）没有任何
//   写操作。内核仍认 MANUAL（滚动 60 秒最多 5 次），页面不再调用。版本不匹配 409
//   COMMON_CONFLICT。成功回执恰七键，首次与幂等重放均 200。X-Request-Id 终端 UUID，五元组幂等。
// - 码为 160bit 随机源的 32 位 base32 变体字母数字串（字母表 0-9A-HJKMNP-TVWXYZ，无 I/L/O/U）。
// - GET/POST 均 no-store；页面不缓存码、不在任何日志输出码。顾客端不展示文字码，只画二维码
//   （shared/verification-qr，47号 §6）；订单详情页的核销码区块是唯一入口。
// 订单读取：10号 §3.7 GET /api/v1/c/orders/{orderId}。核销码区块只展示码视图本身，不虚构订单字段。

import { ApiError } from '../../shared/request'
import type { WorkspaceScope } from '../../shared/workspace'
import { object } from '../../shared/consumer-api'

export type CredentialStatus = 'NONE' | 'ACTIVE' | 'EXPIRED' | 'INVALIDATED' | 'LOCKED'
export const credentialStatuses: readonly CredentialStatus[] = ['NONE', 'ACTIVE', 'EXPIRED', 'INVALIDATED', 'LOCKED']
export const isCredentialStatus = (value?: string): value is CredentialStatus =>
  (credentialStatuses as readonly string[]).includes(value || '')

export type RefreshKind = 'INITIAL' | 'AUTO' | 'MANUAL'
export const refreshKinds: readonly RefreshKind[] = ['INITIAL', 'AUTO', 'MANUAL']

export type CredentialView = Readonly<{
  orderId: string
  credentialVersion: string
  status: CredentialStatus
  code: string | null
  /** 45号：长期有效为 null；历史旧码（5 分钟有效期）带截止时间。 */
  expiresAt: string | null
  refreshAfter: string | null
  lockedUntil: string | null
}>

export type IssueReceipt = Readonly<{
  orderId: string
  credentialId: string
  credentialVersion: string
  code: string
  issuedAt: string
  expiresAt: string | null
  refreshAfter: string | null
}>

/** POST 幂等槽里的未确认命令参数（ConsumerApi.write 日志复原用）。 */
export type PendingIssue = Readonly<{ expectedCredentialVersion: string; refreshKind: RefreshKind }>

const idPattern = /^[1-9][0-9]{0,18}(?![\s\S])/
export const isOrderId = (value: string) => idPattern.test(value) && BigInt(value) <= 9223372036854775807n
const version = (value: unknown): string => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})(?![\s\S])/.test(value) ? value : fail()
// 后端 CredentialProtection 字母表：0123456789ABCDEFGHJKMNPQRSTVWXYZ（无 I/L/O/U），32 位。
const credentialCode = (value: unknown): string => typeof value === 'string' && /^[0-9A-HJKMNP-TVWXYZ]{32}(?![\s\S])/.test(value) ? value : fail()
// appendInstant(3)：UTC 毫秒精度 ISO 串，且必须是可往返的规范形式（aftersale instant 同口径）。
const instant = (v: unknown): string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v ? v : fail()

function fail(): never { throw new Error('INVALID_RESPONSE') }
/** 严格 exact-key：只允许契约键集合，未知键失败关闭（沿 coupon-points/aftersale 惯例）。 */
function exact(value: unknown, keys: readonly string[]): Record<string, any> {
  const v = object(value)
  const expected = [...keys].sort().join(',')
  if (Object.keys(v).sort().join(',') !== expected) fail()
  return v
}
const nullable = <T>(v: unknown, decode: (v: unknown) => T): T | null => v === null ? null : decode(v)

/** GET 完整视图解码：仅 ACTIVE 回显码；refreshAfter=expiresAt（47号）；LOCKED 必带 lockedUntil。 */
export function decodeCredentialView(value: unknown): CredentialView {
  const v = exact(value, ['code', 'credentialVersion', 'expiresAt', 'lockedUntil', 'orderId', 'refreshAfter', 'status'])
  const status = v.status
  if (!isCredentialStatus(typeof status === 'string' ? status : undefined)) fail()
  const code = v.code === null ? null : credentialCode(v.code)
  // 仅 ACTIVE 回显码；其余状态码字段必须为 null（服务端 plain 仅 ACTIVE 输出）。
  if ((status === 'ACTIVE') !== (code !== null)) fail()
  const expiresAt = nullable(v.expiresAt, instant), refreshAfter = nullable(v.refreshAfter, instant)
  // 45号：长期有效的码两键同为 null；历史旧码两键同在且相等。没有在用码的状态（NONE/INVALIDATED）不带时间，
  // EXPIRED 只可能是历史旧码，必带旧截止。
  if ((expiresAt === null) !== (refreshAfter === null)) fail()
  if (expiresAt !== refreshAfter) fail()
  if ((status === 'NONE' || status === 'INVALIDATED') && expiresAt !== null) fail()
  if (status === 'EXPIRED' && expiresAt === null) fail()
  const lockedUntil = nullable(v.lockedUntil, instant)
  if (status === 'LOCKED' && lockedUntil === null) fail()
  const orderId = isOrderId(typeof v.orderId === 'string' ? v.orderId : '') ? v.orderId as string : fail()
  return { orderId, credentialVersion: version(v.credentialVersion), status, code, expiresAt, refreshAfter, lockedUntil }
}

/** POST 成功回执解码（首次与幂等重放同形，均 200）；长期有效的码两键为 null。 */
export function decodeIssueReceipt(value: unknown): IssueReceipt {
  const v = exact(value, ['code', 'credentialId', 'credentialVersion', 'expiresAt', 'issuedAt', 'orderId', 'refreshAfter'])
  const orderId = isOrderId(typeof v.orderId === 'string' ? v.orderId : '') ? v.orderId as string : fail()
  const expiresAt = nullable(v.expiresAt, instant), refreshAfter = nullable(v.refreshAfter, instant)
  if ((expiresAt === null) !== (refreshAfter === null)) fail()
  if (expiresAt !== refreshAfter) fail()
  return { orderId, credentialId: isOrderId(typeof v.credentialId === 'string' ? v.credentialId : '') ? v.credentialId as string : fail(),
    credentialVersion: version(v.credentialVersion), code: credentialCode(v.code),
    issuedAt: instant(v.issuedAt), expiresAt, refreshAfter }
}

export const statusLabels: Record<CredentialStatus, string> = {
  NONE: '尚未生成',
  ACTIVE: '有效',
  EXPIRED: '已过期',
  INVALIDATED: '已失效',
  LOCKED: '已锁定',
}
export const statusHints: Record<CredentialStatus, string> = {
  NONE: '正在为该订单获取核销码。',
  ACTIVE: '到店向商家出示二维码即可核销。核销码长期有效，订单核销后失效；订单退款或改期后会自动失效。',
  EXPIRED: '核销码已过期，正在重新获取。',
  INVALIDATED: '订单改期后原核销码即失效，正在获取新码。',
  LOCKED: '因多次无效尝试触发安全锁定，锁定期内不显示核销码；到期自动解除后重新获取。',
}

/** 45号：没有可用码时页面自动取码的种类（INITIAL 仅无当前码，AUTO 仅历史旧码已过期）；
 *  ACTIVE 的码长期有效，没有刷新；LOCKED 不可签发。 */
export function actionFor(status: CredentialStatus): RefreshKind | null {
  if (status === 'NONE' || status === 'INVALIDATED') return 'INITIAL'
  if (status === 'EXPIRED') return 'AUTO'
  return null
}

/** 这些 409 对该 payload 是终局拒绝（版本/资格/退款单事实不会回退），可退幂等槽后重新读取。 */
export function isDefiniteVerifyConflict(error: unknown): boolean {
  return error instanceof ApiError && error.statusCode === 409
    && ['COMMON_CONFLICT', 'VERIFICATION_BLOCKED_BY_REFUND', 'VERIFICATION_ALREADY_DONE', 'VERIFICATION_NOT_ALLOWED'].includes(error.code)
}

/** 页面错误文案（47号 §4 + 12号错误码；403 同时覆盖未知订单的防探测语义）。 */
export function verifyMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.statusCode === 401) return '登录已失效，请重新登录后查看'
    if (error.code === 'VERIFICATION_BLOCKED_BY_REFUND') return '该订单已创建退款单，核销码不可用'
    if (error.code === 'VERIFICATION_ALREADY_DONE') return '该订单已核销完成，无需再出示核销码'
    if (error.code === 'VERIFICATION_NOT_ALLOWED') return '当前订单状态不支持核销码（需已支付待服务且未核销）'
    if (error.code === 'VERIFICATION_RISK_LOCKED') return '多次无效尝试已触发安全锁定，暂时无法获取核销码，请稍后重试'
    if (error.code === 'COMMON_RATE_LIMITED') return '操作太频繁，请稍后重试'
    if (error.code === 'COMMON_CONFLICT') return '核销码状态已变化（可能已改期），请重新进入查看'
    if (error.code === 'IDEMPOTENCY_KEY_CONFLICT') return '上次操作参数已变化，请重新进入后再试'
    if (error.statusCode === 403) return '仅订单本人可查看核销码，或订单不存在'
    if (error.statusCode === 404) return '核销码服务未开放或订单不存在，请稍后再试'
    if (error.statusCode === 400) return '请求无效，请稍后重试'
    if (error.statusCode === 429) return '操作太频繁，请稍后重试'
    if (error.statusCode === 503) return '服务暂不可用，请稍后重试'
  }
  if (error instanceof Error && error.message === 'PENDING_WRITE_CHANGED') return '上次获取核销码的结果尚未确认，请先重试'
  if (error instanceof Error && error.message === 'INVALID_RESPONSE') return '服务返回异常，请稍后重试'
  return '结果尚未确认，请重试'
}

/** UTC ISO 串 → 北京时间展示（设备时区不作假设，aftersale formatTime 同口径）。 */
export function formatInstant(value: string | null): string {
  if (value === null) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') + '（北京时间）'
}

// ---- preview=1 设计验收通道（本地夹具，不发任何网络请求） ----

export type OrderVerifyScenario = 'active' | 'none' | 'expired' | 'invalidated' | 'locked'
export const isOrderVerifyScenario = (value?: string): value is OrderVerifyScenario =>
  ['active', 'none', 'expired', 'invalidated', 'locked'].includes(value || '')

const PREVIEW_ORDER = '900101001990001'
const previewCode = (seed: number) => {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  let state = (seed * 2654435761) >>> 0
  let text = ''
  for (let index = 0; index < 32; index++) { state = (state * 1664525 + 1013904223) >>> 0; text += alphabet[state % 32] }
  return text
}

/** 内核规则的 preview 模拟（45号：新取的码长期有效；只有场景预设的历史旧码会按时间过期），供设计验收与单测共用。 */
export class PreviewOrderVerifyRepository {
  private current: CredentialView
  private manualLog: number[] = []
  private sequence = 0
  constructor(scenario: OrderVerifyScenario = 'active', private now: () => number = Date.now) {
    const base = this.now()
    const at = (offsetMs: number) => new Date(base + offsetMs).toISOString()
    const order = PREVIEW_ORDER
    if (scenario === 'locked') this.current = { orderId: order, credentialVersion: '3', status: 'LOCKED', code: null, expiresAt: null, refreshAfter: null, lockedUntil: at(600000) }
    else if (scenario === 'invalidated') this.current = { orderId: order, credentialVersion: '2', status: 'INVALIDATED', code: null, expiresAt: null, refreshAfter: null, lockedUntil: null }
    // expired：一张历史旧码（带 5 分钟有效期且已过期），用来验收自动换码。
    else if (scenario === 'expired') this.current = { orderId: order, credentialVersion: '1', status: 'EXPIRED', code: null, expiresAt: at(-60000), refreshAfter: at(-60000), lockedUntil: null }
    else if (scenario === 'none') this.current = { orderId: order, credentialVersion: '0', status: 'NONE', code: null, expiresAt: null, refreshAfter: null, lockedUntil: null }
    else this.current = { orderId: order, credentialVersion: '1', status: 'ACTIVE', code: previewCode(7), expiresAt: null, refreshAfter: null, lockedUntil: null }
  }
  async view(orderId: string): Promise<CredentialView> {
    if (!isOrderId(orderId)) throw new ApiError('COMMON_NOT_FOUND', 404)
    // 只有带截止时间的旧码会随真实时钟变成 EXPIRED；锁定期满解除锁定。
    const now = this.now()
    let status = this.current.status
    const legacyExpired = this.current.expiresAt !== null && now >= Date.parse(this.current.expiresAt)
    if (status === 'ACTIVE' && legacyExpired) status = 'EXPIRED'
    if (status === 'LOCKED' && this.current.lockedUntil !== null && now >= Date.parse(this.current.lockedUntil)) {
      status = this.current.code === null ? 'NONE' : legacyExpired ? 'EXPIRED' : 'ACTIVE'
    }
    const code = status === 'ACTIVE' ? this.current.code : null
    return { ...this.current, status, code }
  }
  async issue(orderId: string, expectedCredentialVersion: string, refreshKind: RefreshKind): Promise<IssueReceipt> {
    const current = await this.view(orderId)
    const now = this.now()
    if (current.status === 'LOCKED') throw new ApiError('VERIFICATION_RISK_LOCKED', 409)
    if (current.credentialVersion !== expectedCredentialVersion) throw new ApiError('COMMON_CONFLICT', 409)
    if (refreshKind === 'INITIAL' && current.status !== 'NONE' && current.status !== 'INVALIDATED') throw new ApiError('COMMON_CONFLICT', 409)
    if (refreshKind === 'AUTO' && current.status !== 'EXPIRED') throw new ApiError('COMMON_CONFLICT', 409)
    if (refreshKind === 'MANUAL') {
      this.manualLog = this.manualLog.filter(time => now - time < 60000)
      if (this.manualLog.length >= 5) throw new ApiError('COMMON_RATE_LIMITED', 429)
      this.manualLog.push(now)
    }
    const receipt: IssueReceipt = { orderId: current.orderId, credentialId: String(9100000000000000 + ++this.sequence),
      credentialVersion: String(Number(current.credentialVersion) + 1), code: previewCode(11 + this.sequence),
      issuedAt: new Date(now).toISOString(), expiresAt: null, refreshAfter: null }
    this.current = { orderId: current.orderId, credentialVersion: receipt.credentialVersion, status: 'ACTIVE', code: receipt.code, expiresAt: null, refreshAfter: null, lockedUntil: null }
    return receipt
  }
  pendingIssue(): PendingIssue | null { return null }
  retireConflict(): void { /* preview 无幂等槽 */ }
}

// ---- 页面控制器（订单详情页核销码区块 + 核销码直连页；45号：没有可用码时自动取码，不提供刷新） ----

export type OrderVerifyDeps = {
  view(orderId: string): Promise<CredentialView>
  issue(orderId: string, expectedCredentialVersion: string, refreshKind: RefreshKind): Promise<IssueReceipt>
  pendingIssue(orderId: string): PendingIssue | null
  retireConflict(orderId: string, error: unknown): void
}

export type OrderVerifyState = Readonly<{
  phase: 'idle' | 'loading' | 'ready' | 'load-error' | 'unauthorized'
  orderId: string | null
  view: CredentialView | null
  busy: boolean
  pending: PendingIssue | null
  notice: string
}>

const initialState = (): OrderVerifyState => ({ phase: 'idle', orderId: null, view: null, busy: false, pending: null, notice: '' })

export class OrderVerifyController {
  private state = initialState()
  private listeners = new Set<() => void>()
  private active = true
  private epoch = 0
  private reads = 0
  private unsubscribe: () => void
  constructor(private deps: OrderVerifyDeps, private scope: WorkspaceScope) {
    this.unsubscribe = scope.subscribe(() => { this.epoch++; this.reads++; this.publish(initialState()) })
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish(state: OrderVerifyState) { if (!this.active) return; this.state = Object.freeze(state); this.listeners.forEach(listener => listener()) }
  private live(epoch: number) { return this.active && epoch === this.epoch }
  /** 读取完整视图；401 进未登录态，其余失败关闭为 load-error。
   *  45号：读到没有可用码（NONE/INVALIDATED，或历史旧码已过期）时自动取码一次，成功后重读；有未确认
   *  命令时不自动发新命令（23号 §5：未知结果只按原命令显式重试）。 */
  async load(orderId: string) {
    if (!this.active || this.state.busy || !isOrderId(orderId)) return
    const epoch = this.epoch, run = ++this.reads
    this.publish({ ...this.state, phase: 'loading', notice: '' })
    try {
      const view = await this.deps.view(orderId)
      if (!this.live(epoch) || run !== this.reads) return
      const pending = this.deps.pendingIssue(orderId)
      this.publish({ ...this.state, phase: 'ready', orderId, view, pending, notice: '' })
      const kind = actionFor(view.status)
      if (!pending && kind) await this.obtain(orderId, view.credentialVersion, kind)
    } catch (error) {
      if (!this.live(epoch) || run !== this.reads) return
      this.publish({ ...this.state, phase: this.phaseOf(error), orderId, view: null, pending: null, notice: verifyMessage(error) })
    }
  }
  /** 自动取码失败后的显式重试入口：有在用码时什么都不做；有未确认命令时按原命令重试。 */
  async issue() {
    if (this.state.pending) return this.retry()
    const view = this.state.view
    if (!view || this.state.phase !== 'ready' || this.state.busy) return
    const kind = actionFor(view.status)
    if (kind) await this.obtain(this.state.orderId!, view.credentialVersion, kind)
  }
  /** 重试未确认的原操作（同 X-Request-Id、同 payload）。 */
  async retry() {
    const pending = this.state.pending
    if (!pending || !this.state.orderId || this.state.busy) return
    await this.obtain(this.state.orderId, pending.expectedCredentialVersion, pending.refreshKind)
  }
  private async obtain(orderId: string, expectedCredentialVersion: string, refreshKind: RefreshKind) {
    const epoch = this.epoch
    this.reads++
    this.publish({ ...this.state, busy: true, notice: '' })
    try {
      await this.deps.issue(orderId, expectedCredentialVersion, refreshKind)
      if (!this.live(epoch)) return
      this.publish({ ...this.state, busy: false, pending: this.deps.pendingIssue(orderId), notice: '' })
      await this.reload(orderId) // 成功后重读完整视图展示新码（GET no-store）；重读不再触发自动取码
    } catch (error) {
      if (!this.live(epoch)) return
      // 终局 409 可解锁重试（退幂等槽后重新读取）；429/锁占用/未知结果保留原命令继续重试原操作。
      let rejected = false
      if (isDefiniteVerifyConflict(error)) {
        try { this.deps.retireConflict(orderId, error); rejected = true } catch { rejected = false }
      }
      const unauthorized = error instanceof ApiError && error.statusCode === 401
      this.publish({ ...this.state, busy: false,
        pending: rejected || unauthorized ? null : this.deps.pendingIssue(orderId),
        ...(unauthorized ? { phase: 'unauthorized' as const, view: null, orderId: null } : {}),
        notice: verifyMessage(error) })
      if (rejected && this.live(epoch)) await this.reload(orderId)
    }
  }
  private async reload(orderId: string) {
    const epoch = this.epoch, run = ++this.reads
    try {
      const view = await this.deps.view(orderId)
      if (!this.live(epoch) || run !== this.reads) return
      this.publish({ ...this.state, phase: 'ready', view, pending: this.deps.pendingIssue(orderId) })
    } catch (error) {
      if (!this.live(epoch) || run !== this.reads) return
      this.publish({ ...this.state, phase: this.phaseOf(error), view: null, pending: null, notice: verifyMessage(error) })
    }
  }
  /** 页面挂载时恢复未确认命令（仅提示 + 重试入口，不自动发送）。 */
  restore(orderId: string) {
    if (!this.active || this.state.busy) return
    const pending = this.deps.pendingIssue(orderId)
    if (pending) this.publish({ ...this.state, pending, notice: '上次获取核销码的结果未确认，请重试' })
  }
  private phaseOf(error: unknown): OrderVerifyState['phase'] {
    return error instanceof ApiError && error.statusCode === 401 ? 'unauthorized' : 'load-error'
  }
  dispose() { this.active = false; this.epoch++; this.unsubscribe(); this.listeners.clear() }
}
