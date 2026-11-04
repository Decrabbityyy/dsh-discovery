/** 测试用的端点桩：按路径分派 JSON POST，未声明的路径回 404，等价于没装那个插件。 */

import { vi } from 'vitest'

/** 一个端点的答复：状态码（默认 200）与 JSON 体，或者直接抛出来表示传输失败。 */
export type EndpointReply = { readonly status?: number; readonly body: unknown }

export type EndpointTable = Record<string, (payload: unknown) => EndpointReply | Promise<EndpointReply>>

const NOT_FOUND = { ok: false, status: 404, text: () => Promise.resolve('not found') }

export function stubEndpoints(table: EndpointTable): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (input: unknown, init?: { body?: string }) => {
    const path = String(input)
    const handler = table[path]
    if (handler === undefined) return NOT_FOUND
    const payload = init?.body === undefined ? undefined : (JSON.parse(init.body) as unknown)
    const reply = await handler(payload)
    const text = reply.body === undefined ? '' : JSON.stringify(reply.body)
    return { ok: (reply.status ?? 200) < 400, status: reply.status ?? 200, text: () => Promise.resolve(text) }
  })
  vi.stubGlobal('fetch', mock)
  return mock
}
