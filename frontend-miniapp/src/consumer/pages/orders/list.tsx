import { Button, Image, ScrollView, Text, View } from '@tarojs/components'
import Taro, { useRouter } from '@tarojs/taro'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { useWorkspace } from '../../../shared/workspace-react'
import { consumerApi } from '../../../shared/consumer-runtime'
import { switchConsumerTab } from '../../components/navigation/switch'
import { SubpageHeader, SubpageHeaderSpacer } from '../../components/navigation/subpage-header'
import { ConsumerPageLayout } from '../../components/page-layout'
import {
  appointmentWindow, displayOrderStatuses, displayStatusLabels, isOrdersScenario, orderCardCover, orderCardTime,
  orderListEntryStatus, orderReadMessage, statusVariant, PreviewOrderReadRepository, type DisplayOrderStatus, type OrderDetailView,
} from '../../orders/model'
import { RealOrderReadRepository, isOrderReadUnauthorized } from '../../orders/repository'
import ordersBack from './assets/orders-back.svg'
import './orders.css'

// C-004 切片：我的订单列表（只读）。契约 10号 §3.7 + 11号 listMyOrders：真实模式按 tab 的
// displayStatus 参数服务端过滤分页（“全部”不发送该参数；displayStatus 由服务端统一计算，前端
// 不按底层字段重算），preview=1 走本地夹具本地分桶。卡面按设计源 129:9946 一比一还原
// （2026-12-01，CCR-C-ORDER-LIST-CARD-001）：封面/服务名/类目/门店名来自 §3.7 增补的五个可空键；
// 页脚只保留「联系电话」（完整号码仅详情读侧返回，点击先读详情再拨号）；设计稿的「取消订单」
// 在 V1 没有接口，不渲染。失败关闭：路由未挂载 404、503、网络故障一律不可交互面板，不渲染
// 虚构数据；401/未登录引导去登录（coupons 先例）。
// 入口状态（2026-12-01 产品负责人验收）：「我的」页五状态入口带 ?displayStatus=<展示状态> 进来时，
// 列表以它为初始筛选并把对应 tab 滚到可见；参数缺失或不在契约十枚举内一律读作「全部」。
type Phase = 'loading' | 'ready' | 'expired' | 'load-error'
const PAGE_SIZE = 20

export default function OrdersListPage() {
  const route = useRouter()
  const preview = route.params.preview === '1'
  const scenario = preview && isOrdersScenario(route.params.scenario) ? route.params.scenario : 'normal'
  const { revision } = useWorkspace(preview ? 'preview' : 'real')
  return <ListScreen key={revision} preview={preview} scenario={scenario} initialStatus={orderListEntryStatus(route.params.displayStatus)} />
}

function ListScreen({ preview, scenario, initialStatus }: {
  preview: boolean; scenario: 'normal' | 'empty'; initialStatus: DisplayOrderStatus | null
}) {
  const { scope } = useWorkspace(preview ? 'preview' : 'real')
  const [repository] = useState(() => preview ? new PreviewOrderReadRepository(scenario) : new RealOrderReadRepository(consumerApi))
  const [phase, setPhase] = useState<Phase>('loading')
  const [orders, setOrders] = useState<readonly OrderDetailView[]>([])
  const [tab, setTab] = useState<DisplayOrderStatus | null>(initialStatus)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loadingMore, setLoadingMore] = useState(false)
  const [contacting, setContacting] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const mounted = useRef(true)
  const sequence = useRef(0)
  const [platformInfo] = useState(() => Taro.getWindowInfo())
  const unit = platformInfo.windowWidth / 402
  const style = { '--ord-status-top': `${platformInfo.statusBarHeight || 0}px`, '--ord-unit': `${unit}px` } as CSSProperties

  const load = useCallback(async (nextTab: DisplayOrderStatus | null) => {
    const currentRevision = scope.revision
    const current = ++sequence.current
    setNotice('')
    if (preview) {
      setPhase('loading')
      try {
        const result = await scope.run(undefined, () => repository.list(nextTab, 1, PAGE_SIZE))
        if (!mounted.current || current !== sequence.current || currentRevision !== scope.revision) return
        setOrders(result.items); setTotal(result.total); setPage(1); setPhase('ready')
      } catch {
        if (mounted.current && current === sequence.current && currentRevision === scope.revision) setPhase('ready')
      }
      return
    }
    // 真实模式：先补一次会话校验，避免 restore 在途时误报未登录（aftersale/coupons 先例）。
    if (!scope.current) { try { await consumerApi.restore() } catch { /* 未登录，走下方登录引导 */ } }
    if (current !== sequence.current || currentRevision !== scope.revision) return
    if (!scope.current || scope.current.workspace !== 'consumer') { setPhase('expired'); return }
    setPhase('loading')
    try {
      const result = await scope.run(undefined, () => repository.list(nextTab, 1, PAGE_SIZE))
      if (!mounted.current || current !== sequence.current || currentRevision !== scope.revision) return
      setOrders(result.items); setTotal(result.total); setPage(1); setPhase('ready')
    } catch (error) {
      if (!mounted.current || current !== sequence.current || currentRevision !== scope.revision) return
      setNotice(orderReadMessage(error))
      setPhase(isOrderReadUnauthorized(error) ? 'expired' : 'load-error')
    }
  }, [preview, scope, repository])
  useEffect(() => { mounted.current = true; void load(tab); return () => { mounted.current = false } }, [load])
  function chooseTab(key: DisplayOrderStatus | null) {
    if (key === tab) return
    setTab(key)
    void load(key) // preview 与真实均按当前桶重读第一页（夹具本地分桶 / 服务端 displayStatus 过滤）。
  }
  async function loadMore() {
    if (loadingMore || phase !== 'ready' || orders.length >= total) return
    setLoadingMore(true)
    const current = sequence.current
    const currentRevision = scope.revision
    try {
      const result = await scope.run(undefined, () => repository.list(tab, page + 1, PAGE_SIZE))
      if (current !== sequence.current || currentRevision !== scope.revision) return
      const known = new Set(orders.map(order => order.orderId))
      setOrders([...orders, ...result.items.filter(order => !known.has(order.orderId))])
      setPage(result.page); setTotal(result.total)
    } catch { setNotice('加载更多失败，请重试。') } finally { setLoadingMore(false) }
  }
  function goLogin() { void Taro.switchTab({ url: '/consumer/pages/mine/index' }) }
  async function goBack() {
    if (Taro.getCurrentPages().length > 1) await Taro.navigateBack()
    else await Taro.switchTab({ url: '/consumer/pages/mine/index' })
  }
  function openDetail(order: OrderDetailView) {
    void Taro.navigateTo({ url: `/consumer/pages/orders/detail?${preview ? 'preview=1&' : ''}orderId=${encodeURIComponent(order.orderId)}` })
      .catch(() => setNotice('页面跳转失败，请重试'))
  }
  /** 「联系电话」：完整号码只在本人详情读侧返回（§3.7），先读详情再唤起系统拨号。 */
  async function contact(order: OrderDetailView) {
    if (contacting) return
    setContacting(order.orderId)
    try {
      const detail = await scope.run(undefined, () => repository.detail(order.orderId))
      if (!mounted.current) return
      if (!detail.merchantContact?.phone) { setNotice('门店暂未提供联系电话'); return }
      await Taro.makePhoneCall({ phoneNumber: detail.merchantContact.phone })
    } catch {
      if (mounted.current) setNotice('联系电话读取失败，请稍后重试')
    } finally {
      if (mounted.current) setContacting(null)
    }
  }
  const ready = phase === 'ready'
  /** 订单卡（129:9946 DIV-30）：卡头订单号 + 状态徽标；卡体封面 + 服务名/类目/门店名/服务时间与价格，
      点卡体进详情（原整卡可点的交互保持）；页脚只有「联系电话」。button 不嵌套，卡片本身是 View。 */
  function card(order: OrderDetailView) {
    const cover = orderCardCover(order)
    return <View key={order.orderId} id={`ord-card-${order.orderId}`} className='ordl-card'>
      <View className='ordl-card-head'>
        <Text className='ordl-card-no'>订单号 {order.orderNo}</Text>
        <Text className={`ordl-badge ${statusVariant(order.displayStatus)}`}>{displayStatusLabels[order.displayStatus]}</Text>
      </View>
      <View className='ordl-card-body' role='button'
        ariaLabel={`订单 ${order.orderNo}，${displayStatusLabels[order.displayStatus]}，${appointmentWindow(order)}，${order.payAmount} 元`}
        onClick={() => openDetail(order)}>
        {cover
          ? <Image className='ordl-card-cover' src={cover} mode='aspectFill' />
          : <View className='ordl-card-cover ordl-card-cover-fallback' ariaLabel='暂无服务封面'><Text>{order.serviceName ? [...order.serviceName][0] : '宠'}</Text></View>}
        <View className='ordl-card-main'>
          <Text className='ordl-card-name'>{order.serviceName || '服务'}</Text>
          {order.categoryName
            ? <View className='ordl-card-tagwrap'><Text className='ordl-card-tag'>{order.categoryName}</Text></View>
            : null}
          {/* DIV-48：门店名与服务时间/价格行成组（组内无间距）。 */}
          <View className='ordl-card-group'>
            <Text className='ordl-card-store'>{order.storeName || '门店'}</Text>
            <View className='ordl-card-row'>
              <Text className='ordl-card-time'>服务时间 {orderCardTime(order)}</Text>
              <View className='ordl-card-price'>
                <Text className='ordl-card-price-cur'>¥</Text>
                <Text className='ordl-card-price-value'>{order.payAmount}</Text>
              </View>
            </View>
          </View>
        </View>
      </View>
      {/* 页脚（DIV-62）：原稿「取消订单」在 V1 没有接口，不渲染；只保留「联系电话」。 */}
      <View className='ordl-card-foot'>
        <Button id={`ord-contact-${order.orderId}`} className='ordl-card-btn is-contact' disabled={contacting === order.orderId}
          onClick={() => void contact(order)}>{contacting === order.orderId ? '正在读取…' : '联系电话'}</Button>
      </View>
    </View>
  }
  return <ConsumerPageLayout page='orderList' unit={unit} className='ord-page' style={style}
    navigation={preview ? { idPrefix: 'ord', disabled: phase === 'loading', onSelect: key => { void switchConsumerTab(key) } } : undefined}>
    {/* 视觉按设计源 129:9946（我的-我的订单主稿）一比一还原：标题行与 tab 同在一个固定的奶油头部
        #fff6e5（109 高），底部只留一条 #c0ecff 压线（2 高）；内容区 #f0fbff；#eaf6f3 药丸 tab 容器；
        白卡 #c0ecff 描边 r13。功能/契约/ID 与 aria 不变；列表样式一律走 .ordl 作用域（orders.css）。 */}
    <View className='ord-design ordl'>
      <SubpageHeader title='我的订单' backId='ord-back' backIcon={ordersBack} height={111} className='ordl-header'
        onBack={() => void goBack()}
        bottom={<ScrollView scrollX className='ordl-tabs' scrollWithAnimation
          scrollIntoView={tab === null ? 'ordl-tab-all' : `ordl-tab-${tab}`}>
          {/* 契约桶=displayStatus 单值查询（§3.7）+“全部”（不发送参数）。原稿 5 桶（全部/待服务/
              进行中/已完成/已取消，#eaf6f3 容器 + 64x28 子胶囊、激活 #5baae8 白字）中的“进行中”无法用
              单一 displayStatus 表达，不并入任何桶；十状态桶沿原稿胶囊形态横向滚动承载。
              scrollIntoView 让入口带来的状态（如靠后的「售后中」）落在可见范围内。 */}
          <View className='ordl-tabs-track'>
            <Button id='ordl-tab-all' className={`ordl-tab${tab === null ? ' is-active' : ''}`} ariaLabel='全部' onClick={() => chooseTab(null)}><Text>全部</Text></Button>
            {displayOrderStatuses.map(status => <Button key={status} id={`ordl-tab-${status}`} className={`ordl-tab${tab === status ? ' is-active' : ''}`}
              ariaLabel={displayStatusLabels[status]} onClick={() => chooseTab(status)}><Text>{displayStatusLabels[status]}</Text></Button>)}
          </View>
        </ScrollView>} />
      <SubpageHeaderSpacer height={111} />
      {phase === 'loading' && <View className='ord-state' role='status'><Text id='ord-loading'>正在读取订单…</Text></View>}
      {phase === 'expired' && <View className='ord-state' role='status'>
        <Text id='ord-login-hint'>登录后可查看我的订单。</Text>
        <Button id='ord-login' className='ord-state-action' onClick={goLogin}>去登录</Button>
      </View>}
      {phase === 'load-error' && <View className='ord-state' role='status'>
        <Text id='ord-error'>{notice || '订单读取失败，请稍后重试。'}</Text>
        <Button id='ord-retry' className='ord-state-action' onClick={() => void load(tab)}>重新加载</Button>
      </View>}
      {ready && orders.length === 0 && <View className='ord-state'><Text id='ord-empty'>{tab === null ? '暂无订单。' : `暂无${displayStatusLabels[tab]}订单。`}</Text></View>}
      {ready && orders.map(card)}
      {ready && orders.length < total && <Button id='ord-load-more' className='ordl-more' disabled={loadingMore} onClick={() => void loadMore()}>
        {loadingMore ? '正在加载…' : '加载更多'}
      </Button>}
      {ready && preview && <View className='ord-preview-note'><Text>只读预览：本地样例数据，仅用于设计验收，不发起真实请求。</Text></View>}
      {notice && phase !== 'load-error' && <Text id='ord-notice' className='ordl-notice'>{notice}</Text>}
    </View>
  </ConsumerPageLayout>
}
