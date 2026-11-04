/** 「模型发现」设置分区：页内切三页——探测与采纳、动态路由、模型目录；探测走 connection 的鉴权 RPC 通道，把选中的模型采纳成一个新的 pi-ai 提供方。 */

import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import clsx from 'clsx'
import {
  CREDENTIAL_REF_PATTERN, contractFieldsOf, deriveKeyRef, DISCOVERY_MODELS_PATH, DISCOVERY_PLUGIN, DYNAMIC_PLUGIN,
  isActivePlugin, levelsToWrite, matchCatalogEntry, messageOf, modelDeclaration, PI_AI_NS, ROUTE_PATTERN,
} from './discovery.ts'
import { useCatalog } from './catalogStore.ts'
import { postJson } from './api.ts'
import type { DiscoveredRow, DiscoveryApi, DiscoverySettingsSection } from './discovery.ts'
import { DynamicRoutes } from './DynamicRoutes.tsx'
import { ModelCatalogPanel } from './ModelCatalogPanel.tsx'
import { ModelResultsTable } from './ModelResultsTable.tsx'
import { CUSTOM_PRESET, ENGINE_PRESETS, PROTOCOLS } from './presets.ts'
import type { EnginePreset } from './presets.ts'
import styles from './styles.module.css'

/** Injected dependencies of {@link DiscoverySection} (slot `inject`): the wire face plus the discovery plugin's settings form for the 模型目录 block. */
export interface DiscoverySectionInjected {
  api: DiscoveryApi
  scope?: ConfigForm<DiscoverySettingsSection> | undefined
}

/** Props delivered by the slot outlet: the inject face spread flat (the renderer erases the share boundary at the render call). */
export type DiscoverySectionProps = Partial<DiscoverySectionInjected>

/** 这一页的三块内容：探测与采纳（发现插件）、动态路由（动态插件）、模型目录（发现插件）。 */
type SectionTab = 'discovery' | 'dynamic' | 'catalog'

const TAB_LABELS: Record<SectionTab, string> = {
  discovery: '探测与采纳',
  dynamic: '动态路由',
  catalog: '模型目录',
}

/** Renders the section, or null while the shell has not injected yet. */
export function DiscoverySection(props: DiscoverySectionProps): ReactNode {
  const { api, scope } = props
  if (api === undefined) return null
  return <Loaded api={api} scope={scope} />
}

function Loaded({ api, scope }: {
  api: DiscoveryApi
  scope?: ConfigForm<DiscoverySettingsSection> | undefined
}): ReactNode {
  const [tab, setTab] = useState<SectionTab>('discovery')
  const tabsId = useId()
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [presetKey, setPresetKey] = useState<string | undefined>(undefined)
  const [baseURL, setBaseURL] = useState('')
  const [protocol, setProtocol] = useState<string>(PROTOCOLS[0])
  // Write-only draft: it never renders back.
  const [apiKey, setApiKey] = useState('')
  const [probing, setProbing] = useState(false)
  const [probeError, setProbeError] = useState<string | undefined>(undefined)
  const [candidates, setCandidates] = useState<readonly DiscoveredRow[] | undefined>(undefined)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  // Bumped on every probe so the results table drops a stale filter.
  const [probeToken, setProbeToken] = useState(0)
  const [route, setRoute] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [adopting, setAdopting] = useState(false)
  const [adoptError, setAdoptError] = useState<string | undefined>(undefined)
  const [adoptedRoute, setAdoptedRoute] = useState<string | undefined>(undefined)
  // 目录在页面会话内共用一份：两个消费者只抓一次、只建一份索引。
  const { tables, index: catalogIndex } = useCatalog()
  const { catalog, modalities, facts, sources = {} } = tables
  // Catalog keys the user pinned per row for ids the tables cannot resolve on
  // their own; the table and the adoption read them through the same lookup.
  const [bindings, setBindings] = useState<Readonly<Record<string, string>>>({})
  // Whether the route id names an installed-catalog pi-ai provider; such a
  // route inherits each known model's reasoning, so the picker disables itself.
  const [isCatalogRoute, setIsCatalogRoute] = useState(false)
  // A host plugin is usable only once its root fiber is active; pending and
  // failed entries stay hidden.
  const [dynamicLoaded, setDynamicLoaded] = useState(false)
  const [discoveryLoaded, setDiscoveryLoaded] = useState(false)

  useEffect(() => {
    let cancelled = false
    void Promise.resolve().then(() => api.pluginInventory.list()).then((response) => {
      if (cancelled) return
      if (!response.ok) {
        setDynamicLoaded(false)
        setDiscoveryLoaded(false)
        return
      }
      setDynamicLoaded(isActivePlugin(response.value, DYNAMIC_PLUGIN))
      setDiscoveryLoaded(isActivePlugin(response.value, DISCOVERY_PLUGIN))
    }).catch(() => {
      if (cancelled) return
      // A transport failure must not leave a previous snapshot's visibility behind.
      setDynamicLoaded(false)
      setDiscoveryLoaded(false)
    })
    return () => {
      cancelled = true
    }
  }, [api])

  const keyValue = apiKey.trim()
  const routeId = route.trim()
  const keyRef = deriveKeyRef(routeId)
  const routeInvalid = routeId.length > 0 && !ROUTE_PATTERN.test(routeId)
  // The credential namespace brands a reference as an environment-variable
  // name, so a route id starting with a digit can carry no stored key.
  const keyRefProblem = keyValue.length === 0 || CREDENTIAL_REF_PATTERN.test(keyRef)
    ? undefined
    : `路由 ID「${routeId}」的凭证引用「${keyRef}」不是合法的环境变量名（必须以字母或下划线开头）；请改用字母开头的路由 ID，或清空 API 密钥。`
  const probeReady = baseURL.trim().length > 0 && !probing
  const adoptReady = !adopting && candidates !== undefined && candidates.length > 0
    && routeId.length > 0 && !routeInvalid && keyRefProblem === undefined

  /** Whether the route id names an installed-catalog pi-ai provider. */
  const checkCatalogRoute = async (candidate: string): Promise<void> => {
    if (!ROUTE_PATTERN.test(candidate)) {
      setIsCatalogRoute(false)
      return
    }
    setIsCatalogRoute((await catalogRoutes()).has(candidate))
  }

  /** The installed-catalog pi-ai provider routes, empty on a wire failure. */
  const catalogRoutes = async (): Promise<ReadonlySet<string>> => {
    try {
      const listed = await api.llm.listConfigurableProviders()
      if (!listed.ok) return new Set()
      return new Set(
        listed.value
          .filter(entry => entry.settingsNs === PI_AI_NS && entry.declared === false)
          .map(entry => entry.provider),
      )
    } catch {
      return new Set()
    }
  }

  /** Prefill every editable field from one card. */
  const choosePreset = (preset: EnginePreset): void => {
    setPresetKey(preset.key)
    setBaseURL(preset.baseURL)
    setProtocol(preset.api)
    const nextRoute = route === '' || route === presetKey || route === CUSTOM_PRESET.key ? preset.key : route
    setRoute(nextRoute)
    void checkCatalogRoute(nextRoute.trim())
  }

  const toggle = (id: string): void => {
    setPicked((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  /** Replace the selection with every discovered model. */
  const selectAll = (): void => {
    setPicked(new Set((candidates ?? []).map(model => model.id)))
  }

  /** Clear the selection; adoption then serves the route's whole catalog. */
  const selectNone = (): void => {
    setPicked(new Set())
  }

  /** Select every candidate that is not picked yet; ids outside the candidate set drop out. */
  const invertSelection = (): void => {
    setPicked((current) => {
      const next = new Set<string>()
      for (const model of candidates ?? []) {
        if (!current.has(model.id)) next.add(model.id)
      }
      return next
    })
  }

  /** Pin one row to a catalog entry: 档位不让人挑，写入时按条目全量带上。 */
  const bindModel = (id: string, key: string | undefined): void => {
    setBindings((current) => {
      const next = { ...current }
      if (key === undefined) delete next[id]
      else next[id] = key
      return next
    })
  }

  /** Probe the endpoint the form currently shows, then select every found model. */
  const probe = async (): Promise<void> => {
    setProbing(true)
    setProbeError(undefined)
    setAdoptedRoute(undefined)
    try {
      // 走带鉴权的路由，不经过宿主 discoverModels：那条会把回复投影成契约五格，端点档位过不去。
      const reply = await postJson<{ models?: readonly DiscoveredRow[] }>(DISCOVERY_MODELS_PATH, {
        baseURL: baseURL.trim(),
        api: protocol,
        ...keyValue.length === 0 ? {} : { apiKey: keyValue },
      })
      const found = reply.models ?? []
      setCandidates(found)
      setProbeToken(token => token + 1)
      // Everything found starts checked.
      setPicked(new Set(found.map(model => model.id)))
    } catch (error) {
      setProbeError(messageOf(error))
    } finally {
      setProbing(false)
    }
  }

  /** 端点自报的档位与输入模态，按模型 id；宿主透传这两格时它们才在。 */
  const endpointLevels = Object.fromEntries(
    (candidates ?? [])
      .filter(model => model.reasoningEfforts !== undefined)
      .map(model => [model.id, Object.keys(model.reasoningEfforts ?? {})]),
  )
  const endpointInputs = Object.fromEntries(
    (candidates ?? [])
      .filter(model => model.inputModalities !== undefined && model.inputModalities.length > 0)
      .map(model => [model.id, model.inputModalities ?? []]),
  )

  /** Perform the adoption, returning a failure message or undefined. */
  const adoptOnce = async (): Promise<string | undefined> => {
    /* v8 ignore next -- the adopt button is disabled while the derived reference is illegal */
    if (keyRefProblem !== undefined) return keyRefProblem
    const described = await api.settings.describe()
    if (!described.ok) return described.error.message
    const namespace = described.value.namespaces.find(candidate => candidate.ns === PI_AI_NS)
    if (namespace === undefined) return '缺少 llm-pi-ai 设置命名空间，无法写入提供方配置'
    // A set at providers.<route> replaces that profile wholesale, so an existing
    // route belongs to the Models page's editor; refuse the clobber.
    const existing = (namespace.value as { providers?: Record<string, unknown> }).providers ?? {}
    if (Object.keys(existing).includes(routeId)) {
      return `路由「${routeId}」已存在，请到「模型」设置页编辑该提供方`
    }
    const isCatalogRoute = (await catalogRoutes()).has(routeId)
    const storesKey = keyValue.length > 0
    if (storesKey) {
      const stored = await api.credentials.set(keyRef, keyValue)
      if (!stored.ok) return stored.error.message
    }
    /* v8 ignore next -- the adopt button only renders above a non-empty candidate list */
    const selected = candidates === undefined ? [] : candidates.filter(model => picked.has(model.id))
    const profile = {
      ...displayName.trim().length === 0 ? {} : { displayName: displayName.trim() },
      ...storesKey ? { apiKeyEnv: keyRef } : {},
      api: protocol,
      baseURL: baseURL.trim(),
      // An absent models list serves the route's whole catalog, so a cleared
      // selection writes no key at all.
      ...selected.length === 0
        ? {}
        : {
            models: selected.map((model) => {
              // A catalog route inherits the installed catalog's reasoning and modalities.
              if (isCatalogRoute) return contractFieldsOf(model)
              const match = matchCatalogEntry(model.id, catalogIndex, bindings)
              return modelDeclaration(model, levelsToWrite(model.reasoningEfforts, match), match)
            }),
          },
    }
    const response = await api.settings.mutate(
      PI_AI_NS,
      [{ op: 'set', path: ['providers', routeId], value: profile }],
      // Judged against the revision just read; a concurrent change makes the host
      // refuse with `settings-conflict`, and retry is the user's call.
      namespace.revision,
    )
    if (!response.ok) return response.error.message
    return undefined
  }

  const adopt = async (): Promise<void> => {
    setAdopting(true)
    setAdoptError(undefined)
    try {
      const outcome = await adoptOnce()
      if (outcome !== undefined) {
        setAdoptError(outcome)
        return
      }
      setAdoptedRoute(routeId)
    } catch (error) {
      setAdoptError(messageOf(error))
    } finally {
      setAdopting(false)
    }
  }

  // 页内切页：装了哪个插件才有哪一页（顺序即标签顺序）；只剩一页时不出切页条。
  const tabs: readonly SectionTab[] = [
    ...(discoveryLoaded ? (['discovery'] as const) : []),
    ...(dynamicLoaded ? (['dynamic'] as const) : []),
    ...(discoveryLoaded ? (['catalog'] as const) : []),
  ]
  const active: SectionTab | undefined = tabs.includes(tab) ? tab : tabs[0]

  return (
    <div className={styles['section']}>
      <h2 className={styles['title']}>模型发现</h2>
      <p className={styles['intro']}>
        探测本地推理引擎或自定义端点公开的模型清单，并把选中的模型纳入一个新的模型提供方配置。
      </p>

      {tabs.length > 1
        ? (
          <div className={styles['tabs']} role="tablist" aria-label="模型发现页面">
            {tabs.map((id, index) => {
              const selected = id === active
              return (
                <button
                  key={id}
                  ref={(element) => { tabRefs.current[index] = element }}
                  id={`${tabsId}-tab-${id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`${tabsId}-panel-${id}`}
                  tabIndex={selected ? 0 : -1}
                  className={clsx(styles['tab'], selected && styles['tabActive'])}
                  onClick={() => { setTab(id) }}
                  onKeyDown={(event) => {
                    let nextIndex: number | undefined
                    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length
                    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length
                    else if (event.key === 'Home') nextIndex = 0
                    else if (event.key === 'End') nextIndex = tabs.length - 1
                    if (nextIndex === undefined) return
                    event.preventDefault()
                    const next = tabs[nextIndex]
                    if (next === undefined) return
                    setTab(next)
                    tabRefs.current[nextIndex]?.focus()
                  }}
                >
                  {TAB_LABELS[id]}
                </button>
              )
            })}
          </div>
        )
        : null}

      {discoveryLoaded && active === 'discovery'
        ? (
          <div
            className={styles['panel']}
            id={`${tabsId}-panel-discovery`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-tab-discovery`}
          >
      <div className={styles['presets']}>
        {ENGINE_PRESETS.map(preset => (
          <button
            key={preset.key}
            type="button"
            className={clsx(styles['presetCard'], preset.key === presetKey && styles['presetCardActive'])}
            onClick={() => { choosePreset(preset) }}
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          className={clsx(styles['presetCard'], presetKey === CUSTOM_PRESET.key && styles['presetCardActive'])}
          onClick={() => { choosePreset(CUSTOM_PRESET) }}
        >
          {CUSTOM_PRESET.label}
        </button>
      </div>
      <p className={styles['hint']}>本地引擎通常无需密钥。</p>

      <div className={styles['field']}>
        <span className={styles['fieldLabel']}>端点地址</span>
        <input
          className={styles['input']}
          type="text"
          value={baseURL}
          placeholder="http://127.0.0.1:11434"
          aria-label="端点地址"
          disabled={probing}
          onChange={(event) => { setBaseURL(event.target.value) }}
        />
      </div>
      <div className={styles['field']}>
        <span className={styles['fieldLabel']}>协议</span>
        <select
          className={`${styles['input']} ${styles['selectInput']}`}
          value={protocol}
          aria-label="协议"
          disabled={probing}
          onChange={(event) => { setProtocol(event.target.value) }}
        >
          {PROTOCOLS.map(choice => <option key={choice} value={choice}>{choice}</option>)}
        </select>
      </div>
      <div className={styles['field']}>
        <span className={styles['fieldLabel']}>API 密钥（可选）</span>
        <input
          className={styles['input']}
          type="password"
          autoComplete="off"
          value={apiKey}
          placeholder="sk-…"
          aria-label="API 密钥（可选）"
          disabled={probing}
          onChange={(event) => { setApiKey(event.target.value) }}
        />
      </div>
      {keyRefProblem !== undefined ? <p className={styles['error']}>{keyRefProblem}</p> : null}
      <div className={styles['actions']}>
        <button
          type="button"
          className={styles['primaryButton']}
          disabled={!probeReady}
          onClick={() => { void probe() }}
        >
          {probing ? '探测中…' : '探测'}
        </button>
      </div>
      {probeError !== undefined ? <p className={styles['error']}>{probeError}</p> : null}

      {candidates !== undefined
        ? (
          <>
            <ModelResultsTable
              title="发现的模型"
              ariaLabel="发现的模型"
              emptyText="未发现任何模型"
              models={candidates}
              picked={picked}
              onToggle={toggle}
              onSelectAll={selectAll}
              onSelectNone={selectNone}
              onInvert={invertSelection}
              disabled={adopting}
              catalog={catalog}
              facts={facts}
              modalities={modalities}
              sources={sources}
              endpointLevels={endpointLevels}
              endpointInputs={endpointInputs}
              bindings={bindings}
              index={catalogIndex}
              onBind={bindModel}
              resetToken={probeToken}
            />
            {/* Nothing found means nothing to adopt, so the card stays away. */}
            {candidates.length > 0
              ? (
                <div className={styles['adoptCard']}>
                  <span className={styles['adoptTitle']}>采纳为 Provider</span>
                  <div className={styles['field']}>
                    <span className={styles['fieldLabel']}>路由 ID</span>
                    <input
                      className={styles['input']}
                      type="text"
                      value={route}
                      placeholder="local-engine"
                      aria-label="路由 ID"
                      disabled={adopting}
                      onChange={(event) => {
                        setRoute(event.target.value)
                        void checkCatalogRoute(event.target.value.trim())
                      }}
                    />
                  </div>
                  {routeInvalid
                    ? <p className={styles['error']}>路由 ID 只能包含小写字母、数字和连字符。</p>
                    : null}
                  <div className={styles['field']}>
                    <span className={styles['fieldLabel']}>显示名称</span>
                    <input
                      className={styles['input']}
                      type="text"
                      value={displayName}
                      placeholder={routeId}
                      aria-label="显示名称"
                      disabled={adopting}
                      onChange={(event) => { setDisplayName(event.target.value) }}
                    />
                  </div>
                  <p className={styles['hint']}>
                    {isCatalogRoute
                      ? '该路由是 catalog 提供方：已知模型的思考能力自动继承，无需勾选。'
                      : '思考档位与图片支持按端点自报的来，端点没报时才用匹配到的目录条目，不需要逐档选择。'}
                  </p>
                  <div className={styles['actions']}>
                    <button
                      type="button"
                      className={styles['primaryButton']}
                      disabled={!adoptReady}
                      onClick={() => { void adopt() }}
                    >
                      {adopting ? '采纳中…' : '采纳为 Provider'}
                    </button>
                  </div>
                  {adoptError !== undefined ? <p className={styles['error']}>{adoptError}</p> : null}
                  {adoptedRoute !== undefined
                    ? (
                      <p className={styles['savedNotice']} role="status" aria-live="polite">
                        已采纳「{adoptedRoute}」，请在「模型」设置页查看该提供方。
                      </p>
                    )
                    : null}
                </div>
              )
              : null}
          </>
        )
        : null}
          </div>
        )
        : null}

      {dynamicLoaded && active === 'dynamic'
        ? (
          <div
            className={styles['panel']}
            id={`${tabsId}-panel-dynamic`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-tab-dynamic`}
          >
            <DynamicRoutes api={api} />
          </div>
        )
        : null}

      {/* 目录状态与刷新：原来是设置 → 插件里的一个标签页，现在并成这一页的第三页。 */}
      {discoveryLoaded && active === 'catalog'
        ? (
          <div
            className={styles['panel']}
            id={`${tabsId}-panel-catalog`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-tab-catalog`}
          >
            <ModelCatalogPanel scope={scope} />
          </div>
        )
        : null}
    </div>
  )
}
