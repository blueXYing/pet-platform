import test from 'node:test'
import assert from 'node:assert/strict'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { readFileSync } from 'node:fs'
import { QUIET_MODULES, verificationQrModules } from '../components/verification-qr/modules'
import { decodeVerificationQr, VERIFICATION_QR_PREFIX, verificationQrPayload } from '../../shared/verification-qr'

// 47号字母表（无 I/L/O/U）的 32 位核销码。
const CODE = 'XF5JAY19A3RNT8TY02XSKGQ7MG5Y0QDF'

function bitmap(payload: string) {
  const modules = verificationQrModules(payload)
  const rows: string[] = []
  for (let row = 0; row < modules.moduleCount; row++) {
    let line = ''
    for (let col = 0; col < modules.moduleCount; col++) line += modules.isDark(row, col) ? '1' : '0'
    rows.push(line)
  }
  return { count: modules.moduleCount, rows }
}

test('核销二维码载体：订单号 + 核销码编成带前缀的纯 ASCII 内容，扫码端原样解回', () => {
  const payload = verificationQrPayload('120824120890888192', CODE)
  assert.equal(payload, `${VERIFICATION_QR_PREFIX}120824120890888192:${CODE}`)
  assert.equal(payload.length, 55)
  assert.deepEqual(decodeVerificationQr(payload), { orderId: '120824120890888192', verificationCode: CODE })
  // 扫码结果首尾的空白不影响识别。
  assert.deepEqual(decodeVerificationQr(`  ${payload}\n`), { orderId: '120824120890888192', verificationCode: CODE })
})

test('载体编码：订单号或核销码不合语法时抛错，不生成半截的码', () => {
  assert.throws(() => verificationQrPayload('', CODE), /VERIFICATION_QR_INVALID_INPUT/)
  assert.throws(() => verificationQrPayload('0123', CODE), /VERIFICATION_QR_INVALID_INPUT/)
  assert.throws(() => verificationQrPayload('9223372036854775808', CODE), /VERIFICATION_QR_INVALID_INPUT/)
  for (const bad of ['', 'abc', 'AB CD', `${CODE.slice(1)}`, `${CODE}X`, CODE.replace('A', 'I'), CODE.replace('J', 'L'), CODE.replace('2', 'O'), CODE.replace('3', 'U')]) {
    assert.throws(() => verificationQrPayload('120824120890888192', bad), /VERIFICATION_QR_INVALID_INPUT/, JSON.stringify(bad))
  }
  // 订单号不限位数：短订单号的内容更短，二维码更小。
  assert.equal(verificationQrPayload('9', CODE), `PV1:9:${CODE}`)
})

test('扫码解码：只认本平台的码；网址、别的平台、残缺或被改过的内容一律不认', () => {
  const good = verificationQrPayload('120824120890888192', CODE)
  for (const foreign of [
    '', '   ', 'https://pet.example/orders/120824120890888192', 'XF5JAY19 A3RNT8TY 02XSKGQ7 MG5Y0QDF4',
    CODE, `${VERIFICATION_QR_PREFIX}`, `${VERIFICATION_QR_PREFIX}120824120890888192`,
    `${VERIFICATION_QR_PREFIX}:${CODE}`, `${VERIFICATION_QR_PREFIX}120824120890888192:${CODE}:extra`,
    `${VERIFICATION_QR_PREFIX}0123:${CODE}`, `${VERIFICATION_QR_PREFIX}12a:${CODE}`,
    `${VERIFICATION_QR_PREFIX}120824120890888192:${CODE.toLowerCase()}`, `${VERIFICATION_QR_PREFIX}120824120890888192:${CODE.slice(1)}`,
    `${VERIFICATION_QR_PREFIX}120824120890888192:${CODE}X`, `${VERIFICATION_QR_PREFIX}120824120890888192:${CODE.replace('A', 'I')}`,
    `PV2:120824120890888192:${CODE}`, `pv1:120824120890888192:${CODE}`, `${good}\u0000`, good.replace('PV1', 'PV1 '),
  ]) {
    assert.equal(decodeVerificationQr(foreign), null, JSON.stringify(foreign))
  }
})

test('矩阵：55 字符的内容是 33×33（第 4 版、纠错 M），三个定位图形与时序图形位置正确，静区 4 格', () => {
  const { count, rows } = bitmap(verificationQrPayload('120824120890888192', CODE))
  assert.equal(count, 33)
  assert.equal(QUIET_MODULES, 4)
  const dark = (row: number, col: number) => rows[row][col] === '1'
  for (const [r0, c0] of [[0, 0], [0, count - 7], [count - 7, 0]]) {
    for (let i = 0; i < 7; i++) {
      for (let j = 0; j < 7; j++) {
        const edge = i === 0 || i === 6 || j === 0 || j === 6
        const core = i >= 2 && i <= 4 && j >= 2 && j <= 4
        assert.equal(dark(r0 + i, c0 + j), edge || core, `finder at ${r0},${c0} cell ${i},${j}`)
      }
    }
  }
  for (let col = 8; col < count - 8; col++) assert.equal(dark(6, col), col % 2 === 0, `timing row col ${col}`)
  for (let row = 8; row < count - 8; row++) assert.equal(dark(row, 6), row % 2 === 0, `timing col row ${row}`)
})

test('矩阵：同一内容每次生成一致，钉住纠错等级与掩码选择（依赖升级后变形会在这里暴露）', () => {
  const digest = (payload: string) => bytesToHex(sha256(new TextEncoder().encode(bitmap(payload).rows.join('|'))))
  const cases: readonly [string, string, number, string][] = [
    ['120824120890888192', CODE, 33, '5b45ca073ab1a6a35113b40e7f7f55b117056efec2bf03e1d2b3ae575e98cf0f'],
    ['9001', 'ABCDEFGHJKMNPQRSTVWXYZ0123456789', 29, '99fff4b481f2dd4a7f1c10e1c701bff8aec5d2467bd6dec36a29abb97c1d03be'],
    ['9223372036854775807', 'Y'.repeat(32), 33, '6336d3b82a62509d68689cef31439b83b6413e36a5288e2ea77dbea6fb10563a'],
    ['9', 'Z'.repeat(32), 29, '5ed2f223fc49e6cc7160665b44f2cc77227964139cf327510bd3c08a5d28926f'],
  ]
  for (const [orderId, code, count, golden] of cases) {
    const payload = verificationQrPayload(orderId, code)
    assert.equal(bitmap(payload).count, count, `size for ${orderId}`)
    assert.equal(digest(payload), golden, `digest for ${orderId}`)
  }
})

test('页面接线：顾客端两处核销码都只画二维码（45号：不展示文字码、没有刷新），内容由订单号 + 当前核销码生成，不写日志', () => {
  const detail = readFileSync(new URL('../pages/orders/detail.tsx', import.meta.url), 'utf8')
  const page = readFileSync(new URL('../pages/order-verify/index.tsx', import.meta.url), 'utf8')
  const canvas = readFileSync(new URL('../components/verification-qr/index.tsx', import.meta.url), 'utf8')
  for (const source of [detail, page]) {
    assert.match(source, /<VerificationQrCanvas payload=\{verificationQrPayload\(view\.orderId, view\.code\)\}/)
    // 45号：不展示文字码，没有刷新按钮，也没有「有效期至」倒计时。
    assert.doesNotMatch(source, /formatCode\(|id='ord-code'|id='ovv-code'|ord-code-remaining|ovv-code-remaining/)
    assert.doesNotMatch(source, /刷新核销码|刷新已过期核销码|id='ord-issue'|id='ovv-issue'/)
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/)
  }
  // 订单详情页不再有「核销码直连通道（输入订单号）」按钮（45号）。
  assert.doesNotMatch(detail, /ord-verify-direct|核销码直连通道/)
  // 没有可用码时自动取码：控制器在读取后自动发起（订单详情页随 orderId、直连页随输入的订单号），失败后才出现重试按钮。
  assert.match(detail, /void controller\.load\(orderId\)/)
  assert.match(page, /void controller\.load\(target\)/)
  // 二维码只在本地生成与绘制，不经过任何图片服务。
  assert.doesNotMatch(canvas, /https?:\/\//)
  assert.match(canvas, /verificationQrModules\(payload\)/)
})
