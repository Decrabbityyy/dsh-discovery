/**
 * 动态路由插件自己注册的两个端点：「模型发现」页里「模型目录」区块读的状态，
 * 以及刷新按钮要的重探结果。两条路由进门先过 connection 的鉴权，这里直接调处理器。
 */

import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { CATALOG_SERVICE, DYNAMIC_PROBE_PATH, DYNAMIC_ROUTES_PATH } from 'dsh-llm-discovery/vocabulary'
import type { RouteResponse } from 'dsh-llm-discovery/vocabulary'
import * as dynamicProvider from '../src/index.ts'
import type { RouteProfile } from '../src/config.ts'
import { formsStub } from './settings-stub.ts'
import { startProbeServer } from './server.ts'
import type { ProbeServer } from './server.ts'

interface RegisteredRoute {
  readonly path: string
  readonly handler: (req: unknown, res: unknown) => unknown
}

/** The webServer face: a path registry that records the handlers it was given. */
function routeRegistry(routes: Map<string, RegisteredRoute>): { register(route: RegisteredRoute): () => void } {
  return {
    register(route: RegisteredRoute): () => void {
      if (routes.has(route.path)) throw new Error(`duplicate ${route.path}`)
      routes.set(route.path, route)
      return () => { routes.delete(route.path) }
    },
  }
}

function routeOf(routes: Map<string, RegisteredRoute>, path: string): RegisteredRoute {
  const route = routes.get(path)
  if (route === undefined) throw new Error(`no route ${path}`)
  return route
}

/** 一条请求：headers 交给鉴权，body 用 Readable 喂给端点的 JSON 读取。 */
function requestOf(payload?: unknown, headers: Record<string, string> = {}): unknown {
  const body = payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]
  return Object.assign(Readable.from(body), { headers })
}

interface Answer {
  readonly status: number
  readonly text: string
  /** 解析出来的 JSON 体；401/403 那种纯文本应答没有。 */
  readonly json: Record<string, unknown> | undefined
}

/** 调一次路由处理器，把写回的状态码与报文读出来。 */
async function answer(route: RegisteredRoute, payload?: unknown): Promise<Answer> {
  let text = ''
  const res: RouteResponse = {
    statusCode: 200,
    setHeader: () => {},
    end: (value?: string) => { text = value ?? '' },
  }
  await route.handler(requestOf(payload), res)
  let json: Record<string, unknown> | undefined
  try {
    json = text.length === 0 ? undefined : JSON.parse(text) as Record<string, unknown>
  } catch {
    json = undefined
  }
  return { status: res.statusCode, text, json }
}

const LISTING = { data: [{ id: 'acme-x', context_window: 4096 }] }

/** 目录替身：只有 dyn 真正读的那几个成员，刷新次数可查。 */
function fakeCatalog(options: { entries?: number; ready?: Promise<void> } = {}): {
  catalog: unknown
  refreshes: () => number
} {
  let refreshes = 0
  const entries = options.entries ?? 1
  const status = { entries, refreshedAt: 1_789_900_000_000, source: 'storage' as const }
  return {
    refreshes: () => refreshes,
    catalog: {
      factsOf: () => undefined,
      inputModalitiesOf: () => undefined,
      envelope: () => ({ catalog: {}, modalities: {}, facts: {} }),
      status: () => status,
      refresh: () => {
        refreshes += 1
        return Promise.resolve(status)
      },
      ready: () => options.ready ?? Promise.resolve(),
    },
  }
}

let ctx: Context | undefined
let server: ProbeServer | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (server !== undefined) await server.close()
  server = undefined
})

/** 组合层写下来的那份配置：volatile 字段在这里是普通值，注册表按插件的 schema 解析成引用后才交给 `apply`。 */
type RawConfig = {
  routes?: Record<string, RouteProfile>
  timeoutMs?: number
  maxResponseBytes?: number
  enrichment?: boolean
}

interface Booted {
  readonly routes: Map<string, RegisteredRoute>
  /** 单条用例改它，就能让 connection 的鉴权拒绝下一次请求。 */
  readonly gate: { rejection: 401 | 403 | undefined }
}

/** Mount the seams plus the plugin over one config, capturing its routes. */
async function boot(
  config?: RawConfig,
  catalog: unknown = fakeCatalog().catalog,
): Promise<Booted> {
  const routes = new Map<string, RegisteredRoute>()
  const gate: Booted['gate'] = { rejection: undefined }
  const forms = formsStub()
  ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.provide('settings', forms.service as never)
  ctx.provide('connection', { requestRejection: () => gate.rejection } as never)
  ctx.provide('webServer', routeRegistry(routes) as never)
  ctx.provide(CATALOG_SERVICE, catalog)
  const fiber: Fiber = await ctx.plugin(dynamicProvider, config as never).await()
  forms.attach(fiber)
  await vi.waitFor(() => { expect(routes.size).toBe(2) })
  return { routes, gate }
}

describe('probe endpoint', () => {
  it('reports the declared routes and the catalog status it reads from the service', async () => {
    server = await startProbeServer({ '/models': { body: JSON.stringify(LISTING) } })
    const { routes } = await boot({ routes: { upstream: { baseURL: server.url, api: 'openai-completions' } } })

    const replied = await answer(routeOf(routes, DYNAMIC_PROBE_PATH), {})
    expect(replied.status).toBe(200)
    expect(replied.json).toEqual({
      routes: 1,
      modelsDev: { entries: 1, refreshedAt: 1_789_900_000_000, source: 'storage' },
    })
  })

  it('refreshes the catalog and re-probes every route on a refresh request', async () => {
    const fake = fakeCatalog()
    server = await startProbeServer({ '/models': { body: JSON.stringify(LISTING) } })
    const { routes } = await boot({ routes: { upstream: { baseURL: server.url, api: 'openai-completions' } } }, fake.catalog)
    const probed = (): number => server!.requests.filter(request => request.path === '/models').length

    // 挂载时的探测是后台起的：先等它落地，再拿它当基线，计数才不受调度顺序影响。
    await vi.waitFor(() => { expect(probed()).toBe(1) })
    const before = probed()

    const replied = await answer(routeOf(routes, DYNAMIC_PROBE_PATH), { refresh: true })
    expect(replied.status).toBe(200)
    expect(fake.refreshes()).toBe(1)
    expect(replied.json?.['probes']).toEqual([{ route: 'upstream', models: 1 }])
    expect(replied.json?.['routes']).toBe(1)
    expect(replied.json?.['modelsDev']).toMatchObject({ entries: 1, source: 'storage' })
    // The refresh probed the endpoint again rather than reusing the boot pass.
    expect(probed()).toBeGreaterThan(before)
  })

  it('reports a route whose probe failed', async () => {
    const { routes } = await boot({ routes: { broken: { baseURL: 'http://127.0.0.1:1', api: 'openai-completions' } } })

    const replied = await answer(routeOf(routes, DYNAMIC_PROBE_PATH), { refresh: true })
    const probes = replied.json?.['probes'] as Record<string, unknown>[]
    expect(probes[0]?.['route']).toBe('broken')
    expect(typeof probes[0]?.['error']).toBe('string')
    expect(probes[0]?.['models']).toBeUndefined()
  })

  it('waits for the catalog before the first probe', async () => {
    const gate = Promise.withResolvers<void>()
    server = await startProbeServer({ '/models': { body: JSON.stringify(LISTING) } })
    await boot({ routes: { upstream: { baseURL: server.url, api: 'openai-completions' } } }, fakeCatalog({ ready: gate.promise }).catalog)
    await new Promise(resolve => setTimeout(resolve, 10))
    // 目录还没就绪：一条路由都不注册。
    expect(ctx!.llm.listProviders().map(provider => provider.id)).toEqual([])

    gate.resolve()
    await vi.waitFor(() => {
      expect(ctx!.llm.listProviders().map(provider => provider.id)).toContain('upstream')
    })
  })

  it('refuses a refresh the connection gate rejects, without side effects', async () => {
    const fake = fakeCatalog()
    server = await startProbeServer({ '/models': { body: JSON.stringify(LISTING) } })
    const { routes, gate } = await boot({ routes: { upstream: { baseURL: server.url, api: 'openai-completions' } } }, fake.catalog)
    const probed = (): number => server!.requests.filter(request => request.path === '/models').length
    await vi.waitFor(() => { expect(probed()).toBe(1) })
    const before = probed()

    gate.rejection = 401
    const refused = await answer(routeOf(routes, DYNAMIC_PROBE_PATH), { refresh: true })
    expect(refused.status).toBe(401)
    expect(refused.text).toBe('unauthorized')
    // 没过鉴权：目录没重读，路由也没重探。
    expect(fake.refreshes()).toBe(0)
    expect(probed()).toBe(before)
  })
})

describe('routes endpoint', () => {
  it('writes a route through the settings service, reprobes it, and reads it back', async () => {
    server = await startProbeServer({ '/models': { body: JSON.stringify(LISTING) } })
    const { routes } = await boot({ routes: {} }, fakeCatalog().catalog)
    const endpoint = routeOf(routes, DYNAMIC_ROUTES_PATH)

    const written = await answer(endpoint, {
      op: 'set',
      routeId: 'upstream',
      route: { baseURL: server.url, api: 'openai-completions' },
    })
    expect(written.status).toBe(200)
    expect(written.json).toEqual({ routes: { upstream: { baseURL: server.url, api: 'openai-completions' } } })
    // 写进去的路由立刻能在 LLM 注册表上看到：Loader 点更 volatile 值后插件重探了一轮。
    await vi.waitFor(() => {
      expect(ctx!.llm.listProviders().map(provider => provider.id)).toContain('upstream')
    })
    const read = await answer(endpoint, { op: 'read' })
    expect(Object.keys(read.json?.['routes'] as Record<string, unknown>)).toEqual(['upstream'])
  })

  it('removes a route through an unset write', async () => {
    server = await startProbeServer({ '/models': { body: JSON.stringify(LISTING) } })
    const { routes } = await boot({ routes: { upstream: { baseURL: server.url, api: 'openai-completions' } } })

    const written = await answer(routeOf(routes, DYNAMIC_ROUTES_PATH), { op: 'unset', routeId: 'upstream' })
    expect(written.status).toBe(200)
    expect(written.json).toEqual({ routes: {} })
  })

  it('refuses a route id the namespace grammar rejects', async () => {
    const { routes } = await boot({ routes: {} })

    const refused = await answer(routeOf(routes, DYNAMIC_ROUTES_PATH), {
      op: 'set',
      routeId: 'Up Stream',
      route: { baseURL: 'http://127.0.0.1:1', api: 'openai-completions' },
    })
    expect(refused.status).toBe(400)
    expect(refused.json).toEqual({ error: 'routeId must be lowercase letters, digits, and hyphens' })
  })

  it('refuses an op it does not serve', async () => {
    const { routes } = await boot({ routes: {} })

    const refused = await answer(routeOf(routes, DYNAMIC_ROUTES_PATH), { op: 'rename', routeId: 'upstream' })
    expect(refused.status).toBe(400)
    expect(refused.json).toEqual({ error: 'op must be set or unset' })
  })

  it('reports a settings write the namespace refused', async () => {
    const routes = new Map<string, RegisteredRoute>()
    ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.provide('settings', { mutate: () => Promise.reject(new Error('namespace is read-only')) } as never)
    ctx.provide('connection', { requestRejection: () => undefined } as never)
    ctx.provide('webServer', routeRegistry(routes) as never)
    ctx.provide(CATALOG_SERVICE, fakeCatalog().catalog)
    await ctx.plugin(dynamicProvider)
    await vi.waitFor(() => { expect(routes.size).toBe(2) })

    const refused = await answer(routeOf(routes, DYNAMIC_ROUTES_PATH), {
      op: 'set',
      routeId: 'upstream',
      route: { baseURL: 'http://127.0.0.1:1', api: 'openai-completions' },
    })
    expect(refused.status).toBe(422)
    expect(refused.json).toEqual({ error: 'namespace is read-only' })
  })

  it('refuses a write the connection gate rejects, and writes nothing', async () => {
    const { routes, gate } = await boot({ routes: {} })
    const endpoint = routeOf(routes, DYNAMIC_ROUTES_PATH)

    gate.rejection = 401
    const refused = await answer(endpoint, {
      op: 'set',
      routeId: 'upstream',
      route: { baseURL: 'http://127.0.0.1:1', api: 'openai-completions' },
    })
    expect(refused.status).toBe(401)
    expect(refused.text).toBe('unauthorized')

    gate.rejection = undefined
    const read = await answer(endpoint, { op: 'read' })
    expect(read.json).toEqual({ routes: {} })
  })
})
