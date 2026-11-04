# dsh-client-ui-settings-discovery 开发说明

面向改这个包的人：用户视角的安装与操作见 [README.md](./README.md)，仓库级发布流程见 [../README.md](../README.md)；目录服务与探测引擎在 [`dsh-llm-discovery`](../llm-discovery/DEVELOPMENT.md)。

## 两半

- 这个包只有浏览器半边：宿主入口 `src/index.ts` 只占一个 Loader row，不注册任何端点。目录与目录状态由 `dsh-llm-discovery` 在 `POST /llm-discovery/catalog`、`POST /llm-discovery/catalog/status` 上提供（进门前 `rejectUnauthorized`，未鉴权 401/403）。
- 探测走 `dsh-llm-discovery` 的 `POST /llm-discovery/models`（`DISCOVERY_MODELS_PATH`，同样先过 `requestRejection`），所以端点自报的 `reasoningEfforts`/`inputModalities` 能到页面；宿主自己的 `llm.discoverModels` 会把回复投影成契约五格，档位过不去。
- 浏览器半边只挂当前那一页；同一页面会话里只抓一次目录，「模型发现」页与「模型与选项」弹窗共用它。

## 与宿主插件的耦合

页面的可见区域来自 Host 的插件清单：宿主插件已启用且成功加载，对应的页才出现；`pluginInventory/list` 不可用时不显示这些区域，这只表示运行时状态未知，不等同于插件未安装。

- 「模型目录」页按 Host entry id 取设置表单（profile patch 里那一行的 `id`）。把 `dsh-llm-discovery` 那一行的 `id` 改成别的名字，这里读不到它，刷新间隔输入框不会出现。
- 「模型与选项」入口的显示依赖 Models 页当前的卡片结构：扩展区在卡片里、编辑器之前，且卡片里除编辑器外没有别的表单控件。宿主改变这个结构时入口可能一直不显示；扩展区找不到插槽锚点时按展开处理，入口照常显示。

## 写配置

- 页面写入的落点是 profile patch（`cordis.patch.yml`）里该插件行的 `config`，与手工编辑同一份。
- 「模型与选项」保存时写入的是打开弹窗时读到的 revision；其他页面同时改过该提供方时保存会被拒绝，重新打开再改即可。
- 页面不接收其他设置页面的实时更新，插件清单与目录都在页面打开时各取一次。

## 验证

```sh
pnpm --filter dsh-client-ui-settings-discovery test
pnpm run check     # 宿主契约与类型，见 ../scripts/compat/README.md
```
