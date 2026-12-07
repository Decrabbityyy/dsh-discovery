# scripts/compat

这组脚本比较两侧的 harness 依赖：仓库编译时钉在 `devDependencies` 里的 `@deepseek-ai/dsh-*`，与运行时宿主实际注入的那一份。两侧分叉时问题通常要到插件加载才暴露，所以这里在启动前把差异、以及需要改动的文件位置列出来。

## 运行

```sh
pnpm run check                              # 全部六项：依赖版本 → pi-ai 对齐 → 运行时导出 → 类型 → 宿主声明 → 清单
pnpm run check --host <dir>                 # 指定宿主树（默认自动查找 PATH 上的 dsh 与 DSH_HOME 下的 profile）
pnpm run check --only deps,types
pnpm run check --no-tests                   # 只扫 src（影响 surface / host-types；types 始终检查 src + tests）
pnpm run check --verbose                    # 打印每个 peer 的「编译期 / 宿主」版本表
pnpm run check --require-host               # 找不到宿主树时直接失败

pnpm run check:deps                         # 等价于 --only deps
pnpm run check:pi-ai                        # 等价于 --only pi-ai
pnpm run check:host                         # 等价于 --only surface,host-types
pnpm run check:types                        # 等价于 --only types
pnpm run check:manifest                     # 等价于 --only manifest
```

参数直接跟在脚本名后面（`pnpm run check --host x`）；写成 `pnpm run check -- --host x` 会把那个 `--` 一起传给脚本，脚本按未知参数拒掉。

退出码：`0` 通过（允许有 warning）；`1` 有 FAIL；`2` 参数错误，或给了 `--require-host` 但没找到宿主树。

换宿主线时用一条命令走完「装 → 同步 pi-ai → 再装 → 校验 → 构建」：

```sh
pnpm run release:prep
```

三步的顺序不能省：`sync:pi-ai` 读的是**已安装**的那份 `dsh-llm-pi-ai` 声明的范围，所以要先装；它改写声明之后 lockfile 又落后一格，所以要再装一次；`check` 与 `build` 放最后。

`build` 里刻意不挂这一步。CI 的 `publish.yml` 先 `pnpm install --frozen-lockfile` 再 `pnpm run check`，任何漂移都在 build 之前就 FAIL；让 build 去写清单，只会在发布前改掉一个已经锁定、且没人 review 过的 manifest。

## 宿主树

peer 范围覆盖 0.1.7-rc、0.2.0-rc、0.2.2-rc 与 0.2.3-alpha 四条宿主线，针对要跑的宿主各预检一次就够：

```sh
node scripts/compat/check.mjs --host .compat/hosts/next   # 0.1.7-rc.2
node scripts/compat/check.mjs --host <0.2.0-rc.2 的依赖闭包>   # 0.2.0-rc.2
node scripts/compat/check.mjs --host .compat/hosts/latest   # 0.2.2-rc.5
node scripts/compat/check.mjs --host .compat/hosts/alpha   # 0.2.3-alpha.4
```

这棵树是 git 忽略的本地产物，把宿主闭包装进去就行：

```sh
npm install --prefix .compat/hosts/next --ignore-scripts
```

`--ignore-scripts` 是给受限 shell 用的：装包时的生命周期脚本要以管道方式 spawn 子进程，部分沙箱下会 EPERM，而这些包都不需要装后脚本。

`deps` 那一项按 npm 的语义判断 peer 范围（预发布版本只有在同一 [major, minor, patch] 上有预发布比较器时才落进范围），宿主版本与编译期钉的那一份都要落进同一个范围。

## 检查项

| id | 标题 | 需要宿主 | 检查内容 |
|---|---|---|---|
| `deps` | dependency versions | 否 | peer 范围是否接受宿主版本（含 npm 的预发布规则）；同一依赖在各包是否钉了同一范围；peer 是否在 `devDependencies` 里有对应副本 |
| `pi-ai` | pi-ai alignment | 否 | `@earendil-works/pi-ai` 的 `devDependencies` 是否为所钉 `dsh-llm-pi-ai` 自己依赖的范围，`peerDependencies` 是否覆盖所有受支持宿主线各钉的范围 |
| `surface` | harness surface | 是 | 插件 import 的 specifier 是否在宿主的 exports 映射里可解析；具名导出是否存在于宿主的运行时模块（不只看 `.d.ts`）；同名包在多个宿主根上是否为兼容版本 |
| `types` | workspace types (src + tests) | 否 | `tsc -b` 只覆盖 `src`，tsdown 不做类型检查；这一项用 `noEmit` 把 `src` 与 `tests` 一起检查 |
| `host-types` | plugin sources vs host declarations | 是 | 按宿主 exports 把每个 harness specifier 映射到宿主的 `.d.ts`，重新类型检查插件源码与测试，报告精确到 `file:line` |
| `manifest` | dsh manifest contract | 否 | `dsh.bundle.patch` 指向的文件是否存在且在 `files` 里；`dsh.client` 声明是否合法；`exports` 的产物是否被 `files` 覆盖 |

`surface` 与 `host-types` 需要宿主树，找不到时自报 `skip`，其余四项照常运行；CI 上没有 harness 安装，就是这个形态。

## 定时监控

`.github/workflows/compat-watch.yml` 每天 09:00（新加坡时间，01:00 UTC）解析 `@deepseek-ai/dsh` 的 `latest`、`next` 与 `alpha` 三个 dist-tag，为每个版本装一棵真实宿主闭包（按 `<channel>-<version>` 缓存），然后跑两件事：

```sh
node scripts/compat/check.mjs --host .compat/hosts/<channel> --require-host --no-tests
node scripts/compat/host-smoke.mjs --host .compat/hosts/<channel>
```

`--no-tests` 让宿主面检查只看要发布的源码；测试里的浏览器模块替身（例如 `apply.client.spec.ts` 引入 `dsh-client-ui-slots` 来模拟模块表）不属于宿主交付面，仍由 `types` 一项按工作区的 devDependencies 编译。`host-smoke` 把构建产物临时放进宿主树的 `node_modules`，让 Node 用**宿主自己的** `@deepseek-ai/*` 副本链接各入口——这正是 0.2.3-alpha 移除 `normalizeApiKey` 时实际挂掉的那一步。任一命令失败时，对应 channel 的 job 直接标红（GitHub 的 workflow 失败通知就是信号），不创建 issue。

成功一次后，工作流会保存一个 `dsh-tested-<channel>-<version>-<commit>` 的小缓存标记；下一次日常运行时如果上游 tag 和插件树都没变，对应 channel 直接 skip，不再装宿主闭包、不再跑门禁。`workflow_dispatch` 的 `force=true` 可以强制重测。

手动触发：`gh workflow run compat-watch.yml`。本地复现某个 channel：

```sh
npm install --prefix .compat/hosts/alpha --ignore-scripts "@deepseek-ai/dsh@$(npm view @deepseek-ai/dsh@alpha version)"
node scripts/compat/check.mjs --host .compat/hosts/alpha --require-host --no-tests
node scripts/compat/host-smoke.mjs --host .compat/hosts/alpha
```

## 宿主树解析

按优先级查找，同一个包由先出现的根提供：

1. `--host <dir>`（可重复）——目录本身或它的 `node_modules`，只要含 `@deepseek-ai` 即可；npm 安装的 CLI 把依赖闭包嵌在 `dsh` 包内部，所以还会认领 `<host>/@deepseek-ai/dsh/node_modules`；
2. PATH 上的 `dsh` 启动器（`dsh.cmd` / `dsh.exe` / `dsh.ps1` / `dsh`），自该目录向上最多 6 层查找 `node_modules/@deepseek-ai/dsh`；
3. `$DSH_HOME/profiles/*/node_modules`——Web 端插件依赖的几个 client 包只在这里。

找不到时输出 `host (not found — pass --host <dir> or set DSH_HOME)`。要针对即将升级到的那版宿主预检，把它的依赖闭包装到任意目录再 `--host` 指过去即可；本仓库开发时用 `.compat/hosts/next`（0.1.7-rc.2），见上面「宿主树」。

多个根会按顺序回退：某个包只在旧 profile 里存在时，指向新宿主的那次检查也会通过。传了 `--host` 时其余根仍参与回退，判断某个包在宿主上是否存在要看 `surface` 的 note 行。

## pi-ai 的版本来源

`@earendil-works/pi-ai` 由宿主决定：宿主把 `ResolvedPiAiProviderProfile` 连同它那份 `Provider` 类型一起交回来，编译期用另一份就会撞类型。权威是所钉 `@deepseek-ai/dsh-llm-pi-ai` 自己声明的 pi-ai 范围。

两段声明的期望值不一样：`devDependencies` 是编译期对着的那一份，必须逐字等于权威范围；`peerDependencies` 是「本包接受哪些宿主线」，必须覆盖每条受支持宿主线自己钉的范围（0.1.7-rc 线 `^0.85.1`、0.2.0-rc 线 `^0.87.1`、0.2.2-rc 线 `^1.3.0`、0.2.3-alpha 线 `^1.8.0`，合成 `^0.85.1 || ^0.87.1 || ^1.3.0 || ^1.8.0`）。peer 少写一截的话，旧线宿主会拿到 unmet peer 或第二份 pi-ai——正是这一项要防的事。列在 `checks/pi-ai.mjs` 的 `OTHER_HOST_LINES` 里。

```sh
pnpm run sync:pi-ai               # 按段写：peer 并集、dev 权威范围
pnpm run sync:pi-ai -- --check    # 只报告偏离，不写回（CI 用，有偏离则退出 1）
```

`pi-ai` 这一项按同一条规则判定：任何一处声明与它那一段的期望值不一致就 FAIL，并在输出里给出上面的命令。宿主那份 `dsh-llm-pi-ai` 若属于另一条发布线（例如机器上装的是别的宿主系列、钉 `^0.84.2`），只报 warn——一个包只能对着一个 pi-ai 编译，最终判定兼容性的是 `host-types`，它拿宿主的 `.d.ts` 重新编译插件源码。

## 生成物

都在 git 忽略的 `.compat/` 下：

- `.compat/host-types/tsconfig.json`——`host-types` 每次生成的映射工程，出问题时可以直接打开查看映射结果；
- `.compat/last-command.log`——最近一次 `tsc` 的完整输出。编译器输出写文件而不是管道：部分沙箱下管道 stdio 不可用，写文件可以避免把「编译器没跑起来」当成「编译通过」。

## 新增检查

`checks/` 下每个模块导出同一份契约，然后在 `check.mjs` 的 `CHECKS` 数组里注册，数组顺序即执行顺序：

```js
export const id = 'my-check'
export const title = 'what it proves'
export const needsHost = false          // true：没找到宿主树时自报 skip

export function run(context) {
  // context = { packages, hostRoots, hostByName, options, rootManifest }
  const lines = []
  const issues = []
  return {
    id,
    title,
    status: issues.some((i) => i.level === 'fail') ? 'fail' : (issues.length > 0 ? 'warn' : 'ok'),
    summary: '一行结论',
    lines: [...lines, ...issues.map((i) => (i.level === 'fail' ? 'FAIL  ' : 'warn  ') + i.text)],
  }
}
```

`run()` 抛出异常时其余检查照常运行，这一项记为 `check crashed` 并按 FAIL 处理。只返回 warn 不会让退出码变成非零。

## lib.mjs 导出

刻意零依赖：仓库里没有 semver 与 YAML 解析器，而这些检查要在 lockfile 刚被重写之后就能跑。

| 类别 | 导出 |
|---|---|
| 路径与读写 | `WORKSPACE_ROOT`、`REPORT_DIR`、`readJson`、`rel`、`workspacePackages` |
| 源码扫描 | `scanImports`（import / export-from / 动态 import / require / declare module）、`isBare`、`packageNameOf` |
| 宿主解析 | `discoverHostRoots`、`hostPackages`、`hostPackage`、`hostEntry`、`providesTypes`、`installedPackage` |
| semver | `parseVersion`、`compareVersions`、`satisfies`（含 npm 的预发布规则） |
| 编译器 | `tscBin`、`spawnCapture`、`runTsc` |
| 清单 | `matchesFilesPattern` |

## CI

[`.github/workflows/publish.yml`](../../.github/workflows/publish.yml) 在测试与发布之前运行 `pnpm run check`。runner 上没有 harness 安装，因此 `surface` / `host-types` 自报 skip，`deps` / `pi-ai` / `types` / `manifest` 照常运行。

## 输出说明

- `host (not found — pass --host <dir> or set DSH_HOME)`：没找到宿主树；用 `--host` 指定，或加 `--require-host` 要求必须存在。
- `compiled (nothing installed — run pnpm install)`：依赖还没装，版本对照表为空。
- `pass with N warning(s)`：警告不影响退出码，每条都对应一个具体风险（peer 未被任何宿主根提供、宿主与仓库跨了不同发布线等）。
- `RESULT: N check(s) failed`：这些项需要先修掉再启动 harness。
- 在受限沙箱里运行 `pnpm install` / `build` / `test` 可能失败或长时间无进展（要落盘大量小文件并以管道方式 spawn 子进程）；检查本身只以文件方式 spawn `tsc`，在 workspace-write 下即可运行。
