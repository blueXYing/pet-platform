import { Button, Input, Text, View } from '@tarojs/components'
import type { CSSProperties } from 'react'
import type { VerificationState } from '../../verify/controller'
import { verifyResultHint, verifyResultText, verifyTimeText } from '../../verify/model'
import './style.css'

type Props = Readonly<{
  state: VerificationState
  /** 测试 id 前缀：员工工作台沿用历史的 mswv，核销记录页用 msvv。 */
  idPrefix: string
  /** 设计稿 402 宽的单位像素值（各页按屏宽换算后传入）。 */
  unit: number
  onOrderId: (value: string) => void
  onCode: (value: string) => void
  onSubmit: () => void
  onReset: () => void
  /** 扫码核销（47号 §6）：调用方经平台适配层调起扫码，把结果交给控制器。 */
  onScan: () => void
}>

/**
 * 订单核销执行面板（48号 K2 v0.3）：店长与店员共用同一提交界面，身份由服务端按 K1 链解析，面板
 * 不分支。2026-12-01 自员工工作台抽出为共用组件——核销记录页（店长）与员工工作台（店员）各挂
 * 一份；面板只渲染控制器状态，不做请求、不持业务事实。首位是「扫码核销」（47号 §6）：扫到后
 * 填入下方表单，由操作者点「确认核销」提交；手工输入保留作兜底。
 */
export function VerifyExecution({ state, idPrefix: id, unit, onOrderId, onCode, onSubmit, onReset, onScan }: Props) {
  const receipt = state.receipt
  const verified = receipt?.resultCode === 'VERIFIED'
  return <View className='mvx' style={{ '--mvx-unit': `${unit}px` } as CSSProperties}>
    {state.status === 'entry' && <View className='mvx-state' role='status'>
      <Text>{state.notice || '请从商家工作区进入后核销。'}</Text>
    </View>}
    {state.status === 'closed' && <View className='mvx-panel mvx-panel-closed' role='alert'>
      <Text className='mvx-panel-title'>核销暂不可用</Text>
      <Text className='mvx-panel-line'>{state.notice}</Text>
      <Text className='mvx-panel-line'>开关默认关闭，由平台开启核销通道；依赖故障与未获授权同样失败关闭，不提供可编辑表单。</Text>
      <Button id={`${id}-closed-back-form`} className='mvx-back-form' onClick={onReset}>返回表单</Button>
    </View>}
    {state.status === 'already' && <View className='mvx-panel mvx-panel-info' role='status'>
      <Text className='mvx-panel-title'>订单已核销</Text>
      <Text className='mvx-panel-line'>订单 {state.orderId.trim()} 已完成核销，不可重复核销；重复提交不会产生新的核销记录。</Text>
      <Text className='mvx-panel-line'>如对核销结果有疑问，请联系平台核对核销记录（含核销人与门店归属）。</Text>
      <Button id={`${id}-already-back-form`} className='mvx-back-form' onClick={onReset}>返回继续核销其他订单</Button>
    </View>}
    {state.status === 'receipt' && receipt && (verified
      ? <View className='mvx-receipt mvx-receipt-verified' role='status'>
          <Text className='mvx-receipt-title'>核销成功</Text>
          <View className='mvx-row'><Text className='mvx-row-label'>订单编号</Text><Text className='mvx-row-value'>{receipt.orderId}</Text></View>
          <View className='mvx-row'><Text className='mvx-row-label'>尝试编号</Text><Text className='mvx-row-value'>{receipt.attemptId}</Text></View>
          <View className='mvx-row'><Text className='mvx-row-label'>核销编号</Text><Text className='mvx-row-value'>{receipt.verificationId}</Text></View>
          <View className='mvx-row'><Text className='mvx-row-label'>核销时间</Text><Text className='mvx-row-value'>{verifyTimeText(receipt.verifiedAt)}</Text></View>
          <View className='mvx-row'><Text className='mvx-row-label'>订单版本</Text><Text className='mvx-row-value'>{receipt.orderVersion}</Text></View>
          <Text className='mvx-receipt-hint'>
            {state.replayed
              ? '本次为同一请求编号的重试回执：以上为首次成功回执的原始核销时间与订单版本（23 号幂等重放语义），不会产生第二次核销。'
              : '核销完成；核销记录含操作身份与门店归属，由平台留痕可追溯。同一订单不可重复核销。'}
          </Text>
          <Button id={`${id}-verify-next`} className='mvx-back-form' onClick={onReset}>继续核销下一单</Button>
        </View>
      : <View className='mvx-receipt mvx-receipt-rejected' role='status'>
          <Text className='mvx-receipt-title'>{verifyResultText[receipt.resultCode]}</Text>
          <View className='mvx-row'><Text className='mvx-row-label'>订单编号</Text><Text className='mvx-row-value'>{receipt.orderId}</Text></View>
          <View className='mvx-row'><Text className='mvx-row-label'>尝试编号</Text><Text className='mvx-row-value'>{receipt.attemptId}</Text></View>
          <Text className='mvx-receipt-hint'>{verifyResultHint[receipt.resultCode]}</Text>
          <Text className='mvx-receipt-hint'>本次结果已作为已提交业务结果记录（回执后三字段为空）；订单未核销，请顾客重新出示有效核销码后再提交。</Text>
          <Button id={`${id}-rejected-back-form`} className='mvx-back-form' onClick={onReset}>返回重新扫码或输入核销码</Button>
        </View>)}
    {(state.status === 'form' || state.status === 'idle') && <View className='mvx-form'>
      <Button id={`${id}-scan`} className='mvx-scan' disabled={state.busy} onClick={onScan}>扫码核销</Button>
      {state.pending && <View className='mvx-pending' role='status'>
        <Text className='mvx-pending-title'>有未确认的核销提交</Text>
        <Text className='mvx-panel-line'>订单 {state.pending.orderId} 的上次提交结果尚未确认。请保持原订单与核销码（{state.pending.verificationCode}）重新提交：将按原请求编号重试并返回首次回执，不会重复核销。</Text>
      </View>}
      <View className='mvx-divider'><Text className='mvx-divider-text'>或手工输入</Text></View>
      <View className='mvx-field'>
        <Text className='mvx-field-label'>订单编号</Text>
        <Input id={`${id}-order-id`} className='mvx-field-input' type='number' maxlength={19}
          placeholder='顾客订单编号（数字）' value={state.orderId}
          onInput={event => onOrderId(event.detail.value)} />
      </View>
      <View className='mvx-field'>
        <Text className='mvx-field-label'>核销码</Text>
        <Input id={`${id}-code`} className='mvx-field-input' type='text' maxlength={128}
          placeholder='顾客订单详情页出示的核销码' value={state.code}
          onInput={event => onCode(event.detail.value)} />
        <Text className='mvx-field-hint'>1至128位大写字母或数字；输入自动按大写提交。</Text>
      </View>
      <Button id={`${id}-submit`} className='mvx-submit' disabled={state.busy} onClick={onSubmit}>
        {state.busy ? '核销中…' : '确认核销'}
      </Button>
      <Text className='mvx-form-note'>核销前请与顾客当面确认服务已完成；核销完成后可在商家端「核销」tab 的核销记录中查看。</Text>
    </View>}
    {(state.status === 'form' || state.status === 'idle') && state.notice && <Text id={`${id}-notice`} className='mvx-notice'>{state.notice}</Text>}
  </View>
}
