import { Button, Image, Text, View } from '@tarojs/components'
import Taro, { useDidShow } from '@tarojs/taro'
import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ConsumerPageLayout } from '../../components/page-layout'
import { RootTabBarSpacer } from '../../components/navigation/root-tab-bar-spacer'
import { TabBar } from '../../components/navigation/tab-bar'
import { MessagesController, jumpLabelFor, routeForNotification } from '../../notifications/messages'
import { notificationTime } from '../../../shared/notifications/time'
import { realNotificationDeps } from '../../notifications/messages-runtime'
import backIcon from '../../assets/messages/header-back.png'
import gearIcon from '../../assets/messages/header-gear.png'
import entryInteractionIcon from '../../assets/messages/entry-interaction.png'
import entryLikesIcon from '../../assets/messages/entry-likes.png'
import entryFollowsIcon from '../../assets/messages/entry-follows.png'
import entryCommentsIcon from '../../assets/messages/entry-comments.png'
import platformAvatar from '../../assets/messages/sender-platform.jpg'
import './index.scss'

// 消息族页面视觉源（Figma file bp2vpcjjA5vZbHvtKkA8wl，主稿 116:5219「消息」；2026-12-02 按主稿复核重做，
// 首版 2026-10-12 的行结构借自子稿，已改回主稿）。逐块对照主稿：
// - 头部米色区 #fff6e5（0..158）：标题「消息」+ 右上放大镜（原稿 116:5447 切图，承载「通知偏好」入口）；
// - 四个快捷入口（y=83、48 圆 #c0ecff + 10px 标签）：V1 后端没有对应的分类与计数，按视觉分区呈现、不渲染角标；
// - 列表区（原稿 116:5528）：行高 73、48 圆头像、标题 14/500 + 时间 10 右置、单行摘要、
//   未读 = 头像右下 12 蓝点 + 右侧 16 蓝色数字胶囊、行间 #c0ecff 分隔线。
// V1 范围排除（登记表 §4.8）：原稿列表是私信会话（V1 无 IM），这里承载的是站内通知，分区标题用「通知」；
// 创作中心卡（宠友圈创作功能）不渲染；原稿 huaban 纸纹底图只在该卡四周露出，按纯色 #f0fbff 替代。
// 通知没有发件人头像字段：行首用原稿「官方账号」头像切图（116:5591）。时间标签见 shared/notifications/time.ts。
// 功能/契约零改动：控制器、状态机、跳转白名单、按钮 id 与交互全部保持，仅重排视觉。
// tabbar+login slice (2026-10-08): this page is a native tabBar page; the back button only
// renders when actually stacked (tab entry is a page-stack root) and the 401 guide leads to the
// phone-authorization card on the “mine” tab instead of the demoted engineering shell.
const QUICK_ENTRIES = [
  { key: 'interaction', label: '互动消息', icon: entryInteractionIcon },
  { key: 'likes', label: '赞和收藏', icon: entryLikesIcon },
  { key: 'follows', label: '新增关注', icon: entryFollowsIcon },
  { key: 'comments', label: '评论和@', icon: entryCommentsIcon },
] as const

export default function MessagesPage() {
  const [controller] = useState(() => new MessagesController(realNotificationDeps()))
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const [stacked] = useState(() => Taro.getCurrentPages().length > 1)
  useDidShow(() => { void controller.load() })
  useEffect(() => () => controller.dispose(), [controller])
  async function back() {
    if (Taro.getCurrentPages().length > 1) await Taro.navigateBack()
    else await Taro.switchTab({ url: '/consumer/pages/home/index' })
  }
  function goAuthorize() {
    void Taro.switchTab({ url: '/consumer/pages/mine/index' })
  }
  function jump() {
    const detail = state.detail
    if (!detail) return
    const url = routeForNotification(detail)
    if (url) void Taro.navigateTo({ url })
    else void Taro.showToast({ title: '该消息无需跳转', icon: 'none' })
  }
  // Custom navigation: the page renders under the OS status bar, so reserve its real height
  // (env(safe-area-inset-top) is 0 in WeChat) the same way the application and signing pages do.
  const [windowInfo] = useState(() => Taro.getWindowInfo())
  // 原稿画板宽 402：--messages-unit 把设计稿 px 一比一映射到当前机型（与 mine 页同法）。
  const style = {
    '--messages-top': `${windowInfo.statusBarHeight || 0}px`,
    '--messages-unit': `${windowInfo.windowWidth / 402}px`,
  } as CSSProperties
  // 时间标签以进入页面时的时刻为基准（「今天 / 昨天 / 周二」），同一次停留内不漂移。
  const [now] = useState(() => Date.now())
  const mode = state.detail === null ? 'messages-mode-list' : 'messages-mode-detail'
  return <ConsumerPageLayout page='profileEdit' unit={1} className='messages-page messages-subpage' style={style}>
    <View className={`messages-design ${mode} messages-state-${state.status}`}>
      <View className='messages-header'>
        {stacked && <Button id='messages-back' className='messages-iconbtn' ariaLabel='返回' onClick={() => void back()}>
          <Image className='messages-iconbtn-img' src={backIcon} mode='aspectFit' />
        </Button>}
        <Text className='messages-header-title'>{state.detail ? '消息详情' : '消息'}</Text>
        {state.detail === null && <Button id='messages-preferences' className='messages-iconbtn' ariaLabel='通知偏好设置'
          onClick={() => void Taro.navigateTo({ url: '/consumer/pages/notification-preferences/index' })}>
          <Image className='messages-iconbtn-img' src={gearIcon} mode='aspectFit' />
        </Button>}
      </View>
      {state.detail === null && <View className='messages-quick' aria-label='消息快捷分区'>
        {QUICK_ENTRIES.map(entry => <View key={entry.key} className='messages-quick-entry'>
          <View className='messages-quick-icon'>
            <Image className='messages-quick-img' src={entry.icon} mode='aspectFit' />
          </View>
          <Text className='messages-quick-label'>{entry.label}</Text>
        </View>)}
      </View>}
      <View className='messages-body'>
        {state.status === 'loading' && <View className='messages-line' role='status'>正在读取消息…</View>}
        {(state.status === 'empty' || state.status === 'error' || state.status === 'unauthorized') && <View className='messages-card'>
          <Text className='messages-notice'>{state.notice || '暂无消息。'}</Text>
          {state.status === 'unauthorized'
            ? <Button id='messages-login' className='messages-action' onClick={goAuthorize}>去登录</Button>
            : state.status === 'error' ? <Button id='messages-retry' className='messages-action' onClick={() => void controller.load()}>重试</Button> : null}
        </View>}
        {state.status === 'ready' && state.detail === null && <View className='messages-section'>
          <Text className='messages-section-title'>通知</Text>
          <View className='messages-list'>
            {state.items.map(item => <Button key={item.id} className='messages-item' onClick={() => void controller.open(item.id)}>
              <View className='messages-item-side'>
                <Image className='messages-item-avatar' src={platformAvatar} mode='aspectFill' />
                {item.readAt === null && <View className='messages-dot' aria-label='未读' />}
              </View>
              <View className='messages-item-main'>
                <View className='messages-item-head'>
                  <Text className='messages-item-title'>{item.title}</Text>
                  <Text className='messages-item-meta'>{notificationTime(item.createdAt, now)}</Text>
                </View>
                <View className='messages-item-line'>
                  <Text className='messages-item-content'>{item.content}</Text>
                  {item.readAt === null && <Text className='messages-unread'>1</Text>}
                </View>
              </View>
            </Button>)}
          </View>
        </View>}
        {state.status === 'ready' && state.detail !== null && <View className='messages-card messages-card-detail'>
          <Text className='messages-title'>{state.detail.title}</Text>
          <Text className='messages-meta'>{notificationTime(state.detail.createdAt, now)} · {state.detail.readAt ? '已读' : '未读'}</Text>
          <Text className='messages-content'>{state.detail.content}</Text>
          <View className='messages-card-actions'>
            {jumpLabelFor(state.detail) && <Button id='messages-jump' className='messages-action' onClick={jump}>{jumpLabelFor(state.detail)}</Button>}
            <Button id='messages-back-list' className='messages-action messages-action-secondary' onClick={() => controller.closeDetail()}>返回列表</Button>
          </View>
        </View>}
      </View>
      <RootTabBarSpacer />
      <TabBar active={3} />
    </View>
  </ConsumerPageLayout>
}
