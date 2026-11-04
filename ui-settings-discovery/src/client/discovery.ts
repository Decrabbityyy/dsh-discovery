import type { LlmDiscoveredModel, LlmModelDiscoveryRequest, RpcResponse } from '@deepseek-ai/dsh-api-remotes/client'
import {
  catalogKeyCandidates, catalogKeyIndexOf, CREDENTIAL_REF_PATTERN, DISCOVERY_MODELS_PATH, DISCOVERY_NS, DYNAMIC_NS,
  DYNAMIC_PROBE_PATH, DYNAMIC_ROUTES_PATH, mergeCatalogEnvelopes, PI_AI_NS, ROUTE_PATTERN, resolveCatalogKey,
  UI_CATALOG_PATH, UI_CATALOG_STATUS_PATH, deriveKeyRef, messageOf,
} from 'dsh-llm-discovery/vocabulary'
import type { CatalogEnvelope, CatalogKeyIndex, EndpointReasoning, ModelModality } from 'dsh-llm-discovery/vocabulary'
import { reasoningEffortsOf } from './presets.ts'

export {
  catalogKeyCandidates, CREDENTIAL_REF_PATTERN, DISCOVERY_MODELS_PATH, DISCOVERY_NS, DYNAMIC_NS, DYNAMIC_PROBE_PATH,
  DYNAMIC_ROUTES_PATH, mergeCatalogEnvelopes, PI_AI_NS, ROUTE_PATTERN, UI_CATALOG_PATH, UI_CATALOG_STATUS_PATH, deriveKeyRef, messageOf,
}
export type { CatalogEnvelope }
export type { DiscoverySettingsSection } from 'dsh-llm-discovery/vocabulary'

/** Modalities one model's catalog entry records, keyed by bare model name. */
export type ModelModalities = CatalogEnvelope['modalities'][string]

/** The catalog tables one snapshot serves, keyed by catalog key. */
export interface CatalogTables {
  readonly catalog: Readonly<Record<string, readonly string[]>>
  readonly modalities: Readonly<Record<string, { readonly input?: readonly string[]; readonly output?: readonly string[] }>>
  readonly facts: Readonly<Record<string, { readonly name?: string; readonly contextWindow?: number; readonly maxTokens?: number; readonly id?: string }>>
  /** Providers behind each key, in file order; absent in a legacy body. */
  readonly sources?: Readonly<Record<string, readonly string[]>>
}

/** Everything the catalog records for one entry. */
export interface CatalogEntry {
  /** The key the catalog stores the entry under; may be an internal stand-in. */
  readonly key: string
  /** 这一条真正对应的 id，没有就是键本身（键是内部替身时才不一样）。 */
  readonly id?: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  /** Inputs the pi-ai wire carries, deduplicated; empty when none are recorded. */
  readonly input: readonly string[]
  /** Thinking levels the entry records; empty when it records none. */
  readonly levels: readonly string[]
  /** Providers that record this key, in file order; the first supplied the rest. */
  readonly sources: readonly string[]
}

/** One snapshot's tables, indexed for case-insensitive lookup by key. */
export interface CatalogIndex extends CatalogKeyIndex {
  /** The entry one stored key reads, or undefined for a key no table carries. */
  entryOf(key: string): CatalogEntry | undefined
}

/** One row's resolved catalog entry: the key it matched, what that key records, and whether the user pinned it. */
export interface CatalogMatch {
  readonly key: string
  readonly entry: CatalogEntry
  /** 用户手动指定的条目：名称与容量以它为准，自动解析的只在行没披露时补。 */
  readonly bound: boolean
}

/** Build the index every row lookup and the picker share. */
export function catalogIndexOf(tables: CatalogTables): CatalogIndex {
  const keys = catalogKeyIndexOf([
    ...Object.keys(tables.catalog),
    ...Object.keys(tables.modalities),
    ...Object.keys(tables.facts),
  ])
  return {
    ...keys,
    entryOf: (key) => {
      const levels = tables.catalog[key]
      const modalities = tables.modalities[key]
      const facts = tables.facts[key]
      if (levels === undefined && modalities === undefined && facts === undefined) return undefined
      return {
        key,
        ...facts?.id === undefined ? {} : { id: facts.id },
        ...facts?.name === undefined ? {} : { name: facts.name },
        ...facts?.contextWindow === undefined ? {} : { contextWindow: facts.contextWindow },
        ...facts?.maxTokens === undefined ? {} : { maxTokens: facts.maxTokens },
        input: [...new Set((modalities?.input ?? []).filter(value => value === 'text' || value === 'image'))],
        levels: levels ?? [],
        sources: tables.sources?.[key] ?? [],
      }
    },
  }
}

/** The entry one row reads its facts from: the key the user pinned when there is one, else the key its id resolves to. */
export function matchCatalogEntry(
  modelId: string,
  index: CatalogIndex,
  bindings: Readonly<Record<string, string>> = {},
): CatalogMatch | undefined {
  const pinned = bindings[modelId]
  if (pinned !== undefined) {
    const entry = index.entryOf(pinned)
    return entry === undefined ? undefined : { key: pinned, entry, bound: true }
  }
  const key = resolveCatalogKey(modelId, index)
  if (key === undefined) return undefined
  const entry = index.entryOf(key)
  return entry === undefined ? undefined : { key, entry, bound: false }
}

/** The longest catalog key one id spells, as the picker's opening search: a variant id like `deepseek-v4-flash-max` seeds `deepseek-v4-flash`, while an */
export function catalogSearchSeed(modelId: string, index: CatalogIndex): string {
  for (const candidate of catalogKeyCandidates(modelId)) {
    const exact = index.keyOf(candidate)
    if (exact !== undefined) return exact
    for (let cut = candidate.lastIndexOf('-'); cut > 0; cut = candidate.lastIndexOf('-', cut - 1)) {
      const prefix = index.keyOf(candidate.slice(0, cut))
      if (prefix !== undefined) return prefix
    }
  }
  return ''
}

/** 选择器搜索词的解析结果：`@供应商` 片段（多个之间是「或」）与其余词（全都要命中）。 */
export interface PickerQuery {
  readonly providers: readonly string[]
  readonly words: readonly string[]
}

/** 解析选择器的搜索词：`glm @zai` 读作「文本里有 glm，且来源含 zai」。 */
export function parsePickerQuery(query: string): PickerQuery {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(token => token.length > 0)
  return {
    providers: tokens.filter(token => token.startsWith('@') && token.length > 1).map(token => token.slice(1)),
    words: tokens.filter(token => !token.startsWith('@') || token.length === 1),
  }
}

/** 一条目录条目是否命中：`@` 片段只看来源，其余词在 id、名称与来源里任一处命中即可。 */
export function matchesPickerQuery(entry: CatalogEntry, query: PickerQuery): boolean {
  const sources = entry.sources.map(source => source.toLowerCase())
  if (query.providers.length > 0
    && !query.providers.some(provider => sources.some(source => source.includes(provider)))) {
    return false
  }
  if (query.words.length === 0) return true
  // 键、真正对应的 id、名称与收录方都算命中面：键是内部替身时，用户看到的与搜的其实是 id。
  const haystack = [entry.key.toLowerCase(), (entry.id ?? '').toLowerCase(), (entry.name ?? '').toLowerCase(), ...sources]
  return query.words.every(word => haystack.some(part => part.includes(word)))
}

/** 选择器一行里展示的 id：内部替身键换成这一条真正对应的 id。 */
export function entryId(entry: CatalogEntry): string {
  return entry.id ?? entry.key
}

/** The per-model `input` declaration to write for one entry, or undefined when the catalog records nothing for it or no image support. */
export function declaredInput(entry: CatalogEntry | undefined): readonly string[] | undefined {
  return entry !== undefined && entry.input.includes('image') ? entry.input : undefined
}

/** One model read back out of a stored profile, plus the options it already declares. */
export interface ProfileModel {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  /** Inputs the profile declares; kept when the catalog claims nothing. */
  readonly input?: readonly string[]
  /** 端点自报的输入模态（`text`/`image`）：探测行带它，从 profile 读回来的行不带。 */
  readonly inputModalities?: readonly ModelModality[]
  /** Levels the profile declares; kept when none are picked. */
  readonly reasoningEfforts?: Readonly<Record<string, string | null>>
}

/** What the provider dialog reads out of one described pi-ai profile. */
export interface ProviderProfileDraft {
  readonly baseURL?: string
  readonly api?: string
  /** The models the profile lists explicitly; a catalog-served route lists none. */
  readonly models: readonly ProfileModel[]
}

/** One plain-object view of an unknown value, or undefined for anything else. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function positiveIntegerOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function stringsOf(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) ? value.filter((member): member is string => typeof member === 'string') : undefined
}

/** The level → wire-spelling record of one stored declaration, when it carries one. */
function levelsOf(value: unknown): Readonly<Record<string, string | null>> | undefined {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const levels: Record<string, string | null> = {}
  for (const [level, spelling] of Object.entries(record)) {
    if (spelling === null || typeof spelling === 'string') levels[level] = spelling
  }
  return levels
}

/** Read one provider profile out of a described namespace value. */
export function providerProfileOf(namespaceValue: unknown, routeId: string): ProviderProfileDraft {
  const profile = recordOf(recordOf(recordOf(namespaceValue)?.['providers'])?.[routeId])
  if (profile === undefined) return { models: [] }
  const models: ProfileModel[] = []
  for (const entry of Array.isArray(profile['models']) ? profile['models'] : []) {
    const record = recordOf(entry)
    if (record === undefined) continue
    const id = stringOf(record['id'])
    if (id === undefined) continue
    const name = stringOf(record['name'])
    const contextWindow = positiveIntegerOf(record['contextWindow'])
    const maxTokens = positiveIntegerOf(record['maxTokens'])
    const input = stringsOf(record['input'])
    const reasoningEfforts = levelsOf(record['reasoningEfforts'])
    models.push({
      id,
      ...name === undefined ? {} : { name },
      ...contextWindow === undefined ? {} : { contextWindow },
      ...maxTokens === undefined ? {} : { maxTokens },
      ...input === undefined ? {} : { input },
      ...reasoningEfforts === undefined ? {} : { reasoningEfforts },
    })
  }
  const baseURL = stringOf(profile['baseURL'])
  const api = stringOf(profile['api'])
  return {
    ...baseURL === undefined ? {} : { baseURL },
    ...api === undefined ? {} : { api },
    models,
  }
}

/** 写回配置的一条模型：手动指定的条目连名称与容量一起覆盖行上的值。 */
export function modelDeclaration(
  row: ProfileModel,
  levels: ReadonlySet<string>,
  match: CatalogMatch | undefined,
): ProfileModel {
  const entry = match?.entry
  const pinned = match?.bound === true
  const reasoningEfforts = reasoningEffortsOf(levels) ?? row.reasoningEfforts
  // 端点自报的输入模态优先——它才是这个路由真正收不收图片；端点没报才按目录条目，
  // 两边都没有时保留配置原值。
  const endpointInput = imageCapableInput(row.inputModalities)
  const input = endpointInput ?? declaredInput(entry) ?? row.input
  const name = pinned ? entry?.name ?? row.name : row.name ?? entry?.name
  const contextWindow = pinned ? entry?.contextWindow ?? row.contextWindow : row.contextWindow ?? entry?.contextWindow
  const maxTokens = pinned ? entry?.maxTokens ?? row.maxTokens : row.maxTokens ?? entry?.maxTokens
  return {
    id: row.id,
    ...name === undefined ? {} : { name },
    ...contextWindow === undefined ? {} : { contextWindow },
    ...maxTokens === undefined ? {} : { maxTokens },
    ...input === undefined ? {} : { input },
    ...reasoningEfforts === undefined ? {} : { reasoningEfforts },
  }
}

function imageCapableInput(modalities: readonly ModelModality[] | undefined): readonly ModelModality[] | undefined {
  const kept = modalities?.filter(value => value === 'text' || value === 'image')
  return kept === undefined || kept.length === 0 ? undefined : kept
}

/** 一条探测结果：宿主契约的字段，加上宿主透传时的端点档位。 */
export type DiscoveredRow = LlmDiscoveredModel & EndpointReasoning

/** 目录路由只写契约字段：已知模型的档位与模态继承安装目录，不往配置里塞。 */
export function contractFieldsOf(row: DiscoveredRow): LlmDiscoveredModel {
  return {
    id: row.id,
    ...row.name === undefined ? {} : { name: row.name },
    ...row.contextWindow === undefined ? {} : { contextWindow: row.contextWindow },
    ...row.maxTokens === undefined ? {} : { maxTokens: row.maxTokens },
  }
}

/** 一行写入的档位：端点自报的优先，端点没报才用目录条目加已声明的。 */
export function levelsToWrite(
  endpointEfforts: Readonly<Record<string, string | null>> | undefined,
  match: CatalogMatch | undefined,
  declared: readonly string[] = [],
): ReadonlySet<string> {
  const endpoint = Object.keys(endpointEfforts ?? {})
  if (endpoint.length > 0) return new Set([...endpoint, ...declared])
  return new Set([...(match?.entry.levels ?? []), ...declared])
}

/** Exact Loader module names (`moduleName`, not the Cordis plugin name). */
export const DISCOVERY_PLUGIN = 'dsh-llm-discovery'
export const DYNAMIC_PLUGIN = 'dsh-llm-dynamic-provider'

export interface PluginInventoryEntry {
  readonly entryId: string
  readonly moduleName: string
  readonly enabled: boolean
  readonly fiberPhase: 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null
}

export interface PluginInventorySnapshot {
  readonly entries: readonly PluginInventoryEntry[]
}

/** Whether one optional Host plugin has a live Loader fiber. */
export function isActivePlugin(
  snapshot: PluginInventorySnapshot,
  moduleName: string,
): boolean {
  return snapshot.entries.some(entry =>
    entry.moduleName === moduleName
    && entry.enabled
    && entry.fiberPhase === 'active',
  )
}

export interface DynamicRoute {
  readonly baseURL: string
  readonly api: string
  readonly apiKeyEnv?: string
  readonly displayName?: string
  readonly defaultContextWindow?: number
  readonly defaultMaxTokens?: number
}

export interface DynamicSection {
  readonly routes: Record<string, DynamicRoute>
}

/** One route's outcome in a cache refresh report. */
export interface RouteProbe {
  readonly route: string
  /** Models the route now serves; absent when the probe failed. */
  readonly models?: number
  readonly error?: string
}

/** 动态路由插件报的状态：声明路由数与逐条探测结果。 */
export interface RouteStatus {
  readonly routes: number
  /** Present only in the answer to a refresh. */
  readonly probes?: readonly RouteProbe[]
}

/** 目录状态，跟宿主半边报的 `CatalogStatus` 同形。 */
export interface CatalogStatus {
  readonly entries: number
  readonly refreshedAt: number | null
  readonly source?: 'storage' | 'models.dev'
  readonly storageError?: string
  readonly error?: string
  /** 生效的定时刷新间隔，毫秒；0 表示只在挂载时刷一次。 */
  readonly refreshIntervalMs?: number
  /** 下一次定时刷新的时刻；没有定时器时为 null。 */
  readonly nextRefreshAt?: number | null
}

/** The Remote call shape every consumed method answers with: `ok` narrows to either `value` or `error`. */
export type DiscoveryResponse<T> = RpcResponse<T> & {
  readonly ok: boolean
  readonly value: T
  readonly error: { readonly code: string; readonly message: string }
}

export interface SettingsNamespaceWireView {
  readonly ns: string
  readonly value: unknown
  readonly revision: number
}

export interface SettingsDescribeWireValue {
  readonly namespaces: readonly SettingsNamespaceWireView[]
}

export type SettingsWireOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }

export interface ProviderWireEntry {
  readonly provider: string
  readonly displayName: string
  readonly settingsNs: string
  readonly settingsPath: readonly string[]
  readonly declared?: boolean
}

/** The exact subset of `ctx.remote` this section calls, declared structurally because the generated Typert domain typings are not part of the published */
export interface DiscoveryApi {
  readonly llm: {
    /** Interrogate one endpoint through a host discovery offer. */
    discoverModels(settingsNs: string, request: LlmModelDiscoveryRequest): Promise<DiscoveryResponse<readonly LlmDiscoveredModel[]>>
    listConfigurableProviders(): Promise<DiscoveryResponse<readonly ProviderWireEntry[]>>
  }
  readonly pluginInventory: {
    /** Read the current Host Loader entries for optional-feature gating. */
    list(): Promise<DiscoveryResponse<PluginInventorySnapshot>>
  }
  readonly settings: {
    describe(): Promise<DiscoveryResponse<SettingsDescribeWireValue>>
    /** Refused when the expected revision is stale; the answer carries the written namespace view with its new revision. */
    mutate(ns: string, ops: readonly SettingsWireOp[], expectedRevision: number): Promise<DiscoveryResponse<SettingsNamespaceWireView>>
  }
  readonly credentials: {
    set(ref: string, value: string): Promise<DiscoveryResponse<unknown>>
  }
}
