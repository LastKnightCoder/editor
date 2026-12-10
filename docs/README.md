# Tau 文档地图

本目录维护跨包、跨端的系统知识。文档类型、更新条件和退出规则以根 [AGENTS.md](/AGENTS.md)为准；已有说明准确且长期事实未变时，不为代码改动追加记录。

## architecture/ — 架构事实

记录职责、依赖、协议、数据流与系统约束，原地维护当前事实。修复经过、验证成绩、迁移批次与局部实现细节不在架构文档累计。

| 文档                                                 | 范围                                 |
| ---------------------------------------------------- | ------------------------------------ |
| [桌面架构](./architecture/desktop/)                  | 壳层、Page、宿主、数据与业务域边界   |
| [设计系统](./architecture/design-system.md)          | 主题契约、运行时与公共 UI 的职责     |
| [国际化](./architecture/i18n.md)                     | 语言运行时、词典所有权与展示边界     |
| [AI 入口与能力](./architecture/ai-capabilities.md)   | 各场景模型、Skill、工具与审批范围    |
| [子 Agent](./architecture/subagents.md)              | 身份、执行、权限、消息与持久化       |
| [正文持久化](./architecture/content-storage.md)      | 文档身份、主库投影、业务持有与历史   |
| [正文导入](./architecture/content-import.md)         | 格式插件、流式读取、预览、事务与撤销 |
| [实时协作](./architecture/collaboration.md)          | 共享协议、回执、资源及身份           |
| [宿主分块同步](./architecture/storage-sync.md)       | 资料库、资源与会话文件同步           |
| [实时查询数据库](./architecture/query-database.md)   | 只读执行、刷新、定义与宿主适配       |
| [跨端 RPC](./architecture/platform-rpc.md)           | 命令契约、平台能力与 Web 适配        |
| [移动架构](./architecture/mobile.md)                 | 页面栈、资源生命周期、键盘与原生宿主 |
| [跨端插件宿主](./architecture/plugin-portability.md) | 包协议、权限、内容和平台装配         |
| [浏览器伴读](./architecture/browser-companion.md)    | 配对、授权、页面数据和桌面通信       |
| [插件窗口图示](./architecture/plugin-windows.html)   | 窗口模块与通信时序                   |

包级内核说明就近维护：[Database](/packages/database/docs/architecture.md)、[Whiteboard](/packages/whiteboard/docs/architecture.md)、[Editor](/packages/editor/docs/architecture.md)、[正文绑定](/packages/editor-collab/README.md)、[Markdown](/packages/markdown/README.md)、[AI](/packages/ai/README.md)、[主题](/packages/themes/README.md)与 [UI](/packages/ui/README.md)。作者接口以 [SDK 文档](/plugins/tau-plugin-template/docs/portability.md)为准。

Notebook 阅读、跨资料检索、摘录与测验导入闪卡的契约见[桌面业务域数据](./architecture/desktop/home-features.md#notebook-阅读与跨资料检索)。

## guides/ — 操作指南

按持续需要执行的任务组织步骤和通过判据；架构事实链接到对应分篇，不复制过程记录。

| 用途       | 指南                                                           |
| ---------- | -------------------------------------------------------------- |
| 开发接入   | [桌面页面与 UI](./guides/dev-desktop-ui.md)                    |
| 开发接入   | [移动页面与浮层](./guides/dev-mobile-pages.md)                 |
| 开发接入   | [代码风格判据](./guides/dev-code-style.md)                     |
| 开发接入   | [数据库变更](./guides/db-change-manual.md)                     |
| 开发接入   | [Schema 生成与建库](./guides/db-schema-workflow.md)            |
| 开发接入   | [存量业务迁移](./guides/dev-domain-migration.md)               |
| 开发接入   | [插件开发、排障与 Pi 扩展验收](./guides/plugin-development.md) |
| 开发接入   | [桌面插件窗口](./guides/plugin-windows.md)                     |
| 开发接入   | [跨端 SDK 与模板验证](./guides/plugin-portability-sdk.md)      |
| 开发接入   | [跨端真实宿主校验](./guides/plugin-portability-hosts.md)       |
| 质量与验证 | [代码检查与格式化](./guides/development-quality.md)            |
| 质量与验证 | [导入回归与容量](./guides/dev-import-validation.md)            |
| 质量与验证 | [正文回归与容量](./guides/dev-content-verification.md)         |
| 质量与验证 | [数据库重连](./guides/dev-database-reconnect.md)               |
| 质量与验证 | [查询数据库](./guides/dev-query-database-verification.md)      |
| 质量与验证 | [洞察与白板输入性能](./guides/dev-insight-performance.md)      |
| 质量与验证 | [移动录音与转写](./guides/dev-mobile-recording.md)             |
| 质量与验证 | [子 Agent 压测](./guides/dev-subagent-stress.md)               |
| 质量与验证 | [模型出站验证](./guides/ops-model-request-validation.md)       |
| 质量与验证 | [本地模型目录验证](./guides/dev-model-storage-verification.md) |
| 运维与发行 | [客户端构建与安装](./guides/ops-client-build-install.md)       |
| 运维与发行 | [构建体积与产物一致性](./guides/ops-build-size.md)             |
| 运维与发行 | [macOS 签名与公证](./guides/ops-macos-code-signing.md)         |
| 运维与发行 | [iOS 签名与分发](./guides/ops-ios-signing.md)                  |
| 运维与发行 | [协作服务部署](./guides/ops-collaboration-deploy.md)           |
| 运维与发行 | [桌面性能排查](./guides/ops-desktop-performance.md)            |
| 运维与发行 | [白板协作发布前检查](./guides/ops-whiteboard-release.md)       |
| 运维与发行 | [白板保存故障恢复](./guides/ops-whiteboard-save-recovery.md)   |
| 运维与发行 | [个人记忆一次性清理](./guides/ops-personal-memory-cleanup.md)  |
| 运维与发行 | [产品域名与服务入口](./guides/ops-taunote-domains.md)          |
| 运维与发行 | [旧统计数据只读恢复](./guides/ops-telemetry-umami.md)          |
| 文档       | [面向读者的文档写法](./guides/writing-reader-docs.md)          |

插件中心部署另见 [插件中心运维手册](/apps/plugin-portal/infra/运维手册.md)。

## decisions.md — 裁决规则

[裁决规则](./decisions.md)保存跨任务有效的通用约束，规则变化原地改写，失效即删除。根规则已包含的内容不重复收录。

## preferences.md — 个人偏好

[个人偏好](./preferences.md)保存用户的设计、交互和协作偏好。

## tasks/ — 进行中任务

[公开分享功能](./tasks/public-sharing/README.md) 记录单篇快照分享、动态插件、客户端与运营管理、10 MB 空间额度、多设备授权及资源回收的 UI 和基本功能交接要求。

[统一管理后台](./tasks/admin-console/README.md) 记录 admin.taunote.app 的 GitHub 白名单登录、分享运营 / 埋点 / 用户反馈三个板块、服务绑定调用与迁移顺序。

[导入格式扩展](./tasks/import-formats-expansion/README.md) 记录已接入来源、生产回归与容量证据，以及待补的真实账号 / 原始设备数据验收。

[正文导入界面重设计](./tasks/import-ui-redesign/README.md) 记录导入窗口的信息架构、状态机、入口衔接、配套后端小改动与设计稿位置。

[数据库补齐多维表格能力](./tasks/database-bitable/README.md) 记录相对多维表格的缺口与分批，以及首批关联与引用的数据模型、模块方案、边界与设计稿位置。

[数据库关联内容与脉络闭环](./tasks/database-content-link/README.md) 记录数据库「关联内容」字段、批量实体解析、索引库反向对账、脉络「被使用」反查闭环及设计稿位置。

按 [任务收尾规则](./tasks/README.md)维护目标、方案、决策、进度和验证；完成或放弃后评估事实变化、退役任务并更新索引。期限 90 天。

[每库数据目录与安全迁移](./tasks/library-data-directories/README.md) 记录首次建库、库作用域资源与模型、旧数据提取、失败恢复以及合成和真实库副本验证。

[存量界面三语迁移](./tasks/i18n-migration/README.md) 记录按功能闭环推进的替换批次、词典归属、每批验收和后续计划。

[画框性能](./tasks/whiteboard-frame-performance/README.md) 记录 1× / 2× / 4× CPU 降速的实际位移验收、提交优化与尚未达标的结构操作。

[知识洞察后台计算与白板输入响应](./tasks/knowledge-insights-performance/README.md) 记录候选 Worker、取消与资料库维护边界、功能对账和并发输入压测方案。

[Notebook 演示文稿按页生成与续改](./tasks/ppt-workspace/README.md) 记录 Agent 工作目录、页级正文、模型自检、旧稿处理及实物试跑结果。

[在当前白板与 Agent 共同编辑](./tasks/whiteboard-agent/README.md) 记录当前页 MCP 工具、协作身份、实时提交与压测验收计划。

[白板通用编辑与功能补齐](./tasks/whiteboard-editing/README.md) 记录相对专业白板的功能缺口与优先级、旋转 / 组合 / 锁定等通用编辑的交互规格、待决项与设计稿位置。

[白板标签插件](./tasks/whiteboard-tag-plugin/README.md) 记录标签插件的数据模型、为它补的 SDK 通用倾斜与元素文字输入、设计稿位置与验收清单。

[在线视频流式播放与目录选片](./tasks/online-video-streaming/README.md) 记录与具体平台解耦的宿主视频流式反代（HTTP Range / HLS）、目录浏览选片协议、按需抽音频转录，以及夸克网盘与 OpenList 验证蓝图和交互设计稿位置。

[功能开关与首次启动选用途](./tasks/feature-toggles.md) 记录设置 › 功能、侧栏就地隐藏、常用组合与新工作区首次启动的存储、接入点与验证方案。

[白板思维导图增强](./tasks/whiteboard-mindmap.md) 记录多种布局、快捷键与 Markdown 互转、概要/外框/联系线的分批方案与验证。

[待办与日程 P1 手感打磨](./tasks/todo-schedule-p1-ergonomics/README.md) 记录统一快录、日程直接操纵、轻编辑、快捷键、节假日与连续快录的方案及验收范围。

[平板适配](./tasks/tablet-layout.md) 记录窗口三档、左导航条、浮层居中与宽屏排版的方案、批次与验证。

[视频笔记作为卡片、文章、项目文档使用](./tasks/video-note-sharing/README.md) 记录共用正文的添加入口、视频引用节点的来源身份、右栏预览、来源不可用的恢复与删除语义。

[桌面与移动正文 Yjs 合并同步](./tasks/content-sync/README.md) 记录三种同步偏好、共同 Yjs 基线、正文状态发布、两端适配与一致性验证方案。

[Notebook 回答质量与上下文工程优化](./tasks/notebook-answer-quality/README.md) 记录 Notebook 检索瘦身、零成本目录大纲、标题感知与 Contextual Chunking 分块、Prefix Cache 保护及多文档调研的分阶段方案与验证计划。

[待办与日程双端对齐（P0）](./tasks/todo-schedule-alignment/README.md) 记录移动端待办与日程相对 Schema v24 及桌面端的字段补齐、遗留清理、高危 Bug 修复、全局搜索与 AI 工具对齐方案及交互设计稿位置。

[桌面端 PDF 管理增强](./tasks/pdf-management/README.md) 记录层级标签、阅读状态、批量整理、目录导入与轻量书目信息的需求、方案及交互设计稿。

[桌面端音视频笔记管理](./tasks/media-note-management/README.md) 记录独立音视频笔记库、层级标签与观看/收听状态、批量整理、多源导入、项目解耦与复用项目详情页的分阶段方案及交互设计稿。

[桌面端「电子书」统一入口与 EPUB 阅读、标注、笔记能力](./tasks/epub-reader/README.md) 记录将原 PDF 入口升级为统一「电子书」书库（聚合 PDF、EPUB 及后续格式）、`foliate-js` 选型、`ebooks*` 分表投影方案、流式排版与三层记笔记体系及交互设计稿。

[待办与日程专业体验升级（P1）](./tasks/todo-schedule-p1/README.md) 记录待办模型简化与系统收件箱、逾期顺延与批量操作、桌面拖拽排序与提醒 Snooze / 全局快录、日程原生重复事件、日程多笔记关联及移动端文档待办对齐方案与设计稿位置。

[闪卡 P0 专业体验升级](./tasks/flashcard-p0/README.md) 记录同轮学习步重考、每日限额与学习日切点、FSRS-6 可配置参数、复用 Editor 的富文本填空/答案/解析，以及桌面与移动端补齐对齐方案与交互设计稿位置。

[闪卡 P1 专业管理与诊断升级](./tasks/flashcard-p1/README.md) 记录自定义学习与练习模式、今日搁置与手动改期、真实保留率与水蛭卡诊断、30/90 天预测、桌面端大卡库虚拟列表与按需加载，以及层级卡组的方案与交互设计稿位置。

## notes/ — 一次性产物

调研快照、审查结果与验证记录按日期命名，写完冻结，超期评估清理。活文档和代码不得依赖 notes，长期有效的内容应归入对应权威位置。
