// @vitest-environment jsdom
/** 「模型发现」页里的「模型目录」区块：目录与路由两个来源，以及刷新按钮要的结果。 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { DYNAMIC_PROBE_PATH, UI_CATALOG_STATUS_PATH } from 'dsh-llm-discovery/vocabulary'
import { ModelCatalogPanel } from '../src/client/ModelCatalogPanel.tsx'
import type { DiscoverySettingsSection } from '../src/client/discovery.ts'
import { stubEndpoints } from './support/endpoints.ts'

afterEach(cleanup)
afterEach(() => {
  vi.unstubAllGlobals()
})

const CATALOG = { entries: 1891, refreshedAt: 1_789_900_000_000, source: 'models.dev' as const }

/** 这次请求是不是一次手动刷新。 */
const refreshed = (payload: unknown): boolean => (payload as { refresh?: unknown } | undefined)?.refresh === true

/** 默认：目录状态来自 catalog 端点，声明路由来自 probe 端点。 */
function both(status: { catalog?: unknown; routes?: unknown } = {}): ReturnType<typeof stubEndpoints> {
  return stubEndpoints({
    [UI_CATALOG_STATUS_PATH]: () => ({ body: status.catalog ?? CATALOG }),
    [DYNAMIC_PROBE_PATH]: () => ({ body: status.routes ?? { routes: 2 } }),
  })
}

const refreshButton = (): HTMLButtonElement =>
  screen.getByRole('button', { name: '刷新目录与路由' }) as HTMLButtonElement

describe('model catalog block', () => {
  it('reads the catalog and the declared routes on mount', async () => {
    const fetchMock = both()
    render(<ModelCatalogPanel />)
    // 标题由页内切页条给出，这一块自己只留 area 标签。
    expect(screen.getByLabelText('模型目录')).toBeDefined()
    await waitFor(() => { expect(screen.getByText(/1891 条 · .*刷新 · 来源 本次启动联网获取/)).toBeDefined() })
    expect(screen.getByText('2 条')).toBeDefined()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([UI_CATALOG_STATUS_PATH, DYNAMIC_PROBE_PATH])
    expect(refreshButton().disabled).toBe(false)
  })

  it('names the local cache as the source where the facts came from it', async () => {
    both({ catalog: { ...CATALOG, entries: 42, source: 'storage' } })
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText(/42 条 · .*刷新 · 来源 本地缓存/)).toBeDefined() })
  })

  it('refreshes both sources and reports every route it probed', async () => {
    stubEndpoints({
      [UI_CATALOG_STATUS_PATH]: () => ({ body: CATALOG }),
      [DYNAMIC_PROBE_PATH]: (payload) => ({
        body: refreshed(payload)
          ? {
              routes: 2,
              probes: [
                { route: 'upstream', models: 12 },
                { route: 'broken', error: 'connect ECONNREFUSED' },
              ],
            }
          : { routes: 2 },
      }),
    })
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText(/1891 条/)).toBeDefined() })

    fireEvent.click(refreshButton())
    await waitFor(() => { expect(screen.getByText('已重新探测 2 条路由。')).toBeDefined() })
    expect(screen.getByText('12 个模型')).toBeDefined()
    expect(screen.getByText('connect ECONNREFUSED')).toBeDefined()
  })

  it('keeps the catalog row when the dynamic plugin is not composed here', async () => {
    stubEndpoints({ [UI_CATALOG_STATUS_PATH]: () => ({ body: CATALOG }) })
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText('未安装 dsh-llm-dynamic-provider')).toBeDefined() })
    expect(screen.getByText(/1891 条/)).toBeDefined()
  })

  it('names both endpoints it cannot reach', async () => {
    stubEndpoints({})
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText('目录端点不可用')).toBeDefined() })
    expect(screen.getByText('未安装 dsh-llm-dynamic-provider')).toBeDefined()
  })

  it('reports a refused catalog refresh without losing the status it had', async () => {
    stubEndpoints({
      [UI_CATALOG_STATUS_PATH]: (payload) => (refreshed(payload)
        ? { status: 500, body: { error: '目录刷新失败' } }
        : { body: CATALOG }),
      [DYNAMIC_PROBE_PATH]: () => ({ body: { routes: 2 } }),
    })
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText(/1891 条/)).toBeDefined() })

    fireEvent.click(refreshButton())
    await waitFor(() => { expect(screen.getByText('目录刷新失败')).toBeDefined() })
    expect(screen.getByText(/1891 条/)).toBeDefined()
  })

  it('reports a failed catalog load and no declared routes', async () => {
    stubEndpoints({
      [UI_CATALOG_STATUS_PATH]: () => ({ body: { entries: 0, refreshedAt: null, error: 'offline' } }),
      [DYNAMIC_PROBE_PATH]: (payload) => ({ body: refreshed(payload) ? { routes: 0, probes: [] } : { routes: 0 } }),
    })
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText(/上次读取目录失败：offline/)).toBeDefined() })
    expect(screen.getByText('0 条')).toBeDefined()

    fireEvent.click(refreshButton())
    await waitFor(() => { expect(screen.getByText('没有声明任何路由。')).toBeDefined() })
  })

  it('re-reads only after the host says its next refresh is due', async () => {
    vi.useFakeTimers()
    try {
      let entries = 10
      const fetchMock = stubEndpoints({
        [UI_CATALOG_STATUS_PATH]: () => ({
          body: {
            entries,
            refreshedAt: Date.now(),
            source: 'storage',
            refreshIntervalMs: 60_000,
            nextRefreshAt: Date.now() + 60_000,
          },
        }),
        [DYNAMIC_PROBE_PATH]: () => ({ body: { routes: 1 } }),
      })
      render(<ModelCatalogPanel />)
      await act(async () => { await Promise.resolve() })
      expect(screen.getByText(/10 条/)).toBeDefined()
      expect(fetchMock.mock.calls).toHaveLength(2)

      // 离宿主说的下一次刷新还早：页面不打扰它。
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
      expect(fetchMock.mock.calls).toHaveLength(2)

      // 到点之后宿主已经刷过一次，页面跟着读一次就看到了。
      entries = 20
      await act(async () => { await vi.advanceTimersByTimeAsync(33_000) })
      expect(screen.getByText(/20 条/)).toBeDefined()
      expect(fetchMock.mock.calls).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a mount-only catalog alone', async () => {
    const fetchMock = both()
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText(/1891 条/)).toBeDefined() })

    // 默认配置没有定时器（回答里没有 nextRefreshAt）：挂载读过一次就再也不问了。
    vi.useFakeTimers()
    try {
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(fetchMock.mock.calls).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops asking once the page is gone', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = stubEndpoints({
        [UI_CATALOG_STATUS_PATH]: () => ({
          body: { entries: 10, refreshedAt: Date.now(), source: 'storage', nextRefreshAt: Date.now() + 60_000 },
        }),
        [DYNAMIC_PROBE_PATH]: () => ({ body: { routes: 1 } }),
      })
      const { unmount } = render(<ModelCatalogPanel />)
      await act(async () => { await Promise.resolve() })
      expect(fetchMock.mock.calls).toHaveLength(2)

      unmount()
      await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })
      expect(fetchMock.mock.calls).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

/** 一张内存表单：写入会更新快照并通知订阅者，和真实表单的可观察行为一致。 */
function fakeScope(options: { minutes?: number; overridden?: boolean; writable?: boolean } = {}): {
  scope: ConfigForm<DiscoverySettingsSection>
  sets: { field: string; value: unknown }[]
  unsets: string[]
  failWith?: string
  refuse?: boolean
} {
  const listeners = new Set<() => void>()
  const fake = { sets: [], unsets: [] } as unknown as {
    scope: ConfigForm<DiscoverySettingsSection>
    sets: { field: string; value: unknown }[]
    unsets: string[]
    failWith?: string
    refuse?: boolean
  }
  let snapshot: ConfigFormSnapshot<DiscoverySettingsSection> = {
    status: 'ready',
    value: options.minutes === undefined ? {} : { catalogRefreshIntervalMinutes: options.minutes },
    base: { catalogRefreshIntervalMinutes: 0 },
    user: options.overridden === true ? { catalogRefreshIntervalMinutes: options.minutes ?? 0 } : {},
    revision: 1,
    writable: options.writable ?? true,
    mode: 'host',
  }
  const publish = (next: ConfigFormSnapshot<DiscoverySettingsSection>): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  fake.scope = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    mutate: () => Promise.resolve(true),
    set: (field, value) => {
      if (fake.failWith !== undefined) return Promise.reject(new Error(fake.failWith))
      // 宿主用返回值 false 表示拒收。
      if (fake.refuse === true) return Promise.resolve(false)
      fake.sets.push({ field, value })
      publish({ ...snapshot, value: { [field]: value as number }, user: { [field]: value } })
      return Promise.resolve(true)
    },
    unset: (field) => {
      if (fake.failWith !== undefined) return Promise.reject(new Error(fake.failWith))
      if (fake.refuse === true) return Promise.resolve(false)
      fake.unsets.push(field)
      publish({ ...snapshot, value: {}, user: {} })
      return Promise.resolve(true)
    },
  }
  return fake
}

const intervalInput = (): HTMLInputElement =>
  screen.getByLabelText('目录自动刷新间隔（分钟）') as HTMLInputElement
const saveInterval = (): HTMLButtonElement =>
  screen.getByRole('button', { name: '保存刷新间隔' }) as HTMLButtonElement
const resetInterval = (): HTMLButtonElement =>
  screen.getByRole('button', { name: '恢复部署配置' }) as HTMLButtonElement

describe('catalog refresh interval on the page', () => {
  it('shows the effective value and saves only a change', async () => {
    both()
    const fake = fakeScope({ minutes: 60 })
    render(<ModelCatalogPanel scope={fake.scope} />)
    await waitFor(() => { expect(screen.getByText(/当前生效：每 60 分钟。/)).toBeDefined() })
    expect(intervalInput().value).toBe('60')
    expect(saveInterval().disabled).toBe(true)

    fireEvent.change(intervalInput(), { target: { value: '120' } })
    expect(saveInterval().disabled).toBe(false)
    fireEvent.click(saveInterval())
    await waitFor(() => { expect(screen.getByText('已保存，立即生效。')).toBeDefined() })
    expect(fake.sets).toEqual([{ field: 'catalogRefreshIntervalMinutes', value: 120 }])
  })

  it('clears the user layer when the field is emptied', async () => {
    both()
    const fake = fakeScope({ minutes: 60, overridden: true })
    render(<ModelCatalogPanel scope={fake.scope} />)
    fireEvent.change(intervalInput(), { target: { value: '' } })
    fireEvent.click(saveInterval())

    await waitFor(() => { expect(fake.unsets).toEqual(['catalogRefreshIntervalMinutes']) })
    expect(fake.sets).toEqual([])
  })

  it('restores the deployment value with the reset button', async () => {
    both()
    const fake = fakeScope({ minutes: 60, overridden: true })
    render(<ModelCatalogPanel scope={fake.scope} />)
    await waitFor(() => { expect(resetInterval().disabled).toBe(false) })
    fireEvent.click(resetInterval())

    await waitFor(() => { expect(fake.unsets).toEqual(['catalogRefreshIntervalMinutes']) })
  })

  it('refuses a draft that is not a whole number of minutes', () => {
    both()
    const fake = fakeScope({ minutes: 60 })
    render(<ModelCatalogPanel scope={fake.scope} />)
    fireEvent.change(intervalInput(), { target: { value: '1.5' } })
    expect(screen.getByText('请填 0 或正整数分钟数。')).toBeDefined()
    expect(saveInterval().disabled).toBe(true)
    expect(fake.sets).toEqual([])
  })

  it('reports a refused write and keeps the draft', async () => {
    both()
    const thrown = fakeScope({ minutes: 60 })
    thrown.failWith = 'settings namespace "llm-discovery" changed since it was read'
    render(<ModelCatalogPanel scope={thrown.scope} />)
    fireEvent.change(intervalInput(), { target: { value: '120' } })
    fireEvent.click(saveInterval())
    await waitFor(() => { expect(screen.getByText(/changed since it was read/)).toBeDefined() })
    expect(intervalInput().value).toBe('120')
    cleanup()

    // 宿主拒收时写入返回 false（传输失败才是 reject）；两种都当失败报出来。
    const refused = fakeScope({ minutes: 60 })
    refused.refuse = true
    render(<ModelCatalogPanel scope={refused.scope} />)
    fireEvent.change(intervalInput(), { target: { value: '120' } })
    fireEvent.click(saveInterval())
    await waitFor(() => { expect(screen.getByText(/宿主没有接受这次写入/)).toBeDefined() })
    expect(intervalInput().value).toBe('120')
  })

  it('leaves the interval controls out when no scope is injected', async () => {
    both()
    render(<ModelCatalogPanel />)
    await waitFor(() => { expect(screen.getByText(/1891 条/)).toBeDefined() })
    expect(screen.queryByLabelText('目录自动刷新间隔（分钟）')).toBeNull()
  })

  it('re-reads the status right after the interval is saved', async () => {
    const fetchMock = both()
    const fake = fakeScope({ minutes: 60 })
    render(<ModelCatalogPanel scope={fake.scope} />)
    await waitFor(() => { expect(fetchMock.mock.calls).toHaveLength(2) })

    // 宿主刚换了定时器，页面手上的下一次刷新时刻已经过期：保存后立刻重读一次。
    fireEvent.change(intervalInput(), { target: { value: '120' } })
    fireEvent.click(saveInterval())
    await waitFor(() => { expect(fetchMock.mock.calls).toHaveLength(4) })
  })
})
