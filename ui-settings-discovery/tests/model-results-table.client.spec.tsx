// @vitest-environment jsdom
/** The shared results table's catalog matching: a row that resolves on its own, the picker that pins the rows that cannot, and what a pinned row then shows. */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-api-remotes/client'
import { ModelResultsTable } from '../src/client/ModelResultsTable.tsx'

afterEach(cleanup)

/** The catalog tables one snapshot serves, as the table takes them. */
interface Tables {
  readonly catalog: Readonly<Record<string, readonly string[]>>
  readonly modalities: Readonly<Record<string, { readonly input?: readonly string[] }>>
  readonly facts: Readonly<Record<string, { readonly name?: string; readonly contextWindow?: number; readonly maxTokens?: number; readonly id?: string }>>
  readonly sources: Readonly<Record<string, readonly string[]>>
}

/** GLM-5.2 under its own key, recorded by two providers, and nothing else. */
const TABLES: Tables = {
  catalog: { 'glm-5.2': ['high', 'max'] },
  modalities: { 'glm-5.2': { input: ['text', 'image'] } },
  facts: { 'glm-5.2': { name: 'GLM-5.2', contextWindow: 200000, maxTokens: 128000 } },
  sources: { 'glm-5.2': ['zai-org', 'fireworks'] },
}

const MODELS: readonly LlmDiscoveredModel[] = [
  { id: 'glm-5.2-fast-preview/cc' },
  { id: 'glm-5.2' },
  { id: 'never-heard-of-it' },
]

const noop = (): void => {}

/** The table with the binding state its callers own. */
function Harness({ bindings: initial = {}, tables = TABLES, models = MODELS, extraLevels, endpointLevels, endpointInputs }: {
  readonly bindings?: Readonly<Record<string, string>>
  readonly tables?: Tables
  readonly models?: readonly LlmDiscoveredModel[]
  readonly extraLevels?: Readonly<Record<string, readonly string[]>>
  readonly endpointLevels?: Readonly<Record<string, readonly string[]>>
  readonly endpointInputs?: Readonly<Record<string, readonly string[]>>
}): ReactNode {
  const [bindings, setBindings] = useState<Readonly<Record<string, string>>>(initial)
  return (
    <ModelResultsTable
      title="发现的模型"
      ariaLabel="发现的模型"
      emptyText="未发现任何模型"
      models={models}
      picked={new Set(models.map(model => model.id))}
      onToggle={noop}
      onSelectAll={noop}
      onSelectNone={noop}
      onInvert={noop}
      disabled={false}
      catalog={tables.catalog}
      {...extraLevels === undefined ? {} : { extraLevels }}
      {...endpointLevels === undefined ? {} : { endpointLevels }}
      {...endpointInputs === undefined ? {} : { endpointInputs }}
      facts={tables.facts}
      modalities={tables.modalities}
      sources={tables.sources}
      bindings={bindings}
      onBind={(id, key) => {
        setBindings((current) => {
          const next = { ...current }
          if (key === undefined) delete next[id]
          else next[id] = key
          return next
        })
      }}
      resetToken={0}
    />
  )
}

const matchButton = (id: string): HTMLButtonElement =>
  screen.getByRole('button', { name: `${id} 的目录条目` }) as HTMLButtonElement

const rowOf = (id: string): HTMLElement => {
  const row = matchButton(id).closest('tr')
  if (row === null) throw new Error(`row of ${id} is missing`)
  return row
}

describe('catalog matching', () => {
  it('resolves one row on its own and leaves the variant to the picker', () => {
    render(<Harness />)
    expect(matchButton('glm-5.2').textContent).toBe('目录')
    expect(matchButton('glm-5.2').title).toBe('自动匹配：glm-5.2')
    expect(matchButton('glm-5.2-fast-preview/cc').textContent).toBe('匹配目录')
    expect(matchButton('glm-5.2-fast-preview/cc').title).toBe('尚未匹配目录条目')
    // A resolved row shows the entry's name, capacities, inputs, and levels.
    const resolved = within(rowOf('glm-5.2'))
    expect(resolved.getByText('GLM-5.2')).toBeDefined()
    expect(resolved.getByText('200k')).toBeDefined()
    expect(resolved.getByText('128k')).toBeDefined()
    expect(resolved.getByText('文·图')).toBeDefined()
    // 档位只标注支持的档，不给勾选。
    expect(resolved.getByText('high/max')).toBeDefined()
    // The variant shows nothing until the user names its entry.
    expect(within(rowOf('glm-5.2-fast-preview/cc')).queryByText('文·图')).toBeNull()
  })

  it('lists the levels in vocabulary order even when the profile supplies off', () => {
    // `off` 只来自 profile 的声明；拼在后面会读成「off 是一档能力」。
    render(<Harness extraLevels={{ 'glm-5.2': ['off'] }} />)
    expect(within(rowOf('glm-5.2')).getByText('off/high/max')).toBeDefined()
  })

  it('lets the endpoint’s own declaration replace the catalog entry’s levels', () => {
    render(<Harness endpointLevels={{ 'glm-5.2': ['low', 'high'] }} />)
    // 端点只说它接 low/high：目录那条 recorded 的档位不再标注。
    expect(within(rowOf('glm-5.2')).getByText('low/high')).toBeDefined()
    // A row the endpoint said nothing about keeps the catalog's reading.
    expect(within(rowOf('glm-5.2-fast-preview/cc')).queryByText('low/high')).toBeNull()
  })

  it('lets the endpoint’s own image support replace the catalog entry’s', () => {
    render(<Harness endpointInputs={{ 'glm-5.2': ['text'] }} />)
    expect(within(rowOf('glm-5.2')).getByText('文')).toBeDefined()
    expect(within(rowOf('glm-5.2')).queryByText('文·图')).toBeNull()
  })

  it('opens the picker on the longest recorded prefix and pins the chosen entry', () => {
    render(<Harness />)
    fireEvent.click(matchButton('glm-5.2-fast-preview/cc'))
    const search = screen.getByLabelText<HTMLInputElement>('搜索目录条目：glm-5.2-fast-preview/cc')
    expect(search.value).toBe('glm-5.2')
    expect(screen.getByText('共 1 条')).toBeDefined()
    // 选择器一行里的摘要：上下文/最大输出缩写、模态，以及六个等宽方块。
    const meta = screen.getByTitle('上下文窗口 200000 · 最大输出 128000 · 思考档位 high/max')
    expect(within(meta).getByText('200k/128k')).toBeDefined()
    expect(within(meta).getByText('文·图')).toBeDefined()
    expect(within(meta).getAllByText(/^[■□]$/).map(mark => mark.textContent).join('')).toBe('□□□■□■')

    fireEvent.click(screen.getByRole('button', { name: '把 glm-5.2-fast-preview/cc 匹配到 glm-5.2' }))
    expect(screen.queryByLabelText('搜索目录条目：glm-5.2-fast-preview/cc')).toBeNull()
    expect(matchButton('glm-5.2-fast-preview/cc').title).toBe('手动匹配：glm-5.2')
    const pinned = within(rowOf('glm-5.2-fast-preview/cc'))
    expect(pinned.getByText('GLM-5.2')).toBeDefined()
    expect(pinned.getByText('文·图')).toBeDefined()
    expect(pinned.getByText('high/max')).toBeDefined()
  })

  it('follows a row re-bound from one entry to another', () => {
    const tables: Tables = {
      catalog: { 'glm-5.2': ['high', 'max'], 'glm-5.2-air': ['low'] },
      modalities: { 'glm-5.2': { input: ['text', 'image'] }, 'glm-5.2-air': { input: ['text'] } },
      facts: {
        'glm-5.2': { name: 'GLM-5.2', contextWindow: 200000, maxTokens: 128000 },
        'glm-5.2-air': { name: 'GLM-5.2 Air', contextWindow: 128000, maxTokens: 64000 },
      },
      sources: { 'glm-5.2': ['zai-org'], 'glm-5.2-air': ['zai-org'] },
    }
    render(<Harness tables={tables} />)
    fireEvent.click(matchButton('glm-5.2-fast-preview/cc'))
    fireEvent.click(screen.getByRole('button', { name: '把 glm-5.2-fast-preview/cc 匹配到 glm-5.2' }))
    expect(within(rowOf('glm-5.2-fast-preview/cc')).getByText('GLM-5.2')).toBeDefined()
    expect(within(rowOf('glm-5.2-fast-preview/cc')).getByText('文·图')).toBeDefined()

    // 再开一次换到另一条：这一行的名称、容量与模态都要跟着走。
    fireEvent.click(matchButton('glm-5.2-fast-preview/cc'))
    fireEvent.click(screen.getByRole('button', { name: '把 glm-5.2-fast-preview/cc 匹配到 glm-5.2-air' }))
    const rebound = within(rowOf('glm-5.2-fast-preview/cc'))
    expect(rebound.getByText('GLM-5.2 Air')).toBeDefined()
    expect(rebound.getByText('128k')).toBeDefined()
    expect(rebound.getByText('文')).toBeDefined()
    expect(rebound.getByText('low')).toBeDefined()
    expect(matchButton('glm-5.2-fast-preview/cc').title).toBe('手动匹配：glm-5.2-air')
  })

  it('lets a pinned entry override what the row itself disclosed', () => {
    render(<Harness models={[{ id: 'never-heard-of-it', name: '端点名', contextWindow: 4096, maxTokens: 1024 }]} />)
    const row = (): HTMLElement => rowOf('never-heard-of-it')
    expect(within(row()).getByText('端点名')).toBeDefined()

    fireEvent.click(matchButton('never-heard-of-it'))
    fireEvent.click(screen.getByRole('button', { name: '把 never-heard-of-it 匹配到 glm-5.2' }))
    expect(within(row()).getByText('GLM-5.2')).toBeDefined()
    expect(within(row()).getByText('200k')).toBeDefined()
    expect(within(row()).getByText('128k')).toBeDefined()
    expect(within(row()).getByText('文·图')).toBeDefined()
  })

  it('filters the picker by provider with @', () => {
    const tables: Tables = {
      catalog: { 'glm-5.2': ['high'], 'nano-1': [], 'nano-2': [] },
      modalities: {},
      facts: {},
      sources: { 'glm-5.2': ['zai-org', 'fireworks'], 'nano-1': ['nano-gpt'], 'nano-2': ['nano-gpt'] },
    }
    render(<Harness tables={tables} />)
    fireEvent.click(matchButton('never-heard-of-it'))
    const items = (): string[] => screen
      .getAllByRole('button', { name: /^把 never-heard-of-it 匹配到 / })
      .map(button => (button.getAttribute('aria-label') ?? '').replace('把 never-heard-of-it 匹配到 ', ''))
    const search = screen.getByLabelText<HTMLInputElement>('搜索目录条目：never-heard-of-it')
    expect(items().sort()).toEqual(['glm-5.2', 'nano-1', 'nano-2'])

    fireEvent.change(search, { target: { value: '@nano' } })
    expect(items().sort()).toEqual(['nano-1', 'nano-2'])

    fireEvent.change(search, { target: { value: 'nano-1 @zai' } })
    expect(screen.getByText('目录里没有 @zai 收录的条目')).toBeDefined()

    // 文本与 @ 可以混写：文本命中 id，@ 只看来源。
    fireEvent.change(search, { target: { value: 'glm @zai' } })
    expect(items()).toEqual(['glm-5.2'])
  })

  it('shows the id models.dev records when the key is only an internal stand-in', () => {
    const tables: Tables = {
      catalog: { 'glm-5.2': ['high'], 'fireworks/glm-5.2': ['low'] },
      modalities: {},
      facts: {
        'glm-5.2': { name: 'GLM-5.2', contextWindow: 200_000 },
        'fireworks/glm-5.2': { name: 'GLM-5.2', contextWindow: 131_072, id: 'glm-5.2' },
      },
      sources: { 'glm-5.2': ['zai-org'], 'fireworks/glm-5.2': ['fireworks'] },
    }
    render(<Harness tables={tables} />)
    fireEvent.click(matchButton('never-heard-of-it'))
    const picker = (): HTMLElement => screen.getByRole('list')

    // 行上只给名字；真正对应的 id 与内部键都在悬停里，绑定的仍是各自的键。
    expect(within(picker()).getAllByText('GLM-5.2')).toHaveLength(2)
    expect(within(picker()).getByTitle('id：glm-5.2')).toBeDefined()
    expect(within(picker()).getByTitle('id：glm-5.2（目录键 fireworks/glm-5.2）')).toBeDefined()
    expect(screen.getAllByRole('button', { name: /^把 never-heard-of-it 匹配到 / })
      .map(button => button.getAttribute('aria-label')))
      .toEqual([
        '把 never-heard-of-it 匹配到 glm-5.2',
        '把 never-heard-of-it 匹配到 fireworks/glm-5.2',
      ])
  })

  it('unpins a row the user had pinned', () => {
    render(<Harness bindings={{ 'glm-5.2-fast-preview/cc': 'glm-5.2' }} />)
    expect(matchButton('glm-5.2-fast-preview/cc').title).toBe('手动匹配：glm-5.2')
    fireEvent.click(matchButton('glm-5.2-fast-preview/cc'))
    fireEvent.click(screen.getByRole('button', { name: '清除匹配' }))
    expect(matchButton('glm-5.2-fast-preview/cc').title).toBe('尚未匹配目录条目')
    expect(within(rowOf('glm-5.2-fast-preview/cc')).queryByText('GLM-5.2')).toBeNull()
  })

  it('searches nothing and offers every entry for an id the catalog never heard of', () => {
    render(<Harness />)
    fireEvent.click(matchButton('never-heard-of-it'))
    expect(screen.getByLabelText<HTMLInputElement>('搜索目录条目：never-heard-of-it').value).toBe('')
    expect(screen.getByRole('button', { name: '把 never-heard-of-it 匹配到 glm-5.2' })).toBeDefined()
  })

  it('labels an entry with the providers behind it and searches them by name', () => {
    render(<Harness />)
    fireEvent.click(matchButton('glm-5.2-fast-preview/cc'))
    // Two providers record glm-5.2; the label names the first and counts the rest,
    // and hovering it lists every provider.
    const badge = screen.getByText('zai-org 等 2 家')
    expect(badge).toBeDefined()
    expect(badge.getAttribute('title')).toBe('收录它的 provider：zai-org、fireworks')
    fireEvent.change(screen.getByLabelText('搜索目录条目：glm-5.2-fast-preview/cc'), { target: { value: 'fireworks' } })
    expect(screen.getByRole('button', { name: '把 glm-5.2-fast-preview/cc 匹配到 glm-5.2' })).toBeDefined()
    fireEvent.change(screen.getByLabelText('搜索目录条目：glm-5.2-fast-preview/cc'), { target: { value: 'openrouter' } })
    expect(screen.getByText('目录里没有匹配「openrouter」的条目')).toBeDefined()
  })

  it('closes the picker on Escape and leaves the row as it was', () => {
    render(<Harness />)
    fireEvent.click(matchButton('glm-5.2-fast-preview/cc'))
    fireEvent.keyDown(screen.getByLabelText('搜索目录条目：glm-5.2-fast-preview/cc'), { key: 'Escape' })
    expect(screen.queryByLabelText('搜索目录条目：glm-5.2-fast-preview/cc')).toBeNull()
    expect(matchButton('glm-5.2-fast-preview/cc').title).toBe('尚未匹配目录条目')
  })

  it('offers no matching control while the catalog is empty', () => {
    render(<Harness tables={{ catalog: {}, modalities: {}, facts: {}, sources: {} }} />)
    expect(screen.queryByRole('button', { name: /的目录条目$/ })).toBeNull()
  })
})
