/**
 * 设置页的宿主半边：把共享目录服务的 envelope 与状态挂在自己的 exact 路由上，进门前过 connection 的会话与来源校验。
 */

import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { CATALOG_SERVICE, UI_CATALOG_PATH, UI_CATALOG_STATUS_PATH } from 'dsh-llm-discovery/vocabulary'
import type { RouteRequest, RouteResponse } from 'dsh-llm-discovery/vocabulary'
import { apply } from '../src/index.ts'

/** 目录服务的替身：只有宿主半边真正读的那几个成员。 */
const ENVELOPE = {
  catalog: { 'grok-4.6': ['low', 'high'] },
  modalities: { 'grok-4.6': { input: ['text', 'image'], output: ['text'] } },
  facts: { 'grok-4.6': { name: 'Grok 4.6', contextWindow: 500_000, maxTokens: 500_000 } },
  sources: { 'grok-4.6': ['xai'] },
}

const STATUS = { entries: 2, refreshedAt: 1_789_900_000_000, source: 'storage' as const }

function fakeCatalog(): {
  service: Record<string, unknown>
  refreshes: () => number
  statusReads: () => number
  envelopeReads: () => number
} {
  let refreshes = 0
  let statusReads = 0
  let envelopeReads = 0
  return {
    refreshes: () => refreshes,
    statusReads: () => statusReads,
    envelopeReads: () => envelopeReads,
    service: {
      factsOf: () => undefined,
      inputModalitiesOf: () => undefined,
      envelope: () => {
        envelopeReads += 1
        return ENVELOPE
      },
      status: () => {
        statusReads += 1
        return STATUS
      },
      refresh: () => {
        refreshes += 1
        return Promise.resolve(STATUS)
      },
      ready: () => Promise.resolve(),
    },
  }
}

interface RegisteredRoute {
  readonly kind: 'exact'
  readonly path: string
  readonly handler: (req: RouteRequest, res: RouteResponse) => void | Promise<void>
}

/** A path registry mirroring the real webServer: duplicate paths throw, the disposer frees the path. */
function fakeWebServer(routes: Map<string, RegisteredRoute>): { register(route: RegisteredRoute): () => void } {
  return {
    register(route: RegisteredRoute): () => void {
      if (routes.has(route.path)) throw new Error(`duplicate ${route.path}`)
      routes.set(route.path, route)
      return () => { routes.delete(route.path) }
    },
  }
}

/** A POST carrying one JSON body, shaped like the browser's request. */
function request(payload: unknown): RouteRequest {
  const stream = Readable.from([Buffer.from(JSON.stringify(payload))])
  return Object.assign(stream, { headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' } }) as unknown as RouteRequest
}

/** Invoke one registered route and read back what it wrote. */
async function answer(route: RegisteredRoute, payload: unknown = {}): Promise<{ status: number; body: unknown }> {
  let text = ''
  const res: RouteResponse = {
    statusCode: 200,
    setHeader: () => {},
    end: (value?: string) => { text = value ?? '' },
  }
  await route.handler(request(payload), res)
  return { status: res.statusCode, body: text.startsWith('{') ? JSON.parse(text) as unknown : text }
}

async function mount(
  routes: Map<string, RegisteredRoute>,
  catalog: Record<string, unknown>,
  rejection?: 401 | 403,
): Promise<Context> {
  const ctx = new Context()
  ctx.provide('webServer', fakeWebServer(routes))
  ctx.provide('connection', { requestRejection: () => rejection })
  ctx.provide(CATALOG_SERVICE, catalog)
  await ctx.plugin(apply)
  return ctx
}

describe('section catalog endpoints', () => {
  it('answers the shared envelope on the catalog path', async () => {
    const routes = new Map<string, RegisteredRoute>()
    const ctx = await mount(routes, fakeCatalog().service)
    await expect(answer(routes.get(UI_CATALOG_PATH)!)).resolves.toEqual({ status: 200, body: ENVELOPE })
    await ctx.fiber.dispose()
  })

  it('answers the status on the status path and refreshes only when asked', async () => {
    const routes = new Map<string, RegisteredRoute>()
    const fake = fakeCatalog()
    const ctx = await mount(routes, fake.service)
    const route = routes.get(UI_CATALOG_STATUS_PATH)!

    await expect(answer(route)).resolves.toEqual({ status: 200, body: STATUS })
    expect(fake.refreshes()).toBe(0)

    await expect(answer(route, { refresh: false })).resolves.toEqual({ status: 200, body: STATUS })
    expect(fake.refreshes()).toBe(0)

    await expect(answer(route, { refresh: true })).resolves.toEqual({ status: 200, body: STATUS })
    expect(fake.refreshes()).toBe(1)
    await ctx.fiber.dispose()
  })

  it('refuses a request connection would not authenticate, without touching the catalog', async () => {
    const routes = new Map<string, RegisteredRoute>()
    const fake = fakeCatalog()
    const ctx = await mount(routes, fake.service, 401)

    await expect(answer(routes.get(UI_CATALOG_PATH)!)).resolves.toEqual({ status: 401, body: 'unauthorized' })
    await expect(answer(routes.get(UI_CATALOG_STATUS_PATH)!, { refresh: true }))
      .resolves.toEqual({ status: 401, body: 'unauthorized' })
    expect(fake.refreshes()).toBe(0)
    expect(fake.statusReads()).toBe(0)
    expect(fake.envelopeReads()).toBe(0)
    await ctx.fiber.dispose()
  })

  it('withdraws its routes with the fiber and re-registers on the next mount', async () => {
    const routes = new Map<string, RegisteredRoute>()
    const ctx = new Context()
    ctx.provide('webServer', fakeWebServer(routes))
    ctx.provide('connection', { requestRejection: () => undefined })
    ctx.provide(CATALOG_SERVICE, fakeCatalog().service)
    const first = await ctx.plugin(apply)
    expect(routes.size).toBe(2)
    await first.dispose()
    expect(routes.size).toBe(0)
    // A reload finds the paths free rather than rejected as duplicates.
    const second = await ctx.plugin(apply)
    expect(routes.size).toBe(2)
    await second.dispose()
    await ctx.fiber.dispose()
  })

  it('waits for a connection and a web server that mount after the plugin', async () => {
    const routes = new Map<string, RegisteredRoute>()
    const ctx = new Context()
    ctx.provide(CATALOG_SERVICE, fakeCatalog().service)
    const fiber = await ctx.plugin(apply)
    expect(routes.size).toBe(0)
    ctx.provide('webServer', fakeWebServer(routes))
    expect(routes.size).toBe(0)
    ctx.provide('connection', { requestRejection: () => undefined })
    await vi.waitFor(() => { expect(routes.size).toBe(2) })
    await fiber.dispose()
    await ctx.fiber.dispose()
  })

  it('does nothing without the shared catalog service', () => {
    const routes = new Map<string, RegisteredRoute>()
    const ctx = new Context()
    ctx.provide('webServer', fakeWebServer(routes))
    ctx.provide('connection', { requestRejection: () => undefined })
    apply(ctx)
    expect(routes.size).toBe(0)
  })
})
