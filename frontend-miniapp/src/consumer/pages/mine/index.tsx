import { Button, Image, ScrollView, Text, View } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useWorkspace } from '../../../shared/workspace-react'
import { consumerApi, consumerSession, consumerStorage } from '../../../shared/consumer-runtime'
import { integrationMessage } from '../../../shared/consumer-api'
import { RealProfileRepository } from '../../api/repositories'
import { RealCouponPointsRepository } from '../../coupon-points/repository'
import { RealPointsTaskRepository } from '../../points-tasks/repository'
import { RealOrderReadRepository } from '../../orders/repository'
import { RealFavoriteFootprintRepository } from '../../favtrack/repository'
import { MerchantAdmissionRepository, MerchantApplicationRepository } from '../../../shared/merchant-repositories'
import { RootTabBarSpacer } from '../../components/navigation/root-tab-bar-spacer'
import { TabBar } from '../../components/navigation/tab-bar'
import { deltaLabel, formatLedgerTime, pointsBizTypeLabels, type PointsLedgerView } from '../../coupon-points/model'
import avatar from '../../assets/profile/avatar.png'
import stripTop from './assets/strip-top.jpg'
import clipTop from './assets/clip-top.png'
import {
  MINE_ADDRESS_BOOK_URL, MINE_BAIKE_URL, MINE_DEVELOPER_SHELL_URL, MINE_FEEDBACK_URL, MINE_HELP_URL, MINE_POINTS_MALL_URL, MINE_SETTINGS_URL, mineCard, mineEntryNavMethod, mineHubEntries, mineMerchantEntry, mineOrderListUrl, phoneGuideCopy,
  type MineApplicationStatus, type MineCard, type MineStats,
} from './model'
import './mine.css'

// 「我的」tab（用户 2026-10-08 裁决的登录体验层落点）：静默登录状态投影 + 首次进入的手机号
// 授权引导（可跳过）+ 功能枢纽。复用既有机制：会话存取/登录链全在 ConsumerApi
// （wechat-login → VERIFY_PHONE → phone-binding attempt 通道），本页不新造第二套会话。
// 2026-10-12 视觉重做：设计源 126:675 新版（2026-10-10 稿，planning/progress/2026-10-12/
// figma-mine/ 精确树）。功能/契约零改动；签到卡/拉新/奖励/收藏/足迹/
// 帮助与客服/意见反馈/设置等无工程页面的原稿入口仅做视觉占位（无交互），
// 登记表 §4.6 记偏差。全部既有入口（订单/优惠券/积分明细页/宠物档案/通知偏好/编辑资料/
// 商家工作台/退出登录/开发者工具）保留并沿用原 URL。2026-10-13（32号裁决第二批）：
// 地址管理/积分商城/成为服务者三格接通真实子页（契约 59/展示态 §4.15/become-provider）。
// 2026-10-30 视觉对齐 690:10474（节点 JSON 精确值）：补左上木夹贴纸、签到渐变改横向、
// 头像/昵称/手机号规格校正、订单五格角标接真实 total、签到面额与商家横幅文案对齐原稿；
// 原稿「金牌会员」徽章 V1 无会员字段，按本页不虚构未交付字段原则不渲染。
const GUIDE_KEY = 'pet.c.phone-guide.v1'

const [hubOrders, hubCoupons, hubPoints, hubFavorites, hubFootprints, , hubPets, hubProfile] = mineHubEntries
// 原稿订单五状态入口：带 displayStatus 进入列表页，列表以它为初始筛选（2026-12-01 产品负责人验收；
// 此前不收状态参数统一落「全部」）；角标数按展示状态接真实 total（2026-10-30 视觉对齐 690:10474），
// 读取失败软降级隐藏。「进行中」= 待确认（PENDING_CONFIRM），与角标计数同一口径。
const orderStatusEntries = [
  { key: 'wait', label: '待服务', status: 'PENDING_SERVICE' },
  { key: 'doing', label: '进行中', status: 'PENDING_CONFIRM' },
  { key: 'done', label: '已完成', status: 'COMPLETED' },
  { key: 'cancel', label: '已取消', status: 'CANCELED' },
  { key: 'aftersale', label: '订单售后', status: 'AFTERSALE' },
] as const
type OrderEntryKey = typeof orderStatusEntries[number]['key']
const weekdayLabels = ['日', '一', '二', '三', '四', '五', '六'] as const
// 原稿签到周条（三~二 7 格）：用真实日历（今天往前 7 天），不虚构签到状态。
function weekStrip(): { day: string; date: string }[] {
  const today = new Date()
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (6 - index))
    return { day: weekdayLabels[date.getDay()], date: `${date.getDate()}`.padStart(2, '0') }
  })
}

export default function MinePage() {
  const [info] = useState(() => Taro.getWindowInfo())
  const unit = info.windowWidth / 402
  const style = { '--mine-unit': `${unit}px`, '--mine-top': `${info.statusBarHeight || 0}px` } as CSSProperties
  const { revision } = useWorkspace('real')
  const [profileRepository] = useState(() => new RealProfileRepository(consumerApi))
  const [couponPointsRepository] = useState(() => new RealCouponPointsRepository(consumerApi))
  const [pointsTaskRepository] = useState(() => new RealPointsTaskRepository(consumerApi))
  const [orderReadRepository] = useState(() => new RealOrderReadRepository(consumerApi))
  const [favtrackRepository] = useState(() => new RealFavoriteFootprintRepository(consumerApi))
  const [admissionRepository] = useState(() => new MerchantAdmissionRepository(consumerApi))
  const [applicationRepository] = useState(() => new MerchantApplicationRepository(consumerApi))
  // 商家横幅（2026-11-19 用户裁决）：merchant-memberships 判定身份，已是商家显示「商家控制台」
  // 直达工作台；已提交过入驻申请直接进申请页（跳过服务类型选择前置）；否则「成为商家」进入
  // become-provider 入驻流程；查询失败按非商家/无申请处理。
  const [isMerchant, setIsMerchant] = useState<boolean | null>(null)
  const [applicationStatus, setApplicationStatus] = useState<MineApplicationStatus | null>(null)
  // 58 号签到切片：连签数接真实 status；读取失败软降级保持 0 占位语义（不阻塞卡片）。
  // 2026-10-30：同回执的 dailyPoints 用于签到按钮面额文案（对齐原稿「立即签到 · 得 N 积分」）。
  const [signInStreak, setSignInStreak] = useState(0)
  const [signInPoints, setSignInPoints] = useState<string | null>(null)
  // 订单五状态角标（690:10474）：displayStatus total，任一读取失败该格隐藏。
  const [orderCounts, setOrderCounts] = useState<Record<OrderEntryKey, number | null>>({
    wait: null, doing: null, done: null, cancel: null, aftersale: null,
  })
  const [card, setCard] = useState<MineCard>(() => mineCard({
    outcome: consumerSession.outcome(),
    nickname: '',
    phoneMasked: consumerApi.currentSession?.phoneMasked ?? null,
    guideDismissed: readDismissed(),
    stats: { coupons: null, points: null },
  }))
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  // 积分明细半屏弹层(129:8174 原稿形态):统计条积分入口弹出,不再整页跳转。
  const [sheetPhase, setSheetPhase] = useState<'closed' | 'loading' | 'ready' | 'error'>('closed')
  const [ledger, setLedger] = useState<readonly PointsLedgerView[]>([])
  const busyRef = useRef(false)
  const runningRef = useRef(false)
  const mounted = useRef(true)
  // 显式退出后本进程内不再自动静默重登（退出是用户决定）；重启后由 app 启动静默登录接管。
  const explicitLogout = useRef(false)

  async function refresh() {
    if (runningRef.current) return
    runningRef.current = true
    try {
      let outcome = consumerSession.outcome()
      // 启动静默登录失败（如网络）时的兜底重试；显式退出后不自动复活。
      if (outcome === 'unavailable' && !explicitLogout.current) outcome = await consumerSession.ensure()
      let nickname = ''
      let phoneMasked: string | null = consumerApi.currentSession?.phoneMasked ?? null
      let stats: MineStats = { coupons: null, points: null, favorites: null, footprints: null }
      if (outcome === 'authenticated') {
        // 各路读取失败均软降级（卡片仍可用）；会话过期由 ConsumerApi 401 自动恢复兜底。
        const [profile, coupons, points, signIn, counts, membership, application, favorites, footprints] = await Promise.all([
          profileRepository.load().catch(() => null),
          couponPointsRepository.listCoupons('AVAILABLE', 1, 1).then(page => page.total).catch(() => null),
          couponPointsRepository.balance().then(value => value.balance).catch(() => null),
          pointsTaskRepository.signInStatus().catch(() => null),
          // 五状态角标：pageSize=1 只取 total；单状态失败为 null（该格角标隐藏）。
          Promise.all(orderStatusEntries.map(entry =>
            orderReadRepository.list(entry.status, 1, 1).then(page => page.total).catch(() => null))),
          // 商家身份：pageSize=1 只取 total，非空即已是商家；失败按非商家处理。
          admissionRepository.memberships(1, 1).then(page => page.total > 0).catch(() => null),
          // 入驻申请状态：已有申请（含审核中/已通过/需修改）时入口直达申请页，跳过服务类型
          // 选择前置；404（无申请）与读取失败均按无申请处理，申请页有准入兜底。
          applicationRepository.current().then(detail => detail.status).catch(() => null),
          // 收藏/足迹总数（CCR-C-FAVTRACK-001 D3，2026-12-01 裁决回填）：pageSize=1 只取 58号列表的
          // total（收藏不限目标类型）；单路失败为 null，该格显示"—"。
          favtrackRepository.listFavorites(null, 1, 1).then(page => page.total).catch(() => null),
          favtrackRepository.listFootprints(1, 1).then(page => page.total).catch(() => null),
        ])
        setIsMerchant(membership)
        setApplicationStatus(application)
        setSignInStreak(signIn?.streak ?? 0)
        setSignInPoints(signIn?.dailyPoints ?? null)
        if (mounted.current) {
          setOrderCounts({
            wait: counts[0], doing: counts[1], done: counts[2], cancel: counts[3], aftersale: counts[4],
          })
        }
        nickname = profile?.nickname || ''
        if (profile?.phoneMasked) phoneMasked = profile.phoneMasked
        stats = { coupons, points, favorites, footprints }
      } else {
        setIsMerchant(null)
        setApplicationStatus(null)
      }
      if (!mounted.current) return
      setCard(mineCard({ outcome, nickname, phoneMasked, guideDismissed: readDismissed(), stats }))
    } finally {
      runningRef.current = false
    }
  }
  useDidShow(() => { void refresh() })
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  // 会话坐标变化（登录完成/退出）时同步投影。
  useEffect(() => { void refresh() }, [revision])

  async function authorize(detail: { code?: string; errMsg?: string }) {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setNotice('')
    try {
      if (!detail.code || detail.errMsg !== 'getPhoneNumber:ok') throw new Error('PHONE_AUTH_DENIED')
      try {
        await consumerApi.bindPhone(detail)
      } catch (error) {
        // 重启后登录 attempt 不在内存：静默重建登录链（新 attempt、原微信身份）再原样提交。
        if (!(error instanceof Error && error.message === 'LOGIN_REQUIRED')) throw error
        const outcome = await consumerSession.ensure()
        if (outcome !== 'phone-required') throw error
        await consumerApi.bindPhone(detail)
      }
      consumerStorage.remove(GUIDE_KEY)
      await refresh()
    } catch (error) {
      setNotice(integrationMessage(error))
    } finally {
      busyRef.current = false; setBusy(false)
    }
  }
  function skipGuide() {
    consumerStorage.set(GUIDE_KEY, true)
    setCard(current => current.state === 'phone-required' ? { ...current, guideOpen: false } : current)
  }
  function reopenGuide() {
    consumerStorage.remove(GUIDE_KEY)
    setCard(current => current.state === 'phone-required' ? { ...current, guideOpen: true } : current)
  }
  async function loginRetry() {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setNotice('')
    try {
      explicitLogout.current = false
      await consumerSession.ensure()
      await refresh()
    } catch (error) {
      setNotice(integrationMessage(error))
    } finally {
      busyRef.current = false; setBusy(false)
    }
  }
  async function logoutUser() {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true); setNotice('')
    try {
      explicitLogout.current = true
      await consumerApi.logout()
      await refresh()
    } catch (error) {
      // 退出回执丢失沿既有语义：本地会话已失效，重试退出走同一入口。
      setNotice(integrationMessage(error))
      await refresh()
    } finally {
      busyRef.current = false; setBusy(false)
    }
  }
  function open(url: string) {
    // P-03（2026-11-11）：商家工作台入口 reLaunch 清栈重建工作台根页（navigateTo 会 dispose
    // 隐藏的工作台 React 树，复访白屏）；其余「我的」枢纽入口保持 navigateTo 子页栈。
    if (mineEntryNavMethod(url) === 'reLaunch') {
      Taro.reLaunch({ url }).catch(() => setNotice('页面打开失败，请重试'))
      return
    }
    Taro.navigateTo({ url }).catch(() => setNotice('页面打开失败，请重试'))
  }
  function openPointsSheet() {
    if (card.state !== 'authenticated') { setNotice('登录后可查看积分明细。'); return }
    setSheetPhase('loading')
    void couponPointsRepository.ledger(1, 20)
      .then(page => { setLedger(page.items); setSheetPhase('ready') })
      .catch(() => setSheetPhase('error'))
  }
  function closePointsSheet() { setSheetPhase('closed') }
  // 商家横幅与「成为服务者」格位共用同一分发：已是商家→工作台；有申请→申请页；否则→选类型。
  const merchantEntry = mineMerchantEntry(isMerchant, applicationStatus)

  return <View className='mine-page' style={style}>
    <View className='mine-status-area' />
    <ScrollView className='mine-body' scrollY enhanced showScrollbar={false}>
      <View className='mine-scroll'>
        <Image className='mine-strip' src={stripTop} mode='scaleToFill' />
        <View className='mi-wave-blue mine-wave-blue' />
        <View className='mi-wave-white mine-wave-white' />
        <Image className='mine-clip' src={clipTop} mode='scaleToFill' />
        {card.state === 'pending' && <View className='mine-card mine-card-pending' role='status'>
          <Text>正在同步登录状态…</Text>
        </View>}
        {card.state === 'authenticated' && <>
          <View className='mine-user'>
            <Image className='mine-avatar' src={avatar} mode='scaleToFill' />
            <View className='mine-user-main'>
              <Text className='mine-nickname'>{card.nickname}</Text>
              <Text id='mine-phone' className='mine-phone'>{card.phoneMasked || '已登录'}</Text>
            </View>
            <Button id='mine-profile' className='mine-user-go' hoverClass='none' ariaLabel='编辑资料' onClick={() => open(hubProfile.url)}>
              <View className='mi-chev-user' />
            </Button>
          </View>
          <View className='mine-stats'>
            <Button id='mine-stat-coupons' className='mine-stat' hoverClass='none' onClick={() => open(hubCoupons.url)}>
              <View className='mine-stat-ico'><View className='mi-stat-coupon' /></View>
              <Text className='mine-stat-value'>{card.stats.coupons === null ? '—' : card.stats.coupons}</Text>
              <Text className='mine-stat-label'>优惠券</Text>
            </Button>
            <Button id='mine-stat-points' className='mine-stat' hoverClass='none' onClick={openPointsSheet}>
              <View className='mine-stat-ico'><View className='mi-stat-points' /></View>
              <Text className='mine-stat-value'>{card.stats.points === null ? '—' : card.stats.points}</Text>
              <Text className='mine-stat-label'>积分</Text>
            </Button>
            {/* 收藏/足迹（contract 58，32号裁决第二节批次）：显示本人收藏/足迹总数
                （CCR-C-FAVTRACK-001 D3，2026-12-01 产品负责人裁决回填；读取失败显示"—"），点击进入对应列表页。 */}
            <Button id='mine-stat-favorites' className='mine-stat' hoverClass='none' onClick={() => open(hubFavorites.url)}>
              <View className='mine-stat-ico'><View className='mi-stat-collect' /></View>
              <Text className='mine-stat-value'>{card.stats.favorites === null ? '—' : card.stats.favorites}</Text>
              <Text className='mine-stat-label'>收藏</Text>
            </Button>
            <Button id='mine-stat-footprints' className='mine-stat' hoverClass='none' onClick={() => open(hubFootprints.url)}>
              <View className='mine-stat-ico'><View className='mi-stat-footprint' /></View>
              <Text className='mine-stat-value'>{card.stats.footprints === null ? '—' : card.stats.footprints}</Text>
              <Text className='mine-stat-label'>足迹</Text>
            </Button>
          </View>
        </>}
        {card.state === 'phone-required' && <View className={`mine-card mine-card-phone${card.guideOpen ? ' mine-card-phone-open' : ' mine-card-phone-closed'}`}>
          {card.guideOpen ? <View className='mine-guide'>
            <Text className='mine-guide-title'>{phoneGuideCopy.title}</Text>
            <Text className='mine-guide-body'>{phoneGuideCopy.body}</Text>
            <Button id='mine-phone-authorize' className='mine-guide-primary' openType='getPhoneNumber' disabled={busy}
              onGetPhoneNumber={event => void authorize(event.detail)}>{phoneGuideCopy.authorize}</Button>
            <Button id='mine-phone-skip' className='mine-guide-secondary' disabled={busy} onClick={skipGuide}>{phoneGuideCopy.skip}</Button>
          </View> : <Button id='mine-phone-reopen' className='mine-guide-collapsed' hoverClass='none' onClick={reopenGuide}>
            <Text className='mine-guide-collapsed-text'>{phoneGuideCopy.collapsed} ›</Text>
          </Button>}
        </View>}
        {card.state === 'unavailable' && <View className='mine-card mine-card-unauthenticated'>
          <View className='mine-guide'>
            <Text className='mine-guide-title'>未登录</Text>
            <Text className='mine-guide-body'>可先匿名浏览门店与服务；下单、订单与消息需要登录。</Text>
            <Button id='mine-login' className='mine-guide-primary' disabled={busy} onClick={() => void loginRetry()}>微信一键登录</Button>
          </View>
        </View>}
        {notice && <View className='mine-notice' role='status'><Text id='mine-notice'>{notice}</Text></View>}
        {/* 每日签到卡（58 号切片接通）：整卡入口进签到日历页；连签数接真实 status，
            读取失败保持 0 占位语义；周条仍为真实日历（已签点亮在签到页内呈现）。 */}
        <Button id='mine-hub-signin' className='mine-signin' hoverClass='none'
          ariaLabel='进入每日签到' onClick={() => open('/consumer/pages/points-tasks/signin')}>
          <View className='mine-signin-head'>
            <View className='mine-signin-title'><View className='mi-signin-cal' /><Text>每日签到</Text></View>
            <View className='mine-signin-streak'>
              <Text>连续签到</Text>
              <Text className='mine-signin-streak-num'>{signInStreak}</Text>
              <Text> 天</Text>
            </View>
          </View>
          <View className='mine-signin-week'>
            {weekStrip().map(day => <View key={day.date} className='mine-signin-day'>
              <View className='mine-signin-day-circle'><Text>{day.day}</Text></View>
              <Text className='mine-signin-day-date'>{day.date}</Text>
            </View>)}
          </View>
          {/* 面额接真实 dailyPoints（690:10474 文案「立即签到 · 得 N 积分」）；status 读取失败回退无面额文案。 */}
          <View className='mine-signin-action'>
            <Text>{signInPoints === null ? '立即签到 · 赚积分' : `立即签到 · 得 ${signInPoints} 积分`}</Text>
          </View>
        </Button>
        <View className='mine-quick'>
          {/* 拉新任务/奖励领取（58 号切片接通）：面板页入口；积分明细沿既有积分页入口。 */}
          <Button id='mine-hub-points-tasks' className='mine-quick-cell' hoverClass='none'
            onClick={() => open('/consumer/pages/points-tasks/tasks')}>
            <View className='mine-quick-chip is-accent'><View className='mi-quick-invite' /></View>
            <Text className='mine-quick-label'>拉新任务</Text>
          </Button>
          <Button id='mine-hub-points-rewards' className='mine-quick-cell' hoverClass='none'
            onClick={() => open('/consumer/pages/points-tasks/rewards')}>
            <View className='mine-quick-chip'><View className='mi-quick-reward' /></View>
            <Text className='mine-quick-label'>奖励领取</Text>
          </Button>
          <Button id='mine-hub-points' className='mine-quick-cell' hoverClass='none' onClick={() => open(hubPoints.url)}>
            <View className='mine-quick-chip'><View className='mi-quick-points' /></View>
            <Text className='mine-quick-label'>积分明细</Text>
          </Button>
        </View>
        <View className='mine-section mine-section-orders'>
          <View className='mine-section-head'>
            <Text className='mine-section-title'>我的订单</Text>
            <Button id='mine-hub-orders' className='mine-orders-all' hoverClass='none' onClick={() => open(hubOrders.url)}>
              <Text className='mine-orders-all-text'>全部订单</Text>
              <View className='mi-chev-orders' />
            </Button>
          </View>
          <View className='mine-orders-row'>
            {orderStatusEntries.map(entry => <Button key={entry.key} id={`mine-order-${entry.key}`}
              className='mine-order-item' hoverClass='none'
              ariaLabel={orderCounts[entry.key] ? `${entry.label}，${orderCounts[entry.key]} 单` : entry.label}
              onClick={() => open(mineOrderListUrl(entry.status))}>
              <View className='mine-order-ico'><View className={`mi-ord-${entry.key}`} />
                {orderCounts[entry.key] ? <View className='mi-ord-badge'><Text>{orderCounts[entry.key]}</Text></View> : null}
              </View>
              <Text className='mine-order-label'>{entry.label}</Text>
            </Button>)}
          </View>
        </View>
        <View className='mine-section'>
          <View className='mine-section-head'><Text className='mine-section-title'>我的服务</Text></View>
          <View className='mine-grid'>
            {/* 我的收藏（contract 58 收藏足迹切片）：真实入口；地址管理为真实入口；积分商城格位
                2026-10-13 接通 32号裁决第二节展示态页（§4.15）；宠物档案已迁「更多服务」行。 */}
            {/* 我的收藏（contract 58）：真实入口；地址管理仍为视觉占位；优惠券/宠物档案为真实入口。 */}
            <Button id='mine-hub-favorites' className='mine-cell' hoverClass='none' onClick={() => open(hubFavorites.url)}>              <View className='mine-cell-chip'><View className='mi-svc-collect' /></View>
              <Text className='mine-cell-label'>我的收藏</Text>
            </Button>
            <Button id='mine-hub-coupons' className='mine-cell' hoverClass='none' onClick={() => open(hubCoupons.url)}>
              <View className='mine-cell-chip'><View className='mi-svc-coupon' /></View>
              <Text className='mine-cell-label'>优惠券</Text>
            </Button>
            <Button id='mine-hub-mall' className='mine-cell' hoverClass='none' ariaLabel='积分商城，兑换暂未开放' onClick={() => open(MINE_POINTS_MALL_URL)}>
              <View className='mine-cell-chip'><View className='mi-svc-mall' /></View>
              <Text className='mine-cell-label'>积分商城</Text>
            </Button>
            {/* 地址管理（契约 59 切片）：原视觉占位格位接真实子页。 */}
            <Button id='mine-svc-address' className='mine-cell' hoverClass='none' onClick={() => open(MINE_ADDRESS_BOOK_URL)}>
              <View className='mine-cell-chip'><View className='mi-svc-address' /></View>
              <Text className='mine-cell-label'>地址管理</Text>
            </Button>
            {/* 宠物百科（契约 62 / PRD 5.1.4）：真实入口；PRD 5.1 百科从首页模块或个人中心进入，
                沿「我的服务」格位家族（同地址管理），匿名可浏览。 */}
            <Button id='mine-hub-baike' className='mine-cell' hoverClass='none' ariaLabel='宠物百科，未登录也可浏览' onClick={() => open(MINE_BAIKE_URL)}>
              <View className='mine-cell-chip'><View className='mi-svc-baike' /></View>
              <Text className='mine-cell-label'>宠物百科</Text>
            </Button>
          </View>
        </View>
        <View className='mine-section'>
          <View className='mine-section-head'><Text className='mine-section-title'>更多服务</Text></View>
          <View className='mine-grid'>
            {/* 成为服务者为真实入口（32号 §2 七页批次：become-provider 落地页）；帮助与客服/意见反馈：
                无工程页面，视觉占位；宠物档案（自「我的服务」商城格位迁入，原稿本行 4 格现 5 格）与
                通知偏好为真实入口。 */}
            <Button id='mine-become-provider' className='mine-cell' hoverClass='none' onClick={() => open(merchantEntry.url)}>
              <View className='mine-cell-chip'><View className='mi-svc-provider' /></View>
              <Text className='mine-cell-label'>成为服务者</Text>
            </Button>
            {/* 帮助与客服（契约 67 / PRD 5.1.25 收尾批次）：原视觉占位格位接真实子页
                （FAQ+人工客服热线，CCR-CS-FEEDBACK-001）。 */}
            <Button id='mine-hub-help' className='mine-cell' hoverClass='none' onClick={() => open(MINE_HELP_URL)}>
              <View className='mine-cell-chip'><View className='mi-svc-help' /></View>
              <Text className='mine-cell-label'>帮助与客服</Text>
            </Button>
            {/* 意见反馈（契约 67 / PRD 5.1.28 投诉类收尾批次）：原视觉占位格位接真实工单子页。 */}
            <Button id='mine-hub-feedback' className='mine-cell' hoverClass='none' onClick={() => open(MINE_FEEDBACK_URL)}>
              <View className='mine-cell-chip'><View className='mi-svc-feedback' /></View>
              <Text className='mine-cell-label'>意见反馈</Text>
            </Button>
            <Button id='mine-stat-pets' className='mine-cell' hoverClass='none' onClick={() => open(hubPets.url)}>
              <View className='mine-cell-chip'><View className='mi-svc-pet' /></View>
              <Text className='mine-cell-label'>宠物档案</Text>
            </Button>
            {/* 设置（契约 66 / PRD 5.1.29 收尾批次）：枢纽页接通；通知偏好/地址/协议/注销
                全部收入枢纽（原「通知偏好」格位并入，页面本体保留、枢纽内入口可达）。 */}
            <Button id='mine-hub-settings' className='mine-cell' hoverClass='none' onClick={() => open(MINE_SETTINGS_URL)}>
              <View className='mine-cell-chip'><View className='mi-svc-settings' /></View>
              <Text className='mine-cell-label'>设置</Text>
            </Button>
          </View>
        </View>
        {/* 2026-11-19 用户裁决：已是商家显示「商家控制台」直达工作台（reLaunch 沿既有裁决）；
            已提交入驻申请直达申请页（跳过服务类型选择前置）；从未申请才进入 become-provider
            入驻流程。文案与落点一致。 */}
        <Button id='mine-merchant' className='mine-banner' hoverClass='none' onClick={() => open(merchantEntry.url)}>
          <View className='mine-banner-chip'><View className='mi-banner-shop' /></View>
          <View className='mine-banner-main'>
            <Text className='mine-banner-title'>{merchantEntry.title}</Text>
            <Text className='mine-banner-sub'>{merchantEntry.subtitle}</Text>
          </View>
          <View className='mine-banner-go'><View className='mi-chev-banner' /></View>
        </Button>
        <View className='mine-footer'>
          <Button id='mine-logout' className={`mine-logout${card.state === 'authenticated' ? '' : ' mine-logout-hidden'}`}
            disabled={busy || card.state !== 'authenticated'} onClick={() => void logoutUser()}>退出登录</Button>
          <Button id='mine-developer' className='mine-developer' hoverClass='none' onClick={() => open(MINE_DEVELOPER_SHELL_URL)}>
            <Text className='mine-developer-text'>开发者工具 · 工程验证</Text>
          </Button>
        </View>
        <RootTabBarSpacer />
      </View>
    </ScrollView>
    {sheetPhase !== 'closed' && <View className='pts-mask' onClick={closePointsSheet} catchMove>
      <View className='pts-sheet' onClick={event => event.stopPropagation()} catchMove>
        <View className='pts-head'>
          <Text className='pts-title'>积分明细</Text>
          <Button id='mine-pts-close' className='pts-close' hoverClass='none' ariaLabel='关闭' onClick={closePointsSheet}>
            <View className='mi-sheet-close' />
          </Button>
        </View>
        <ScrollView className='pts-list' scrollY enhanced showScrollbar={false}>
          {sheetPhase === 'loading' && <View className='pts-state' role='status'><Text>正在读取积分明细…</Text></View>}
          {sheetPhase === 'error' && <View className='pts-state' role='status'><Text>积分明细读取失败，请稍后重试。</Text></View>}
          {sheetPhase === 'ready' && ledger.length === 0 && <View className='pts-state'><Text>暂无积分明细。</Text></View>}
          {sheetPhase === 'ready' && ledger.map(entry => <View key={entry.ledgerId} id={`mine-pts-row-${entry.ledgerId}`}
            className='pts-row' ariaLabel={`${pointsBizTypeLabels[entry.bizType]}，${deltaLabel(entry)}积分`}>
            <View className='pts-row-left'>
              <View className={entry.delta.startsWith('-') ? 'mi-sheet-row-neg' : 'mi-sheet-row'} />
              <Text className='pts-name'>{pointsBizTypeLabels[entry.bizType]}</Text>
            </View>
            <View className='pts-row-right'>
              <Text className={`pts-delta${entry.delta.startsWith('-') ? ' is-negative' : ''}`}>{deltaLabel(entry)}</Text>
              <Text className='pts-time'>{formatLedgerTime(new Date(), entry.createdAt)}</Text>
            </View>
          </View>)}
        </ScrollView>
      </View>
    </View>}
      <TabBar active={4} />
  </View>
}

function readDismissed(): boolean {
  return consumerStorage.get(GUIDE_KEY) === true
}
