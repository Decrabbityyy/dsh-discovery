/** 浏览器侧调插件自己的 JSON 端点：同源 `POST`，路由由宿主 connection 做会话与来源鉴权。 */

/** 一次调用失败；`status` 是响应的 HTTP 状态（401/403 表示没过鉴权）。 */
export class HttpError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

/** POST 一个 JSON 体，读回 JSON；非 2xx 抛 {@link HttpError}，消息取响应里的 `error`。 */
export async function postJson<T>(path: string, payload: unknown = {}): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const text = await response.text()
  let body: unknown
  try {
    body = text.length === 0 ? undefined : JSON.parse(text) as unknown
  } catch {
    throw new HttpError(`接口 ${path} 没有回 JSON（HTTP ${response.status}）`, response.status)
  }
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : response.status === 401 || response.status === 403
        ? `未授权（HTTP ${response.status}）：这个页面没有有效的会话凭证`
        : `HTTP ${response.status}`
    throw new HttpError(message, response.status)
  }
  return body as T
}
