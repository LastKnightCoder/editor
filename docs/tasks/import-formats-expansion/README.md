# 导入格式扩展与复杂数据验证

状态：继续取得公开设备样本并完成验证；真实账号与部分设备资源场景仍待补。
目标：按已确认顺序扩展内置导入器，以真实导出夹具、复杂输入与生产宿主验证完成迁入。

## 用户要求与范围

- 用户已授权逐项实施、回归和压测；使用独立 worktree `D:\coding\editor-worktrees\import-pipeline-plan`，分支 `codex/import-pipeline-plan`。原工作区不参与本任务。
- 接入顺序：Google Keep → Bear → Tomboy/Gnote → Notion HTML ZIP → OneNote 离线 → Roam → Samsung Notes → Apple Journal → Apple Notes → Airtable API → Notion API。
- 复用统一扫描、预览、资源、业务事务、链接回填、报告和撤销；用户自定义格式通过插件 SDK 加入同一流程。
- 验证正文、任务、标签、目录、附件、引用、元信息，以及损坏、缺失、取消、来源变化、重名、撤销和大量数据。真实样本、协议夹具与生成容量负载分别标注。
- 上游代码与样本保留固定提交、来源、许可及文件哈希；没有真实运行证据的场景不记作已验收。Agent 不执行自动视觉验收。
- 用户确认暂时没有 Airtable / Notion 测试账号，不重复索取；访问令牌只在本机窗口输入，不进入聊天、仓库或报告。

## 任务列表

- [x] **COMPLETE — Investigate/Triage/Understand the problem**：核实上游解析器、样本与来源 / 事务边界，完成方案确认。
- [x] **COMPLETE — Google Keep**：真实导出、文件夹 / ZIP、业务入库、任务投影、资源哈希和容量验证。
- [x] **COMPLETE — Bear、Tomboy/Gnote、Notion HTML ZIP**：真实备份、原生富文本、目录、互链、附件与撤销；Bear Application Data 和 Notion 复杂正文容量验证。
- [x] **COMPLETE — OneNote、Roam、Samsung、Journal 的实现与自动验证**：原生工作线程、按需字节读取、生产入口、取消和来源变化；前三种来源完成容量验证，Journal 原始设备媒体验收保留到最终项。
- [x] **COMPLETE — Apple Notes、Airtable / Notion API 的实现与自动验证**：数据库 / WAL、在线分页、资源、权限失败、重试、关闭回收、生产写入和容量验证；原始设备与真实账号验收单列。
- [x] **COMPLETE — 内存审计、最终回归、SDK 与文档**：有界索引 / 结构、子归档句柄、正文契约复制、大表引用释放、最终构建、包外作者、生产组合和最新容量复测均通过。
- [ ] **IN_PROGRESS — 最终真实数据验收与任务退役**：Journal 公开导出 / 原始媒体、Apple Notes iOS 17 原始库 / WAL 的生产验证已补齐；继续下方真实账号、Bear 原始数据库和 Apple Notes 原始媒体资源场景，全部通过后再沉淀、退役任务目录并更新索引。

## 模块方案与任务决策

共享核心负责协议、注册表、扫描和执行，SDK 通过激活作用域的 `context.importers.register(defineImporter(...))` 注册格式；内置格式由文件约定收集。格式仅产出正文、表格行、资源及诊断，不创建业务实体。Native 二进制 / 在线编解码器使用编译时固定工作线程入口，第三方插件不能提交可执行路径。

```text
来源会话 = 打开用户选择的文件 / 文件夹 / ZIP，或在线连接
计划 = 扫描并逐项规范化(来源会话, 磁盘快照, 结构与元信息预算)
用户选择 = 预览(计划)
结果 = 执行(用户选择)
  每次写入前复核连接代次与来源版本
  搬运所需资源 → 创建正文并保存身份回执
  按观察修订回填链接 → 分页表格原子提交
  停止或失败时返回已提交部分，保留可撤销回执
撤销 = 分页读取真实回执，核验正文所有权后逐项删除
```

- 原始日期与格式属性保存在正文从属来源表，不覆盖 Tau 创建时间；单份属性 256 KiB。回执只含身份与修订，不持有批次正文；旧账本保留身份升级。
- 新建正文在首次提交前补齐任务身份，避免导入清单无待办投影。卡片以一级标题保留来源标题，互链回填使用同一正文规则。
- Notion HTML 的内外层 ZIP 按需索引；最多四层嵌套，子包流式落临时盘，版本绑定父包。ZIP 逐块校验 CRC。
- SQLite 只读来源快照按需复制相邻普通 WAL，仅开放普通表显式列，不接受 SQL；不读取无关服务端记录字段。附件只能定位在选定来源范围内。
- OneNote 用 64 KiB 页和有界 LRU 按页面读取；CAB 分帧解压与落盘。权限保护和文件同步包编码明确拒绝，不伪装成功。
- Roam 逐页读 JSON，整图索引落 SQLite；代码保持字面，循环嵌入不递归展开。投影使用本次操作的完整身份索引与 PathRef，50 项协作回归覆盖移动、插入、选区和后续更新。
- Samsung 的 S-Pen 尾部仅在 SDOCX 的长度、标记及中央目录符合格式时忽略；普通 ZIP 保持严格校验。
- 在线令牌只在当前窗口 / 会话内存保存，非秘密标记和历史不含令牌。API bearer 仅发固定提供方 origin；附件无 bearer / Cookie，逐次校验 HTTPS、重定向和公共 DNS 地址，并绑定实际连接地址。Notion 协议固定为 `2026-03-11`。
- API 串行节流、有限重试并尊重 Retry-After；401 / 403 与限制连接的 Notion 429 不重试。Notion 对记录、属性、子块分别分页，opaque cursor 原样传递，重复游标明确拒绝。线上多次请求不是事务快照，也不建立持续同步。
- 表格由磁盘暂存后在目标事务提交；撤销沿用延迟回收，移除入口并释放引用，不能要求立即删除物理表。引用释放 / 复活逐行收集或在 SQLite 聚合，避免整表加载到 JavaScript。

## 内存与生命周期审计

- 主进程来源索引十万项 / 16 MiB，预览元信息保守预算 64 MiB；文档、资源、路径、目录标签与诊断均计账。单篇文本 16 MiB、单表存储 128 MiB。
- Markdown 在 AST 前检查密度与嵌套；HTML / XML 限制标记展开，TXT 限制十万段，Keep 单篇清单一万项。CSV 按实际 UTF-8 计数、分配前限制一万列。JSON parse 前限制深度 128 / 字段展开 25 万。
- 正文在异步工作前快照，每节点只复制自身属性，顺序修复；循环、超过 64 层或 25 万节点的展开被拒绝，防止深树重复复制和共享子树指数展开。
- 归档枚举后关闭，资源读取时按需重新打开并在结束 / 失败 / 取消时释放；并发读取与暂存写入各限制 16。关闭等待晚到的打开操作和句柄释放，再删除会话目录。19 项工作区回归包含这些竞态。
- 在线单响应 8 MiB、对象属性 4 MiB、Notion 单页 2 万块 / 16 MiB；单附件 1 GiB、会话附件 50 GiB。下载使用有背压的流式管线。
- Apple Notes 超额来源字段明确报告，账户 / 目录、派生路径及身份分别有预算；不把超额字段悄悄变为空值。
- Native worker old/young 堆上限 256 / 16 MiB；堆预算不代表进程 RSS 上限，原生 SQLite / ArrayBuffer 和 Electron 的实际内存另行采样。

## 样本来源与真实数据覆盖

| 来源                  | 已有证据                                                                                                          | 仍需的真实数据                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Keep                  | 原始 Takeout JSON；文件夹 / ZIP 生产入库                                                                          | 上游没有对应附件字节，匹配路径的测试资源明确标注                 |
| Bear                  | 四份原始备份解析，两份复杂备份生产验证                                                                            | Application Data 为按 Core Data 结构构造的库，未获得原始设备文件 |
| Tomboy/Gnote          | 12 份真实 XML；12 篇与 6 个链接生产核对                                                                           | 无新增验收缺口                                                   |
| Notion HTML           | 真实两层 ZIP、4 篇、5 份原始附件、任务、公式与互链                                                                | 无新增验收缺口                                                   |
| OneNote               | 原始桌面分区、Word 附件、手写及独立 makecab 产物；不支持的真实编码作为失败夹具                                    | 无新增验收缺口                                                   |
| Roam                  | 公开 Help 图谱节选、贡献主题导出，另有合成边界语料                                                                | 无新增验收缺口                                                   |
| Samsung               | 四份原始 SDOCX，CC BY 4.0；三种生产入口                                                                           | 无新增验收缺口                                                   |
| Journal               | 兼容 HTML；另取得公开 Cocoa HTML 导出实例、4 份 HEIC、1 份 M4A 和 1 份 MOV，目录与 ZIP 真实入库 / 哈希 / 撤销通过 | 导出实例有缺失资源，尚无完全齐备且含更多相关记录的原始包         |
| Apple Notes           | 公开 protobuf 和构造库；另取得 iLEAPP 的 iPhone 11 / iOS 17.3 原始数据库 / WAL，目录与 ZIP 生产验证通过           | 新原始库没有媒体树，原始媒体资源场景仍待补                       |
| Airtable / Notion API | 固定上游手写协议样本；隔离 HTTP 服务上的实际 IPC / Worker / 业务写入                                              | 用户暂无测试账号，未在真实 Base / 页面执行验收                   |

Apple Notes 公开字节来自 `threeplanetssoftware/apple_cloud_notes_parser` 固定提交 `4754a2b62686570cca46690d101079e80cf6ae66`；API 原始文件来自 Obsidian importer 固定提交 `fa9444a188459f227b07ec121ad03d26bd6b301a`。全部来源和许可在各夹具 / vendor 的说明中。Journal 的若干公开转换仓库树已查找，未发现可用导出 / 照片夹具；这不是穷尽性结论。

补充公开来源检索：`rapidcow/archive-bridge` 的 `java/apple-notes-store/src/test/resources/fixtures/macOS/sequoia/fresh/NoteStore.sqlite`（Git blob `ba0f0380bd8973517bdf526b7f43fb75f0fa9412`）实际为 229 字节的符号链接，目标位于未公开的 `.git/annex/objects/`，不是可取得的 SQLite 字节，不能用于真实数据库验收。检查 Bear 的 `redspider/pybear`、`sloansparger/bear`、`a5huynh/cub-cli`、`calebporzio/bear-sync`、`BIRSAx2/bear-rs`、`lfreeman/bear-tools` 和 `Robdel12/bear-notes-cli` 等公开树及相关问题附件，仍未获得 Application Data 数据库；上游该边界的测试也是构造库与未提交的本地 ZIP。未将指针或转换代码记作新夹具。

## 新取得的公开设备数据与验证

- **Journal**：[chinmayb/useful.tools 的 AppleJournalToMarkDown](https://github.com/chinmayb/useful.tools/tree/a38eb0ba3dd425b6c87e0689ac7a43326540654f/AppleJournalToMarkDown) 提供两个 Entries HTML、index 与六份媒体。README 说明 Apple Journal HTML 导出流程，HTML 带 Cocoa HTML Writer 元信息，正文为显式测试记录；资源有实际 HEIC / M4A / QuickTime 文件头。两个 HTML 的 SHA-256 分别为 `470eb0901b01816ee131855d2b774bed5bce8ed6a274eae0fa51d337d5b065d4`、`438cab50cfa45e33f9d039ec73c5f425646ec87c5dc91f9174e9733b55fa242f`。资源并不完全齐备，缺失引用仍按实际缺失验证。仓库未声明许可证，因此原文件只保留在忽略的本机验证目录，不作为仓库分发夹具。
- **Apple Notes**：[abrignoni/iLEAPP 的 notes 测试包](https://github.com/abrignoni/iLEAPP/blob/a5e5bbbdc8afa82b23479eb6abe011f91e3a87c7/admin/test/cases/data/notes/testdata.notes.notes.josh_ios17_ffs.zip) 是可直接取得的 740380 字节 ZIP，SHA-256 `9a8b57d1d76b9013dd8fba6b1314521c41e23034e67c7ea2a4b631c60efa7d1c`。同提交的来源元信息标明 iPhone 11、iOS 17.3、Full Filesystem / Cellebrite；包中含原始 548864 字节库、156592 字节 WAL 和 SHM，SQLite quick_check 通过。14 条笔记中 6 条可读、6 条密码保护、2 条删除；该包不包含媒体树。项目为 MIT，原文件和上游独立输出暂保存在忽略目录。
- 两种来源各跑目录与 ZIP，共 **4 项生产验证通过**。Journal 两篇标题 / 日期 / 正文、4 个 HEIC 附件、一个音频和一个视频保留，六份媒体逐一 SHA-256 一致；Apple Notes 六篇可读正文逐篇与 iLEAPP 独立输出对账，八条跳过状态报告一致。全量撤销、来源字节未改及临时引用不泄漏通过。
- Notes 首轮对账脚本错误地在格式片段间插入空格，将 `T` / `his` 变成 `T his`；改为同一块内拼接叶子、块间保留换行，维持全正文预期后，两种容器完整重跑通过，产品代码未改。
- 原始下载、哈希清单和四份结果在根 `output/import-public-research/`；一次性 Playwright 验证在桌面 `output/import-public-data.spec.ts`，通过 `node node_modules/@playwright/test/cli.js test --config output/import-public-data.config.ts` 运行。Journal 成功记录在 `output/import-public-data.log`，Notes 修正对账后的成功记录在 `output/import-public-notes.log`。这是本机实际生产流程验证，不把源码阅读当作导入成功。

## 最终自动验证

- 桌面关联回归：**182 通过、7 个环境门控跳过**，29 个测试文件通过。包含来源生命周期、数据库 / 历史、所有权事务、表引用释放、二进制与在线转换、向导以及存量格式。
- 最新生产组合：**30 通过**，覆盖各格式、在线来源、取消 / 来源变化、失败重试和真实包外插件。Apple Notes 5013 篇生产压力另 **1 通过**；22000 篇文件夹 / ZIP 压力另 **2 通过**。
- 共享导入核心 **14 通过**；SDK 扩展运行 **413 通过、1 个环境门控跳过**，唯一失败的作者字数套件因缺失六个锁定插件子模块而 ENOENT，初始化后单独 **1 通过**，未弱化断言。SDK 契约 / Markdown / 注册生命周期定向 **17 通过**。
- 桌面、移动、插件和核心类型检查通过，最终 Vite renderer / main / preload 生产构建通过。Schema 对账为主库 114 表 / 131 索引、索引库 14 表；插件进程、数据库与启动边界检查通过。
- 最新构建完整启动、插件正文执行通过；后者实际核验 13 个内容包及 HTML / ABC / TikZ / Typst / custom-block 往返和失败恢复。
- 官网 **70 项测试**与 **5 项 Workers 运行时回归**通过；使用文档生成检查通过，文档检查为 **560 个 Markdown、0 处警告**。Windows Workers 验证仅在本机启动时将 pnpm 转向实际 wrangler CLI，原测试及 Miniflare 断言保留。
- SDK 候选 `0.65.0-beta.2` 在仓库外安装、严格类型检查、默认模板 / 编辑器 / 流式 JSONL 示例打包通过；产物经生产宿主实际激活、停用后执行和撤销。打包报告本身不声称执行了激活，宿主证据来自生产组合测试。
- 验证日志在 `apps/desktop/output/import-*-final.log`，包外报告在 `output/import-author-beta2/report.json`。没有发布、推送或部署。

## 最新容量证据

下列规模均为公开样本副本或动态生成负载，不能称作等量不同用户的真实数据。正文、资源、引用与撤销通过独立存储核对；RSS 是采样峰值，运行时间受同机资源竞争影响。

| 场景                  | 负载与结果                                                                                                                                        | 堆约束与内存观察                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Obsidian 文件夹       | 22000 篇、221 个预期互链、合法 64 MiB PCM WAV 与哈希；扫描 147.34 秒，其余 414.31 秒，预览挂载 23 节点                                            | V8 总堆 560 MiB；渲染 RSS 399.29 MiB、主进程 632.80 MiB                                        |
| Obsidian ZIP          | 同样 22000 篇及完整对账；扫描 145.63 秒，其余 392.87 秒                                                                                           | V8 总堆 560 MiB；渲染 RSS 391.46 MiB、主进程 688.97 MiB                                        |
| Keep                  | 5000 篇约 337 MiB 正文、64 MiB 实际附件复制 / 哈希及分页撤销                                                                                      | V8 总堆 560 MiB；堆 272.54 MiB、RSS 600.82 MiB                                                 |
| Bear Application Data | 5000 条大正文、64 MiB 附件、真实业务写入和全量撤销                                                                                                | V8 总堆 560 MiB；堆 281.84 MiB、RSS 563.71 MiB                                                 |
| Notion HTML           | 原始复杂正文复制至 1000 篇，64 MiB 附件哈希、任务 / 互链及撤销；扫描 20.37、写入 116.38、撤销 10.27 秒                                            | V8 总堆 560 MiB；堆 139.08、渲染 RSS 438.27、主进程 642.72 MiB                                 |
| OneNote               | 1002 篇，包含原分区加 1 GiB 未提交尾部及独立压缩包；扫描 26.67、写入 17.14、撤销 9.14 秒；不是 1 GiB 有效正文                                     | V8 总堆 560 MiB；渲染 RSS 348.65、主进程 577.99 MiB                                            |
| Roam                  | 5000 篇、181304708 字节单图、逐篇后继 / 回环链接、合法 64 MiB WAV 哈希与撤销；扫描 64.21、写入 / 回填 1006.72、撤销 191.60 秒                     | V8 总堆 560 MiB；渲染 RSS 382.53、主进程 932.52 MiB，主进程峰值在撤销                          |
| Samsung               | 四份原始文件复制至 1000 篇、约 99.76 MB ZIP；扫描 24.60、写入 14.51、撤销 8.17 秒                                                                 | V8 总堆 560 MiB；渲染 RSS 370.54、主进程 563.16 MiB                                            |
| Apple Notes           | 5013 篇、813893648 字节 DB / WAL，含 768 MiB 无关字段和 64 MiB 实际附件；扫描 20.66、写入 100.49、撤销 74.91 秒，实体 / 来源 / 哈希与撤销核对通过 | V8 总堆 560 MiB，worker 256 / 16 MiB；渲染 RSS 366.32、主进程 675.00 MiB                       |
| Airtable Native       | 20000 条、64 MiB WAV 单次下载及哈希，87.76 秒                                                                                                     | old-space 256 MiB；堆 117.26、RSS 271.44 MiB                                                   |
| Notion Native         | 5000 页加数据源容器共 5001 篇，64 MiB WAV 单次下载及哈希，180.78 秒                                                                               | old-space 256 MiB；堆 81.65、RSS 268.44 MiB                                                    |
| 深层正文契约          | 60 层，8 MiB UTF-8 文字加 3.75 MiB 节点属性，创建 / 修复和内容隔离通过                                                                            | old-space 128 MiB；采样堆 54.50、最大 RSS 115.58 MiB                                           |
| 大表引用释放 / 复活   | 65536 行、68605087 字节真实 SQLite 表，约 0.64 秒                                                                                                 | old-space 192 MiB；堆 140.66 → 140.71 MiB，最大 RSS 572.05 MiB，包含数据生成及 SQLite 原生聚合 |

在线大容量范围是 Native 获取、磁盘索引、转换和产物，不把它当成 2 万条业务入库压力；完整业务写入由小规模生产用例另行覆盖。报告在 `apps/desktop/output/import-scale/`。

保留失败归因：Roam 首轮达到原 10 分钟等待窗口，后续长窗口完成语义验证；最新全链核对轮与其它测试共享机器，不能用早前 594.55 秒结果替换当前 1006.72 秒观测。Notion API 最新首轮达到 180 秒门槛，维持负载 / 内容 / 哈希 / 堆断言，容量窗口改为 600 秒后单独通过。22000 篇首轮停在新增的不适用来源记录数量断言：普通 Markdown 没有 metadata 时不生成来源表记录；删除该错误断言，保留全部内容 / 链接 / 哈希 / 虚拟树 / 堆判据后，两种容器完整重跑通过。

## 尚未关闭的验收与下一步

1. **在线真实账号**：待有专用 Airtable Base / Notion 页面后，在本机窗口连接；预先保留来源身份、层级、正文、关系和附件哈希预期，核对实际入库、权限缺失、分页和全量撤销。当前用户没有测试账号，该项未执行。
2. **Bear 原始 Application Data**：原始设备数据库与附件树尚未获得，已有四份真实备份的验证单独成立，不能因此称作从未取得 Bear 真实数据。
3. **Apple Notes 原始媒体资源场景**：iOS 17 原始库 / WAL 的正文、密码和删除状态验证已完成；该公开包没有媒体树，仍需原始资源树验证资源定位。Journal 新取得的真实导出实例和六份媒体已验证，完全齐备且有更多相关记录的包可继续扩充，但不再记成没有任何原始媒体数据。

实现、已取得的真实样本验证和独立自动工作均已完成；整个目标保持未完成，避免用协议 / 构造数据掩盖上述缺口。未来有外部证据后只补受影响的验收，不无故重跑全部绿色阶段。完成时核对架构与使用文档事实，删除本任务目录、更新索引并运行文档检查。

此前因真实账号 / 原始设备样本缺失标记阻塞；本轮定向搜索获得新数据并完成上述生产验证。剩余外部证据继续明确保留，不标记整个目标完成，也不退役任务。
