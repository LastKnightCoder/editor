# 桌面性能诊断

桌面端在本机维持有界时间线，关联窗口、页面、正文操作、阶段与进程资源；异常时固定前后证据。协议定义在 `apps/desktop/shared/perf-diagnostics.ts`，排查步骤见 [桌面性能排查](/docs/guides/ops-desktop-performance.md)。

## 模块与数据流

| 模块                                                      | 职责                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------- |
| renderer `utils/perf-trace.ts`                            | 页面与编辑器上下文、操作身份、阶段计时和批量传输                        |
| renderer `utils/perf-observer.ts`                         | 心跳、长任务、长帧、慢交互、堆趋势和查询频率                            |
| main `modules/perf-record.ts`                             | import 期可用的记录入口、窗口角色与上下文、AsyncLocalStorage 操作作用域 |
| main `services/perf-diagnostics.ts`                       | 有界时间线、异常状态机、证据固定与结构化摘要                            |
| main `services/perf-incident-store.ts`                    | 串行 gzip、临时文件原子替换、容量及过期回收                             |
| main `services/perf-cpu-*` / `workers/perf-cpu.worker.ts` | 异常 CPU 采样调度、原生接口、路径清理与热点聚合                         |
| main `services/perf-gpu.ts` / `services/perf-graphics.ts` | Windows 显卡计数、显卡环境与异常渲染阶段聚合                            |
| main `modules/perf-monitor.ts`                            | BACKGROUND 采样、窗口/PID 映射、导出与反馈装配                          |

事件经 `perf-monitor:renderer-event` 独立通道传输。主进程验证白名单字段并补充 PID、窗口编号、webContents 编号和可信窗口角色，不接受渲染端自报的进程身份。正文、标题、查询文本、DOM 属性、数据库名和 IPC 参数不进入性能事件；同步写文件只记代码阶段标签。普通日志仍按自身规则记录异常原文及堆栈。

`PerfInput` 包含发生时间 `t`、事件类型、代码标签、耗时、状态、操作/父操作 ID、上下文及数值规模；主进程补充递增事件 ID、`receivedAt` 和来源。保留范围按接收时间计算，长任务起点仍使用发生时间。上下文包含 Page key/实例 ID、正文 ID、编辑器 ID、连接 ID、已连接编辑器数、保活页面数、聚焦正文的顶层块数与可见/焦点状态；后台任务还包含任务种类、触发原因、提供方、插件/模型身份、设备策略、实际推理后端与优先级。进程资源记录创建时间及服务身份，避免把所有 utility 混为一类或在 PID 复用后接续旧进程的资源趋势。编辑器数统计宿主 effect 已连接的实例，Activity 隐藏后的保留对象不计入该数。

## 操作与阶段

`beginPerfOperation` 固定操作开始时的上下文；结束记录耗时及 ok/error/cancelled。阶段分别记录开始和完成，只有开始的操作也能被识别。渲染端仅在同步调用入口设置作用域，跨 await 显式传递 trace，避免并发与切页串线。主进程用 AsyncLocalStorage 延续异步数据库处理与持久化阶段。

接入点包括正文会话打开、契约准备/安装、文档绑定、编辑器命令、正文快照的 Markdown/偏移/哈希、改写计划、差异摘要、合并预览、delta 写入与投影。编辑器 ready 只记规模，不能解释为完整首屏耗时。已有启动、知识地图、向量扫描和插件加载阶段也进入同一时间线。搜索启动预热通过 trace 关联模型健康检查与真实搜索；主内容索引记录触发原因、排队、索引库准备、扫描、嵌入批次、写入及最终计数，学习资料与视频笔记的嵌入批次带各自任务身份。本地推理请求携带 trace 到隔离进程，记录主进程排队/应答等待及子进程模块加载、后端初始化、模型加载、上下文创建、分词、分窗推理、上下文回收和卸载。推理阶段只记长度、token/窗口数、线程与实际后端，不记模型路径或正文。

正文建议的 `content.suggestions.create/read/claim/accept` 阶段在开始与结束采集进程 RSS、主线程 JS 堆、external 与 ArrayBuffer 占用，并保留耗时和成功或失败状态。`count` 分别表示创建条数、列表读取条数、实际认领条数及请求接纳条数；`bytes` 是已编码 SQLite 文本字段的 UTF-8 总字节数，接纳入口则为请求建议 ID 的 UTF-8 总字节数。创建与认领另记不同契约载荷的 `contractCount/contractBytes`；同次认领共享相同契约字符串和解析结果。采样不重新序列化建议或返回对象，不记录正文、理由、契约原文或建议 ID；RSS 涵盖进程内 Worker，堆与 external 只覆盖采样线程，阶段端点不能代替期间峰值。

选定正文读写、快照与建议命令在数据库 IPC 尾参数内携带 `perfTrace`，与原数据库连接作用域共用一份元数据；主进程在业务分发前剥离。其他 IPC 保持原参数协议。`db-command` 是整次命令耗时，包含等待、转换及持久化，不能解释成 SQL 执行时间。IPC ≥100ms、数据库命令 ≥50ms、同步 IO ≥50ms 记明细；带 trace 的数据库命令及失败不受此阈值过滤。返回值尺寸只读取字符串/字节数组，不为诊断序列化返回对象。

知识洞察候选记录 `insights:queue`、`insights:threshold`、`insights:bridges`、`insights:asked`、`insights:vectors`、`insights:pairs`、`insights:sections`、`insights:project` 及作业总耗时。排队与总耗时包括等待 Worker，工作阶段来自子线程；它们不是主线程 CPU 时间。`app.getAppMetrics()` 的进程 CPU 包含 Worker 线程，迁出计算后仍可能接近一个核心；是否阻塞需结合主线程事件循环和输入观测判断。

编辑器输入每 5 秒输出一次数量、实际观测数量，以及已观测样本的 P50/P95 和最大延迟；未进入 Event Timing 的输入只计数量，不推算耗时。阈值与实际观测数量一起保留，不能把缺失观测解释成零耗时或快速输入。输入缓存最多 256 条、每次汇总最多 16 组，溢出单独计数。`summary.inputs` 按进程、编辑器和输入种类列出最大延迟、各 5 秒窗口已观测样本的最大 P95（`maxObservedWindowP95Ms`），以及排队、处理和呈现等待的最大值；窗口 P95 的最大值不是整段时间线的 P95。处理耗时是同次输入各事件的处理跨度，并非 CPU 采样时间；汇总的各阶段最大值可能来自不同输入，不能直接相加。呈现等待还包含事件处理结束后的脚本和调度，不能单独当作布局或绘制耗时。

编辑器内的变更仍立即发送主进程；供字数、大纲、预览和标注使用的正文快照按 100ms 窗口合并，并以 React transition 更新，首次连接仍同步发布。标题直接订阅 Y.Text；可写编辑器的 AI 当前上下文在请求时读取实时正文与选区，均不等待展示快照刷新。正文快照、字数统计、预览和宿主同步通知分别记为 `editor.snapshot`、`editor.word-count`、`editor.preview`、`editor.notify`，每 5 秒聚合调用数量、平均/最大同步耗时及可用的输入/输出规模。聚合最多保留 32 组；阶段上下文与时间用于关联输入，不把并发后台调用强行认作输入的因果子操作。

## 常态开销与边界

- 时间线保留最近 120 秒，序列化事件预算 2 MiB；单事件最多 4096 字节。正在采集的异常片段单独固定最多 2 MiB，内存保留最近 3 个片段。
- 渲染端队列最多 64 条，通常每秒发送一批，关键操作开始可提前发送，每秒最多 8 次。主进程每窗口每秒最多接收 128 条，窗口上下文与速率桶最多各 32 项。
- 主进程每 5 秒采集事件循环直方图、堆和所有 Electron 进程的 CPU/RSS；渲染端堆每 5 秒采集。心跳 250ms、可见且聚焦时偏差 ≥120ms 才记录；长任务/长帧为被动 observer，非编辑器慢交互阈值 200ms。编辑器输入从 Event Timing 的 16ms 阈值采集，同一次键入的 keydown、keypress、beforeinput 和 input 合并；50ms 起记录排队、事件处理和呈现等待，保留输入发生时的上下文，不记录按键或输入内容。未接入正文宿主注册的 Slate 编辑器使用弱引用分配临时身份，不猜测正文 ID 或块数。没有常驻逐帧 rAF。
- 查询每分钟汇总前 5 个代码键家族（最多 256 个家族加 other），IPC 每分钟汇总前 8 个通道（最多 256 个）。不展开完整查询键。
- 追踪中的操作最多 128 个，普通操作超过 120 秒释放名额；有任务身份的后台操作保留到结束或名额淘汰，摘要保留当前未完成阶段，异常回看补入窗口之前的任务开始事件；CPU/堆进程状态各最多 64 项。记录器、传输和写盘丢弃量分别可见，异常回调失败不会抛回业务。

CPU 全部来自 `app.getAppMetrics()`，同时记录按整机归一的 `cpuMachinePercent`、乘以逻辑核心数后的 `cpuCorePercent` 与逻辑核心数。单核口径可超过 100%；主进程、renderer、GPU 采用相同口径。RSS 与 JS heap 分开，不能相加解释成总占用。`gpu` 进程的 CPU 指标不是显卡利用率。

显卡环境通过 Electron GPU 信息与功能状态采集，包含显卡/驱动、渲染后端与硬件加速状态。Windows 使用单个隐藏 PowerShell 子进程，通过语言无关的 CIM GPU Engine 类每 5 秒查询应用 PID；同一物理引擎的上下文利用率合并，进程取最繁忙引擎，记录为 `gpuPercent` 与引擎标签。查询不与上一轮重叠，8 秒无响应即停止；单次输出上限 256 KiB、最多 1024 条，失败及其他平台明确记录能力状态，缺失不记零。此计数依赖系统/驱动提供者，需在目标 Windows 设备核对，不保证与任务管理器同一时刻的显示一致。

长帧保留最长脚本的函数/产物文件名标签，缺少脚本归因时省略 scriptMs。renderMs 为 renderStart 到帧末，styleLayoutMs 为 styleAndLayoutStart 到帧末，两者重叠且包含后续渲染；缺少指标时省略，不能当成零。

## 异常片段

| 信号         | 条件                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| UI 阻塞      | 心跳、长任务、长帧或交互 ≥500ms；聚焦编辑器 10 秒内连续 3 次输入 ≥100ms（仅使用最近 2 秒到达的输入信号） |
| 慢操作       | IPC、数据库命令、阶段、操作总耗时或同步 IO ≥1s                                                           |
| 持续 CPU     | 同一进程单核口径 ≥80%，连续覆盖 15s，样本间隔超过 10s 则重置                                             |
| 持续 GPU     | 同一进程显卡计数 ≥80%，连续覆盖 15s，样本间隔超过 10s 则重置                                             |
| 堆增长       | 同一进程 30s 内观测到 JS heap 增长 ≥128 MiB                                                              |
| 操作未完成   | 开始后 8s 仍无结束，按主进程 tick 检查                                                                   |
| 错误与无响应 | React 根异常、更新循环、节点身份错误、未捕获异常/Promise 拒绝、窗口 unresponsive                         |

触发后固定前 60 秒可用数据并立即保存 recording 文件，收集后 30 秒后以 complete 原子替换。`beforeAvailableMs` 表示实际可用前文；字节预算截断记录 dropped。采集中重复信号合并 reason/PID/count，不延长采集窗口；完成后同一 PID/信号冷却 5 分钟，抑制次数进入 collector。受控关闭时标为 interrupted；上次会话留下的 recording 文件在读取时标为 interrupted。

目录为应用目录下 `logs/performance/incident-<session>-<id>.json.gz`（默认 `~/.editor/logs/performance/`）。写队列最多 4 个不同片段，同一片段在途更新合并为最新状态；文件最多 10 份、合计 32 MiB、保留 7 天，启动及写入后回收，只删除匹配诊断命名的文件。写入失败计数并保留普通日志告警。

主进程完全阻塞期间不能运行异常判定或写盘；立即保存只能保全触发时已有证据，硬退出也可能缺少后段。heap 增长或持续 CPU 是调查线索，不能直接判定泄漏或循环。

## 异常 CPU 调用栈

异常片段根据原因 PID 选择可采样进程，优先 UI 阻塞/无响应，再考虑持续 CPU。新增原因通知采样器重新评估；unsupported、busy、cooldown 等暂未采样状态可在采集窗口内由后续信号或每 5 秒 tick 重新评估，已开始或完成的录制不重复启动。目标或跳过原因变化时保留最近 4 条跳过历史。主进程通过临时 worker 的 inspector `connectToMainThread()` 采样；renderer 使用 `webContents.debugger` 的 CDP Profiler。GPU、utility 与其他进程标为 unsupported-process，不将它们的高占用解释成 renderer 的 JS 热点。采样目标是该进程的 JavaScript 主线程，不涵盖 Web Worker、原生线程或 GPU 栈。

常态不开 profiler，不开调试端口。每次默认 5 秒，采样间隔 10,000µs；全局单任务、全局间隔至少 10 秒、同一进程冷却 5 分钟，滚动 30 分钟最多尝试 6 次；资格检查跳过不消耗尝试名额，长会话预算会恢复。已有启动 CPU profile、外部 inspector 或 renderer 调试会话时跳过；从不释放其他会话。异常片段的 cpu 字段记录 buildId、目标、状态、时间与失败/跳过原因，CPU 结果更新会沿用原片段写盘，不递归触发新采样。关闭或目标失效时结束本次任务；重启后未完成 CPU 状态读取为 interrupted。

主进程 worker 独立计时并停止采样，停止及失败路径断开 inspector；worker 10 秒保护、宿主 12 秒保护。renderer 命令及录制合计 10 秒保护，完成、取消、目标 detach 或失败后回收本次会话。**这些是停止请求期限，不保证原生 profiler 在任意阻塞下严格按墙钟停止**：renderer 长时间不让出执行、主进程阻塞或原生调用均可延迟命令处理。日志保留 actualDurationMs；保留的样本只覆盖前 5 秒，超出计入 omittedSamples。异常已结束才开始的采样可能主要是 idle，不能用它反推异常之前的调用栈。

profile 清理和聚合在临时 worker 完成。输入节点超过 100,000 拒绝处理；输出最多 4096 个节点、1000 个样本、128 层栈；没有有效样本或原始 profile 超过 1 MiB 时省略，保留热点摘要与 profileOmitted。worker 老生代/新生代预算为 64/16 MiB。客户端不读取 source map，不为每次资源采样启动 worker；短时原生 profiler 自身的瞬时缓冲区由 V8 管理，输出裁剪不等同于其内存硬上限。

调用帧只保留安装目录下 renderer/main/preload 产物的相对身份与 node:/electron: 系统代码身份。安装路径、用户名和 URL 参数被删除，外部脚本函数名替换为 external。热点按 timeDeltas 聚合 selfMs 与含子调用的 totalMs，保留前 12 项；sampledMs 是有效保留样本的权重，不是进程总 CPU 时间。

## 异常渲染阶段

UI 阻塞、窗口无响应或持续显卡负载触发后，通过 Electron contentTracing 录制约 5 秒，进程内单任务、冷却 5 分钟。只开启合成、GPU、栅格化和渲染调度相关类别，原生缓冲 1 MiB，并启用参数过滤。开始/停止命令各有 10 秒等待期限；超时后保留失败原因，原生响应迟到时仍请求停止并清理，不保证底层命令严格按墙钟完成。

临时 trace 文件最多读取 8 MiB、处理前 100,000 个事件，只聚合固定绘制/布局/栅格化事件的 PID、线程、次数、总耗时与最大耗时，最多 32 行；不导出事件参数或原始轨迹。读取后及失败/迟到完成时删除临时文件。聚合耗时可重叠，不能相加解释成 GPU 忙碌率或 JS CPU 时间；空聚合只表示录制区间没有保留的对应事件。

## 精确构建与离线源码映射

普通生产 Vite 构建为 renderer、main、preload 注入同一随机 buildId，并生成 hidden source maps。`scripts/perf-symbols-build.mjs` 将 map（包括嵌套 worker）转移到 `apps/desktop/output/diagnostics-symbols/<buildId>/`，按目标写 manifest，保存版本、Git 修订、产物 SHA-256 与 map SHA-256。源码位置规范化为仓库相对路径，map 保留源码供离线分析。只有生成代码、没有源码映射的 facade 明确登记 generated-code。

buildId 由 `crypto.randomUUID()` 在每次 Vite 构建创建，独立 Mac/Windows 构建、同平台重新构建均产生不同 ID，不按版本号或 Git 修订复用。一次 JS 构建用于多个安装包时共享该 ID，例如同次打包的 Mac x64/arm64；原生架构不同不要求相同 JS 字节拥有两个映射身份。

客户端目录中不保留 map，electron-builder 另行排除 map；归档不在公开发布收集目录。`verify-perf-symbols.mjs` 在打包前核对三个目标的产物、映射哈希和 map 隔离。`latest.json` 仅指向当前本机构建，诊断必须按日志携带的 buildId 查找归档，不按版本号猜测。每份已分发安装包的对应归档需要由构建方保留。

`scripts/desktop-symbols-r2.mjs` 将三个目标的清单与引用 map 作为 ZIP 上传到发布共用的 `tau-release` 桶：安装包与更新清单放在 `desktop/`，源码映射放在 `desktop-symbols/<buildId>/`。上传使用内容哈希命名 ZIP，归档描述最后通过 `If-None-Match: *` 提交；同一 buildId 的不同内容不能替换已有描述。发布和诊断脚本复用 `scripts/r2-client.mjs` 的默认桶与现有 R2 凭据。取回时核对 ZIP 哈希和清单指纹，在临时目录完成路径/逐文件校验后原子恢复本地归档；压缩和解压内容各不超过 512 MiB。命令及桶权限配置见 [桌面性能排查](/docs/guides/ops-desktop-performance.md#r2-归档上传与取回)。

`run-electron-builder.mjs` 先核对三个 JS 目标的哈希、映射与客户端 buildId，再将该 ID 和版本固定给打包子进程。`artifactBuildCompleted` 钩子为生成的安装包及 blockmap 在产物目录的 `.build-receipts/<文件名>.json` 保存版本、buildId、平台/架构、字节数与 SHA-512；写入采用临时文件和原子替换，记录不进入公开发布文件集合。

`publish:desktop` 自动完成构建与源码映射上传。发布从每份实际安装产物的绑定记录获取 buildId，核对实际文件哈希并按 ID 去重；随后先完成全部 map 归档，再上传安装包，最后更新 latest 清单。任何绑定或映射失败均中断后续上传。`--skip-build` 不生成新 ID，也不按本机 `latest.json` 猜测旧安装包；旧产物缺少绑定时要求重新构建。其他机器的安装产物需要同时保留绑定记录，缺失本地 map 可从同一 R2 桶的 symbol 前缀自动取回。dry-run 只验证本地绑定、map 并打包，不读取或写入 R2。

`scripts/perf-symbolicate.mjs` 离线读取性能快照或异常 gzip、可选普通日志以及对应归档，映射 CPU 热点、完整调用图及 JS/React 栈位置。CPU 行列按零基，普通日志行列按一基转换；完整 profile 导出仍保持节点/样本图结构。映射缺失、构建不同、哈希不符或位置不可得均报告 unmapped 原因，不降级使用邻近版本。工具不执行日志内容、不根据日志 URL 下载 map；一次最多缓存 4 份解码映射。

## 导出、反馈与摘要

快照 `schemaVersion: 2` 包含 meta、windows、timeline、summary、incidents、collector，保留已有 `main.startupCpuProfile`。摘要包含时间范围、错误数、按进程聚合的最慢阶段（次数/总耗时/最大耗时及最大值上下文）、资源峰值与未完成操作。阶段只反映观测到的部分，不自动归因。

命令面板「导出性能快照」或托盘/Dock 菜单保存 `logs/perf-snapshot-*.json` 并高亮文件。反馈勾选「性能日志」时附带当前快照及最近异常片段；本地留档不自动上传。磁盘检查最多 10 份片段，单份解压上限 4 MiB；反馈明细最多 3 份、合计预算 4 MiB，优先保留最新现场及最近一份有效 CPU profile、渲染轨迹聚合（优先当前会话）。`incidentIndex` 保留已检查片段的会话、版本、时间、原因、采样状态与是否选入；不可读取的数量另行保留。反馈压缩后仍超过 3 MiB 时先省略 CPU profile 明细、再省略异常事件明细、最后裁剪较旧时间线，保留摘要并记录省略数量。

启动诊断参数与原主进程 CPU profile 见 [主进程与构建](./main-process.md)。
