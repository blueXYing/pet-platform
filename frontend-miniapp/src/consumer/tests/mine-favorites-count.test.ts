import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// 2026-12-01 产品负责人验收「收藏这个功能似乎没什么作用」。实测链路本身是通的（详情页收藏 →
// 我的收藏列表 → 点条目回详情）；看起来没作用是因为两处：①「我的」页统计条的收藏/足迹两格
// 一直是"—"占位（CCR-C-FAVTRACK-001 D3 当初未裁决回填）；②详情页的收藏入口只是个 62x28 的
// 纯文字小钮。产品负责人同日裁决：两格显示真实数量、收藏入口更醒目。
const mine = readFileSync(new URL('../pages/mine/index.tsx', import.meta.url), 'utf8')
const entry = readFileSync(new URL('../favtrack/detail-tracking.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../pages/store-services/page.css', import.meta.url), 'utf8')

test('mine stats strip fills the favorites and footprints totals from the list endpoints (D3 ruled in)', () => {
  // 总数来自 58号列表回执的 total：pageSize=1 只取 total；收藏不限目标类型；单路失败为 null。
  assert.match(mine, /favtrackRepository\.listFavorites\(null, 1, 1\)\.then\(page => page\.total\)\.catch\(\(\) => null\)/)
  assert.match(mine, /favtrackRepository\.listFootprints\(1, 1\)\.then\(page => page\.total\)\.catch\(\(\) => null\)/)
  assert.match(mine, /stats = \{ coupons, points, favorites, footprints \}/)
  // 两格显示真实数量，读取失败才回落"—"（与优惠券/积分两格同一口径）。
  assert.match(mine, /id='mine-stat-favorites'[\s\S]{0,260}card\.stats\.favorites === null \? '—' : card\.stats\.favorites/)
  assert.match(mine, /id='mine-stat-footprints'[\s\S]{0,260}card\.stats\.footprints === null \? '—' : card\.stats\.footprints/)
  // 不再是写死的占位。
  assert.doesNotMatch(mine, /<Text className='mine-stat-value'>—<\/Text>/)
})

test('detail favorite entry shows the design heart asset with a larger pill on both states', () => {
  // 爱心 = 设计稿 128:3200 BUTTON-25 的导出切图（原字节，实心 #ff8e5d），不是手绘替代品。
  assert.match(entry, /import favoriteHeart from '\.\/assets\/favorite-heart\.svg'/)
  assert.match(entry, /<Image className='svc-fav-icon' src=\{favoriteHeart\} mode='aspectFit' \/>/)
  assert.match(entry, /<Image className='svc-fav-icon'[\s\S]{0,120}<Text>\{on \? '已收藏' : '收藏'\}<\/Text>/)
  assert.match(readFileSync(new URL('../favtrack/assets/favorite-heart.svg', import.meta.url), 'utf8'), /fill="#FF8E5D"/)
  // 胶囊 32 高、内衬 12、图标 16.25x15.03、文案 13/500；已收藏实底白字。
  assert.match(css, /\.svc-page \.svc-fav-toggle \{[^}]*height: calc\(var\(--svc-unit\) \* 32\); padding: 0 calc\(var\(--svc-unit\) \* 12\);/)
  assert.match(css, /\.svc-fav-icon \{ flex-shrink: 0; width: calc\(var\(--svc-unit\) \* 16\.25\); height: calc\(var\(--svc-unit\) \* 15\.03\); \}/)
  assert.match(css, /\.svc-fav-toggle text \{ font-size: calc\(var\(--svc-unit\) \* 13\); line-height: calc\(var\(--svc-unit\) \* 18\); font-weight: 500;/)
  assert.match(css, /\.svc-page \.svc-fav-toggle\.is-on \{ background: #5baae8; border-color: #5baae8; \}/)
})
