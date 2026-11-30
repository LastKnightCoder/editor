# billion-context 在 Tau 的实跑结论

验收日志、JSON 报告等 `output/` 路径是原验收 worktree 中的本地产物，不随 Git 分发；下文保留仓库根目录相对路径与 runId，供回到原工作区复核。

结论：`billion-context@0.1.218` 能通过 Tau Pi 适配器实际安装和加载，Deepseek Flash 请求经过它的内联压缩引擎，主要能力可用。最终 5 个功能场景通过。一个并发会话的持续 `carrier-drift` 警告，经捕获真实检查输入后确认为插件检查器混用计数和数组下标导致的误报；对应消息未丢失或改写。结论仍限于本轮已测能力，不代表全部生态能力或长期稳定性。

## 安装与运行范围

- 用户指定的包：[npm](https://www.npmjs.com/package/billion-context)、[源码](https://github.com/ranxianglei/billion-context)。固定 0.1.218，tarball SHA-512 与 npm registry integrity 一致。
- Windows x64，Electron 43.1.1，容器 Node 24.18.0，项目 Pi 1.5.2。真实远端模型为用户已配置的 `deepseek-flash`。
- 在 `D:/coding/editor-worktrees/agent-extension-runtime` 工作。真实 Tau 适配插件 ZIP、后台安装器、运行模块和 Electron utilityProcess 均参与。没有 mock 模型、压缩工具、SQLite 或网络传输。
- 安装在独立临时 profile，保留固定版本安装快照，没有启用到用户日常资料库或改动其设置。本轮没有修改生产实现、插件源码或 Pi 版本。
- `fullApplicationIntegration=false`：这是生产安装器与 Agent 容器的实跑，没有重复桌面页面点选安装和视觉验收。
- 运行期间设置 `ACP_AUTO_UPDATE=0`，固定原包供复验。默认内联模式运行，附带 Web UI / WS listener 均在本地 loopback；没有通过代理改写用户全局模型配置。

初次安装 runId `d58b76be-5655-4cef-a49c-a5c8347543ae` 的报告（`apps/desktop/output/pi-billion-context/d58b76be-5655-4cef-a49c-a5c8347543ae/report.json`）记录 installed-via-backend，随后复用快照、重建会话。最终完整轮 runId `4210bdaf-e528-4494-adf6-780975492a11`，北京时间 2026-11-30 09:39:22 至 09:40:36。

最终报告（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/report.json`）、包来源与修订（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/package-provenance.json`）、运行日志（`apps/desktop/output/pi-billion-context-final.log`）。同目录保存逐会话 JSONL、运行日志、终端数据和插件自己的 bili.log。

## 实测结果

| 场景                       | 结果及证据                                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 真实模型与状态命令         | Deepseek Flash 正常响应，`acp_status` 返回当前会话 usage、压缩状态和 SQLite 存储；`/acp`、`/acp-cache` 生成原生自定义消息，报告实际请求和缓存统计                                                                               |
| 自动提示后压缩             | 显式配置 `modelContextLimit=24000`、软阈值 50%、`minPressureBenefitTokens=0`，模型读取夹具后收到插件提示并执行一次压缩；bili.log 确认 INJECT 和实际 compress commit。此项使用有界验证配置，不能当作默认大窗口阈值已经触发的证据 |
| 默认配置的压缩与检索       | 一次读取 30,240 字节中文夹具，180 条独立哈希记录；模型调用原版 compress，`outcome=applied`，产生 b1；包报告约 8.2K 原文 token → 124 摘要 token，节省约 8,246 token；search_context 找到该块                                     |
| 原始内容与进程重开         | 关闭容器再恢复原会话和存储，b1 仍存在，插件日志记录 SQLite cold-loaded；模型调用 `decompress(full=true,toFile=...)`，导出包含完整原始夹具字节及全部 180 条哈希记录，不靠模型重新生成原文                                        |
| 共用 SQLite 的并发压缩隔离 | 两容器同时运行，指向同一存储目录，各自读取并压缩 90 条记录；检索自己的标记找到块，检索对方标记没有匹配。两者关闭后分别重开，仍能检索自己的块；未观察到串会话或丢块                                                              |
| 共用默认存储的模型与状态   | 两容器同时使用一个存储目录，模型请求、acp_status 和 SQLite 均可用；插件日志明确识别另一个 writer，并将不同会话共享目录视为支持的拓扑                                                                                            |

表中默认压缩、检索与重开组成同一个场景，因此最终报告为 5 项。共 11 次容器运行全部确认退出、宿主 errors 为空。去除重开重复历史后，最终完整轮 55 条有输出的真实模型响应、28 次工具调用，Pi usage 合计 input 116,939、output 5,034、cacheRead 442,368、totalTokens 564,341。统计包含重复上下文与缓存，不代表唯一文本长度、费用账单或前期全部复验用量。

原文恢复对账（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/original-recovery.json`）记录 fixtureIncludedVerbatim=true，夹具 SHA-256 为 `3db9a373dbec3dbb3fefda04c1550f94634f13b002f27e07a10f36573dd4ca35`。原始及恢复文件分别为同目录 `original-ledger.txt` 和 `restored-ledger.txt`；恢复文件多出工具导出包装，夹具本身完整包含。

这些数据证明一次实际压缩和可逆恢复，不证明广告中的整场景 5 倍费用改善、数十亿 token 或持续一个月会话。

## 异常与对照

最终功能轮的工具返回和数据断言均通过，日志还有以下信息，不能等同“零警告”：

- 10 条独立 `tag-echo` 警告：模型输出了内部标签，插件记录已剥离。未导致本轮模型或工具失败。
- 9 条 `invariant-judge/main I2 violation: carrier-drift` 警告：同一个会话压缩后，一个旧的 acp_status 工具结果位于压缩载体之前。状态、检索和进程重开仍成功；后续取证确认此处为误报，见下面的游标对账。诊断日志（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/diagnostics.json`）保留完整信息。

对照使用直接 `createAgentSession`，加载同一原版扩展并恢复产生警告的会话历史，绕过 Tau 的 RemotePiSession、运行模块与 IPC。两次真实 acp_status 调用正常完成，同类警告仍出现。原生对照报告（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/native-control/report.json`）和同目录 bili.log、session.jsonl 保存证据。对照使用项目已安装的同版本 Pi SDK 及补丁，并继承受影响历史；只能说明复现不需要 Tau 容器链，不能独立裁定问题源于插件、Pi 补丁还是历史序列。

进一步在临时包与存储副本中只添加取证钩子，使用真实 Deepseek 请求捕获 `judgeInboundOutbound` 的入站、出站消息及匹配游标。结果为 matched=6、实际输出游标=9、摘要载体下标=9。前面保留的 3 条 reasoning 被匹配计数跳过，检查器末尾却从 matched 这个计数扫描数组，把 outbound[6] 的 acp_status 结果重新判为异常；该消息与 inbound[9] 的 ID、toolCallId 和原文字节均相同，已经正确匹配。

在捕获的同一份数据上回放包内原始检查函数会报警；仅把末尾扫描起点改用实际游标便通过。保留原函数、只移除两侧 reasoning 也通过；故意删除或改写消息后，候选检查仍会拒绝。由此可确认这次 carrier-drift 来自 billion-context 0.1.218 检查器的计数/下标混用，不是该消息丢失、改写或 Tau IPC 排序错误。该结论只针对捕获的历史，不保证其他同名警告都属误报。已安装原包哈希保持不变，没有向 Tau 或第三方插件应用正式补丁。取证结论（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/carrier-drift-triage/conclusion.json`）、原始与候选回放（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/carrier-drift-triage/proof.json`）保留正反对照。

调查时还出现两个验证边界：

- 模型最初分页读文件，压缩范围被插件保护规则截断，导出只有对应部分；并非已压缩内容丢失。改为单次完整读取，并以原始哈希和完整字节核验恢复。
- 只把 nudgeGrowthTokens 降低到 1000 没触发自动提示，因为另有约 20K 的增长门槛。随后把软阈值压到 10% 虽触发，但因低于最小默认阈值而产生配置警告和反复蒸馏；最终改为有效的 24K/50% 配置，自动场景只压缩一次且没有配置警告。不能把这些极端参数作为推荐值。

## 检查、清理与未验证范围

新增/调整的验收脚本 lint、格式、真实构建运行及文档检查完成。安装、功能与对照报告分别保留，没有删除调查失败样本。密钥仅从本机配置读取，输出脱敏；容器退出后清理临时 auth/models，额外扫描运行产物、日志和隔离 profile 未发现已配置模型 key。扫描记录见artifact-hygiene.json（`apps/desktop/output/pi-billion-context/4210bdaf-e528-4494-adf6-780975492a11/artifact-hygiene.json`）。

内置 `acp_delegate` / wait / cancel 确认注册，但未在本轮实际派生子模型；图片、其他上游协议、远端代理模式、其他扩展混装、分支树、超大窗口和长期持续负载未测。没有截图或视觉验收，没有 macOS/Linux 实跑。插件落地本机上下文数据库属于其自身设计；原文可逆也意味着数据库仍保存原文。

复验：在 `apps/desktop` 运行 `node scripts/verify-pi-ecosystem-expanded.mjs --billion-context`；可用 `--reuse=<report.json>` 复用已安装快照。原生对照命令为 `node scripts/verify-billion-context-native.mjs --source=<最终 report.json>`。
