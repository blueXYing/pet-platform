import type { VerificationController } from './controller'

/**
 * 扫码核销（47号 §6 核销二维码）：经平台适配层调起扫码（20号 §3：扫码必须走适配层，页面不直接碰
 * Taro），把扫到的内容交给控制器落表单；提交仍由操作者确认。本模块不依赖 Taro，扫码函数由页面
 * 注入，便于在 node 下单测取消、失败与识别三种分支。
 */
export async function scanVerification(
  scan: () => Promise<{ result: string }>, controller: VerificationController,
): Promise<void> {
  let raw: string
  try {
    raw = (await scan()).result
  } catch (error) {
    // 用户取消扫码不是故障，不提示；其余失败（相机权限被拒、相机不可用等）提示改用手工输入。
    if (!isCancel(error)) controller.scanFailed('扫码失败，请检查相机权限，或改为手工输入核销码。')
    return
  }
  controller.applyScan(raw)
}

function isCancel(error: unknown): boolean {
  return /cancel/i.test(String((error as { errMsg?: string } | null)?.errMsg ?? ''))
}
