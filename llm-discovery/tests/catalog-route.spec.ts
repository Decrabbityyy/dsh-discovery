/** 目录路由：本插件拥有目录服务，也由它把目录与状态交给浏览器面，进门前过 connection 的鉴权。 */

import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as discovery from '../src/index.ts'
import { CATALOG_PATH, CATALOG_STATUS_PATH } from '../src/vocabulary.ts'

type Handler = (req: unknown, res: unknown) => void | Promise<void>

/** 存好的目录是空的：这里只验路由，不验目录内容。 */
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

function webServerStub(routes: Map<string, Handler>): unknown {
  return {
    register(route: { path: string; handler: Handler }): () => void {
      routes.set(route.path, route.handler)
      return () => { routes.delete(route.path) }
    },
  }
}

async function call(handler: Handler, payload: unknown = {}): Promise<{ status: number; body: unknown }> {
  const req = Readable.from([Buffer.from(JSON.stringify(payload))])
  let status = 200
  let text = ''
  let json = false
  await handler(req, {
    get statusCode() { return status },
    set statusCode(value: number) { status = value },
    setHeader: (_name: string, value: string) => { if (value.includes('application/json')) json = true },
    end: (chunk?: string) => { text = chunk ?? '' },
  })
  return { status, body: json && text.length > 0 ? JSON.parse(text) : text }
}

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  vi.unstubAllGlobals()
})

/** Boot the plugin with a mounted webServer and an allow-all gate. */
async function boot(rejection: () => 401 | 403 | undefined = () => undefined): Promise<Map<string, Handler>> {
  // models.dev 的抓取在这里没有意义：给一个立刻答空的桩，刷新只验次数。
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, headers: { get: () => '"etag"' }, json: () => Promise.resolve({}) })))
  const routes = new Map<string, Handler>()
  const context = new Context()
  await context.plugin(LlmRuntime)
  context.provide('storageDomain', storedCatalog())
  context.provide('webServer', webServerStub(routes))
  context.provide('connection', { requestRejection: rejection })
  await context.plugin(discovery)
  ctx = context
  return routes
}

describe('catalog routes', () => {
  it('answers the envelope on the catalog path', async () => {
    const routes = await boot()
    const answered = await call(routes.get(CATALOG_PATH)!)
    expect(answered.status).toBe(200)
    expect(answered.body).toMatchObject({ catalog: {}, modalities: {}, facts: {} })
  })

  it('answers the status and refreshes only when asked', async () => {
    const routes = await boot()
    const status = routes.get(CATALOG_STATUS_PATH)!
    const first = await call(status)
    const fetchesAfterMount = vi.mocked(globalThis.fetch).mock.calls.length
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ entries: 0 })

    await call(status, { refresh: false })
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(fetchesAfterMount)

    await call(status, { refresh: true })
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBeGreaterThan(fetchesAfterMount)
  })

  it('refuses everyone the gate rejects, without touching the catalog', async () => {
    const routes = await boot(() => 401)
    // 挂载后目录自己会异步抓一次 models.dev，等它落定再取基线；被拒的请求不该再抓。
    await new Promise(resolve => setTimeout(resolve, 50))
    const fetchesAfterMount = vi.mocked(globalThis.fetch).mock.calls.length
    for (const path of [CATALOG_PATH, CATALOG_STATUS_PATH]) {
      await expect(call(routes.get(path)!, { refresh: true })).resolves.toEqual({ status: 401, body: 'unauthorized' })
    }
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(fetchesAfterMount)
  })

  it('withdraws its routes with the fiber and re-registers on the next mount', async () => {
    const routes = await boot()
    expect(routes.size).toBe(3)
    await ctx?.fiber.dispose()
    ctx = undefined
    expect(routes.size).toBe(0)

    const reloaded = await boot()
    expect(reloaded.size).toBe(3)
  })
})
