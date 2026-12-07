# dsh-llm-discovery

`dsh-llm-discovery` 为 DeepSeek Harness 提供端点模型探测。它通常与 [`dsh-client-ui-settings-discovery`](../ui-settings-discovery/README.md) 一起安装，让你在 Web 设置页输入一个端点、查看模型列表，再选择需要的模型创建 Provider。

探测只读取端点信息：本插件不保存 API 密钥，也不会自动把探测结果写进设置。在设置页采纳 Provider 时，密钥由页面存入凭证存储。

![探测结果表：名称、容量、模态与思考档位来自目录](../../docs/images/discovery-probe.png)

*探测一个本地端点后的结果表。端点没披露的字段由目录补全，目录里没有的变体 id 交给「匹配目录」手动指定。*

## 目录服务

本插件持有 models.dev 目录：挂载时读取，缓存在 `$DSH_HOME/storages/llm_models_dev_catalog.json`，之后增量刷新，并以 `modelsDevCatalog` 服务提供给组合里的其他插件。`dsh-llm-dynamic-provider` 与设置页面读的就是这一份。已有本地缓存时启动不等待联网；首次启动需要联网取第一份目录。

默认只在挂载时刷一次，之后可以在「模型发现」→「模型目录」页手动刷；给 `catalogRefreshIntervalMinutes` 一个非零分钟数（例如 `1440` 表示一天），它就会按该间隔自动刷新。

`enrichment: false` 只影响本插件自己的探测回复：目录服务照常提供，但不联网刷新、只用本地已有的目录，也不补全自己的回复。

## 安装

要求 `dsh` 0.1.7-rc、0.2.0-rc、0.2.2-rc 或 0.2.3-alpha 宿主线（更早的宿主请先升级，否则 peer 范围不接受）。从 npmjs 安装探测插件和设置页面：

```sh
dsh plugin --profile web add dsh-llm-discovery
dsh plugin --profile web add dsh-client-ui-settings-discovery
dsh --profile web --dump-config
```

输出中应同时出现 `llm-discovery` 和 `ui-settings-discovery`。

## 使用

1. 启动 Web profile。
2. 打开「设置」→「模型发现」。
3. 选择预设，或者填写自定义 `baseURL`。
4. 选择端点协议。
5. 如果端点需要认证，输入 API 密钥。
6. 点击「探测」。
7. 检查模型名称、上下文窗口和最大输出。
8. 选择要使用的模型并点击「采纳为 Provider」。

采纳完成后，到「模型」设置页查看和编辑新 Provider。

## 支持的端点

| 端点类型 | 协议 | 地址要求 |
|---|---|---|
| Ollama | `openai-completions` | 使用 `http://127.0.0.1:11434/v1`；探测会自动读取 Ollama 原生模型信息 |
| LM Studio | `openai-completions` | 通常为 `http://127.0.0.1:1234/v1` |
| llama.cpp | `openai-completions` | 通常为 `http://127.0.0.1:8080` |
| LiteLLM / OpenAI 兼容网关 | `openai-completions` 或 `openai-responses` | 使用供应方提供的模型 API baseURL |
| Anthropic | `anthropic-messages` | 使用 Anthropic API baseURL，并提供 API 密钥 |
| Google Gemini | `google-generative-ai` | baseURL 必须包含版本路径，例如 `https://generativelanguage.googleapis.com/v1beta` |

端点没有提供模型名称或容量时，插件默认会尝试用内置模型目录补全；无法确认的字段会在页面中显示为空。

`baseURL` 是端点接受请求的 API 根地址，插件会在它后面自动补 `/models` 等路径，所以照抄上表即可；其中 Ollama 必须带上 `/v1`。

### 端点自报的思考档位

模型清单里带上推理能力的聚合代理（workbuddy 一类）会在每条模型上写 `reasoning_supported_efforts`，例如：

```json
{ "id": "cn:hy3", "context_length": 192000, "max_output_tokens": 64000, "reasoning_supported_efforts": ["low", "high"], "supports_images": true }
```

插件把它读成该模型的思考档位（`off/minimal/low/medium/high/xhigh/max` 之内，`none` 归一到 `off`）；`supported_reasoning_efforts`、`reasoning_efforts` 两个变体也认。端点声明的档位优先于 models.dev 目录，端点没声明时照旧用目录。

同一条上的图片支持也会读：`supports_images`（以及 `supports_vision`、`supports_image_input`，只认布尔值）读成 `LlmDiscoveredModel.inputModalities`——这一格本来就在宿主契约里，浏览器侧直接可见。

思考档位与图片支持回给设置页走的是本插件的 `POST /llm-discovery/models` 路由：请求体 `{ baseURL, api?, apiKey? }`，应答 `{ models: [...] }`，每条带 `reasoningEfforts` 与 `inputModalities`。这条路由进门前先过 `connection.requestRejection`——会话 cookie 与 Host/Origin 围栏不过就直接 401/403，handler 一行都不执行；没有 connection 服务的部署不注册它。宿主自己的 `llm.discoverModels` 仍只回契约里的五格，不经过这条路由的调用方（比如别的插件在进程内直接调）照旧拿不到档位。

目录与目录状态也由本插件交给页面（它持有这份目录）：`POST /llm-discovery/catalog` 回整份目录，`POST /llm-discovery/catalog/status` 回条数、来源与刷新时刻，`{ refresh: true }` 时先重新读一次。设置页插件本身只剩浏览器半边，不注册任何端点。

## 可选配置

默认配置适合大多数用户。需要调整超时、响应大小或关闭某类探测时，在 profile 的 `cordis.patch.yml` 中配置：

```yaml
- id: llm-discovery
  config:
    timeoutMs: 10000
    maxResponseBytes: 4194304
    enrichment: true
    catalogRefreshIntervalMinutes: 0
    ollamaDefaultContextWindow: 128000
    engines:
      ollama: true
      litellm: true
      openaiModels: true
```

| 字段 | 默认值 | 说明 |
|---|---:|---|
| `timeoutMs` | `10000` | 单次 HTTP 请求超时，单位毫秒 |
| `maxResponseBytes` | `4194304` | 模型列表响应上限；超过后探测失败 |
| `enrichment` | `true` | 用目录补全端点未披露的信息；`false` 时不联网刷新，只用本地已有的目录 |
| `catalogRefreshIntervalMinutes` | `0` | 目录自动刷新间隔，单位分钟；`0` 表示只在挂载时刷一次 |
| `ollamaDefaultContextWindow` | `128000` | Ollama 未返回上下文长度时使用的值 |
| `engines.ollama` | `true` | 是否探测 Ollama 原生接口 |
| `engines.litellm` | `true` | 是否探测 LiteLLM 管理接口 |
| `engines.openaiModels` | `true` | 是否探测 OpenAI、Anthropic 和 Gemini 模型列表 |

profile patch 会整体替换该插件的 `config`，因此需要保留你仍想使用的字段。

`catalogRefreshIntervalMinutes` 也可以在「设置」→「模型发现」→「模型目录」页里改：那里写的是用户层，保存后立即重排刷新定时器，不用重启；清掉用户层就回到这里配置的值。

## 常见问题

### 页面中没有「模型发现」

确认安装了 `dsh-client-ui-settings-discovery`，并使用 Web profile。再用 `dsh --profile web --dump-config` 检查两个插件是否都已加载。

### 401 或 403

API 密钥无效或没有列出模型的权限。确认密钥和协议对应同一个端点。

### 返回“没有模型列表”

该地址可能不是模型 API baseURL，或者服务没有实现模型列表接口。检查供应方文档；必要时在「模型」设置页手工添加模型。

## 已知限制

- Anthropic 和 Gemini 每次最多读取 1000 个模型，不继续读取后续分页。
- 同一端点上的模型必须共用你在页面中选择的协议。
- 本插件不探测 `deepseek-official`；该 Provider 使用 Harness 自带配置。

## Model Experience

无：探测结果只显示给配置用户，不进入模型的 prompt、消息、schema 或工具结果，因此对 KV cache 没有影响。
