// 核销二维码的载体（47号 §6，2026-12-01 增补）。顾客端把「订单号 + 当前有效核销码」编成二维码，
// 商家端扫码后填入 48号 K2 的同一条核销命令（订单号 + 核销码），仍由店长/店员确认后提交：
// 后端接口、核销码 5 分钟生命周期与风控规则都不变，变的只是核销码的出示方式。
//
// 内容是纯 ASCII 的 `PV1:<orderId>:<verificationCode>`。订单号为 18 位、核销码为 47号 的 32 位时
// 共 55 个字符，纠错等级 M 下最大是 33×33 的第 4 版二维码。前缀用来把本平台的码和网址、其它平台的码
// 区分开；版本号留给以后换内容格式。核销码按 47号 现行格式严格校验（32 位、字母表无 I/L/O/U）：
// 二维码只由本平台顾客端生成，残缺或被改过的码不值得送去过风控计数；以后码的格式变了就换载体
// 版本号。本模块不依赖 Taro，也不依赖画二维码的库，编码与解码可在 node 下单测；二维码矩阵的
// 生成在 consumer/components/verification-qr（仅顾客端使用）。

const ORDER_ID = /^[1-9][0-9]{0,18}$/
// 与顾客端核销码解码同一口径（consumer/order-verify/model.ts 的 credentialCode）。
const VERIFICATION_CODE = /^[0-9A-HJKMNP-TVWXYZ]{32}$/

export const VERIFICATION_QR_PREFIX = 'PV1:'

export type ScannedVerification = Readonly<{ orderId: string; verificationCode: string }>

function isOrderId(value: string): boolean {
  return ORDER_ID.test(value) && BigInt(value) <= 9223372036854775807n
}

/** 顾客端生成二维码内容；入参不合语法时抛错，不生成半截的码。 */
export function verificationQrPayload(orderId: string, verificationCode: string): string {
  if (!isOrderId(orderId) || !VERIFICATION_CODE.test(verificationCode)) throw new Error('VERIFICATION_QR_INVALID_INPUT')
  return `${VERIFICATION_QR_PREFIX}${orderId}:${verificationCode}`
}

/**
 * 商家端解码扫码结果：只认本平台前缀与两段语法，其余（网址、别的平台的码、残缺或被改过的内容）
 * 一律返回 null，由调用方提示重新出示——不把无法识别的内容当成核销码提交，避免白白计入无效尝试。
 */
export function decodeVerificationQr(raw: string): ScannedVerification | null {
  const text = raw.trim()
  if (!text.startsWith(VERIFICATION_QR_PREFIX)) return null
  const [orderId, code, ...rest] = text.slice(VERIFICATION_QR_PREFIX.length).split(':')
  if (rest.length > 0 || orderId === undefined || code === undefined) return null
  if (!isOrderId(orderId) || !VERIFICATION_CODE.test(code)) return null
  return { orderId, verificationCode: code }
}
