import type { Context } from '@deepseek-ai/cordis'
import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-llm'
import { DISCOVERY_NAMESPACE, discoverEndpoint, enrichModels, resolveDiscoveryConfig } from './engine.ts'
import type { Config } from './engine.ts'
import { provideModelCatalog } from './catalog/service.ts'
import { onVolatileUpdate } from './loader-config.ts'
import { DISCOVERY_MODELS_PATH, messageOf, readJsonBody, rejectUnauthorized, sendError, sendJson } from './vocabulary.ts'
import type { ConnectionGateFace, SharedCatalog, WebServerRouteFace } from './vocabulary.ts'

export { Config, resolveDiscoveryConfig } from './engine.ts'
export type { EngineSwitches, ResolvedDiscoveryConfig } from './engine.ts'
export { DISCOVERY_NAMESPACE, discoverEndpoint, enrichModels } from './engine.ts'
export type { DiscoverySettingsSection } from './vocabulary.ts'

export const name = 'llm-discovery'
/** 探测 offer 注册在 llm 注册表上。 */
export const inject = ['llm']

/** 用目录补端点没披露的显示名称与容量：端点报的值优先，`x-ai/grok-4.6` 解析到自己那条， 而不是被裸名条目顶掉。 */
export function enrichModelsFromCatalog(
  models: readonly LlmDiscoveredModel[],
  catalog: Pick<SharedCatalog, 'factsOf'>,
): LlmDiscoveredModel[] {
  return models.map((model) => {
    const fact = catalog.factsOf(model.id)
    if (fact === undefined) return { ...model }
    return {
      ...model,
      ...model.name === undefined && fact.displayName !== undefined ? { name: fact.displayName } : {},
      ...model.contextWindow === undefined && fact.contextWindow !== undefined ? { contextWindow: fact.contextWindow } : {},
      ...model.maxTokens === undefined && fact.maxTokens !== undefined ? { maxTokens: fact.maxTokens } : {},
    }
  })
}

export function apply(ctx: Context, config?: Config): void {
  const resolved = resolveDiscoveryConfig(config)
  // 目录是另外两个插件的硬依赖，所以这个开关只管本插件：关掉时只用本地已有的目录、不联网刷新、也不补全探测回复。
  const catalog = provideModelCatalog(ctx, {
    offline: !resolved.enrichment,
    refreshIntervalMs: resolved.catalogRefreshIntervalMinutes * 60_000,
  })

  // 刷新间隔是本插件 Config 里标了 `.volatile()` 的那一格：设置页把新值写进 profile，
  // Loader 就地点进交下来的引用、只通知 owner fiber，这里重排定时器即可，不用重启。
  const schedule = (): void => {
    const minutes = config?.catalogRefreshIntervalMinutes?.get() ?? resolved.catalogRefreshIntervalMinutes
    catalog.setRefreshIntervalMs(minutes * 60_000)
  }
  onVolatileUpdate(ctx, schedule)
  schedule()

  // 结果里的 `reasoningEfforts` 是端点自报的档位；宿主 discoverModels 尚未透传它，
  // 目前只有本进程内的调用方（动态路由装配 pi-ai 模型）看得到。
  ctx.llm.registerModelDiscovery(DISCOVERY_NAMESPACE, async (request) => {
    const [raw] = await Promise.all([discoverEndpoint(request, resolved), catalog.ready()])
    const bundled = resolved.enrichment ? enrichModels(raw) : [...raw]
    return resolved.enrichment ? enrichModelsFromCatalog(bundled, catalog) : bundled
  })

  // 设置页的探测走这条带鉴权的路由：宿主的 discoverModels 会把结果投影成契约五格，档位过不去。
  const serve = (scope: Context): void => {
    const connection = scope.get('connection') as ConnectionGateFace | undefined
    const webServer = scope.get('webServer') as WebServerRouteFace | undefined
    if (connection === undefined || webServer === undefined) return
    scope.effect(() => webServer.register({
      kind: 'exact',
      path: DISCOVERY_MODELS_PATH,
      handler: async (req, res) => {
        if (rejectUnauthorized(connection, req, res)) return
        const draft = await readJsonBody(req) as { baseURL?: unknown; api?: unknown; apiKey?: unknown } | undefined
        const baseURL = typeof draft?.baseURL === 'string' ? draft.baseURL.trim() : ''
        if (baseURL.length === 0) return sendError(res, 400, 'baseURL 不能为空')
        try {
          const models = await discoverEndpoint({
            baseURL,
            ...typeof draft?.api === 'string' && draft.api.length > 0 ? { api: draft.api } : {},
            ...typeof draft?.apiKey === 'string' && draft.apiKey.length > 0 ? { apiKey: draft.apiKey } : {},
          }, resolved)
          sendJson(res, 200, { models })
        } catch (error) {
          sendError(res, 422, messageOf(error))
        }
      },
    }), 'llm-discovery: models endpoint')
  }

  ctx.inject(['connection', 'webServer'], serve)
}
