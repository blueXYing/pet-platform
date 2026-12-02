import { ApiError } from '../../shared/request'
import { ConsumerApi, id } from '../../shared/consumer-api'
import { decodeOrderDetail, decodeOrderPage, type DisplayOrderStatus, type OrderDetailView, type OrderPage } from './model'
import { splitPaymentConfirmation, type PaymentConfirmation } from './payment-confirm'

// C-004 前端切片（10号 §3.7 C 端订单读取，只读）。后端同批交付（并行 PR）：路由随
// pet.auth.c.enabled 装配，未开放期间失败关闭（路由未挂载 404 走常规错误路径，coupon-points
// 同语义）。纯身份作用域的 c/ 只读路由：与 coupon-points/order-verify 一样落在 ConsumerApi
// 白名单 /^\/api\/v1\/c\// 内，不改 consumer-api.ts。GET query 仅 displayStatus/page/pageSize
// （§3.7；“全部”桶不发 displayStatus 参数）；详情按路径 orderId 寻址，回执 orderId 必须回显一致。
export function isOrderReadUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.statusCode === 401
}

/** 支付结果确认的接口形态（10号 §3.6.1）：订单详情投影 + paymentConfirmation 节。 */
export type PaymentConfirmationReceipt = Readonly<{ detail: OrderDetailView; confirmation: PaymentConfirmation }>

export class RealOrderReadRepository {
  constructor(private api: ConsumerApi) {}

  list(displayStatus: DisplayOrderStatus | null, page = 1, pageSize = 20): Promise<OrderPage> {
    return this.api.request({ method: 'GET', path: '/api/v1/c/orders',
      data: { page, pageSize, ...(displayStatus === null ? {} : { displayStatus }) } }, decodeOrderPage)
  }

  async detail(orderId: string): Promise<OrderDetailView> {
    const target = id(orderId)
    return this.api.request({ method: 'GET', path: `/api/v1/c/orders/${target}` }, value => {
      const detail = decodeOrderDetail(value)
      if (detail.orderId !== target) throw new Error('INVALID_RESPONSE')
      return detail
    })
  }

  /**
   * 支付结果确认（10号 §3.6.1，微信支付官方路线）：支付窗口正常结束后调一次，服务端向渠道查单
   * 并把结果当场应用到订单，返回最新订单详情与查单结论。无请求体；可安全重复（每次都是一次
   * 新的查单），所以不走带持久化日志的幂等写封装。
   */
  async confirmPayment(orderId: string): Promise<PaymentConfirmationReceipt> {
    const target = id(orderId)
    // 终态 X-Request-Id（23号）：每次确认都是一次新的查单，不复用旧请求编号。
    return this.api.request({ method: 'POST', path: `/api/v1/c/orders/${target}/payment-confirmation`, requestId: await this.api.uuid() }, value => {
      const { confirmation, order } = splitPaymentConfirmation(value)
      const detail = decodeOrderDetail(order)
      if (detail.orderId !== target) throw new Error('INVALID_RESPONSE')
      return { detail, confirmation }
    })
  }
}
