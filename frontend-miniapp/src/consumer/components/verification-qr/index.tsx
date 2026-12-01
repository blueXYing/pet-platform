import { Canvas } from '@tarojs/components'
import Taro from '@tarojs/taro'
import { useEffect, useRef, useState } from 'react'
import { QUIET_MODULES, verificationQrModules } from './modules'

let sequence = 0

type Props = Readonly<{
  /** verificationQrPayload 生成的完整内容；内容变化（核销码刷新）即重画。 */
  payload: string
  /** 边长，按设计稿 402 宽的尺寸单位给出，随屏幕宽度等比换算成像素。 */
  designSize: number
}>

/**
 * 核销二维码（47号 §6）：把核销码内容画在同层 canvas 上。矩阵在本地生成、本地绘制——核销码不经
 * 任何第三方二维码图片服务，也不写日志。画布内四周留 4 格静区，所以画布本身就是完整的可扫区域。
 */
export function VerificationQrCanvas({ payload, designSize }: Props) {
  // canvas 的 id 不能带冒号（React useId 会生成 ":r0:"），用进程内自增保证页内唯一。
  const id = useRef(`vqr-${++sequence}`).current
  const [size] = useState(() => Math.round(Taro.getWindowInfo().windowWidth / 402 * designSize))

  useEffect(() => {
    let live = true
    const modules = verificationQrModules(payload)
    Taro.createSelectorQuery().select(`#${id}`).fields({ node: true, size: true }).exec(result => {
      if (!live) return
      const found = Array.isArray(result) ? result[0] : result
      const canvas: HTMLCanvasElement | undefined = found?.node
      if (!canvas) return
      const ratio = Taro.getWindowInfo().pixelRatio || 1
      canvas.width = Math.round(size * ratio)
      canvas.height = canvas.width
      const context = canvas.getContext('2d')
      if (!context) return
      const total = modules.moduleCount + QUIET_MODULES * 2
      const cell = canvas.width / total
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = '#1d3d5c'
      for (let row = 0; row < modules.moduleCount; row++) {
        for (let col = 0; col < modules.moduleCount; col++) {
          if (!modules.isDark(row, col)) continue
          // 取整到像素边界，相邻深色格之间不留白缝。
          const x0 = Math.floor((col + QUIET_MODULES) * cell), y0 = Math.floor((row + QUIET_MODULES) * cell)
          const x1 = Math.floor((col + QUIET_MODULES + 1) * cell), y1 = Math.floor((row + QUIET_MODULES + 1) * cell)
          context.fillRect(x0, y0, x1 - x0, y1 - y0)
        }
      }
    })
    return () => { live = false }
  }, [payload, id, size])

  return <Canvas type='2d' id={id} className='vqr-canvas' style={{ width: `${size}px`, height: `${size}px` }} />
}
