# Agent 扩展修复与 master 合并验收

验收日志、JSON 报告等 `output/` 路径是原验收 worktree 中的本地产物，不随 Git 分发；下文保留仓库根目录相对路径与 runId，供回到原工作区复核。

结论：交互问题已修复，本地 master `3e3532490bcb0f4860963e80c530326231ccbb3c` 的冲突已解决。合并后，正常生产桌面、独立插件作者链路、原生容器及安装压力检查通过；此前下载的 12 个公开 Pi 包在下列固定版本和已测功能中没有发现合并引入的回退。结论不等于整个 Pi 生态、所有模型或长期运行均无问题。

## 代码与合并边界

- Worktree：`D:/coding/editor-worktrees/agent-extension-runtime`，分支 `codex/agent-extension-runtime`。
- 合并前修复与接入提交：`d0b527146`；模板接入提交：`848496b`；模板合并提交：`119ecee`。仅本地提交，没有推送远端。
- master 带入应用 0.69.0、SDK 0.65.0、UI 0.8.0，以及插件按需加载、退出保存、数据库历史等修改。Pi 仍为 1.5.2，没有顺便升级。
- `package-loader.ts` 保留 master 的静态 manifest 登记及异步包加载，同时保留 Agent 所需的 manifest 快照；不退回提前执行所有插件。
- SDK 声明打包沿用 master 的目标声明文件名解析，保留 Agent 导出；模板子模块同时保留原生 Agent 模块与新版 SDK/UI。
- 三处直接使用内部 `registerPluginPackage` 的验收脚本同步四参数接口；原生模块夹具补上已要求的 `engines.pi`。没有增加旧接口兼容层。

## 修复的交互行为

1. 不可见的 ChatDock 释放终端所有权，当前可见聊天页面可以接管，同一会话只有一个终端输入端。
2. 标题栏待处理交互按资料库标准身份判断，`work` 与 `work.db` 不再误判为不同库。
3. 安装任务进入 `waiting` 后仍继续轮询与订阅，后续完成或失败能够恢复展示。
4. 原生交互通知携带完整 `pendingCount`，启动快照与实时事件交错时，关闭一层不会误隐藏仍在等待的嵌套交互。
5. 正常桌面实跑补发现：`session_start` 提问早于创建响应和首个原生上下文。创建管理器现在临时登记启动会话 ID，供终端及标题栏定位；成功、失败都会清理。模型请求仍等待创建完成，没有把启动状态伪装成原生就绪。

第 5 项先在真实生产桌面复现，再用没有上下文通知的启动夹具锁定回归，最终回到正常桌面完成键盘作答。此前失败记录保留在 `apps/desktop/output/agent-runtime-desktop/` 各 runId 目录中。

## 正常生产桌面与作者运行

| 验证                           | 结果与证据                                                                                                                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 正常生产 main/preload/renderer | 桌面报告（`apps/desktop/output/agent-runtime-desktop/bba98931-911a-4f48-b94a-f4ef6c3b3533/report.json`），8 项通过，`fullApplicationIntegration=true`，没有模块就绪夹具，实际 Deepseek Flash                                                                   |
| 桌面插件页面                   | 实际从页面安装 `pi-web-access@0.48.0`，真实聊天调用 `fetch_content` 并持久化工具结果和模型回答                                                                                                                                                                 |
| 原生终端                       | 启动提问自动展开、真实键盘选择、结束后收起；之后手动接入终端能重绘扩展原始页脚                                                                                                                                                                                 |
| 浏览器伴读                     | 真实 WebSocket 配对、原始页面工具调用、桌面 SQL 工具、用量和记录持久化均通过                                                                                                                                                                                   |
| 重载与退出                     | 连续三次正常 renderer reload 的窗口监听器数量一致；验证进程正常退出，含模型配置的隔离目录已删除                                                                                                                                                                |
| 应用宿主链路                   | 报告（`apps/desktop/output/agent-runtime-application/report.json`），runId `7dc05b69-12e9-41e1-b3d2-97f042e987d3`，26 项通过；真实 IPC、数据库、审批、取消、子 Agent、更新卸载后的版本固定                                                                     |
| 独立插件作者                   | SDK tarball 在干净作者工程中安装、类型与 ZIP 构建通过；运行报告（`apps/desktop/output/agent-runtime-author/report.json`），runId `87428a03-10cd-4e67-b9b9-7a1829b5e26c`，10 项通过，包含原生模块、中文资源、真实 Markdown/编译/媒体/视频服务、发布与所有权隔离 |
| 后台子 Agent                   | 报告（`apps/desktop/output/agent-runtime-background-electron/report.json`），runId `d7351914-2ac9-4d96-be08-b33c7f2e07b7`，7 项通过；原版 pi-subagents 实际启动后台 runner、调用子模型并退出                                                                   |

除正常桌面外，表中宿主和作者检查使用独立验收窗口或模块就绪夹具，不冒充完整生产壳层。作者视频验收使用明确指定的本机已有 yt-dlp，可执行文件 SHA-256 为 `3db811b366b2da47337d2fcfdfe5bbd9a258dad3f350c54974f005df115a1545`；没有声称此次从 GitHub 下载成功。

## 已下载公开扩展的合并后回归

前 9 个包由重新构建的真实适配器 ZIP 和插件后台重新安装，再进入真实 Electron 原生容器执行。完整轮 报告（`apps/desktop/output/pi-ecosystem-expanded/095d51cb-f460-4858-8a4b-060f3d58cdd8/report.json`） 的 12 个场景全部通过，使用用户配置的 Deepseek Flash，记录 105 次模型响应和 64 次工具调用；没有用“安装成功”代替功能调用。

| 公开包                               | 版本    | 本轮实际功能                                                                                      |
| ------------------------------------ | ------- | ------------------------------------------------------------------------------------------------- |
| `@narumitw/pi-plan-mode`             | 0.63.3  | 启动计划、管理草稿、完成计划与退出；项目原文件不变                                                |
| `@juicesharp/rpiv-todo`              | 2.16.0  | 创建、进行中、完成、进程重开后恢复                                                                |
| `@juicesharp/rpiv-ask-user-question` | 2.16.0  | 真实模型发问、TUI 尺寸变化、键盘选择、答案回到模型                                                |
| `@juicesharp/rpiv-i18n`              | 2.16.0  | 语言命令、键盘选择、配置持久化、后续模型调用                                                      |
| `@heyhuynhgiabuu/pi-pretty`          | 0.10.3  | 覆写后的 read/grep 读取真实中文文件                                                               |
| `pi-mcp-extension`                   | 1.16.8  | 真实 stdio MCP、进度、取消、复用及服务子进程退出                                                  |
| `cc-safety-net`                      | 2.9.0   | 拦截测试用 `.env` 读取，测试标记未进入工具结果                                                    |
| `pi-memory`                          | 0.4.2   | 写入、删除恢复、进程重开后读取                                                                    |
| `pi-simplify`                        | 0.2.3   | 真实 Git 差异、斜杠命令和真实模型审查                                                             |
| `billion-context`                    | 0.1.218 | 自动提示、模型/状态命令、约 30 KB 压缩检索、重开解压、180 条原始哈希核对、双容器隔离与共享 SQLite |
| `pi-web-access`                      | 0.48.0  | Electron 与 Node 原生运行真实抓取；正常桌面也实际安装和调用                                       |
| `pi-subagents`                       | 0.90.0  | Electron 与 Node 中真实委派、独立记录和输出；后台 runner 调用及退出                               |

billion-context 的完整轮（`apps/desktop/output/pi-billion-context/8af5fc2b-7d07-4589-8e5b-e04f73345793/report.json`）先有 4 项通过，另 1 项因模型选择了缩小范围的 status 输出，未包含脚本需要的存储标识而失败。保持存储断言，明确要求无参数 status 后，仅复验该场景（`apps/desktop/output/pi-billion-context/b8ff575c-832b-44f2-b227-18bd0c236e26/report.json`）通过；没有覆盖原始失败报告，也不把最初一轮写成全绿。

多扩展组合覆盖四个真实容器并行运行、待办与记忆隔离及重开恢复。MCP 服务为本地真实协议夹具，生态扩展是公开原包；没有验证外部托管 MCP 服务。其余 9 个包的批量验收不经过生产页面，不将其等同于逐包 UI 验收。

## 压力与直接回归

| 检查                        | 结果                                                                                                                                                                                          |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron 原生压力与崩溃恢复 | 报告（`apps/desktop/output/agent-runtime-electron-crash/report.json`），`4da862e5-8878-4e13-8cea-acd79be1245f`，51 项通过                                                                     |
| Node 原生压力与崩溃恢复     | 报告（`apps/desktop/output/agent-runtime-node-crash/report.json`），`7b1a7a3e-54fb-4d6e-b9a7-0a1e8ef7bc64`，51 项通过                                                                         |
| 每种原生模式的规模          | 4 个容器、576 条排队输入、724 次受控本地 SSE 模型请求；输入恰好一次、深层大载荷、嵌套工具、取消、fork/new/reload、实际崩溃和原记录恢复                                                        |
| 安装/更新/取消压力          | 报告（`apps/desktop/output/pi-extension/report.json`），`97d3594a-d9c3-463d-99e4-9ade5275120c`，12 项通过；12 个排队安装，6 完成/6 取消，256 条旧原生命令保持资源版本，取消等待 OS 进程树退出 |
| SQLite 连接升级压力         | 日志（`output/agent-master-merge/database-stress.log`），2 文件 10 项通过；100 次重连、16 读者、6400 次读取、100 次写入、200 次旧连接拒绝、2 窗口                                             |
| 桌面直接回归                | 日志（`output/agent-master-merge/desktop-regressions.log`），25 文件 209 项通过；另 6 个桥接/权限/后台文件 50 项通过，plugin-local 冷启动准备修正后 8 项通过                                  |
| 启动交互最终回归            | 日志（`output/agent-master-merge/startup-ui-routing-final.log`），3 文件 44 项通过，含聊天发送/停止/队列、终端所有权、启动失败路由清理；未伪造原生上下文                                      |
| SDK 与适配器                | SDK 5 文件 52 项、适配器 2 项通过；SDK tarball、适配 ZIP、模板和生产 Vite 构建通过                                                                                                            |
| 静态与结构检查              | 最终桌面/SDK 类型、lint、schema 构建与对账、启动/插件边界通过；`test:quality` 103 项通过；提交钩子继续执行文档、页面标签、数据库和白板边界检查                                                |

受控本地模型请求用于确定性并发与崩溃测试，与 Deepseek Flash 的外部调用分开统计。这是有限规模的行为压力验证，没有以单次耗时推导生产吞吐上限或证明长期无内存泄漏。

## 失败归因与保留边界

- 桌面最初选中了非主窗口；脚本改为按生产窗口角色定位。之后真正复现的启动提问死锁已按上文修复，最终完整入口通过。
- 原生夹具缺少 Pi 范围声明、安装验收仍调用旧内部签名，均修正夹具和消费者；没有放宽生产校验。
- plugin-local 测试冷模块准备超时可能串入下一用例，准备过程移到独立临时目录的 beforeAll，保留各业务断言。
- 作者验收一次因 GitHub 二进制下载无进展中止；一次因验收期间并行重建清空 worker 目录而失败。保留记录，待构建结束并使用已有真实二进制后复验通过。此后构建与运行顺序执行。
- 上述独立脚本失败留存在原 runId 目录或 `/output/agent-master-merge/failures/`，通过记录不替换失败记录。
- 仍可见默认 EventEmitter 阈值的 `MaxListenersExceededWarning`；三次正常重载数量对照通过，未观察到随重载累积，不靠提高阈值压掉警告，也不能据此证明长期绝无泄漏。
- billion-context 先前捕获历史中的 `carrier-drift` 已定位为原包检查器混用计数和下标的误报。未修改第三方包；该判断不自动适用于其他历史中的同名警告。
- 未做截图或视觉验收，未覆盖 macOS/Linux、其他 Pi 版本、pi-memory 的 qmd 搜索和 pi-pretty 的全部 FFF 功能。没有运行无关全量测试。

本轮变更源文件与主要验收输出的配置密钥扫描为 986 个文件、0 处命中；最终桌面含凭据的临时配置目录正常删除。完整输出和逐会话记录位于本机忽略的 `output/` 与 `apps/desktop/output/`，不随 Git 提交分发。
