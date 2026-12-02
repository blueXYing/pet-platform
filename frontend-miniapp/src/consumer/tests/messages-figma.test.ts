import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { notificationTime } from '../../shared/notifications/time'

// 消息页按 Figma 116:5219 主稿复核重做（2026-12-02）：列表行结构、时间标签、未读胶囊与头像接线。

/** 基准时刻选在本地日间（任何 15 分钟整数偏移的时区都不是午夜），避免跨日歧义。 */
const NOW = Date.parse('2026-12-02T02:13:07Z')
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const pad = (value: number) => (value < 10 ? `0${value}` : `${value}`)

test('notification time labels follow the design: clock for today, 昨天, weekday, then dates', () => {
  const today = new Date(NOW - 5 * MINUTE)
  assert.equal(notificationTime(today.toISOString(), NOW), `${pad(today.getHours())}:${pad(today.getMinutes())}`)
  assert.equal(notificationTime(new Date(NOW - DAY).toISOString(), NOW), '昨天')
  // 前一天到六天前：星期标签。
  for (const days of [2, 3, 4, 5, 6, 7]) {
    const date = new Date(NOW - days * DAY)
    assert.equal(notificationTime(date.toISOString(), NOW), ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()])
  }
  // 八天前落回日期；跨年带年份。
  const earlier = new Date(NOW - 8 * DAY)
  assert.equal(notificationTime(earlier.toISOString(), NOW), `${earlier.getMonth() + 1}月${earlier.getDate()}日`)
  const lastYear = new Date(NOW - 400 * DAY)
  assert.equal(
    notificationTime(lastYear.toISOString(), NOW),
    `${lastYear.getFullYear()}年${lastYear.getMonth() + 1}月${lastYear.getDate()}日`)
})

test('unreadable or future times are never invented', () => {
  for (const bad of ['not-a-time', '', '2026-13-45T99:99:00Z']) assert.equal(notificationTime(bad, NOW), bad)
  // 未来一整天的通知不走星期标签，落到日期，绝不显示成「昨天」。
  const tomorrow = new Date(NOW + DAY)
  assert.equal(notificationTime(tomorrow.toISOString(), NOW), `${tomorrow.getMonth() + 1}月${tomorrow.getDate()}日`)
})

test('messages page follows the 116:5219 main frame rows and keeps every control id', () => {
  const source = (relative: string) =>
    readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  const page = source('../pages/messages/index.tsx')
  // 主稿行结构：分区标题、48 头像 + 未读点、标题/时间一行、摘要 + 未读数字胶囊；不再有子稿的行尾橙色爱心。
  assert.match(page, /className='messages-section-title'>通知<\/Text>/)
  assert.match(page, /className='messages-item-avatar' src=\{platformAvatar\}/)
  assert.match(page, /item\.readAt === null && <View className='messages-dot'/)
  assert.match(page, /item\.readAt === null && <Text className='messages-unread'>1<\/Text>/)
  assert.doesNotMatch(page, /row-chevron|chevronIcon|profile\/avatar/)
  // 时间走共享标签函数（今天/昨天/周X），不再把原始时间串直接渲染出来。
  assert.match(page, /import \{ notificationTime \} from '\.\.\/\.\.\/\.\.\/shared\/notifications\/time'/)
  assert.match(page, /\{notificationTime\(item\.createdAt, now\)\}/)
  assert.match(page, /\{notificationTime\(state\.detail\.createdAt, now\)\} · \{state\.detail\.readAt \? '已读' : '未读'\}/)
  assert.doesNotMatch(page, /\{item\.createdAt\}|\{state\.detail\.createdAt\} ·|\{state\.detail\.readAt\}/)
  // 功能零改动：控制器、状态机与全部按钮 id 原样保留。
  for (const id of ['messages-back', 'messages-preferences', 'messages-login', 'messages-retry', 'messages-jump', 'messages-back-list']) {
    assert.match(page, new RegExp(`id='${id}'`), id)
  }
  assert.match(page, /new MessagesController\(realNotificationDeps\(\)\)/)
  // 原稿尺寸：行高 73、头像 48、分隔线与压线。
  const styles = source('../pages/messages/index.scss')
  assert.match(styles, /\.messages-design \.messages-item \{[\s\S]*?height: calc\(var\(--messages-unit\) \* 73\)/)
  assert.match(styles, /\.messages-item-side \{ position: relative; width: calc\(var\(--messages-unit\) \* 48\); height: calc\(var\(--messages-unit\) \* 48\)/)
  assert.match(styles, /border-bottom: 1px solid #c0ecff;/)
  assert.match(styles, /border-top: calc\(var\(--messages-unit\) \* 4\) solid #c0ecff;/)
})

test('the sender avatar is the design official-account asset and the old chevron is gone', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../assets/messages/manifest.json', import.meta.url), 'utf8')) as {
      assets: { nodeId: string; file: string; sha256: string }[]
      discarded: { nodeId: string }[]
    }
  const avatar = manifest.assets.find(asset => asset.file.endsWith('/sender-platform.jpg'))
  assert.ok(avatar, 'the platform avatar must be registered in the asset manifest')
  assert.equal(avatar.nodeId, '116:5591')
  assert.match(avatar.sha256, /^[0-9a-f]{64}$/)
  assert.ok(manifest.discarded.some(asset => asset.nodeId === '116:6010'), 'the sub-frame like glyph is no longer a list asset')
})
