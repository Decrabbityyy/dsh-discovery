import type { Context } from '@deepseek-ai/cordis'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { AdapterRegistrationHandle } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { authContextFrom, credentialStoreFrom } from './auth.ts'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-settings/types'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import type { DirectoryRegistrationHandle } from '@deepseek-ai/dsh-llm'
import type { Config, RouteProfile } from './config.ts'
import { discoverDynamicProviders } from './provider.ts'
import type { DynamicProviderProfile } from './provider.ts'
import { loaderEntryId, onVolatileUpdate } from 'dsh-llm-discovery/loader-config'
import { assertUsableApiKey, catalogReasoningEfforts, discoverEndpoint, enrichModels, resolveDiscoveryConfig } from 'dsh-llm-discovery/engine'
import { CATALOG_SERVICE, DYNAMIC_PROBE_PATH, DYNAMIC_ROUTES_PATH, messageOf, readJsonBody, rejectUnauthorized, ROUTE_PATTERN, sendError, sendJson } from 'dsh-llm-discovery/vocabulary'
import type { CatalogStatus, ConnectionGateFace, RouteResponse, SharedCatalog, WebServerRouteFace } from 'dsh-llm-discovery/vocabulary'

export { Config } from './config.ts'
export type { RouteProfile } from './config.ts'
export { catalogReasoningEfforts } from 'dsh-llm-discovery/engine'
export type { ReasoningEfforts } from 'dsh-llm-discovery/engine'
export { assembleProfile, discoverDynamicProviders, toModel } from './provider.ts'
export type { DiscoveryDeps, DiscoveryOutcome, DynamicProviderProfile } from './provider.ts'

export const name = 'llm-dynamic-provider'
/** llm 注册表、设置表单写入面，以及 dsh-llm-discovery 提供的 models.dev 目录。 */
export const inject = ['llm', 'settings', CATALOG_SERVICE]

/** 本插件拥有的命名空间：探测 offer 用它，写设置的兜底名也是它（有 Loader 时用 entry id）。 */
export const DYNAMIC_NS = 'llm-dynamic-provider' as SettingsNamespace

/** 「模型发现」页的「模型目录」区块读的状态：声明的路由数与 models.dev 目录状态。 */
export interface DynamicRouteStatus {
  readonly routes: number
  readonly modelsDev: CatalogStatus
}

/** One route's outcome in a refresh report. */
interface RouteProbeReport {
  readonly route: string
  /** Models the route now serves; absent when the probe failed. */
  readonly models?: number
  readonly error?: string
}

/** Mount the dynamic-provider adapter: declared routes register on first successful probe. */
export function apply(ctx: Context, config?: Config): void {
  /** 写设置的命名空间就是本插件的 Loader entry id。 */
  const settingsTarget = (): string => loaderEntryId(ctx, DYNAMIC_NS)

  // 目录由 dsh-llm-discovery 提供（`inject` 保证它在）：facts 查询、模态与状态都读它。
  const catalog = ctx.get(CATALOG_SERVICE) as SharedCatalog

  /** One route-table write, answered with the table as it reads after the write. */
  const writeRoute = async (res: RouteResponse, payload: unknown): Promise<void> => {
    const body = (payload ?? {}) as { op?: unknown; routeId?: unknown; route?: unknown }
    const routeId = typeof body.routeId === 'string' ? body.routeId : ''
    if (!ROUTE_PATTERN.test(routeId)) {
      sendError(res, 400, 'routeId must be lowercase letters, digits, and hyphens')
      return
    }
    try {
      if (body.op === 'set') {
        await ctx.settings.mutate(settingsTarget(), [{ op: 'set', path: ['routes', routeId], value: body.route }])
      } else if (body.op === 'unset') {
        await ctx.settings.mutate(settingsTarget(), [{ op: 'unset', path: ['routes', routeId] }])
      } else {
        sendError(res, 400, 'op must be set or unset')
        return
      }
    } catch (error) {
      sendError(res, 422, messageOf(error))
      return
    }
    sendJson(res, 200, { routes: declaredRoutes() })
  }

  // The discovery offer doubles as the loaded-signal the settings panel
  // probes: it answers only while this plugin is mounted. The reply carries the
  // endpoint's own levels (catalog as fallback); the host projects the reply
  // down to its contract fields, so a browser sees them only once the contract
  // carries them.
  const discovery = resolveDiscoveryConfig(config)
  ctx.llm.registerModelDiscovery(DYNAMIC_NS, async (request, signal) => {
    const raw = await discoverEndpoint({ ...request, ...(signal === undefined ? {} : { signal }) }, discovery)
    const enriched = discovery.enrichment ? enrichModels(raw) : [...raw]
    return enriched.map((model) => {
      const fact = catalog.factsOf(model.id)
      return {
        ...model,
        ...model.name === undefined && fact?.displayName !== undefined ? { name: fact.displayName } : {},
        ...model.contextWindow === undefined && fact?.contextWindow !== undefined ? { contextWindow: fact.contextWindow } : {},
        ...model.maxTokens === undefined && fact?.maxTokens !== undefined ? { maxTokens: fact.maxTokens } : {},
        reasoningEfforts: model.reasoningEfforts ?? catalogReasoningEfforts(model.id),
      }
    })
  })

  // Live profiles the adapter reads per request; rebuilt on each reprobe.
  let current = new Map<string, DynamicProviderProfile>()
  let registration: AdapterRegistrationHandle | undefined

  const adapter = new PiAiAdapter({
    auth: { credentials: credentialStoreFrom(ctx), authContext: authContextFrom(ctx) },
    profiles: () => current,
    resolveApiKey: async (provider, profile) => {
      const ref = profile.apiKeyEnv
      // A route naming no credential is an unauthenticated endpoint.
      if (ref === undefined) return 'dsh-no-key'
      const credentials = ctx.get('credentials')
      const hit = credentials !== undefined
        ? (await credentials.resolve(ref))?.value
        : launchEnvironmentOf(ctx).get(ref)?.value
      if (hit !== undefined && hit.length > 0) return assertUsableApiKey(hit, 'dsh-llm-dynamic-provider', ref)
      throw new LlmError(
        `llm-dynamic-provider: no credential for provider route "${provider}"; its profile resolves ${String(ref)},`
        + ' which is not set — store it through the credentials service or export it',
        'MISSING_CREDENTIAL',
      )
    },
  })

  /** Swap the served profile set: register on first use, replace after that. */
  const swapProfiles = (next: Map<string, DynamicProviderProfile>): void => {
    current = next
    const names = [...next.keys()]
    if (registration === undefined) {
      if (names.length === 0) return
      registration = ctx.llm.registerAdapter(names, adapter)
    } else {
      registration.replace(names)
    }
  }

  /** The declared routes: this plugin's Config holds the whole table as one volatile reference. */
  const declaredRoutes = (): Record<string, RouteProfile> => config?.routes?.get() ?? {}

  /** Mirror the declared routes into the LLM configurable-provider directory. */
  let directory: DirectoryRegistrationHandle | undefined
  const syncDirectory = (): void => {
    const entries: LlmConfigurableProvider[] = Object.entries(declaredRoutes()).map(([routeKey, route]) => ({
      provider: routeKey,
      displayName: route.displayName ?? routeKey,
      settingsNs: settingsTarget(),
      settingsPath: ['routes', routeKey],
      declared: true,
    }))
    if (directory === undefined) {
      if (entries.length === 0) return
      directory = ctx.llm.registerConfigurableProviders(entries)
    } else {
      directory.replace(entries)
    }
  }

  /** Probe every declared route and swap in the freshly discovered profiles. */
  const reprobe = async (): Promise<readonly RouteProbeReport[]> => {
    const routes = declaredRoutes()
    const outcome = await discoverDynamicProviders(ctx, routes, config, { signal: undefined }, {
      inputModalitiesOf: catalog.inputModalitiesOf,
      factsOf: catalog.factsOf,
    })
    // The probe may outlive the plugin: a disposed fiber's registration is
    // gone, so swapping routes now would throw REGISTRATION_DISPOSED. FiberState
    // is a const enum (no runtime binding); DISPOSED is its fifth member.
    if ((ctx.fiber.state as number) === 4) return []
    for (const { route, message } of outcome.failed) {
      ctx.logger.warn(`dynamic provider "${route}" probe failed: ${message}`)
    }
    // A route removed from the namespace leaves the registry; a route whose
    // probe now fails keeps its last served profile.
    const next = new Map<string, DynamicProviderProfile>()
    for (const [name, profile] of current) {
      if (name in routes && !outcome.discovered.has(name)) next.set(name, profile)
    }
    for (const [name, profile] of outcome.discovered) next.set(name, profile)
    swapProfiles(next)
    return [
      ...[...outcome.discovered].map(([route, profile]) => ({ route, models: profile.piProvider.getModels().length })),
      ...outcome.failed.map(({ route, message }) => ({ route, error: message })),
    ]
  }

  /** 「模型目录」区块读的端点：不刷新时报状态，带 `refresh` 时重读目录并重新探测所有路由。 */
  const routeStatus = (): DynamicRouteStatus => ({
    routes: Object.keys(declaredRoutes()).length,
    modelsDev: catalog.status(),
  })

  /**
   * 设置页的两个端点由本插件自己注册（fiber 归属、卸载撤销都照旧），但每条路由进门
   * 先过 connection 的会话 cookie 与 Host/Origin 校验，不再是能绕开鉴权的裸路由。
   */
  const serve = (scope: Context): void => {
    const connection = scope.get('connection') as ConnectionGateFace | undefined
    const webServer = scope.get('webServer') as WebServerRouteFace | undefined
    if (connection === undefined || webServer === undefined) return
    // 路由声明的读写端点：body 是 JSON，`read` 读表，`set`/`unset` 写表。
    scope.effect(() => webServer.register({
      kind: 'exact',
      path: DYNAMIC_ROUTES_PATH,
      handler: async (req, res) => {
        if (rejectUnauthorized(connection, req, res)) return
        const payload = await readJsonBody(req)
        if ((payload as { op?: unknown } | undefined)?.op === 'read') {
          sendJson(res, 200, { routes: declaredRoutes() })
          return
        }
        await writeRoute(res, payload)
      },
    }), 'llm-dynamic-provider: routes endpoint')
    scope.effect(() => webServer.register({
      kind: 'exact',
      path: DYNAMIC_PROBE_PATH,
      handler: async (req, res) => {
        if (rejectUnauthorized(connection, req, res)) return
        const request = ((await readJsonBody(req)) ?? {}) as { refresh?: unknown }
        if (request.refresh !== true) {
          sendJson(res, 200, routeStatus())
          return
        }
        const modelsDev = await catalog.refresh()
        const probes = await reprobe()
        sendJson(res, 200, { ...routeStatus(), modelsDev, probes })
      },
    }), 'llm-dynamic-provider: probe endpoint')
  }

  // Both services may mount after this plugin; the inject waits for them.
  ctx.inject(['connection', 'webServer'], serve)

  // Hot-edit: adding or editing a route reprobes without a restart, and removing
  // one withdraws its route on the same pass. The directory re-syncs with it.
  const onRoutesChanged = (): void => {
    syncDirectory()
    void reprobe()
  }
  onVolatileUpdate(ctx, onRoutesChanged)
  // Publish the namespace's exposure before serving: the directory is what
  // admits it to the proxy's exposed set.
  syncDirectory()
  // 目录先落到内存，再按它注册路由并实时探测：否则首次注册会缺名称与容量。
  void catalog.ready().then(() => reprobe())
}
