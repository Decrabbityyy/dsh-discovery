# dsh-llm-dynamic-provider

`dsh-llm-dynamic-provider` 在 DeepSeek Harness 启动时探测你声明的模型端点，并把端点当前提供的模型注册成可用 Provider。它适合模型列表经常变化的 API 中转站、聚合网关和本地推理服务。

发现的模型目录不会写入用户配置。你只需要保存端点和协议；每次启动时插件会重新读取模型列表。

本插件依赖 `dsh-llm-discovery`：它提供 models.dev 目录服务。没装它时本插件的宿主行不会激活（模型选择器里也就没有动态路由）。

![「模型发现」→「动态路由」页：已声明的路由与非必填的新增表单](../../docs/images/dynamic-routes.png)

*每条路由只保存端点、协议与可选显示名称；模型清单每次启动（或每次改动后）重新探测，不落到用户配置里。*

## 安装

要求 `dsh` 0.1.7-rc、0.2.0-rc、0.2.2-rc 或 0.2.3-alpha 宿主线。`dsh-llm-discovery` 是本插件的前置依赖，必须作为 profile 的直接依赖装一次（只作为传递依赖装进 `node_modules` 不会挂上它的 bundle 层，本插件的宿主行就不会激活）：

```sh
dsh plugin --profile <name> add dsh-llm-discovery
dsh plugin --profile <name> add dsh-llm-dynamic-provider
dsh --profile <name> --dump-config
```

`--dump-config` 中应同时出现 `llm-discovery` 和 `llm-dynamic-provider`。

## 配置一个动态路由

路由写在本插件的用户配置里，也就是 profile 的 patch（`cordis.patch.yml`）里 `llm-dynamic-provider` 那一行的 `config`；命名空间就是这一行，页面写进去的也是它。

```yaml
- id: llm-dynamic-provider
  config:
    routes:
      upstream:
        baseURL: https://gateway.example.com/v1
        api: openai-completions
        apiKeyEnv: UPSTREAM_API_KEY
        displayName: 公司网关
        defaultContextWindow: 262144
        defaultMaxTokens: 32768
```

`config.routes` 是插件 `Config` 里标了 `.volatile()` 的字段：设置页改动它时不重启（Loader 就地点更配置），插件随即重新探测。
把凭证写入 DSH 使用的 `.env` 或启动环境，不要把真实密钥写进配置文件：

```text
UPSTREAM_API_KEY=你的密钥
```

保存后插件会自动重新探测，不需要重启。探测成功后，路由名 `upstream` 会出现在模型选择器中，端点返回的模型都可以直接使用。

## 路由字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `baseURL` | 是 | 模型服务地址；路径必须与所选协议匹配 |
| `api` | 是 | `openai-completions`、`openai-responses`、`anthropic-messages` 或 `google-generative-ai` |
| `apiKeyEnv` | 否 | 凭证引用或环境变量名；本地无认证端点可以省略 |
| `displayName` | 否 | 在模型选择器中显示的 Provider 名称 |
| `defaultContextWindow` | 否 | 端点没有返回上下文窗口时使用的值 |
| `defaultMaxTokens` | 否 | 端点没有返回最大输出时使用的值 |

路由 ID（示例中的 `upstream`）只能使用小写字母、数字和连字符。环境变量名不能以数字开头，所以以数字开头的路由 ID 无法声明 `apiKeyEnv`；这类路由只能指向无认证端点。

## 插件配置

这些是部署级选项，不属于用户配置。需要修改时，在 profile 的 `cordis.patch.yml` 中配置插件行：

```yaml
- id: llm-dynamic-provider
  config:
    timeoutMs: 10000
    maxResponseBytes: 4194304
    enrichment: true
```

| 字段 | 默认值 | 说明 |
|---|---:|---|
| `routes` | `{}` | 路由声明；页面与插件自己的端点写的是同一格 |
| `timeoutMs` | `10000` | 每次探测请求的超时时间，单位毫秒 |
| `maxResponseBytes` | `4194304` | 模型列表响应的最大字节数 |
| `enrichment` | `true` | 用内置模型目录补全端点未提供的名称和容量 |

`config.routes` 适合随 profile 分发一组默认端点，页面上的改动也写回这一格。

修改 profile patch 后需要重启。安装了 `dsh-client-ui-settings-discovery` 时，也可以在「设置」→「模型发现」→「动态路由」页新增、编辑和删除路由；页面写入的也是同一份用户配置。

## 协议和地址

| 服务 | `api` | `baseURL` 示例 |
|---|---|---|
| Ollama | `openai-completions` | `http://127.0.0.1:11434/v1` |
| LM Studio | `openai-completions` | `http://127.0.0.1:1234/v1` |
| llama.cpp | `openai-completions` | `http://127.0.0.1:8080` |
| OpenAI 兼容网关 / LiteLLM | `openai-completions` 或 `openai-responses` | 供应方提供的 `/v1` 地址 |
| Anthropic | `anthropic-messages` | 供应方提供的 Anthropic API 地址 |
| Google Gemini | `google-generative-ai` | `https://generativelanguage.googleapis.com/v1beta` |

## 启动和失败行为

- 每次启动都会重新探测所有路由：端点不可达、认证失败或返回空列表的路由这一轮不注册，端点恢复后随下一次探测（改设置或手动刷新）注册。
- 已经探测成功过的路由，某一轮探测失败时继续沿用上一次的模型清单；只有从未成功过的路由才完全不出现。
- 用户配置里的路由发生变化时会自动重新探测，不需要重启。
- 探测成功后，端点返回的模型会出现在模型选择器中。
- 端点返回的容量优先；缺失字段可由路由默认值补全。
- 缺失的名称与容量由 `dsh-llm-discovery` 提供的 models.dev 目录补齐，缓存与刷新由该插件负责。

## 手动刷新

不用重启也可以重新读一遍目录并重新探测：安装 `dsh-client-ui-settings-discovery` 后，打开「设置」→「模型发现」→「模型目录」。那一页显示声明路由数、models.dev 目录的条数、刷新时间与来源，按钮「刷新目录与路由」会重新读取目录、重新探测所有声明路由，并把结果逐条列出来（每条路由的模型数，或它的失败原因）。

![「模型目录」页：声明路由数、目录条数与来源、刷新按钮，以及逐条路由的探测回报](../../docs/images/catalog.png)

*「刷新目录与路由」不等重启就重新读取目录并重新探测，回报写在这一页下方（这里是 `demo` 路由的 10 个模型）。*

插件自己的端点：`POST /llm-dynamic-provider/probe` 读状态、`{ refresh: true }` 触发一次全量刷新；`POST /llm-dynamic-provider/routes` 用 `{ op: 'read' | 'set' | 'unset' }` 读路由表或写一条路由。两条路由进门前先过 `connection.requestRejection`（会话 cookie + Host/Origin 围栏，未鉴权直接 401/403），没有 connection 服务的部署不注册，随插件卸载撤销。

## 常见问题

### 路由没有出现在模型选择器中

检查启动日志。常见原因是端点不可达、API 密钥错误、协议选错或模型列表为空。

### 401 或 403

确认 `apiKeyEnv` 与 `.env` 中的名称一致，并确认密钥有读取模型列表和调用模型的权限。

## 已知限制

- Anthropic 和 Gemini 每次最多读取 1000 个模型，不继续读取后续分页。
- 用页面编辑已有路由时只写回路由 ID、协议、端点地址、显示名称与密钥；`defaultContextWindow` 与 `defaultMaxTokens` 需要在用户配置里维护。
- 连续快速编辑同一路由可能产生重叠探测；一次保存后请等待探测完成再继续修改。
- 使用 Web 动态路由管理时，只应把 DSH Web 服务暴露给可信用户和可信网络。

## Model Experience

无：插件只改变可选的 Provider 和模型，不向模型请求添加 prompt、消息或工具定义，因此对 KV cache 没有影响。
