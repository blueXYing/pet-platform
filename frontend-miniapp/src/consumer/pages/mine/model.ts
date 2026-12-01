// 「我的」页投影（用户 2026-10-08 裁决的登录体验层 UI 状态机）。纯函数、无平台依赖，
// 页面只负责把投影渲染出来；node 测试直接驱动本模块。
import type { SilentLoginOutcome } from '../../../shared/silent-login'
import { ORDER_LIST_STATUS_PARAM, type DisplayOrderStatus } from '../../orders/model'

// 统计条四格：优惠券 / 积分 / 收藏 / 足迹；null = 该格读取失败或未登录，页面显示"—"。
// 收藏/足迹总数：CCR-C-FAVTRACK-001 D3（2026-12-01 产品负责人裁决回填），取 58号列表回执的 total。
export type MineStats = Readonly<{
  coupons: number | null; points: string | null; favorites: number | null; footprints: number | null
}>

export type MineCard =
  | Readonly<{ state: 'pending' }>
  | Readonly<{ state: 'authenticated'; nickname: string; phoneMasked: string; stats: MineStats }>
  | Readonly<{ state: 'phone-required'; guideOpen: boolean }>
  | Readonly<{ state: 'unavailable' }>

export type MineCardInput = Readonly<{
  outcome: SilentLoginOutcome | 'pending'
  nickname: string
  phoneMasked: string | null
  guideDismissed: boolean
  /** 调用方可省略任一格（尚未取到）；投影里四格齐全，缺的读作 null。 */
  stats: Partial<MineStats>
}>

const normalizeStats = (stats: Partial<MineStats>): MineStats => ({
  coupons: stats.coupons ?? null, points: stats.points ?? null,
  favorites: stats.favorites ?? null, footprints: stats.footprints ?? null,
})

export function mineCard(input: MineCardInput): MineCard {
  if (input.outcome === 'pending') return { state: 'pending' }
  if (input.outcome === 'authenticated') {
    // 服务端已验证的会话必然有绑定手机号（wechat-login 无手机号不发 SessionGrant）；
    // 资料昵称缺失时用中性兜底，不虚构会员等级等未交付字段。
    return {
      state: 'authenticated',
      nickname: input.nickname.trim() || '宠友',
      phoneMasked: input.phoneMasked?.trim() || '',
      stats: normalizeStats(input.stats),
    }
  }
  if (input.outcome === 'phone-required') {
    // 首次进「我的」展示授权引导；用户跳过后折叠为一行入口（守卫仍会在需要时拦截）。
    return { state: 'phone-required', guideOpen: !input.guideDismissed }
  }
  return { state: 'unavailable' }
}

// 功能枢纽（静态路由表）：全部指向已交付的真实页面，不虚构未交付功能。
export const mineHubEntries = [
  { key: 'orders', label: '我的订单', url: '/consumer/pages/orders/list' },
  { key: 'coupons', label: '优惠券', url: '/consumer/pages/coupon-points/coupons' },
  { key: 'points', label: '积分', url: '/consumer/pages/coupon-points/points' },
  // 收藏/足迹（contract 58，32号裁决第二节批次）：统计条两格与"我的收藏"格位的目标页。
  { key: 'favorites', label: '我的收藏', url: '/consumer/pages/favtrack/favorites' },
  { key: 'footprints', label: '浏览足迹', url: '/consumer/pages/favtrack/footprints' },
  { key: 'preferences', label: '通知偏好', url: '/consumer/pages/notification-preferences/index' },
  { key: 'pets', label: '宠物档案', url: '/consumer/pages/pet-archive/index' },
  { key: 'profile', label: '编辑资料', url: '/consumer/pages/profile-edit/index' },
] as const
export type MineHubKey = typeof mineHubEntries[number]['key']

// 商家侧入口沿现有工作台路径（不新造导航层级）。
export const MINE_MERCHANT_WORKSPACE_URL = '/merchant/pages/workspace/index'
// P-03（2026-11-11）：目标为商家工作台的「我的」页入口必须 reLaunch——Taro 在 navigateTo 时会
// dispose 隐藏的工作台 React 树，返回/复访 resurrect stale 页对象白屏（11-11 环境恢复轮实测）；
// 其余枢纽入口保持 navigateTo 子页栈语义。
export function mineEntryNavMethod(url: string): 'reLaunch' | 'navigateTo' {
  return url === MINE_MERCHANT_WORKSPACE_URL ? 'reLaunch' : 'navigateTo'
}
// 「我的订单」五状态入口 → 列表页（2026-12-01 产品负责人验收）：带 displayStatus（与 10号 §3.7
// 查询参数同名），列表以它为初始筛选；null = 「全部订单」不带参数。
export function mineOrderListUrl(status: DisplayOrderStatus | null): string {
  const base = mineHubEntries[0].url
  return status === null ? base : `${base}?${ORDER_LIST_STATUS_PARAM}=${status}`
}
// 成为服务者入口（32号 §2 七页批次）：落地页半屏面板，接既有商家入驻申请流程。
export const MINE_BECOME_PROVIDER_URL = '/consumer/pages/become-provider/index'
// 既有入驻申请页：已有申请时直达（跳过 become-provider 服务类型选择前置）。
export const MINE_MERCHANT_APPLICATION_URL = '/consumer/pages/merchant-application/index'
export type MineApplicationStatus = 'DRAFT' | 'REVIEWING' | 'APPROVED' | 'REJECTED'
// 商家横幅入口（2026-11-19 用户裁决）：已是商家（merchant-memberships 非空）显示「商家控制台」
// 直达工作台；已提交过入驻申请（current 非空）直接进申请页查看/继续，跳过服务类型选择前置
// （2026-11-19 二次裁决："提交后就应该无需选择了"）；从未申请才进入 become-provider 选类型流程。
// 未登录/查询失败按无申请处理，申请页与工作台各有准入兜底，文案与落点始终一致。
export type MineMerchantEntry = Readonly<{ title: string; subtitle: string; url: string }>
export function mineMerchantEntry(isMerchant: boolean | null, applicationStatus: MineApplicationStatus | null = null): MineMerchantEntry {
  if (isMerchant === true) return { title: '商家控制台', subtitle: '管理门店、订单与服务', url: MINE_MERCHANT_WORKSPACE_URL }
  if (applicationStatus === 'REVIEWING') return { title: '入驻审核中', subtitle: '点击查看申请进度与单号', url: MINE_MERCHANT_APPLICATION_URL }
  if (applicationStatus === 'APPROVED') return { title: '入驻申请已通过', subtitle: '点击查看后续办理', url: MINE_MERCHANT_APPLICATION_URL }
  if (applicationStatus === 'REJECTED') return { title: '申请需修改', subtitle: '补充资料后可重新提交', url: MINE_MERCHANT_APPLICATION_URL }
  if (applicationStatus === 'DRAFT') return { title: '继续入驻申请', subtitle: '完善资料后提交审核', url: MINE_MERCHANT_APPLICATION_URL }
  return { title: '成为商家', subtitle: '入驻开店，让更多宠友找到你', url: MINE_BECOME_PROVIDER_URL }
}
// 「工程验证」壳降级为调试入口（direct path 保留，preview 夹具通道原样保留）。
export const MINE_DEVELOPER_SHELL_URL = '/consumer/pages/shell/index'
// 地址管理（契约 59 切片，32号第二批）：mine 网格「地址管理」格位的真实入口。
export const MINE_ADDRESS_BOOK_URL = '/consumer/pages/address/index'
// 宠物百科（契约 62 / PRD 5.1.4）：mine 网格「我的服务」格位真实入口，匿名可浏览。
export const MINE_BAIKE_URL = '/consumer/pages/baike/index'
// 积分商城展示态页（32号裁决第二节：只赚不花，商城=能看不能换；126:675 我的服务第三格原稿格位）。
export const MINE_POINTS_MALL_URL = '/consumer/pages/points-mall/index'
// 设置枢纽/帮助与客服/意见反馈（契约 66/67 收尾批次，2026-10-19 裁决"全做"）：
// mine 网格三格原为视觉占位，本次接通真实子页（设置枢纽含注销/协议入口；
// 帮助与客服=FAQ+热线；意见反馈=工单提交+我的反馈列表）。
export const MINE_SETTINGS_URL = '/consumer/pages/settings/index'
export const MINE_HELP_URL = '/consumer/pages/help/index'
export const MINE_FEEDBACK_URL = '/consumer/pages/feedback/index'
export const MINE_FEEDBACK_LIST_URL = '/consumer/pages/feedback/list'

export const phoneGuideCopy = {
  title: '授权手机号，完善账号',
  body: '使用微信手机号完成授权即可登录下单；也可先跳过，浏览门店与服务。',
  authorize: '微信手机号快捷授权',
  skip: '暂不授权，先逛逛',
  collapsed: '完成手机号授权，即可登录下单',
} as const
