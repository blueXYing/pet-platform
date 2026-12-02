// 通知时间标签（设计源：Figma 116:5219 消息页——今天显示「10:24」，昨天「昨天」，更早的近几日
// 「周二」，列表里不出现长日期）。输入是服务端返回的带时区偏移的 ISO 时间串，按设备本地时区
// 取标签；无法解析时原样返回，不本地推断。纯函数，供 C 端消息页与单测直接引用。
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

/** 本地日历日的零点（去掉时分秒），用于「是不是同一天」的比较。 */
function localDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

const pad = (value: number): string => (value < 10 ? `0${value}` : `${value}`)

/**
 * 通知时间的展示标签：
 * - 与 now 同一个本地日历日 → `HH:mm`；
 * - 前一个本地日历日 → `昨天`；
 * - 再往前 6 天内 → `周一`…`周日`；
 * - 同年更早 → `M月D日`；跨年 → `YYYY年M月D日`。
 * 解析不了的时间串原样返回。
 */
export function notificationTime(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return iso
  const date = new Date(time)
  const dayMs = 86_400_000
  const daysAgo = Math.round((localDay(new Date(now)) - localDay(date)) / dayMs)
  if (daysAgo === 0) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (daysAgo === 1) return '昨天'
  // 今天之后的时间（时钟偏差）不走星期标签，落到日期。
  if (daysAgo >= 2 && daysAgo <= 7) return WEEKDAYS[date.getDay()]
  const nowYear = new Date(now).getFullYear()
  if (date.getFullYear() === nowYear) return `${date.getMonth() + 1}月${date.getDate()}日`
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}
