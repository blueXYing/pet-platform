// 二维码矩阵生成，仅顾客端使用；把画二维码的第三方库隔离在这一个文件里。
// 纠错等级 M：约可容忍 15% 的污损，手机屏上出示、另一部手机扫描足够；等级再高会让同样内容的码
// 更密，小屏反而不易扫。
import qrcode from 'qrcode-generator'

/** 四周静区格数（二维码规范下限 4）。 */
export const QUIET_MODULES = 4

export type QrModules = Readonly<{ moduleCount: number; isDark: (row: number, col: number) => boolean }>

/** 按内容自动选版本；55 个字符（订单号 18 位 + 核销码 32 位）及以内最大为 33×33。 */
export function verificationQrModules(payload: string): QrModules {
  const qr = qrcode(0, 'M')
  qr.addData(payload, 'Byte')
  qr.make()
  return { moduleCount: qr.getModuleCount(), isDark: (row, col) => qr.isDark(row, col) }
}
