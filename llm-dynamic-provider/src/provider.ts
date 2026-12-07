import { createProvider } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import type { Api, Model, Provider, ProviderStreams } from '@earendil-works/pi-ai'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { LlmError, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { assertUsableApiKey, discoverEndpoint, enrichModels, resolveDiscoveryConfig, catalogReasoningEfforts } from 'dsh-llm-discovery/engine'
import type { DiscoveredModel } from 'dsh-llm-discovery/engine'
import type { Config, RouteProfile } from './config.ts'

/** The wire protocols a dynamic route may speak, mapped to pi-ai's lazy API factories. */
const PROTOCOLS: Readonly<Record<string, () => ProviderStreams>> = {
  'openai-completions': openAICompletionsApi,
  'openai-responses': openAIResponsesApi,
  'anthropic-messages': anthropicMessagesApi,
  'google-generative-ai': googleGenerativeAIApi,
}

/** pi-ai's sizing defaults, mirrored so a discovered model is always fully sized. */
const DEFAULT_CONTEXT_WINDOW = 262_144
const DEFAULT_MAX_TOKENS = 32_768

/**
 * Image budgets for a route this plugin assembles. The 0.2.3-alpha host line
 * renamed the per-image cap from `requestImageMaxBytes` to `maxImageBytes` and
 * added three count budgets to its resolved profile; the 0.2.0-rc line reads
 * the first spelling and ignores the rest. Carrying both keeps one build
 * correct on either line, and matches llm-pi-ai's own defaults.
 */
const IMAGE_POLICY = {
  maxRequestImages: 50,
  imageOffloadCountQuantum: 10,
  requestImageBudgetCount: 20,
  requestImageMaxBytes: 1024 * 1024,
  maxImageBytes: 1024 * 1024,
} as const

/** A profile this plugin assembled, with two invariants the harness contract does not state: `piProvider` is always built here (a route that could not be */
export interface DynamicProviderProfile extends ResolvedPiAiProviderProfile {
  readonly piProvider: Provider
  readonly modelErrors: ReadonlyMap<string, string>
}

/** The per-route outcome of one discovery pass. */
export interface DiscoveryOutcome {
  readonly discovered: ReadonlyMap<string, DynamicProviderProfile>
  readonly failed: readonly { readonly route: string; readonly message: string }[]
}

/** Everything a discovery pass reads for cancellation. */
export interface DiscoveryDeps {
  readonly signal: AbortSignal | undefined
}

/** Resolve one route's probe credential: the credential seam first, the launch environment as the fallback layer. */
async function resolveKey(ctx: Context, ref: string | undefined): Promise<string | undefined> {
  if (ref === undefined) return undefined
  const credentials = ctx.get('credentials')
  const hit = credentials !== undefined
    ? (await credentials.resolve(credentialRef(ref)))?.value
    : launchEnvironmentOf(ctx).get(ref)?.value
  return hit !== undefined && hit.length > 0 ? assertUsableApiKey(hit, 'dsh-llm-dynamic-provider', ref) : undefined
}

/** Translate one discovered model into a pi-ai `Model`. */
export function toModel(routeName: string, route: RouteProfile, discovered: DiscoveredModel, inputModalities?: readonly string[]): Model<Api> {
  // 端点自报的档位与图片支持优先，目录只作兜底。
  const reasoningEfforts = discovered.reasoningEfforts ?? catalogReasoningEfforts(discovered.id)
  const inputs = discovered.inputModalities ?? inputModalities
  return {
    id: discovered.id,
    name: discovered.name ?? discovered.id,
    api: route.api,
    // The route key: pi-ai's Models registry resolves `model.provider`
    // against its registered provider ids at stream time (`requireProvider`).
    provider: routeName,
    baseUrl: route.baseURL,
    reasoning: reasoningEfforts !== undefined,
    input: (inputs === undefined || inputs.length === 0 ? ['text'] : inputs) as Model<Api>['input'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: discovered.contextWindow ?? route.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: discovered.maxTokens ?? route.defaultMaxTokens ?? DEFAULT_MAX_TOKENS,
    ...(reasoningEfforts === undefined
      ? {}
      : { thinkingLevelMap: reasoningEfforts as Model<Api>['thinkingLevelMap'] }),
  } as Model<Api>
}

/** Assemble one route's resolved profile from its probe answer. */
export function assembleProfile(routeName: string, route: RouteProfile, models: readonly Model<Api>[]): DynamicProviderProfile {
  const factory = PROTOCOLS[route.api]
  if (factory === undefined) {
    throw new LlmError(
      `llm-dynamic-provider: route "${routeName}" names api "${route.api}", which this build cannot serve;`
      + ` supported protocols are ${Object.keys(PROTOCOLS).join(', ')}`,
      'DISCOVERY_UNSUPPORTED',
    )
  }
  const displayName = route.displayName ?? routeName
  const piProvider: Provider = createProvider({
    id: routeName,
    name: displayName,
    baseUrl: route.baseURL,
    // Ambient-only auth: the harness resolves the credential per request and
    // passes it as the stream's apiKey option, so this placeholder resolves to
    // nothing and the request option wins.
    auth: { apiKey: { name: displayName, resolve: () => Promise.resolve({ auth: {}, source: displayName }) } },
    models,
    api: factory(),
  })
  return {
    provider: routeName,
    displayName,
    ...(route.apiKeyEnv === undefined ? {} : { apiKeyEnv: credentialRef(route.apiKeyEnv) }),
    // 无凭证路由用占位密钥推流，空的 Authorization 头把它从请求里抹掉。
    ...(route.apiKeyEnv === undefined && route.api === 'openai-completions' ? { headers: { authorization: '' } } : {}),
    streamIdleTimeoutMs: 300_000,
    // 图片预算对齐 llm-pi-ai 的默认值（两条宿主线的字段名都写，见 IMAGE_POLICY）。
    ...IMAGE_POLICY,
    maxRequestImageBytes: 20 * 1024 * 1024,
    requestImagePixelBudget: 2048 * 2048,
    retryPolicy: resolveRetryPolicy(undefined, `llm-dynamic-provider: route "${routeName}" retryPolicy`),
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    piProvider,
  }
}

/** Run one discovery pass over the declared dynamic routes. */
export async function discoverDynamicProviders(
  ctx: Context,
  routes: Readonly<Record<string, RouteProfile>>,
  config: Config | undefined,
  deps: DiscoveryDeps,
  catalog?: {
    inputModalitiesOf(modelId: string): readonly string[] | undefined
    /** models.dev facts by endpoint id, for enriching what the bundled catalog misses. */
    factsOf(modelId: string): { displayName?: string; contextWindow?: number; maxTokens?: number } | undefined
  },
): Promise<DiscoveryOutcome> {
  const discovered = new Map<string, DynamicProviderProfile>()
  const failed: { route: string; message: string }[] = []
  const discovery = resolveDiscoveryConfig(config)
  for (const [routeName, route] of Object.entries(routes)) {
    try {
      const apiKey = await resolveKey(ctx, route.apiKeyEnv)
      const raw = await discoverEndpoint(
        {
          baseURL: route.baseURL,
          api: route.api,
          ...(apiKey === undefined ? {} : { apiKey }),
          ...(deps.signal === undefined ? {} : { signal: deps.signal }),
        },
        discovery,
      )
      if (raw.length === 0) throw new LlmError(`endpoint "${route.baseURL}" advertises no models`, 'DISCOVERY_FAILED')
      const piEnriched = discovery.enrichment ? enrichModels(raw) : [...raw]
      // Anything the bundled pi-ai catalog still leaves undisclosed comes from
      // the models.dev facts.
      const enriched = piEnriched.map((model) => {
        const fact = catalog?.factsOf(model.id)
        if (fact === undefined) return model
        return {
          ...model,
          ...model.name === undefined && fact.displayName !== undefined ? { name: fact.displayName } : {},
          ...model.contextWindow === undefined && fact.contextWindow !== undefined ? { contextWindow: fact.contextWindow } : {},
          ...model.maxTokens === undefined && fact.maxTokens !== undefined ? { maxTokens: fact.maxTokens } : {},
        }
      })
      discovered.set(routeName, assembleProfile(routeName, route, enriched.map(model => toModel(routeName, route, model, catalog?.inputModalitiesOf(model.id)))))
    } catch (error) {
      failed.push({ route: routeName, message: error instanceof Error ? error.message : String(error) })
    }
  }
  return { discovered, failed }
}
