import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  PREVIEW_VERIFY_ORDER, actionLabels, actionOrder, appointmentWindow, canShowVerifyBlock, decodeOrderDetail,
  decodeOrderPage, displayOrderStatuses, displayStatusLabels, enabledActionLabels, formatOrderInstant,
  isOrdersScenario, orderCardCover, orderCardTime, orderFactRows, orderListEntryStatus, orderReadMessage,
  orderStatusBadge, statusVariant, validateOrdersFixture, verifyAbsenceNotice, PreviewOrderReadRepository,
  type OrderDetailView, type OrderFactRow,
} from '../orders/model'
import { mineEntryNavMethod, mineOrderListUrl } from '../pages/mine/model'
import { RealOrderReadRepository, isOrderReadUnauthorized } from '../orders/repository'
import { ApiError } from '../../shared/request'
import { ConsumerApi, type LocalStore } from '../../shared/consumer-api'

// ARCH-005 分工：测试同样不触碰订单原始事实字段（orderStage/paymentStatus/verificationStatus/
// refund*/afterSaleStatus）的属性形态——解码断言经 fact() 泛型访问器，事实→展示断言一律测
// 模块层产物（orderFactRows/orderStatusBadge/enabledActionLabels/verifyAbsenceNotice）。
const fact = (view: OrderDetailView, key: string): unknown => (view as unknown as Record<string, unknown>)[key]
const rowValue = (rows: readonly OrderFactRow[], id: string): string => rows.find(row => row.id === id)!.value
const factCell = (view: OrderDetailView, id: string): string => rowValue(orderFactRows(view), id)
/** 变更矩阵用：覆盖写（对象键覆盖，不出现事实字段属性写形态）与删键（变量键删）。 */
const withFields = (base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> =>
  Object.assign(JSON.parse(JSON.stringify(base)), over)
const withoutField = (base: Record<string, unknown>, key: string): Record<string, unknown> => {
  const clone: Record<string, unknown> = JSON.parse(JSON.stringify(base))
  delete clone[key]
  return clone
}
const actionsWithout = (key: string): Record<string, unknown> => {
  const actions = JSON.parse(JSON.stringify(wireDetail.actions))
  delete actions[key]
  return actions
}

// ---- preview 夹具（设计验收通道）：schema 事实自检 ----

test('preview fixtures satisfy the strict decoder and cover every display status', async () => {
  const repository = new PreviewOrderReadRepository('normal')
  const page = await repository.list(null, 1, 50)
  assert.equal(validateOrdersFixture(page.items), true)
  assert.equal(page.total, page.items.length)
  assert.equal(new Set(page.items.map(order => order.orderId)).size, page.items.length)
  for (const status of displayOrderStatuses) assert.ok(page.items.some(order => order.displayStatus === status), status)
  // 核销码入口样例：canShowVerificationCode=true（展示值断言走模块产物），且复用 #116 夹具订单号。
  const entry = page.items.find(order => order.orderId === PREVIEW_VERIFY_ORDER)!
  assert.equal(canShowVerifyBlock(entry), true)
  assert.equal(factCell(entry, 'verificationStatus'), '未核销')
  // 已核销样例：VERIFIED 与 verifiedAt 成对出现（契约事实字段，经模块产物断言）。
  for (const order of page.items.filter(item => factCell(item, 'verificationStatus') === '已核销')) {
    assert.notEqual(factCell(order, 'verifiedAt'), '—')
  }
  // 其余订单不呈现核销码区块（仅凭服务端 actions，不推导）。
  assert.ok(page.items.filter(order => order.orderId !== PREVIEW_VERIFY_ORDER).every(order => !canShowVerifyBlock(order)))
})

test('preview repository buckets by display status locally and pages deterministically', async () => {
  const repository = new PreviewOrderReadRepository('normal')
  const all = await repository.list(null)
  assert.equal(all.page, 1); assert.equal(all.pageSize, 20); assert.equal(all.total, all.items.length)
  for (const status of displayOrderStatuses) {
    const bucket = await repository.list(status)
    assert.ok(bucket.items.every(order => order.displayStatus === status), status)
    assert.equal(bucket.total, all.items.filter(order => order.displayStatus === status).length)
  }
  const paged = await new PreviewOrderReadRepository('normal').list(null, 1, 3)
  assert.equal(paged.items.length, 3); assert.equal(paged.total, 10)
  const full = await new PreviewOrderReadRepository('normal').list(null, 1, 50)
  const rest = await new PreviewOrderReadRepository('normal').list(null, 2, 3)
  assert.equal(rest.items[0]!.orderId, full.items[3]!.orderId) // 第二页从第 4 条继续
  const empty = await new PreviewOrderReadRepository('empty').list(null)
  assert.equal(empty.total, 0); assert.equal(empty.items.length, 0)
})

test('preview detail returns the fixture order or fails closed with 404 for unknown ids', async () => {
  const repository = new PreviewOrderReadRepository('normal')
  const detail = await repository.detail(PREVIEW_VERIFY_ORDER)
  assert.equal(detail.orderId, PREVIEW_VERIFY_ORDER)
  const missing = await repository.detail('900199999999999').catch(error => error)
  assert.ok(missing instanceof ApiError && missing.statusCode === 404)
})

test('scenario guard only accepts the registered preview scenarios', () => {
  assert.equal(isOrdersScenario('normal'), true)
  assert.equal(isOrdersScenario('empty'), true)
  assert.equal(isOrdersScenario('load-error'), false)
  assert.equal(isOrdersScenario(undefined), false)
})

// ---- 解码（10号 §3.7 + 11号 OrderDetailData；严格 exact-key + 失败关闭） ----

const wireDetail = {
  orderId: '900101001990003', orderNo: '2026100100003', displayStatus: 'PENDING_SERVICE',
  orderStage: 'PENDING_SERVICE', paymentStatus: 'PAID', verificationStatus: 'UNVERIFIED',
  refundApplicationStatus: null, refundStatus: null, afterSaleStatus: null,
  payAmount: '80.00', appointmentStart: '2026-10-12T14:00:00.000+08:00', appointmentEnd: '2026-10-12T15:00:00.000+08:00',
  verifiedAt: null,
  actions: { canPay: false, canReschedule: true, canApplyRefund: true, canShowVerificationCode: true, canReview: false, canApplyAfterSale: false },
}

test('detail decoder accepts the contract shape with offset instants and six-key actions', () => {
  const decoded = decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail)))
  assert.equal(decoded.orderId, '900101001990003')
  assert.equal(decoded.displayStatus, 'PENDING_SERVICE')
  assert.equal(decoded.payAmount, '80.00')
  assert.equal(canShowVerifyBlock(decoded), true)
  assert.deepEqual(decoded.actions && actionOrder.filter(key => decoded.actions![key]), ['canReschedule', 'canApplyRefund', 'canShowVerificationCode'])
})

test('detail decoder reads absent optional keys as null and accepts the §3.7 fact-only example', () => {
  const absent = JSON.parse(JSON.stringify(wireDetail))
  for (const key of ['orderStage', 'paymentStatus', 'verificationStatus', 'refundApplicationStatus', 'refundStatus', 'afterSaleStatus', 'verifiedAt', 'actions']) delete absent[key]
  const decoded = decodeOrderDetail(absent)
  assert.equal(fact(decoded, 'orderStage'), null)
  assert.equal(decoded.actions, null)
  assert.equal(canShowVerifyBlock(decoded), false)
  // 10号 §3.7 详情事实字段示例（displayStatus=AFTERSALE + 三事实串）补齐卡面必需键后可解码。
  const factExample = { orderId: '900101001990011', orderNo: '2026100100011', displayStatus: 'AFTERSALE',
    orderStage: 'PENDING_SERVICE', paymentStatus: 'PAID', refundApplicationStatus: null, refundStatus: null,
    afterSaleStatus: 'PROCESSING', verificationStatus: 'UNVERIFIED',
    payAmount: '168.00', appointmentStart: '2026-10-02T14:30:00.000+08:00', appointmentEnd: '2026-10-02T16:00:00Z', verifiedAt: null }
  const decodedFacts = decodeOrderDetail(factExample)
  assert.equal(fact(decodedFacts, 'afterSaleStatus'), 'PROCESSING')
  assert.equal(decodedFacts.appointmentEnd, '2026-10-02T16:00:00Z')
  // 无毫秒偏移形式（§3.8 示例同款）也接受。
  assert.equal(decodeOrderDetail(withFields(factExample, { appointmentStart: '2026-10-02T14:30:00+08:00' })).appointmentStart, '2026-10-02T14:30:00+08:00')
})

test('detail decoder fails closed on contract violations', () => {
  for (const over of [
    { petName: '小白' },                                     // 契约外键（ serviceName/storeName 等自 2026-12-01 起是契约键）
    { coverImage: 'x' },                                     // 契约外键
    { displayStatus: 'IN_PROGRESS' },                      // 设计桶枚举不存在于契约
    { payAmount: '80.0' },                                 // 金额一位小数
    { payAmount: '-80.00' },                               // 负数金额
    { orderId: '9223372036854775808' },                    // Long 上界之外
    { appointmentStart: '2026-10-12 14:00' },              // 非带偏移 ISO-8601
    { appointmentEnd: '2026-10-12T25:00:00+08:00' },       // 越界时刻
    { verifiedAt: '2026-10-12T14:00:00' },                 // 无时区
    { orderStage: 'REFUNDING' },                           // 阶段枚举外
    { paymentStatus: 'REFUNDED' },                         // 支付枚举外
    { verificationStatus: 'UNKNOWN' },                     // 核销枚举外
    { refundApplicationStatus: '' },                       // 空白事实串
    { actions: withFields(wireDetail.actions, { canPay: 'false' }) }, // 布尔变字符串
    { actions: withFields(wireDetail.actions, { canCancel: true }) }, // 契约外动作键
  ]) {
    assert.throws(() => decodeOrderDetail(withFields(wireDetail, over)), /INVALID_RESPONSE/, JSON.stringify(over))
  }
  for (const key of ['orderNo', 'payAmount', 'appointmentEnd']) {
    assert.throws(() => decodeOrderDetail(withoutField(wireDetail, key)), /INVALID_RESPONSE/, key) // 卡面必需键缺失
  }
  assert.throws(() => decodeOrderDetail(withFields(wireDetail, { actions: actionsWithout('canReview') })), /INVALID_RESPONSE/)
})

test('detail decoder reads the §3.7 merchantContact section and fails closed on malformed shapes', () => {
  // 登记增补（2026-10-19 裁决）：{phoneMasked, phone} 双键、可独立 null；缺失整节按 null 读。
  const withContact = decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)),
    { merchantContact: { phoneMasked: '021-****-1234', phone: '021-6888-1234' } }))
  assert.equal(withContact.merchantContact && withContact.merchantContact.phone, '021-6888-1234')
  const nullBoth = decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)),
    { merchantContact: { phoneMasked: null, phone: null } }))
  assert.equal(nullBoth.merchantContact && nullBoth.merchantContact.phoneMasked, null)
  for (const bad of [
    { phoneMasked: '021-****-1234' },                       // 缺 phone 键
    { phone: null },                                        // 缺 phoneMasked 键
    { phoneMasked: 21, phone: null },                       // 类型错
    { phoneMasked: null, phone: null, storeName: 'x' },     // 契约外键
  ]) {
    assert.throws(() => decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)),
      { merchantContact: bad })), /INVALID_RESPONSE/, JSON.stringify(bad))
  }
  assert.throws(() => decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)),
    { merchantContact: '021-6888-1234' })), /INVALID_RESPONSE/) // 非对象
  assert.equal(decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail))).merchantContact, null) // 缺省=null
})

test('detail decoder reads Contract 77 flash-price tail fields and fails closed on invalid values', () => {
  const listOrder = decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)),
    { priceSource: 'LIST', originalPrice: '0.01', flashDiscount: '0.00' }))
  assert.equal(listOrder.priceSource, 'LIST')
  assert.equal(listOrder.originalPrice, '0.01')
  assert.equal(listOrder.flashDiscount, '0.00')
  const flashOrder = decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)),
    { priceSource: 'FLASH', originalPrice: '128.00', flashDiscount: '48.00' }))
  assert.equal(flashOrder.priceSource, 'FLASH')
  assert.equal(flashOrder.originalPrice, '128.00')
  assert.equal(flashOrder.flashDiscount, '48.00')
  for (const bad of [
    { priceSource: 'MEMBER' },
    { originalPrice: '0.1' },
    { flashDiscount: '-1.00' },
  ]) {
    assert.throws(() => decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)), bad)), /INVALID_RESPONSE/, JSON.stringify(bad))
  }
})

test('detail decoder reads the card labels and cover (CCR-C-ORDER-LIST-CARD-001) and fails closed on invalid values', () => {
  const labelled = decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)), {
    serviceName: '专业美容套餐', categoryName: '宠物美容', storeName: '萌宠之家宠物店',
    coverUrl: 'https://covers.example/1.png', coverUrlExpiresAt: '2026-12-01T08:00:00Z' }))
  assert.equal(labelled.serviceName, '专业美容套餐')
  assert.equal(labelled.categoryName, '宠物美容')
  assert.equal(labelled.storeName, '萌宠之家宠物店')
  // 封面地址沿用目录页守卫：签名到期前可用，到期后不再使用旧地址。
  assert.equal(orderCardCover(labelled, Date.parse('2026-12-01T07:59:59Z')), 'https://covers.example/1.png')
  assert.equal(orderCardCover(labelled, Date.parse('2026-12-01T08:00:00Z')), null)
  // 五键缺省一律 null（读侧未升级/订单无快照行），页面画兜底块。
  const bare = decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail)))
  assert.deepEqual([bare.serviceName, bare.categoryName, bare.storeName, bare.coverUrl, bare.coverUrlExpiresAt],
    [null, null, null, null, null])
  assert.equal(orderCardCover(bare, Date.parse('2026-12-01T07:00:00Z')), null)
  for (const bad of [
    { serviceName: '' },                                   // 空串
    { serviceName: '   ' },                                // 空白
    { categoryName: 'x'.repeat(65) },                      // 超长（≤64）
    { storeName: 'x'.repeat(129) },                        // 超长（≤128）
    { coverUrl: 'http://covers.example/1.png' },           // 非 https
    { coverUrl: 'covers.example/1.png' },                  // 非绝对地址
    { coverUrl: 42 },                                      // 类型错
    { coverUrlExpiresAt: '2026-12-01 08:00' },             // 非带偏移 ISO-8601
  ]) {
    assert.throws(() => decodeOrderDetail(withFields(JSON.parse(JSON.stringify(wireDetail)), bad)), /INVALID_RESPONSE/, JSON.stringify(bad))
  }
})

test('list card time is the appointment start alone, in Beijing time', () => {
  assert.equal(orderCardTime(decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail)))), '2026-10-12 14:00')
})

test('orders list page keeps the warm single header, the Figma card and the detail-then-dial contact', () => {
  const page = readFileSync(new URL('../pages/orders/list.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../pages/orders/orders.css', import.meta.url), 'utf8')
  // 头部：标题行与 tab 同在一个固定头部（.ordl-header），底部只有一条 #c0ecff 压线；没有独立的 tab 带。
  assert.match(page, /<SubpageHeader title='我的订单' backId='ord-back' backIcon=\{ordersBack\} height=\{111\} className='ordl-header'/)
  assert.match(page, /bottom=\{<ScrollView scrollX className='ordl-tabs' scrollWithAnimation/)
  assert.match(page, /<SubpageHeaderSpacer height=\{111\} \/>/)
  assert.doesNotMatch(page, /ordl-hero/)
  assert.doesNotMatch(css, /ordl-hero/)
  assert.match(css, /\.ordl-header \{ border-bottom: calc\(var\(--sph-unit\) \* 2\) solid #c0ecff; \}/)
  assert.match(css, /\.ordl-header \.sph-bottom \{ left: calc\(var\(--sph-unit\) \* 29\); right: auto; top: calc\(var\(--sph-top\) \+ var\(--sph-unit\) \* 55\); /)
  // 返回切图 = 设计稿导出的 #7B5B4A 箭头（不是家族默认的 #3C3C3C）。
  assert.match(page, /import ordersBack from '\.\/assets\/orders-back\.svg'/)
  assert.match(readFileSync(new URL('../pages/orders/assets/orders-back.svg', import.meta.url), 'utf8'), /fill="#7B5B4A"/)
  // 卡片：View 承载（button 不嵌套），卡体进详情，封面/服务名/类目/门店名/时间与价格齐备，页脚只有联系电话。
  assert.match(page, /id=\{`ord-card-\$\{order\.orderId\}`\} className='ordl-card'>/)
  assert.match(page, /className='ordl-card-body' role='button'/)
  for (const className of ['ordl-card-cover', 'ordl-card-name', 'ordl-card-tag', 'ordl-card-store', 'ordl-card-time', 'ordl-card-price-value']) {
    assert.ok(page.includes(`className='${className}`), className)
  }
  assert.match(page, /id=\{`ord-contact-\$\{order\.orderId\}`\} className='ordl-card-btn is-contact'/)
  assert.doesNotMatch(page, /ord-card-id/)
  assert.doesNotMatch(page, />取消订单</) // V1 无用户主动取消接口，设计稿按钮不落地（注释里可以提及）
  // 联系电话：完整号码只在详情读侧返回，先读详情再拨号。
  assert.match(page, /const detail = await scope\.run\(undefined, \(\) => repository\.detail\(order\.orderId\)\)[\s\S]{0,200}Taro\.makePhoneCall\(\{ phoneNumber: detail\.merchantContact\.phone \}\)/)
  // 真实模式不再显示「页面数据：真实接口」提示条（设计稿无此元素）；只读预览通道保留。
  assert.match(page, /\{ready && preview && <View className='ord-preview-note'>/)
  // 入口状态：「我的」页带 displayStatus 进来时作为初始筛选，并把该 tab 滚到可见范围。
  assert.match(page, /initialStatus=\{orderListEntryStatus\(route\.params\.displayStatus\)\}/)
  assert.match(page, /useState<DisplayOrderStatus \| null>\(initialStatus\)/)
  assert.match(page, /scrollIntoView=\{tab === null \? 'ordl-tab-all' : `ordl-tab-\$\{tab\}`\}/)
  assert.match(page, /<Button id='ordl-tab-all' /)
  assert.match(page, /<Button key=\{status\} id=\{`ordl-tab-\$\{status\}`\} /)
  const mine = readFileSync(new URL('../pages/mine/index.tsx', import.meta.url), 'utf8')
  // 五状态入口带自己的状态；「全部订单」不带。
  assert.match(mine, /onClick=\{\(\) => open\(mineOrderListUrl\(entry\.status\)\)\}/)
  assert.match(mine, /id='mine-hub-orders' className='mine-orders-all' hoverClass='none' onClick=\{\(\) => open\(hubOrders\.url\)\}/)
})

test('orders list entry status accepts only the ten display statuses; anything else reads as 全部', () => {
  for (const status of displayOrderStatuses) assert.equal(orderListEntryStatus(status), status)
  // 缺失 / 空串 / 设计稿的「进行中」（不是契约状态）/ 大小写不符 / 未知串。
  for (const value of [undefined, '', 'IN_PROGRESS', 'pending_service', 'REFUNDED ', '全部']) {
    assert.equal(orderListEntryStatus(value), null, String(value))
  }
})

test('mine order entries link to the list with their own status; 全部订单 carries no parameter', () => {
  assert.equal(mineOrderListUrl('PENDING_SERVICE'), '/consumer/pages/orders/list?displayStatus=PENDING_SERVICE')
  assert.equal(mineOrderListUrl('AFTERSALE'), '/consumer/pages/orders/list?displayStatus=AFTERSALE')
  assert.equal(mineOrderListUrl(null), '/consumer/pages/orders/list')
  // 带参数的列表地址仍是普通子页跳转（只有商家工作台才 reLaunch）。
  assert.equal(mineEntryNavMethod(mineOrderListUrl('PENDING_SERVICE')), 'navigateTo')
})

test('page decoder enforces the paging envelope and rejects oversized item arrays', () => {
  const item = JSON.parse(JSON.stringify(wireDetail))
  const decoded = decodeOrderPage({ items: [item, item], page: 1, pageSize: 20, total: 2 })
  assert.equal(decoded.items.length, 2)
  for (const over of [
    { page: 0 }, { pageSize: 51 }, { total: -1 }, { total: 1.5 },
    { cursor: 'next' },                                        // 信封外键
  ]) {
    assert.throws(() => decodeOrderPage(withFields({ items: [item], page: 1, pageSize: 20, total: 1 }, over)), /INVALID_RESPONSE/, JSON.stringify(over))
  }
  assert.throws(() => decodeOrderPage({ items: { length: 2 }, page: 1, pageSize: 20, total: 1 } as unknown), /INVALID_RESPONSE/) // items 非数组
  assert.throws(() => decodeOrderPage(JSON.parse(JSON.stringify({ items: [item], page: 1, pageSize: 20, total: 1, extra: 1 }))), /INVALID_RESPONSE/)
  assert.throws(() => decodeOrderPage({ items: [item], page: 1, pageSize: 20 }), /INVALID_RESPONSE/)       // 缺 total
  assert.throws(() => decodeOrderPage({ items: [item, item], page: 1, pageSize: 1, total: 2 }), /INVALID_RESPONSE/) // items 超过 pageSize
})

// ---- 模块层展示推导（ARCH-005：事实→展示归 orders/model，页面只消费） ----

test('orderFactRows renders every contract field with module-owned derivation', () => {
  const decoded = decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail)))
  const rows = orderFactRows(decoded)
  assert.equal(rows.length, 12)
  assert.deepEqual(rows.map(row => row.id), ['orderId', 'orderStage', 'paymentStatus', 'payAmount', 'appointmentStart',
    'appointmentEnd', 'verificationStatus', 'verifiedAt', 'refundApplicationStatus', 'refundStatus', 'afterSaleStatus', 'actions'])
  assert.equal(rowValue(rows, 'orderId'), '900101001990003')
  assert.equal(rowValue(rows, 'orderStage'), '待服务')
  assert.equal(rowValue(rows, 'paymentStatus'), '已支付')
  assert.equal(rowValue(rows, 'payAmount'), '¥80.00')
  assert.equal(rowValue(rows, 'appointmentStart'), '2026-10-12 14:00')
  assert.equal(rowValue(rows, 'appointmentEnd'), '2026-10-12 15:00')
  assert.equal(rowValue(rows, 'verificationStatus'), '未核销')
  assert.equal(rowValue(rows, 'verifiedAt'), '—')
  assert.equal(rowValue(rows, 'refundApplicationStatus'), '—')
  assert.equal(rowValue(rows, 'actions'), '订单改期 / 申请退款 / 查看核销码')
})

test('absent fact keys render as placeholder dashes and free-form facts stay verbatim', () => {
  for (const key of ['orderStage', 'paymentStatus', 'verificationStatus', 'refundApplicationStatus', 'refundStatus', 'afterSaleStatus', 'verifiedAt', 'actions']) {
    const view = decodeOrderDetail(withoutField(wireDetail, key))
    assert.equal(fact(view, key), null, key)                       // 解码事实：缺失读作 null
  }
  let absent: Record<string, unknown> = JSON.parse(JSON.stringify(wireDetail))
  for (const key of ['orderStage', 'paymentStatus', 'verificationStatus', 'refundApplicationStatus', 'refundStatus', 'afterSaleStatus', 'verifiedAt', 'actions']) absent = withoutField(absent, key)
  const view = decodeOrderDetail(absent)
  assert.equal(factCell(view, 'orderStage'), '—')                  // 展示占位由模块推导
  assert.equal(factCell(view, 'actions'), '—')
  assert.equal(enabledActionLabels(view).length, 0)
  const factExample = withFields(wireDetail, { orderId: '900101001990011', displayStatus: 'AFTERSALE', afterSaleStatus: 'PROCESSING',
    refundApplicationStatus: 'AUTO_APPROVED', refundStatus: 'PROCESSING', verifiedAt: '2026-10-06T12:04:00.000+08:00' })
  const rich = decodeOrderDetail(factExample)
  assert.equal(factCell(rich, 'afterSaleStatus'), 'PROCESSING')    // schema 无枚举：原样呈现
  assert.equal(factCell(rich, 'refundApplicationStatus'), 'AUTO_APPROVED')
  assert.equal(factCell(rich, 'verifiedAt'), '2026-10-06 12:04')
})

test('status badge and verify-absence notice are module-derived display products', () => {
  const decoded = decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail)))
  assert.deepEqual(orderStatusBadge(decoded), { label: '待服务', className: 'is-pending-service' })
  // 缺核销码说明三分支：仅凭契约事实字段推导（经对象覆盖构造，不经事实属性形态）。
  assert.equal(verifyAbsenceNotice(decoded), '当前订单状态不支持查看核销码（以订单实时状态为准）。')
  const withTime = decodeOrderDetail(withFields(wireDetail, { verifiedAt: '2026-10-12T15:04:00.000+08:00' }))
  assert.equal(verifyAbsenceNotice(withTime), '已核销（2026-10-12 15:04），核销码不再展示。')
  const verified = decodeOrderDetail(withFields(wireDetail, { verificationStatus: 'VERIFIED' }))
  assert.equal(factCell(verified, 'verificationStatus'), '已核销')
  assert.equal(verifyAbsenceNotice(verified), '订单已核销完成，无需再出示核销码。')
})

// ---- 展示映射与错误文案 ----

test('display labels cover the closed contract enums; action labels mirror OrderActions keys', () => {
  for (const status of displayOrderStatuses) assert.ok(displayStatusLabels[status], status)
  assert.equal(displayOrderStatuses.length, 10)
  assert.deepEqual([...actionOrder].sort(), (Object.keys(actionLabels) as (keyof typeof actionLabels)[]).sort())
  assert.equal(actionOrder.length, 6)
})

test('verify block gate uses only the server-returned OrderActions flag', () => {
  const base = decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail)))
  assert.equal(canShowVerifyBlock(base), true)
  const withoutActions = { ...base, actions: null }
  assert.equal(canShowVerifyBlock(withoutActions), false)
  const refused = { ...base, actions: { ...base.actions!, canShowVerificationCode: false } }
  assert.equal(canShowVerifyBlock(refused), false)
})

test('beijing-time formatting and appointment window (offset instants, no device tz assumptions)', () => {
  assert.equal(formatOrderInstant('2026-10-12T14:00:00.000+08:00'), '2026-10-12 14:00')
  assert.equal(formatOrderInstant('2026-10-12T06:00:00.000Z'), '2026-10-12 14:00')
  assert.equal(formatOrderInstant('2026-10-12T16:05:00+00:00'), '2026-10-13 00:05')
  assert.equal(formatOrderInstant(null), '—')
  const detail = decodeOrderDetail(JSON.parse(JSON.stringify(wireDetail)))
  assert.equal(appointmentWindow(detail), '2026-10-12 14:00 ~ 15:00（北京时间）')
})

test('status variants stay inside the enumerated className set (WXSS: no data-*)', () => {
  assert.equal(statusVariant('PENDING_SERVICE'), 'is-pending-service')
  assert.equal(statusVariant('REFUND_PENDING_CONFIRM'), 'is-refund-pending-confirm')
  for (const status of displayOrderStatuses) assert.match(statusVariant(status), /^is-[a-z-]+$/)
})

test('read error mapping keeps 403/404 anti-enumeration and dependency failures honest', () => {
  assert.match(orderReadMessage(new ApiError('COMMON_UNAUTHORIZED', 401)), /重新登录/)
  assert.match(orderReadMessage(new ApiError('COMMON_NOT_FOUND', 404)), /订单不存在/)
  assert.match(orderReadMessage(new ApiError('COMMON_FORBIDDEN', 403)), /订单不存在/)
  assert.match(orderReadMessage(new ApiError('COMMON_DEPENDENCY_UNAVAILABLE', 503)), /暂不可用/)
  assert.match(orderReadMessage(new Error('INVALID_RESPONSE')), /返回异常/)
  assert.equal(isOrderReadUnauthorized(new ApiError('COMMON_UNAUTHORIZED', 401)), true)
  assert.equal(isOrderReadUnauthorized(new ApiError('COMMON_NOT_FOUND', 404)), false)
})

// ---- 真实 repository：经 ConsumerApi 白名单/会话门禁的 §3.7 两条读路由 ----

const sessionView = { userId: '957001', sessionId: '957101', audience: 'MINIAPP', expiresAt: '2099-01-01T00:00:00.000Z' }
const ok = (data: unknown) => ({ statusCode: 200, data: { code: 'SUCCESS', message: 'ok', data, traceId: 'test' } })
const failure = (statusCode: number, code: string) => ({ statusCode, data: { code, message: 'x', data: null, traceId: 'test' } })

function authenticatedApi(transport: (request: { method: string; path: string; data?: Record<string, unknown>; requestId?: string; headers: Record<string, string> }) => Promise<{ statusCode: number; data: unknown }>) {
  const values = new Map<string, unknown>()
  const store: LocalStore = { get: key => values.get(key), set: (key, value) => values.set(key, JSON.parse(JSON.stringify(value))), remove: key => { values.delete(key) } }
  store.set('pet.c.session.v1', { ...sessionView, accessToken: 'test-only', tokenType: 'Bearer' })
  const api = new ConsumerApi(transport, store, async () => randomUUID())
  return { api, restore: () => api.restore() }
}

test('real repository sends displayStatus/page/pageSize only, and omits displayStatus for 全部', async () => {
  const seen: { method: string; path: string; data?: Record<string, unknown> }[] = []
  const { api, restore } = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    seen.push({ method: request.method, path: request.path, data: request.data })
    if (request.path === '/api/v1/c/orders') return ok({ items: [JSON.parse(JSON.stringify(wireDetail))], page: 1, pageSize: 20, total: 1 })
    return ok(JSON.parse(JSON.stringify(wireDetail)))
  })
  await restore()
  const repository = new RealOrderReadRepository(api)
  const all = await repository.list(null)
  assert.equal(all.total, 1)
  assert.deepEqual(seen[0]!.data, { page: 1, pageSize: 20 })                     // “全部”不发送 displayStatus
  const bucket = await repository.list('PENDING_SERVICE', 2, 10)
  assert.deepEqual(seen[1]!.data, { page: 2, pageSize: 10, displayStatus: 'PENDING_SERVICE' })
  assert.equal(seen.every(entry => entry.method === 'GET'), true)                // 只读切片：无写路由
  const detail = await repository.detail('900101001990003')
  assert.equal(detail.orderId, '900101001990003')
  assert.equal(seen[2]!.path, '/api/v1/c/orders/900101001990003')
  assert.equal(seen[2]!.data, undefined)                                         // 详情不带 query
})

test('real repository rejects mismatched echo ids and invalid path ids before the network', async () => {
  const mismatched = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    return ok({ ...JSON.parse(JSON.stringify(wireDetail)), orderId: '900101001990999' })
  })
  await mismatched.restore()
  const rejected = await new RealOrderReadRepository(mismatched.api).detail('900101001990003').catch(error => error)
  assert.match(String((rejected as Error)?.message), /INVALID_RESPONSE/)
  const offline = authenticatedApi(async () => ok(sessionView))
  await offline.restore()
  // 非法路径 id 在网络前即失败关闭（id() 词法 + Long 上界）。
  await assert.rejects(new RealOrderReadRepository(offline.api).detail('not-an-id'), /INVALID_RESPONSE/)
})

test('real repository surfaces switched-off routes and dependency failures as-is (fail closed)', async () => {
  const switchedOff = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    return failure(404, 'COMMON_NOT_FOUND') // 路由未挂载（后端同批交付，未开放/未部署期间）
  })
  await switchedOff.restore()
  const missing = await new RealOrderReadRepository(switchedOff.api).list(null).catch(error => error)
  assert.ok(missing instanceof ApiError && missing.statusCode === 404)
  const degraded = authenticatedApi(async request => {
    if (request.path === '/api/v1/c/auth/session') return ok(sessionView)
    return failure(503, 'COMMON_DEPENDENCY_UNAVAILABLE')
  })
  await degraded.restore()
  const unavailable = await new RealOrderReadRepository(degraded.api).detail('900101001990003').catch(error => error)
  assert.ok(unavailable instanceof ApiError && unavailable.statusCode === 503)
})
