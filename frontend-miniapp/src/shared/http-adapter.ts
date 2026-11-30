import type { Transport } from './request'
import { assertApiOrigin } from './api-origin'
export type PlatformRequest = (options: {
  url: string; method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  data?: Record<string, unknown>; header: Record<string, string>; timeout: number;
}) => Promise<{ statusCode: number; data: unknown }>

const DEFAULT_TIMEOUT_MS = 15000
// 发起支付由后端同步调用渠道（预下单）。2026-11-30 实测：后端重启后的第一笔从进来到返回约 16 秒
// （渠道本身约 6 秒），超过普通接口的 15 秒上限时小程序先行放弃，而后端其实已经建好了支付单。
// 只有这一条路放到 30 秒；其余接口保持 15 秒不变。
const PAY_LAUNCH_TIMEOUT_MS = 30000
const PAY_LAUNCH_PATH = /^\/api\/v1\/c\/orders\/[1-9][0-9]{0,18}\/payments$/

/** Client timeout in milliseconds for one request path. */
export function requestTimeoutMs(path: string): number {
  return PAY_LAUNCH_PATH.test(path) ? PAY_LAUNCH_TIMEOUT_MS : DEFAULT_TIMEOUT_MS
}

export function createHttpAdapter(baseUrl: string, request: PlatformRequest, allowLocalHttp = false): Transport {
  assertApiOrigin(baseUrl, allowLocalHttp)
  return spec => request({ url: baseUrl + spec.path, method: spec.method,
    data: spec.data, header: spec.headers, timeout: requestTimeoutMs(spec.path) })
}
