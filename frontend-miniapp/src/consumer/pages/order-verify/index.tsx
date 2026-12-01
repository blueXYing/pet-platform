import { Button, Input, Text, View } from '@tarojs/components'
import Taro, { useDidShow, useRouter } from '@tarojs/taro'
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { useWorkspace } from '../../../shared/workspace-react'
import { consumerApi } from '../../../shared/consumer-runtime'
import { switchConsumerTab } from '../../components/navigation/switch'
import { SubpageHeader, SubpageHeaderSpacer } from '../../components/navigation/subpage-header'
import { ConsumerPageLayout } from '../../components/page-layout'
import {
  OrderVerifyController, actionFor, formatInstant, isOrderVerifyScenario, isOrderId,
  statusHints, statusLabels, PreviewOrderVerifyRepository, type OrderVerifyScenario,
} from '../../order-verify/model'
import { RealOrderVerifyRepository } from '../../order-verify/repository'
// 核销二维码（47号 §6 / 45号，2026-12-01）：与订单详情页的核销码区块同一枚码、同一载体格式。
import { verificationQrPayload } from '../../../shared/verification-qr'
import { VerificationQrCanvas } from '../../components/verification-qr'
import './order-verify.css'

// 核销码页（47号 §4 C 端凭证路由）。45号（2026-12-01）起顾客入口只有订单详情页的核销码区块，
// 订单详情页不再有跳到本页的按钮；本页只留给开发联调壳（consumer/pages/shell）与深链接，按显式
// 输入订单号展示核销码视图本身，不虚构任何订单字段。preview=1 走本地夹具（scenario=active|none|
// expired|invalidated|locked）；真实模式走 GET/POST /api/v1/c/orders/{orderId}/verification-code。
// 核销码长期有效、只以二维码出示：没有可用码时自动取码一次，页面不缓存、不写日志；未确认结果
// 只能重试原操作。
export default function OrderVerifyPage() {
  const route = useRouter()
  const preview = route.params.preview === '1'
  const scenario: OrderVerifyScenario = preview && isOrderVerifyScenario(route.params.scenario) ? route.params.scenario : 'active'
  const { revision } = useWorkspace(preview ? 'preview' : 'real')
  return <VerifyScreen key={`${revision}:${scenario}`} preview={preview} scenario={scenario} initialOrderId={route.params.orderId || ''} />
}

function VerifyScreen({ preview, scenario, initialOrderId }: { preview: boolean; scenario: OrderVerifyScenario; initialOrderId: string }) {
  // real 模式下 useWorkspace('real').scope 即 consumerApi.scope；preview 用本地夹具 scope。
  const { scope } = useWorkspace(preview ? 'preview' : 'real')
  const [repository] = useState(() => preview ? new PreviewOrderVerifyRepository(scenario) : new RealOrderVerifyRepository(consumerApi))
  const [controller] = useState(() => new OrderVerifyController(repository, scope))
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [orderId, setOrderId] = useState(isOrderId(initialOrderId) ? initialOrderId : '')
  const [inputError, setInputError] = useState('')
  const mounted = useRef(true)
  const submitted = useRef<string | null>(null)
  const [info] = useState(() => Taro.getWindowInfo())
  const unit = info.windowWidth / 402
  const style = { '--ovv-unit': `${unit}px`, '--ovv-top': `${info.statusBarHeight || 0}px` } as CSSProperties

  useEffect(() => () => { controller.dispose() }, [controller])
  // 首次进入带合法 orderId 参数：先补会话校验再读取（coupons 先例，避免 restore 在途误报未登录）。
  useEffect(() => {
    if (!initialOrderId || !isOrderId(initialOrderId) || submitted.current === initialOrderId) return
    void enter(initialOrderId)
  }, [initialOrderId])
  useDidShow(() => { if (state.orderId) void controller.load(state.orderId) })

  async function enter(target: string) {
    submitted.current = target
    if (!preview && !consumerApi.scope.current) { try { await consumerApi.restore() } catch { /* 未登录由 401 路径承接 */ } }
    if (!mounted.current) return
    void controller.load(target)
    controller.restore(target)
  }
  function submit() {
    setInputError('')
    if (!isOrderId(orderId)) { setInputError('请输入真实订单号（纯数字，最多19位）'); return }
    void enter(orderId)
  }
  function goLogin() { void Taro.switchTab({ url: '/consumer/pages/mine/index' }) }
  async function goBack() {
    if (Taro.getCurrentPages().length > 1) await Taro.navigateBack()
    else await Taro.switchTab({ url: '/consumer/pages/mine/index' })
  }
  const view = state.view
  // 自动取码失败（或上次取码结果未确认）时才有按钮；有在用码时没有任何操作（45号：没有刷新）。
  const retryable = state.phase === 'ready' && view !== null && (state.pending !== null || actionFor(view.status) !== null)
  return <ConsumerPageLayout page='orderVerify' unit={unit} className='ovv-page' style={style}
    navigation={preview ? { idPrefix: 'ovv', disabled: state.phase === 'loading', onSelect: key => { void switchConsumerTab(key) } } : undefined}>
    <View className='ovv-design'>
      <SubpageHeader title='订单核销码' backId='ovv-back' height={74} onBack={() => void goBack()} />
      <SubpageHeaderSpacer height={74} />
      <View className='ovv-body'>
        <View className='ovv-card'>
          <Text className='ovv-heading'>查看核销码</Text>
          <Text className='ovv-hint'>输入本人的订单号，核销码以实时读取为准。顾客入口在「我的订单」订单详情内，本页只作开发联调的直连通道。</Text>
          <Input id='ovv-order-id' className='ovv-input' type='text' maxlength={19} value={orderId} placeholder='订单号'
            disabled={state.busy || state.phase === 'loading'} onInput={event => { setOrderId(event.detail.value); setInputError('') }} />
          {inputError && <Text className='ovv-error'>{inputError}</Text>}
          <View className='ovv-actions ovv-field'>
            <Button id='ovv-submit-order' className='ovv-secondary' disabled={state.busy || state.phase === 'loading'} onClick={submit}>
              {state.orderId ? '重新读取核销码' : '查询核销码'}
            </Button>
          </View>
        </View>
        {state.phase === 'loading' && <View className='ovv-state' role='status'><Text id='ovv-loading'>正在读取核销码…</Text></View>}
        {state.phase === 'unauthorized' && <View className='ovv-state' role='status'>
          <Text id='ovv-login-hint'>登录后可查看订单核销码。</Text>
          <Button id='ovv-login' className='ovv-state-action' onClick={goLogin}>去登录</Button>
        </View>}
        {state.phase === 'load-error' && <View className='ovv-state' role='status'>
          <Text id='ovv-error'>{state.notice || '核销码读取失败，请稍后重试。'}</Text>
          <Button id='ovv-retry-read' className='ovv-state-action' disabled={!state.orderId} onClick={() => state.orderId && void controller.load(state.orderId)}>重新读取</Button>
        </View>}
        {state.phase === 'ready' && view && <View className='ovv-card'>
          <View className='ovv-row'><Text className='ovv-heading'>订单 {view.orderId}</Text><Text className={`ovv-status is-${view.status.toLowerCase()}`}>{statusLabels[view.status]}</Text></View>
          <Text className='ovv-hint'>{statusHints[view.status]}</Text>
          {view.status === 'ACTIVE' && view.code !== null && <View className='ovv-code-panel'>
            <VerificationQrCanvas payload={verificationQrPayload(view.orderId, view.code)} designSize={176} />
          </View>}
          {view.status === 'LOCKED' && <Text id='ovv-locked-until' className='ovv-hint'>锁定解除时间：{formatInstant(view.lockedUntil)}</Text>}
          {state.busy && <View className='ovv-state' role='status'><Text id='ovv-busy'>正在获取核销码…</Text></View>}
          {!state.busy && retryable && <Button id='ovv-retry-issue' className='ovv-primary' onClick={() => void (state.pending ? controller.retry() : controller.issue())}>
            {state.pending ? '重试取码' : '重新获取核销码'}
          </Button>}
        </View>}
        {state.notice && state.phase !== 'load-error' && <View className='ovv-notice' role='status'><Text id='ovv-notice'>{state.notice}</Text></View>}
        <View className='ovv-preview-note'><Text>{preview ? '只读预览：本地样例数据，仅用于设计验收，不发起真实请求。' : '页面数据：真实接口（核销码读取/取码，no-store）。'}</Text></View>
      </View>
    </View>
  </ConsumerPageLayout>
}
