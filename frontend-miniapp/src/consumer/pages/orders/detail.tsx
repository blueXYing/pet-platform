import { Button, Text, View } from '@tarojs/components'
import Taro, { useDidShow, useRouter } from '@tarojs/taro'
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { useWorkspace } from '../../../shared/workspace-react'
import { consumerApi } from '../../../shared/consumer-runtime'
import { switchConsumerTab } from '../../components/navigation/switch'
import { SubpageHeader, SubpageHeaderSpacer } from '../../components/navigation/subpage-header'
import { ConsumerPageLayout } from '../../components/page-layout'
// ARCH-005 分工：本页不触碰订单原始事实字段（orderStage/paymentStatus/verificationStatus/
// refund*/afterSaleStatus），事实→展示的推导（文案映射/空值占位/按钮可见性/缺核销码说明）
// 全部委托 src/consumer/orders/model.ts（orderStatusBadge/orderFactRows/enabledActionLabels/
// verifyAbsenceNotice）；页面只消费现成展示值与非事实字段（订单号/金额/预约时间窗）。
import {
  appointmentWindow, canShowVerifyBlock, orderFactRows, orderReadMessage, orderStatusBadge,
  paymentResultNotice, paymentResultSettled, verifyAbsenceNotice, PreviewOrderReadRepository, type OrderDetailView,
} from '../../orders/model'
import { canApplyRefundEntry } from '../../orders/refund'
import { canRescheduleEntry } from '../../orders/reschedule'
// REV-001 评价入口：仅凭服务端 actions.canReview（§3.7 事实字段）挂载，40/40/20 口径页面归 review.ts。
import { canReviewEntry } from '../../orders/review'
import { RealOrderReadRepository, isOrderReadUnauthorized } from '../../orders/repository'
// 支付发起入口（booking 切片）：仅凭服务端 OrderActions.canPay（§3.7 #123）挂载，不推导业务真相。
import { canInitiatePayment } from '../../booking/model'
// 「去支付」直接拉起微信支付（43 号裁决 2026-11-27）：支付窗口结束后本页向服务端做一次
// 支付结果确认（10号 §3.6.1，微信官方路线：前端回调后调商户查单接口，服务端向渠道查单）。
import { usePayLaunch } from '../../booking/use-pay-launch'
import { PAY_CONFIRMING_HINT, PAY_CONFIRM_FAILED_HINT, PAY_UNCONFIRMED_HINT, paymentConfirmationSettled } from '../../orders/payment-confirm'
import {
  OrderVerifyController, PreviewOrderVerifyRepository, actionFor,
  formatInstant, isOrderId, isOrderVerifyScenario, statusHints, statusLabels,
  type OrderVerifyScenario,
} from '../../order-verify/model'
import { RealOrderVerifyRepository } from '../../order-verify/repository'
// 核销二维码（47号 §6 / 45号，2026-12-01）：核销码只以二维码出示，商家端扫码后填入同一条核销命令。
import { verificationQrPayload } from '../../../shared/verification-qr'
import { VerificationQrCanvas } from '../../components/verification-qr'
import './orders.css'

// C-004 切片：订单详情（只读 + 核销码主入口）。契约 10号 §3.7 + 11号 OrderDetailData：字段
// 全量只读呈现（UI 按服务端返回的 actions 决定入口，不推导业务真相）；核销码区块仅在
// actions.canShowVerificationCode=true 时呈现，复用 #116 的控制器/仓库（OrderVerifyController +
// Real/PreviewOrderVerifyRepository，47号 §4）。45号（2026-12-01）：核销码长期有效、只以二维码
// 出示、没有刷新按钮；没有可用码时自动取码一次。已核销信息按契约字段（verificationStatus/
// verifiedAt）展示；核销操作人不在契约内，不显示（PR 登记）。
// #116 的 order-verify 页只留给开发联调壳（consumer/pages/shell），本页不再有入口。preview=1 走
// 本地夹具（orderId 取夹具单；scenario 透传核销码本地模拟）；真实模式走 §3.7 接口。
type Phase = 'loading' | 'ready' | 'invalid' | 'expired' | 'load-error'

export default function OrderDetailPage() {
  const route = useRouter()
  const preview = route.params.preview === '1'
  const scenario: OrderVerifyScenario = isOrderVerifyScenario(route.params.scenario) ? route.params.scenario : 'active'
  const orderId = route.params.orderId || ''
  // 支付窗口关闭后从别的页面跳进来（预约弹层 / 兜底支付页）：进入即回查支付结果。
  const confirmOnMount = !preview && route.params.paySubmitted === '1'
  const { revision } = useWorkspace(preview ? 'preview' : 'real')
  return <DetailScreen key={revision} preview={preview} scenario={scenario} orderId={orderId} confirmOnMount={confirmOnMount} />
}

function DetailScreen({ preview, scenario, orderId, confirmOnMount }: {
  preview: boolean; scenario: OrderVerifyScenario; orderId: string; confirmOnMount: boolean
}) {
  const { scope } = useWorkspace(preview ? 'preview' : 'real')
  // preview 在页面生命周期内不变：真实模式才有支付结果确认（预览仓库没有真实支付）。
  const [realRepository] = useState(() => preview ? null : new RealOrderReadRepository(consumerApi))
  const [repository] = useState(() => preview ? new PreviewOrderReadRepository('normal') : new RealOrderReadRepository(consumerApi))
  const [phase, setPhase] = useState<Phase>(isOrderId(orderId) ? 'loading' : 'invalid')
  const [detail, setDetail] = useState<OrderDetailView | null>(null)
  const [notice, setNotice] = useState('')
  // 43 号裁决：「去支付」单击即建支付单并拉起微信支付；支付窗口结束后留在本页。
  const { launching: payLaunching, launch: launchPay } = usePayLaunch(preview)
  // 支付结果确认（2026-12-02 产品负责人裁决：付完点「返回商家」要立刻响应，不要前端循环读）：
  // 微信官方路线——支付窗口结束后调一次商户查单接口，服务端向渠道查单并当场把结果应用到订单。
  const [payConfirm, setPayConfirm] = useState<'idle' | 'confirming' | 'unconfirmed' | 'failed'>('idle')
  const confirmRun = useRef(0)
  const mounted = useRef(true)
  const sequence = useRef(0)
  const [platformInfo] = useState(() => Taro.getWindowInfo())
  const unit = platformInfo.windowWidth / 402
  const style = { '--ord-status-top': `${platformInfo.statusBarHeight || 0}px`, '--ord-unit': `${unit}px` } as CSSProperties

  /** 读一次订单。silent=true 供静默重读用：不切 loading 态、不清提示，页面不闪；返回读到的订单。 */
  async function load(target = orderId, options: { silent?: boolean } = {}): Promise<OrderDetailView | null> {
    if (!isOrderId(target)) { if (!options.silent) setPhase('invalid'); return null }
    const currentRevision = scope.revision
    const current = ++sequence.current
    if (!options.silent) setNotice('')
    if (preview) {
      if (!options.silent) setPhase('loading')
      try {
        const result = await scope.run(undefined, () => repository.detail(target))
        if (!mounted.current || current !== sequence.current || currentRevision !== scope.revision) return null
        setDetail(result); if (!options.silent) setPhase('ready')
        return result
      } catch (error) {
        if (!options.silent && mounted.current && current === sequence.current && currentRevision === scope.revision) { setNotice(orderReadMessage(error)); setPhase('load-error') }
        return null
      }
    }
    if (!scope.current) { try { await consumerApi.restore() } catch { /* 未登录，走下方登录引导 */ } }
    if (current !== sequence.current || currentRevision !== scope.revision) return null
    if (!scope.current || scope.current.workspace !== 'consumer') { if (!options.silent) setPhase('expired'); return null }
    if (!options.silent) setPhase('loading')
    try {
      const result = await scope.run(undefined, () => repository.detail(target))
      if (!mounted.current || current !== sequence.current || currentRevision !== scope.revision) return null
      setDetail(result); if (!options.silent) setPhase('ready')
      return result
    } catch (error) {
      if (options.silent || !mounted.current || current !== sequence.current || currentRevision !== scope.revision) return null
      setNotice(orderReadMessage(error))
      setPhase(isOrderReadUnauthorized(error) ? 'expired' : 'load-error')
      return null
    }
  }
  /**
   * 支付结果确认：调一次服务端查单（10号 §3.6.1），用返回的订单详情刷新页面；已出结果就按服务端
   * 状态提示，未确认/查询失败则给提示与「重新查询」，不本地推断支付结果。
   */
  async function confirmPayment() {
    const run = ++confirmRun.current
    if (realRepository === null) return
    setPayConfirm('confirming')
    const currentRevision = scope.revision
    if (!scope.current) { try { await consumerApi.restore() } catch { /* 未登录，走下方登录引导 */ } }
    if (!mounted.current || run !== confirmRun.current) return
    if (!scope.current || scope.current.workspace !== 'consumer') { setPayConfirm('idle'); setPhase('expired'); return }
    try {
      const receipt = await scope.run(undefined, () => realRepository.confirmPayment(orderId))
      if (!mounted.current || run !== confirmRun.current || currentRevision !== scope.revision) return
      setDetail(receipt.detail)
      setPayConfirm(paymentConfirmationSettled(receipt.confirmation) ? 'idle' : 'unconfirmed')
      const message = paymentResultNotice(receipt.detail)
      if (message) void Taro.showToast({ title: message, icon: 'none', duration: 2500 }).catch(() => undefined)
    } catch (error) {
      if (!mounted.current || run !== confirmRun.current || currentRevision !== scope.revision) return
      if (isOrderReadUnauthorized(error)) { setPayConfirm('idle'); setPhase('expired'); return }
      setPayConfirm('failed')
    }
  }
  useEffect(() => {
    mounted.current = true
    void (async () => {
      const first = await load()
      // 从支付流程跳进来的：首读仍是待付款才开始确认（已在别的入口拿到结果的不重复提示）。
      if (first !== null && confirmOnMount && !preview && !paymentResultSettled(first)) void confirmPayment()
    })()
    return () => { mounted.current = false; confirmRun.current++ }
  }, [])
  useDidShow(() => { if (phase === 'ready') void load() })
  /** 本页发起的支付：窗口关闭后调一次服务端查单确认（只读预览没有真实支付，只重读一次夹具）。 */
  function afterPaySubmitted() {
    if (preview) { void load(); return }
    void confirmPayment()
  }
  function goLogin() { void Taro.switchTab({ url: '/consumer/pages/mine/index' }) }
  async function goBack() {
    if (Taro.getCurrentPages().length > 1) await Taro.navigateBack()
    else await Taro.redirectTo({ url: `/consumer/pages/orders/list${preview ? 'preview=1' : ''}` })
  }
  function goOrders() { void Taro.redirectTo({ url: `/consumer/pages/orders/list${preview ? 'preview=1' : ''}` }) }
  const confirming = payConfirm === 'confirming'
  const ready = phase === 'ready' && detail !== null
  const badge = detail === null ? null : orderStatusBadge(detail)
  return <ConsumerPageLayout page='orderDetail' unit={unit} className='ord-page' style={style}
    navigation={preview ? { idPrefix: 'ord', disabled: phase === 'loading', onSelect: key => { void switchConsumerTab(key) } } : undefined}>
    {/* 视觉按设计源 23:18010 族重做（登记表 §3 商家端「订单」，C 端纯视觉借用先例=列表页 0ef5aa2）：
        奶油头带 #fff6e5 + #f0fbff 内容区、白卡 #c0ecff 描边 r16.7、居中导航标题。功能/契约/ID 与
        aria 不变；详情样式一律走 .ordd 作用域（orders.css），不触碰退款/改期/评价共享词汇。 */}
    <View className='ord-design ordd'>
      <SubpageHeader title='订单详情' backId='ord-back' height={44} onBack={() => void goBack()} />
      <SubpageHeaderSpacer height={44} />
      {phase === 'loading' && <View className='ord-state' role='status'><Text id='ord-loading'>正在读取订单…</Text></View>}
      {phase === 'invalid' && <View className='ord-state' role='status'>
        <Text id='ord-invalid'>订单链接无效，请从我的订单重新进入。</Text>
        <Button id='ord-go-orders' className='ord-state-action' onClick={goOrders}>返回我的订单</Button>
      </View>}
      {phase === 'expired' && <View className='ord-state' role='status'>
        <Text id='ord-login-hint'>登录后可查看订单详情。</Text>
        <Button id='ord-login' className='ord-state-action' onClick={goLogin}>去登录</Button>
      </View>}
      {phase === 'load-error' && <View className='ord-state' role='status'>
        <Text id='ord-error'>{notice || '订单读取失败，请稍后重试。'}</Text>
        <Button id='ord-retry' className='ord-state-action' onClick={() => void load()}>重新加载</Button>
      </View>}
      {ready && <View className='ord-detail-body'>
        {/* 摘要卡按 23:18010 DIV-15 重排：状态胶囊居左 + 订单号右对齐（#5baae8）、时间行 #5baae8、
            #c0ecff 压线上方实付金额行（标签 #5baae8 / 金额 #ff7a00 20.9/700）。原稿第二行服务名
            （猫咪洗澡+美容 18.8/700）不在 C 端 OrderDetailData 契约内不渲染（PR 登记差异）。 */}
        <View className='ordd-summary'>
          <View className='ordd-card-head'>
            {badge && <Text className={`ordd-badge ${badge.className}`}>{badge.label}</Text>}
            <Text className='ordd-card-no'>订单号 {detail.orderNo}</Text>
          </View>
          <Text className='ordd-card-time'>服务时间 {appointmentWindow(detail)}</Text>
          <View className='ordd-amount-row'>
            <Text className='ordd-amount-label'>实付金额</Text>
            <Text className='ordd-amount-value'>¥{detail.payAmount}</Text>
          </View>
        </View>
        {/* 未支付单支付入口：仅凭服务端 actions.canPay（§3.7）。单击即建支付单并拉起微信原生支付
            （booking/use-pay-launch，43 号裁决 2026-11-27，不再经过确认支付页）；支付窗口结束后本页调一次
            服务端查单确认支付结果（orders/payment-confirm，10号 §3.6.1）——确认期间不展示「去支付」，避免
            结果未明时重复发起；未确认或查询失败给出提示与「重新查询」。按钮形态沿 23:18010 DIV-106（h49.2 r12.8）。 */}
        {confirming && <View className='ord-refund-entry ordd-pay-confirm' role='status'>
          <Text id='ord-pay-confirming' className='ord-pay-confirm-text'>{PAY_CONFIRMING_HINT}</Text>
        </View>}
        {(payConfirm === 'unconfirmed' || payConfirm === 'failed') && <View className='ord-refund-entry ordd-pay-confirm' role='status'>
          <Text id='ord-pay-unconfirmed' className='ord-pay-confirm-text'>{payConfirm === 'failed' ? PAY_CONFIRM_FAILED_HINT : PAY_UNCONFIRMED_HINT}</Text>
          <Button id='ord-pay-recheck' className='ord-pay-confirm-action' hoverClass='none'
            onClick={() => { void confirmPayment() }}>重新查询支付结果</Button>
        </View>}
        {canInitiatePayment(detail) && !confirming && <Button id='ord-go-pay' className='ordd-action ordd-action-primary' disabled={payLaunching}
          onClick={() => { void launchPay(detail.orderId, { onSubmitted: afterPaySubmitted, onLoginRequired: goLogin, submittedNotice: null }) }}>
          {payLaunching ? '正在发起支付…' : `去支付 ¥${detail.payAmount}`}
        </Button>}
        {/* §3.8 改期入口：仅凭服务端 actions.canReschedule（46号准入投影，ARCH-005 不在页面推导），
            进入改期页（新时段选择 + expectedOrderVersion CAS + 46号错误面）。 */}
        {canRescheduleEntry(detail) && <Button id='ord-go-reschedule' className='ordd-action ordd-action-outline'
          onClick={() => { void Taro.navigateTo({ url: `/consumer/pages/orders/reschedule?orderId=${encodeURIComponent(detail.orderId)}${preview ? '&preview=1' : ''}` }).catch(() => { void Taro.showToast({ title: '页面跳转失败，请重试', icon: 'none' }) }) }}>
          订单改期
        </Button>}
        {/* 事实行卡：原稿无此区块（其「客户信息/服务流程」卡不在契约内），卡壳沿家族白卡呈现，
            label #9ca3af / value #3c3c3c（PR 登记差异）。 */}
        <View className='ordd-facts'>
          {orderFactRows(detail).map(row => <View key={row.id} className='ordd-fact-row'>
            <Text className='ordd-fact-label'>{row.label}</Text>
            <Text className='ordd-fact-value'>{row.value}</Text>
          </View>)}
        </View>
        {canShowVerifyBlock(detail)
          ? <VerifyCodeBlock key={detail.orderId} preview={preview} scenario={scenario} orderId={detail.orderId} />
          : <View className='ord-verify-note'><Text id='ord-verify-absent'>{verifyAbsenceNotice(detail)}</Text></View>}
        {/* §3.7 联系电话增补（2026-10-19 裁决，PRD 5.1.17"点击'联系电话'：唤起系统拨号"）：
            仅凭服务端 merchantContact 节挂载（门店无电话/商家事实不可用时节为 null 不渲染）。
            展示用 phoneMasked；拨打电话走 wx.makePhoneCall（完整号码仅存在于本人详情读侧）；
            复制号码走剪贴板。形态沿设计稿 129:11378 面板（服务热线 + 复制/拨打双钮）。 */}
        {detail.merchantContact && (detail.merchantContact.phone || detail.merchantContact.phoneMasked)
          ? <View className='ord-refund-entry ord-contact'>
              <View className='ord-refund-entry-head'>
                <Text className='ord-refund-entry-title'>联系电话</Text>
              </View>
              <View className='ord-contact-line'>
                <Text className='ord-contact-label'>服务热线</Text>
                <Text id='ord-contact-number' className='ord-contact-number'>{detail.merchantContact.phoneMasked || detail.merchantContact.phone}</Text>
              </View>
              {detail.merchantContact.phoneMasked && detail.merchantContact.phone
                && detail.merchantContact.phoneMasked !== detail.merchantContact.phone
                ? <Text className='ord-verify-hint'>拨打商家电话咨询服务与预约事宜。</Text>
                : null}
              <View className='ord-contact-actions'>
                {detail.merchantContact.phone && <Button id='ord-contact-dial' className='ord-contact-button ord-contact-dial'
                  onClick={() => { void Taro.makePhoneCall({ phoneNumber: detail.merchantContact!.phone || '' }).catch(() => setNotice('拨号失败，请重试')) }}>拨打电话</Button>}
                {detail.merchantContact.phone && <Button id='ord-contact-copy' className='ord-contact-button'
                  onClick={() => { void Taro.setClipboardData({ data: detail.merchantContact!.phone || '' }).catch(() => setNotice('复制失败，请重试')) }}>复制号码</Button>}
              </View>
            </View>
          : null}
        {/* C-005 退款入口：仅凭服务端 actions.canApplyRefund（§3.7 事实字段，ARCH-005 不在页面推导），
            两窗口口径文案与页面归 src/consumer/orders/refund.ts。 */}
        {canApplyRefundEntry(detail) && <View className='ord-refund-entry'>
          <View className='ord-refund-entry-head'>
            <Text className='ord-refund-entry-title'>退款</Text>
          </View>
          <Text className='ord-verify-hint'>服务开始前申请将自动全额原路退回；服务开始后由商家在 24 小时内处理。</Text>
          <Button id='ord-apply-refund' className='ord-refund-entry-link' onClick={() => { void Taro.navigateTo({ url: `/consumer/pages/orders/refund-apply?orderId=${encodeURIComponent(detail.orderId)}${preview ? '&preview=1' : ''}` }).catch(() => { void Taro.showToast({ title: '页面跳转失败，请重试', icon: 'none' }) }) }}>申请退款</Button>
        </View>}
        {/* REV-001 评价入口：仅凭服务端 actions.canReview（§3.7 事实字段，核销后 30 天内；
            退款单按 2026-10-07 裁决为 false），40/40/20 评分页归 src/consumer/orders/review.ts。 */}
        {canReviewEntry(detail) && <View className='ord-refund-entry'>
          <View className='ord-refund-entry-head'>
            <Text className='ord-refund-entry-title'>评价</Text>
          </View>
          <Text className='ord-verify-hint'>核销后 30 天内可评价一次：门店 40% + 服务 40% + 人员 20%。</Text>
          <Button id='ord-go-review' className='ord-refund-entry-link' onClick={() => { void Taro.navigateTo({ url: `/consumer/pages/orders/review?orderId=${encodeURIComponent(detail.orderId)}${preview ? '&preview=1' : ''}` }).catch(() => { void Taro.showToast({ title: '页面跳转失败，请重试', icon: 'none' }) }) }}>去评价</Button>
        </View>}
        <View className='ord-preview-note'><Text>{preview ? '只读预览：本地样例数据，仅用于设计验收，不发起真实请求。' : '页面数据：真实接口（订单只读 + 核销码 no-store）。'}</Text></View>
      </View>}
    </View>
  </ConsumerPageLayout>
}

/** 核销码区块（45号 2026-12-01）：只展示二维码，核销码长期有效、没有刷新；没有可用码时自动取码一次，
 *  失败后才出现重试入口。仅随 canShowVerificationCode 挂载；控制器/仓库沿用 #116。 */
function VerifyCodeBlock({ preview, scenario, orderId }: { preview: boolean; scenario: OrderVerifyScenario; orderId: string }) {
  const { scope } = useWorkspace(preview ? 'preview' : 'real')
  const [repository] = useState(() => preview ? new PreviewOrderVerifyRepository(scenario) : new RealOrderVerifyRepository(consumerApi))
  const [controller] = useState(() => new OrderVerifyController(repository, scope))
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  useEffect(() => () => { controller.dispose() }, [controller])
  useEffect(() => { void controller.load(orderId); controller.restore(orderId) }, [orderId])
  useDidShow(() => { void controller.load(orderId) })
  const view = state.view
  // 自动取码失败（或上次取码结果未确认）时才有按钮；有在用码时没有任何操作。
  const retryable = state.phase === 'ready' && view !== null && (state.pending !== null || actionFor(view.status) !== null)
  return <View className='ord-verify'>
    <View className='ord-verify-head'>
      <Text className='ord-verify-title'>核销码</Text>
      {view && <Text className={`ordd-badge ${credentialVariant(view.status)}`}>{statusLabels[view.status]}</Text>}
    </View>
    {state.phase === 'loading' && <Text className='ord-verify-hint' id='ord-verify-loading'>正在读取核销码…</Text>}
    {state.phase === 'unauthorized' && <View className='ord-verify-state' role='status'>
      <Text id='ord-verify-login-hint'>登录已失效，核销码不可用。</Text>
      <Button id='ord-verify-login' className='ord-state-action' onClick={() => void Taro.switchTab({ url: '/consumer/pages/mine/index' })}>去登录</Button>
    </View>}
    {state.phase === 'load-error' && <View className='ord-verify-state' role='status'>
      <Text id='ord-verify-error'>{state.notice || '核销码读取失败，请稍后重试。'}</Text>
      <Button id='ord-verify-retry-read' className='ord-state-action' disabled={state.busy} onClick={() => void controller.load(orderId)}>重新读取</Button>
    </View>}
    {state.phase === 'ready' && view && <View className='ord-verify-body'>
      <Text className='ord-verify-hint'>{statusHints[view.status]}</Text>
      {view.status === 'ACTIVE' && view.code !== null && <View className='ord-code-panel'>
        <VerificationQrCanvas payload={verificationQrPayload(view.orderId, view.code)} designSize={176} />
      </View>}
      {view.status === 'LOCKED' && <Text id='ord-locked-until' className='ord-verify-hint'>锁定解除时间：{formatInstant(view.lockedUntil)}</Text>}
      {state.busy && <Text id='ord-verify-busy' className='ord-verify-hint'>正在获取核销码…</Text>}
      {!state.busy && retryable && <Button id='ord-retry-issue' className='ord-verify-action' onClick={() => void (state.pending ? controller.retry() : controller.issue())}>
        {state.pending ? '重试取码' : '重新获取核销码'}
      </Button>}
    </View>}
    {state.notice && state.phase !== 'load-error' && <Text id='ord-verify-notice' className='ord-verify-hint'>{state.notice}</Text>}
  </View>
}

/** 核销码五状态徽标（复用 #116 文案，样式并入本页 ord-badge 变体）。 */
function credentialVariant(status: string): string {
  return `is-cred-${status.toLowerCase()}`
}
