/** 探测路由：端点自报的档位与图片支持走这条，宿主的 discoverModels 投影过不去；进门先过 connection 的鉴权。 */

import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as discovery from '../src/index.ts'
import { DISCOVERY_NAMESPACE } from '../src/index.ts'
import { DISCOVERY_MODELS_PATH } from '../src/vocabulary.ts'
import { startProbeServer } from './support/server.ts'
import type { ProbeServer } from './support/server.ts'

/** 只提供已经存好的那条记录：没有刷新，也不会被写。 */
function storedCatalog(): { open(): Promise<unknown> } {
  return {
    open: () => Promise.resolve({
      name: 'llm_models_dev_catalog',
      global: { get: () => ({ fetchedAt: 7 }), set: () => Promise.resolve() },
      table: () => ({ get: () => ({ entries: {} }), put: () => Promise.resolve(), entries: () => new Map().entries() }),
      close: () => Promise.resolve(),
    }),
  }
}

type Handler = (req: unknown, res: unknown) => void | Promise<void>

/** 记下注册进来的 exact 路由，好让用例直接调处理器。 */
function webServerStub(routes: Map<string, Handler>): unknown {
  return {
    register(route: { path: string; handler: Handler }): () => void {
      routes.set(route.path, route.handler)
      return () => routes.delete(route.path)
    },
  }
}

/** 调一次处理器：请求体走真的可读流，应答收状态码与报文。 */
async function call(handler: Handler, payload: unknown): Promise<{ status: number; body: unknown }> {
  const req = Readable.from([Buffer.from(JSON.stringify(payload))])
  let status = 200
  let text = ''
  let json = false
  await handler(req, {
    get statusCode() { return status },
    set statusCode(value: number) { status = value },
    setHeader: (name: string, value: string) => { if (name === 'content-type' && value.includes('application/json')) json = true },
    end: (chunk?: string) => { text = chunk ?? '' },
  })
  return { status, body: json && text.length > 0 ? JSON.parse(text) : text }
}

let ctx: Context | undefined
let server: ProbeServer | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (server !== undefined) await server.close()
  server = undefined
  vi.unstubAllGlobals()
})

/** Boot the plugin over one fixture endpoint; `rejection` answers the connection gate. */
async function boot(
  routes: Parameters<typeof startProbeServer>[0],
  rejection: () => 401 | 403 | undefined = () => undefined,
): Promise<Handler> {
  server = await startProbeServer(routes)
  const handlers = new Map<string, Handler>()
  const context = new Context()
  await context.plugin(LlmRuntime)
  context.provide('storageDomain', storedCatalog())
  context.provide('webServer', webServerStub(handlers))
  context.provide('connection', { requestRejection: rejection })
  await context.plugin(discovery)
  ctx = context
  const handler = handlers.get(DISCOVERY_MODELS_PATH)
  if (handler === undefined) throw new Error(`${DISCOVERY_MODELS_PATH} was not registered`)
  return handler
}

describe('probe route', () => {
  it('answers the capabilities the host offer drops', async () => {
    const handler = await boot({
      '/models': {
        body: JSON.stringify({
          data: [
            { id: 'cn:hy3', context_length: 192_000, max_output_tokens: 64_000, reasoning_supported_efforts: ['low', 'high'], supports_images: true },
            { id: 'acme-local' },
          ],
        }),
      },
    })
    await expect(call(handler, { baseURL: server?.url, api: 'openai-completions', apiKey: 'sk-draft' })).resolves.toEqual({
      status: 200,
      body: {
        models: [
          {
            id: 'cn:hy3',
            contextWindow: 192_000,
            maxTokens: 64_000,
            inputModalities: ['text', 'image'],
            reasoningEfforts: { low: 'low', high: 'high' },
          },
          { id: 'acme-local' },
        ],
      },
    })

    // 同一个端点走宿主 offer：只剩契约五格，档位被投影掉。
    await expect(ctx?.llm.discoverModels(DISCOVERY_NAMESPACE, { baseURL: server?.url ?? '' })).resolves.toEqual([
      { id: 'cn:hy3', contextWindow: 192_000, maxTokens: 64_000, inputModalities: ['text', 'image'] },
      { id: 'acme-local' },
    ])
  })

  it('refuses everyone the gate rejects, without probing', async () => {
    const handler = await boot({ '/models': { status: 200, body: JSON.stringify({ data: [{ id: 'x' }] }) } }, () => 401)
    const answered = await call(handler, { baseURL: server?.url })
    expect(answered.status).toBe(401)
    expect(server?.requests).toHaveLength(0)
  })

  it('rejects a request without a baseURL', async () => {
    const handler = await boot({ '/models': { body: JSON.stringify({ data: [] }) } })
    await expect(call(handler, { baseURL: '  ' })).resolves.toEqual({ status: 400, body: { error: 'baseURL 不能为空' } })
  })

  it('reports a failed interrogation as a 422 message', async () => {
    const handler = await boot({ '/models': { status: 401, body: '{}' } })
    const answered = await call(handler, { baseURL: server?.url })
    expect(answered.status).toBe(422)
    expect(answered.body).toEqual({ error: expect.stringContaining('/models answered 401; check the API key') })
  })

  it('registers its route when the services mount after the plugin', async () => {
    const handlers = new Map<string, Handler>()
    const context = new Context()
    ctx = context
    await context.plugin(LlmRuntime)
    context.provide('storageDomain', storedCatalog())
    await context.plugin(discovery)
    expect(handlers.size).toBe(0)
    context.provide('webServer', webServerStub(handlers))
    context.provide('connection', { requestRejection: () => undefined })
    await vi.waitFor(() => { expect(handlers.has(DISCOVERY_MODELS_PATH)).toBe(true) })
  })
})
