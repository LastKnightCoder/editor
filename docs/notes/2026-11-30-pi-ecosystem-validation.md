# 公开 Pi 扩展追加实跑

验收日志、JSON 报告等 `output/` 路径是原验收 worktree 中的本地产物，不随 Git 分发；下文保留仓库根目录相对路径与 runId，供回到原工作区复核。

结论：新增下载并实际安装 9 个公开 npm 包，全部完成加载和主要功能实跑。最终完整轮 12 个场景全部通过，没有发现需要修改生产实现的兼容故障。结论仅适用于下列版本、Windows 平台及已测场景。

## 环境与证据

- Worktree：`D:/coding/editor-worktrees/agent-extension-runtime`。
- Pi 1.5.2，Windows x64，Electron 43.1.1，容器 Node 24.18.0。
- 使用用户已经配置的远端 `deepseek-flash`，不是受控模型响应或工具 mock。
- 最终完整轮：北京时间 2026-11-30 09:16:51 至 09:18:58。
- runId：`b45b005c-020b-418c-844a-232af5a61d23`。
- 最终报告（`apps/desktop/output/pi-ecosystem-expanded/b45b005c-020b-418c-844a-232af5a61d23/report.json`）、包来源与快照（`apps/desktop/output/pi-ecosystem-expanded/b45b005c-020b-418c-844a-232af5a61d23/package-provenance.json`）、完整运行日志（`apps/desktop/output/pi-ecosystem-expanded-final.log`）。同目录保留逐会话 `.session.jsonl`、`.events.json`、`.terminal.txt` 和 `.runtime.log`。

初次安装通过真实 Tau 适配插件 ZIP、`PluginBackendManager` 与 Electron `utilityProcess` 执行安装、轮询和快照检查。最终轮复用这些已安装快照，重新启动容器加载并执行全部场景，没有从审阅用解包目录直接加载扩展。安装记录见 runId `f55aaa9f-f0bf-4f8b-a550-136393e287ae` 的报告（`apps/desktop/output/pi-ecosystem-expanded/f55aaa9f-f0bf-4f8b-a550-136393e287ae/report.json`）；该轮包含一个后来修正的验收断言失败，不能视作完整通过记录。审阅目录 `apps/desktop/output/pi-ecosystem-expanded/audit/` 保存 npm 元数据和原始 tarball，9 个 tarball 均核对 SHA-512 与 registry integrity 一致。

本轮直接使用生产 RemotePiSession、运行模块目录和真实进程，`fullApplicationIntegration=false`。没有重复通过桌面插件页面安装这 9 个包，也没有用这轮替代此前的正常桌面完整入口验收。

## 逐包结果

所有行均通过实际安装、容器加载和表中功能调用；“通过”不表示包内每项功能都覆盖。

| 公开包及来源                                                                  | 固定版本 | 已实际验证                                                                                                                       |
| ----------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [@narumitw/pi-plan-mode](https://github.com/narumiruna/pi-extensions)         | 0.63.3   | `/plan start`，模型读取夹具、写专用 Markdown 草稿、`plan_mode_complete` 接受计划、原生菜单退出、`/plan exit`；项目原文件保持不变 |
| [@juicesharp/rpiv-todo](https://github.com/juicesharp/rpiv-mono)              | 2.16.0   | 真实模型 create → in_progress → completed；关闭进程、恢复原会话后 list 保留任务与状态                                            |
| [@juicesharp/rpiv-ask-user-question](https://github.com/juicesharp/rpiv-mono) | 2.16.0   | 模型发问，原生自定义 TUI 调整尺寸、Enter 选择 Native，模型读取真实答案                                                           |
| [@juicesharp/rpiv-i18n](https://github.com/juicesharp/rpiv-mono)              | 2.16.0   | `/languages` 原生键盘选择，locale.json 持久化，之后真实模型继续响应；与问卷组合                                                  |
| [@heyhuynhgiabuu/pi-pretty](https://github.com/heyhuynhgiabuu/pi-pretty)      | 0.10.3   | 扩展覆盖后的 read、grep 处理真实中文文件；与防护插件同名工具组合                                                                 |
| [pi-mcp-extension](https://github.com/irahardianto/pi-mcp-extension)          | 1.16.8   | 原版扩展连接真实本地 stdio server，模型调用发现的工具；进度、取消和继续调用、关闭回收                                            |
| [cc-safety-net](https://github.com/kenryu42/cc-safety-net)                    | 2.9.0    | 真实模型尝试读取夹具 `.env` 被原版扩展拦截；工具结果不含 canary；与 pretty 覆盖 read 同时加载仍拦截                              |
| [pi-memory](https://github.com/jayzeng/pi-memory)                             | 0.4.2    | 真实写入、forget、recoveryId 恢复、新进程读取；中文内容与独立会话记忆隔离                                                        |
| [pi-simplify](https://github.com/MattDevy/pi-extensions)                      | 0.2.3    | 临时 Git 仓库真实 diff，`/simplify sum.js` 排队 follow-up，真实模型输出审查                                                      |

此前已验证 pi-web-access 与 pi-subagents；加上本轮，已覆盖 11 个不同公开包。它们的验证范围和版本分别以对应报告为准。

## 组合与取消

最终报告包含 12 个场景：上述各类功能、双会话隔离，以及两项追加复杂场景。

- 四个真实容器同时存活，每个容器加载 todo、memory、safety、pretty 四种扩展。并发模型调用完成任务流转、记忆写入和秘密路径拦截；关闭后重开四个容器并发核验任务与记忆。共 28 条有工具调用要求的用户输入，各会话只出现自己的 marker，任务保持 completed，没有混入其他会话内容。
- 原版 MCP 扩展的慢调用真实发出 `tools/call` 并报告进度。宿主 abort 后收到对应 requestId 的 `notifications/cancelled`；同一会话随后再次调用并获得中文结果。原生 Pi 与扩展都读取了测试 MCP 配置，实际启动两个 stdio 子进程，验收核对两者都退出，没有声称只会建立一个连接。协议记录（`apps/desktop/output/pi-ecosystem-expanded/b45b005c-020b-418c-844a-232af5a61d23/mcp-cancel-protocol.jsonl`）保留请求与取消身份。

最终轮共 31 次容器运行，全部确认退出。去除同一会话重开后的重复历史，共 107 条有输出的真实模型响应、72 次模型工具调用。Pi usage 合计 input 70,427、output 8,151、cacheRead 198,272、totalTokens 276,850；这包含缓存重复输入，不是独立文本长度，也不是费用账单。统计仅涵盖最终完整轮，不包含前面的调查和复验调用。

## 失败归因与复验

保留调查轮的失败报告，没有删除失败样本或修改生态包使其通过。修正均在验收脚本，生产代码与原扩展源码未因本轮变化。

- Plan 的 write schema 可见不代表允许项目写入。包本身通过执行期 hook 限制写入，允许专用计划草稿；原断言锁了错误实现预期。改为检查实际计划完成、草稿路径和项目内容。
- `/languages` 等命令可能只改变状态，`/simplify` 排队 follow-up；命令回执不应强制要求当场产生 assistant 文本。
- Plan 完成后会等待原生下一步菜单。脚本补齐 Escape 关闭菜单，保留已经接受的计划。
- 问卷会延迟加载 TUI。一次复跑在界面挂载前发完按键并超时，随后脚本改为等待交互事件、在未关闭的交互期间发送按键，定向及完整复验通过。没有通过固定延长模型等待或忽略取消结果把失败改成成功。
- MCP 最初追加场景已完成取消、再次调用和进程退出，但脚本 finally 又对已关闭会话调用 abort，覆盖成功结果；改为检查 hasExited 后，定向及完整轮均通过。
- 会话关闭后投影不再返回新建会话的文件路径，脚本先捕获 sessionFile 再关闭，以保存所有有消息的会话证据。

最终轮 12 项全部通过、errors 为空；定向复验 runId `f7d02152-4c0e-4bf2-8192-7a54f9e3d682` 也通过问卷与 MCP 两项。

## 检查与限制

三份新增验收脚本的 lint、格式检查和实际构建运行通过，`pnpm check:docs` 通过（542 个 Markdown、0 警告），没有新增默认单测或修改产品 UI。本轮只新增验收编排与操作说明，不涉及生产实现或 schema 变更。第三方解包审阅副本移至隔离临时目录，避免 npm 包未附带的上游文档被仓库文档检查误扫；原始 tarball 和元数据保留，`audit/expanded-locations.json` 记录位置映射。

对生态运行产物及顶层运行日志共 364 个文件扫描本机已配置模型 key，匹配数为 0；清理此前调查轮遗留的 89 个临时 auth/models 文件。最终脚本在每次确认进程退出后清理自己的临时凭据。扫描与清理记录（`apps/desktop/output/pi-ecosystem-expanded/b45b005c-020b-418c-844a-232af5a61d23/artifact-hygiene.json`）。原始本机模型设置没有更改。

- 没有进行截图或视觉验收；TUI 结论来自真实键盘、原生输出和工具返回。
- 没有验证所有工具、命令或错误分支。pi-memory 的可选 qmd 搜索与退出总结未测，pi-pretty 的全部 FFF 搜索和视觉排版未专项验证，Plan 的分支历史、实现交接和全部工具策略不在本轮范围。
- MCP server 是本地真实进程协议夹具；远端 HTTP/SSE、OAuth、第三方服务凭据与网络断线不在本轮范围。
- 四容器并发是有界功能压力，不能外推为任意规模吞吐、数天稳定性或无内存泄漏证明；没有 macOS/Linux 实跑。
- 原生 Pi 包遵循其自身依赖与兼容策略，本轮成功不保证以后发布的同名版本兼容。应用固定 Pi 版本或升级后仍需按具体包版本复验。

复验命令及结果判据见操作指南的“公开 Pi 扩展与真实模型”。
