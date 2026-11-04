// @vitest-environment jsdom
/** 页面会话内的目录缓存：两个消费者共用一次抓取与一份索引。 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { UI_CATALOG_PATH } from 'dsh-llm-discovery/vocabulary'
import { loadCatalog, resetCatalogCache } from '../src/client/catalogStore.ts'
import { stubEndpoints } from './support/endpoints.ts'

const ENVELOPE = {
  catalog: { 'glm-5.2': ['high', 'max'] },
  modalities: { 'glm-5.2': { input: ['text'], output: ['text'] } },
  facts: { 'glm-5.2': { name: 'GLM 5.2', contextWindow: 200_000 } },
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetCatalogCache()
})

describe('catalog store', () => {
  it('fetches once and hands both consumers the same index', async () => {
    const fetchMock = stubEndpoints({ [UI_CATALOG_PATH]: () => ({ body: ENVELOPE }) })
    const [first, second] = await Promise.all([loadCatalog(), loadCatalog()])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(UI_CATALOG_PATH)
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' })
    expect(first.index).toBe(second.index)
    expect(first.tables.catalog).toEqual({ 'glm-5.2': ['high', 'max'] })
    expect(first.index.keyOf('GLM-5.2')).toBe('glm-5.2')

    // 缓存命中之后不再发请求。
    await loadCatalog()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports a refused endpoint instead of caching an empty catalog', async () => {
    const fetchMock = stubEndpoints({
      [UI_CATALOG_PATH]: () => ({ status: 500, body: { error: '目录还没有就绪' } }),
    })

    await expect(loadCatalog()).rejects.toThrow('目录还没有就绪')
    await expect(loadCatalog()).rejects.toThrow('目录还没有就绪')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('reports a 404 with its status for a deployment that does not serve the catalog', async () => {
    stubEndpoints({})
    await expect(loadCatalog()).rejects.toMatchObject({ status: 404 })
  })

  it('accepts a body without the optional sources table', async () => {
    stubEndpoints({ [UI_CATALOG_PATH]: () => ({ body: { catalog: {}, modalities: {}, facts: {} } }) })
    const { tables } = await loadCatalog()
    expect(tables).toEqual({ catalog: {}, modalities: {}, facts: {} })
  })
})
