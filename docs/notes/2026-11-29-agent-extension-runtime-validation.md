# Agent 扩展与 Pi 兼容验收

验收环境：Windows，本地 worktree `D:/coding/editor-worktrees/agent-extension-runtime`，Pi 1.5.2。所有结论来自本任务的实际安装、原生进程、协议、数据库和交互记录；没有进行截图或视觉验收。

## 结论

Agent 运行模块、公开 SDK、普通 Pi 包适配插件、产品会话装配、原生终端与浏览器伴读已完成接线。正常桌面入口实际安装插件和公开 npm 包后，原扩展工具能够通过配置的外部模型执行，结果、历史和用量正常保存。npm、公开 Git 标签、本地来源，以及扩展、技能、提示模板、主题均有实际安装运行证据。

在下列并发、取消、版本替换、跨库、子 Agent、原生交互与崩溃恢复组合中没有发现未解决的产品回归。这个结论限定于已测的 Pi 版本、Windows 环境与包组合；不等于全部生态包、所有外部服务或任意负载都已验证。

## 交付内容

- 公开入口 `@tau/plugins/agent`、`agent-protocol`、`agent-services`、`agent-blobs`、`agent-plugin-services` 和 `agent-pi`。公共类型及绑定采用 `PiNativePort`、`piNative` 等名称，版本保留在协议字段中。
- 每个会话使用真正的 Pi AgentSession / AgentSessionRuntime / InteractiveMode。模块取得当前真实 SDK 和会话，原生回调、工具覆盖、动态注册、嵌套调用、命令与资源加载不经模拟 facade。
- 普通浏览器插件保留完整 PluginContext 和闭包；运行模块通过版本化服务调用原环境中的执行器。二进制资源使用实际字节、流和独立租约；执行身份固定资料库、会话与进程代次。
- 生产 PiSessionHost 使用 utilityProcess 和单写者文件租约，支持目标会话采用、工具重新装配、定向取消、历史编辑、子 Agent 快照继承及确认退出后的回收。
- `examples/pi-extension-plugin` 提供真实安装后台、队列、查询、取消、恢复、来源管理和资源贡献。安装完成后原子发布独立快照，本地来源复制后才采用；升级、停用、卸载不覆盖在用资源。
- 壳层原生终端自动承载选择和自定义交互，支持真实键盘、Footer、尺寸变化、晚接入重绘、退出回收和等待交互的取消。

插件 ZIP：`examples/pi-extension-plugin/dist/tau.pi-extensions-1.0.0.zip`。实际安装验收使用隔离资料库和配置目录，结束后删除含外部模型凭据的临时配置；没有覆盖用户原资料库，也没有公开发布包。

## 真实运行证据

| 验收                    | 结果与范围                                                                                                                                                                                                                                                                  | 记录                                                                                                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 正常桌面完整入口        | 8 项通过，0 errors；正常 main/preload/renderer/SQLite，无模块就绪夹具；插件页面安装 `pi-web-access@0.48.0`，外部 `deepseek-flash` 实际调用 `fetch_content`，原生选择框键盘回答、晚接入 Footer 重绘通过；浏览器经实际 WebSocket 配对并执行页面工具和桌面 SQL，用量与历史保存 | runId `e9d5b5ac-4336-46ce-b0d3-4a5d732af296`；目录 `apps/desktop/output/agent-runtime-desktop/e9d5b5ac-4336-46ce-b0d3-4a5d732af296/` 中的 `report.json`、`session.jsonl`、`browser-transcript.json`、`main-process.log`；日志 `agent-runtime-desktop-final.log` |
| 普通适配插件安装与压力  | 12 项通过，0 errors；真实 ZIP、renderer PluginHost、生产后台、Windows Job、Pi 原生运行模块和 xterm；这是模块组合验收，`fullApplicationIntegration=false`                                                                                                                    | runId `4d94d327-ce14-428a-94ca-2df45625a551`；`apps/desktop/output/pi-extension/report.json`；日志 `pi-extension-production-environment-stress.log`                                                                                                             |
| 来源和资源              | npm `pi-web-access@0.48.0`、`pi-subagents@0.90.0`，公开 Git `nicobailon/pi-web-access@v0.48.0` 与本地包均实际安装；本地四类资源经原生加载器使用，主题切换和模板展开通过                                                                                                     | 同一适配器报告的 `gitPackage`、资源检查及 `tool-results.json`                                                                                                                                                                                                   |
| 安装竞争与版本保持      | 12 个并发任务排队，6 个完成、6 个取消；安装目录互相独立，取消后无可用半成品；真正的 npm 子孙进程退出后才返回取消；旧会话在更新、停用、卸载后继续执行原资源，256 次原生命令保持原版本                                                                                        | 同一适配器报告的 `stress` 和版本生命周期检查                                                                                                                                                                                                                    |
| Node 复杂压力与崩溃     | 51 项检查通过；4 个原生容器，576 个排队输入恰好处理一次，724 次受控 HTTP 模型请求；覆盖动态工具、输入转换、嵌套宿主调用、审批、取消、fork/new/reload、深大载荷、强制退出、历史接管及悬空工具恢复                                                                            | runId `5b37e48a-5dc2-4d18-ad52-a840ff554caa`；`apps/desktop/output/agent-runtime-node-crash/report.json`；日志 `agent-runtime-node-followup-stress.log`                                                                                                         |
| Electron 复杂压力与崩溃 | 同一组 51 项通过；4 个真实 utilityProcess，576 个排队输入，724 次受控模型请求，失败计数为 0                                                                                                                                                                                 | runId `b48a10b0-9904-4bb5-827d-1c8dab754ae2`；`apps/desktop/output/agent-runtime-electron-crash/report.json`；日志 `agent-runtime-electron-followup-stress.log`                                                                                                 |
| 原始公开子 Agent 后台   | Node/Electron 各 7 项通过；原包实际启动后台 runner、请求子模型、完成工作流并观察退出；父与子模型/auth 快照互不覆盖                                                                                                                                                          | runId `cb1e2606-84e6-43a0-9472-fb24e4ea8979` / `28cffe0b-8453-4ec9-8b6a-ad46fa3e636f`；`apps/desktop/output/agent-runtime-background-node/report.json`、`agent-runtime-background-electron/report.json`                                                         |
| 产品复杂组合            | 真实 ZIP、作者插件、生产 host、renderer、utilityProcess；原生切库和 fork 写入目标 SQLite、父子精确工具快照、原生启动取消后同文件恢复、媒体/Git/原上下文回调、64 并发和 24 个确认取消通过；该报告保留模块夹具标识                                                            | runId `9180cf3f-4adb-4979-afb8-1580fc2a7a47`；`apps/desktop/output/agent-child-combined-application.log`                                                                                                                                                        |
| 独立插件作者            | 不使用源码 alias，在中文/空格的干净目录安装 SDK tarball，真实类型检查、作者构建、ZIP 和完整性校验通过；产物又经真实插件安装链运行                                                                                                                                           | runId `203cca4c-7bcd-4b3c-a37b-0243fa79baa8`；`output/agent-extension-author/latest.json`、`output/agent-extension-author-followup.log`                                                                                                                         |

受控 HTTP 模型用于稳定触发并发和失败场景，和真实外部模型请求分别记录。压力报告中的 elapsed/RSS 是环境观测，不作为吞吐承诺或无内存泄漏证明；没有做数天持续运行或跨平台压力。

## 本轮真实发现与修正

- 生产后台精简环境遗漏 Windows 的 PATHEXT，以及环境变量名大小写差异，导致实际插件页面无法启动 Node；统一生产环境构造后，完整桌面安装通过。
- Windows 启动器丢失空字符串环境值，并按本机代码页读取 UTF-8 JSON。改为原生 Unicode 环境块和显式 UTF-8 后，空值、中文和进程树回收检查通过。Git 验证夹具改用生产后台环境，避免继承不完整的 GIT_CONFIG 变量。
- 停止回执不代表操作系统进程已退出；后台和外部工具寿命改为等待实际退出，再允许安装发布、卸载及文件回收。
- 本地 Pi 来源直接引用可变原目录会污染旧会话；安装时复制，并以独立修订贡献资源。晚打开原生终端则主动请求完整重绘，避免只收到后续增量。
- 浏览器工具清单在 Skills 等待期间可能丢失原资料库与执行器；捕获 toolSetId/资料库、校验原窗口并取消迟到结果后，真实浏览器 SQL 链通过。
- Windows Node 的单文件 `rmSync` 在相关测试中触发原生进程退出；改用单文件 `unlinkSync` 后保留原行为断言，4 项会话竞争测试通过。数据库冷加载移到准备阶段，测试继续约束实际事务与连接语义。
- `example.com` 极短网页曾触发公开扩展自己的内容完整性拒绝；没有修改扩展、放宽网络策略或把失败当成功。完整桌面成功路径改用 IANA 的公开说明页。
- 正常应用退出先关闭 Agent 容器再销毁窗口，修复了仅靠窗口销毁时异步回收来不及完成的清理错误。启动取消、拒绝新会话及退出顺序回归通过，最终正常退出日志没有会话清理失败。
- Agent 的资源准备、服务与多个会话共用客户端关闭观察，32 个订阅者的注销和崩溃重接契约通过。完整桌面连续 3 次重载后监听来源与数量保持一致，没有随重载增长；该应用窗口仍因多个独立既有服务合计超过默认阈值发出 MaxListenersExceededWarning，没有调高阈值隐藏它。

## 最终检查

| 检查                                              | 结果                                                                                                                                                        |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SDK / AI / Desktop / 适配器类型检查               | 全部通过                                                                                                                                                    |
| SDK 相关回归                                      | 5 文件，50 项通过                                                                                                                                           |
| 桌面直接相关回归                                  | 10 文件，51 项通过；1 项另设环境门控的 SQLite 长压力未在这次单测命令启用                                                                                    |
| 正式 Vite renderer / main / preload / worker 构建 | 通过                                                                                                                                                        |
| 生产 renderer 启动检查                            | 主窗口、内容转换和插件窗口入口通过；这是补充结构验收，完整产品证据见上表正常桌面运行                                                                        |
| 桌面启动 / 插件进程 / 数据库 / 白板边界           | 通过                                                                                                                                                        |
| 工程质量工具回归                                  | 103 项通过                                                                                                                                                  |
| 官网文档和作者目录对账                            | 12 文件，70 项通过                                                                                                                                          |
| 官网完整 test 命令                                | 后续独立发布测试在 Windows 的 `spawnSync pnpm` 返回 ENOENT；该脚本与本次改动无关，未修改发布流程来绕过。日志 `output/agent-runtime-final-website-tests.log` |

本任务没有修改数据库 schema，未生成迁移。相关类型、构建、进程、数据库及格式检查日志均保留在仓库根或 desktop 的 `output/agent-runtime-final-*`。

最终追加的生命周期回归为 4 文件 40 项全部通过，覆盖真实宿主服务、客户端观察者、模块准备、5 项会话竞争与 19 项应用退出行为。SQLite 门控压力另行实际启用并通过：100 次连续覆盖重连，16 个并发读取者，6400 次读取、100 次写入、200 次过期连接拒绝，向两个窗口发布新连接。日志为 `apps/desktop/output/agent-runtime-final-lifecycle-tests.log` 与 `agent-runtime-final-database-stress.log`。

## 兼容边界

- Pi 引擎绑定明确对应 1.5.2。未来 Pi 升级需要重新验证绑定和补丁，协议 major/minor 并不表示能自动适配任意引擎 API 变化。
- 沿用原包自身的服务、凭据、网络规则与安装脚本要求。包能安装不等于它依赖的付费服务、浏览器登录或外部程序已配置；这些失败仍如实返回。
- Pi 安装缓存采用保留策略，保证原生后台任务和旧会话仍可使用；没有自动回收适配器缓存。移除来源后磁盘空间不会立即释放。
- 原生模块可执行 Node 与系统能力，没有新增沙箱；宿主现有审批、后台授权和浏览器工具限制保留原义。
- 没有进行视觉验收、macOS/Linux 实跑、全生态遍历或公开发布。ZIP、SDK 和验证脚本均可在本 worktree 继续复验。

## 复验入口

在仓库根目录构建适配插件：`pnpm --filter @tau/pi-extension-plugin build`。在 `apps/desktop` 中运行 `node scripts/verify-pi-extension.mjs --stress` 可复验真实安装与压力；运行 `node scripts/verify-agent-runtime-desktop.mjs --browser --terminal` 可复验完整桌面、外部模型、原生终端和浏览器链。

完整桌面复验使用正式固定端口 24678，需先正常退出已运行的 Tau；需要本机已经配置 `deepseek-flash` 模型，验证器只向隔离临时配置复制并在退出后删除，不输出凭据。其余原生压力入口是 `verify-agent-runtime-process.mjs` 的 Node 编排与 `verify-agent-runtime-electron.mjs`；作者入口为 `scripts/plugins/verify-agent-author.mjs`。
