/** Host loader entry for the browser implementation exported from `./client`. */

import type { Context } from '@deepseek-ai/cordis'
import {
  CATALOG_SERVICE, UI_CATALOG_PATH, UI_CATALOG_STATUS_PATH,
  readJsonBody, rejectUnauthorized, sendJson,
} from 'dsh-llm-discovery/vocabulary'
import type { ConnectionGateFace, SharedCatalog, WebServerRouteFace } from 'dsh-llm-discovery/vocabulary'

export const inject = [CATALOG_SERVICE]

export function apply(ctx: Context): void {
  const catalog = ctx.get(CATALOG_SERVICE) as SharedCatalog | undefined
  if (catalog === undefined) return
  const serve = (scope: Context): void => {
    const connection = scope.get('connection') as ConnectionGateFace | undefined
    const webServer = scope.get('webServer') as WebServerRouteFace | undefined
    if (connection === undefined || webServer === undefined) return
    scope.effect(() => webServer.register({
      kind: 'exact',
      path: UI_CATALOG_PATH,
      handler: async (req, res) => {
        if (rejectUnauthorized(connection, req, res)) return
        // 客户端总会带一个 JSON 体：读完再答，连接上不留没消费的数据。
        await readJsonBody(req)
        sendJson(res, 200, catalog.envelope())
      },
    }), 'ui-settings-discovery: catalog endpoint')
    scope.effect(() => webServer.register({
      kind: 'exact',
      path: UI_CATALOG_STATUS_PATH,
      handler: async (req, res) => {
        if (rejectUnauthorized(connection, req, res)) return
        const payload = await readJsonBody(req) as { refresh?: unknown } | undefined
        // 刷新失败保留旧快照：status() 自己带着上次的错误。
        if (payload?.refresh === true) await catalog.refresh()
        sendJson(res, 200, catalog.status())
      },
    }), 'ui-settings-discovery: catalog status endpoint')
  }
  // connection 与 webServer 都可能在插件之后挂载。
  ctx.inject(['connection', 'webServer'], serve)
}
