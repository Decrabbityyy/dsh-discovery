# DeepSeek Harness 模型发现插件

从 Ollama、LM Studio、llama.cpp、LiteLLM、OpenAI 兼容网关、Anthropic 和 Google Gemini 端点发现模型，并把它们加进 DeepSeek Harness。

![「模型发现」页探测一个本地端点后得到的结果表](docs/images/discovery-probe.png)

*上图是「设置」→「模型发现」→「探测与采纳」：这个页面由 [`dsh-client-ui-settings-discovery`](./ui-settings-discovery/README.md) 提供，探测能力与 models.dev 目录数据来自 [`dsh-llm-discovery`](./llm-discovery/README.md)。不装 UI 插件时，模型仍然可以通过动态路由或配置文件加进来，只是没有这个界面。*

## 三个包

| 包 | 提供什么 | 依赖 |
|---|---|---|
| [`dsh-llm-discovery`](./llm-discovery/README.md) | 探测引擎、models.dev 目录服务 | 另外两个的前置 |
| [`dsh-client-ui-settings-discovery`](./ui-settings-discovery/README.md) | 「模型发现」设置页与「模型与选项」弹窗 | 需要 discovery；仅 Web profile |
| [`dsh-llm-dynamic-provider`](./llm-dynamic-provider/README.md) | 启动时自动探测并注册整份模型目录 | 需要 discovery |

`dsh-llm-discovery` 必须作为 **profile 的直接依赖**安装：另外两个插件只会把它作为传递依赖拉进 `node_modules`，那样它的 bundle 层不会挂上，两个插件的宿主半边就不会激活。

## 安装

要求：`dsh` 0.1.7-rc、0.2.0-rc、0.2.2-rc 或 0.2.3-alpha 宿主线，并已创建目标 profile；设置页面仅适用于 Web profile。宿主仍在 0.1.5-rc 或更早时，先升级宿主，否则 peer 范围不接受这些插件。

```sh
dsh plugin --profile web add dsh-llm-discovery dsh-client-ui-settings-discovery dsh-llm-dynamic-provider
dsh --profile web --dump-config   # 输出里应出现 llm-discovery、ui-settings-discovery、llm-dynamic-provider 三行
```

启动 Web profile，打开「设置」→「模型发现」即可。只用其中一部分时，任何组合都先装 `dsh-llm-discovery`：

- 只在页面里探测并手动采纳：`dsh-llm-discovery` + `dsh-client-ui-settings-discovery`
- 让端点的模型目录自动保持更新：`dsh-llm-discovery` + `dsh-llm-dynamic-provider`
- 三个都装：上面的命令

## 细节看各包 README

每种端点怎么填、协议怎么选、字段与凭证写在哪、出错先看哪里，都在各包自己的 README 里：

- [`dsh-llm-discovery`](./llm-discovery/README.md)：探测引擎、目录服务与 `config`
- [`dsh-client-ui-settings-discovery`](./ui-settings-discovery/README.md)：页面上的每一步操作、目录匹配与模型编辑
- [`dsh-llm-dynamic-provider`](./llm-dynamic-provider/README.md)：路由字段、启动与失败行为、手动刷新

## 开发

包内结构与扩展点见 [`llm-discovery/DEVELOPMENT.md`](./llm-discovery/DEVELOPMENT.md)；依赖升级后的兼容性检查（`pnpm run check`）、pi-ai 对齐与发布流程见 [`scripts/compat/README.md`](./scripts/compat/README.md)。

版本与宿主线兼容记录见 [CHANGELOG.md](./CHANGELOG.md)。三个包以 MIT 许可发布。
