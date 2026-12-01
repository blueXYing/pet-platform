import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// 2026-12-01 产品负责人验收：「我的」页「我的订单」五状态入口的数字角标顶部被裁平。
// 角标按原稿（690:10474 SPAN-168）向上、向右各悬出图标 2 个设计单位，而入口是原生 button
// （微信默认 overflow:hidden），向上悬出的那 2 个单位被按钮自己裁掉了（模拟器像素实测：角标应从
// y=502 起，蓝色实际从 y=504=按钮上沿才开始）。
const css = readFileSync(new URL('../pages/mine/mine.css', import.meta.url), 'utf8')
const rule = (selector: string): string => {
  const match = css.match(new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`))
  assert.ok(match, `rule ${selector} not found`)
  return match[1]
}

test('mine order status entries let the overhanging count badge show in full', () => {
  // 前提：角标确实向上悬出（原稿 top:-2），所以必须有容器放开裁切，否则顶部被裁平。
  assert.match(rule('.mi-ord-badge'), /position: absolute; top: calc\(var\(--mine-unit\) \* -2\);/)
  // 承载角标的入口 button 放开裁切；.mine-page 前缀抬特异度压过原生 button 重置（coupons/services 同法）。
  assert.match(rule('.mine-page .mine-order-item'), /overflow: visible;/)
  // 图标容器与各级祖先都不裁切——角标从图标一直露到卡片内部为止。
  for (const selector of ['.mine-order-ico', '.mine-orders-row', '.mine-section-orders', '.mine-section']) {
    assert.doesNotMatch(rule(selector), /overflow:\s*hidden/, selector)
  }
})
