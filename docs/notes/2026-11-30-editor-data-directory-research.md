# `.editor` 数据目录迁移调查

调查日期：2026-11-30。代码基线：`a1144f7e5b`（`feat(desktop): 支持更改本地模型的存放位置`）。工作分支：`codex/editor-data-root-research`。

目标：让每个桌面数据库拥有独立数据目录，新用户首次进入时填写数据库名称并选择位置；存量数据库从共用 `~/.editor` 拆分迁移后，内容、同步资源、本地服务和后台任务继续使用正确的数据。

本次只调查仓库并输出方案，没有修改业务代码、打开用户资料库或迁移真实数据。结论来自这个提交的正式入口、持久化代码、Schema、跨端消费者和已有测试；不是对某一台机器数据内容的扫描结果。实施方案见 [迁移方案](./2026-11-30-editor-data-directory-migration-plan.md)。两份文档均为一次性调研产物，方案确认并实现后再将实际变化沉淀到权威文档。

## 1. 结论

按用户补充的方向，迁移单位调整为**一份资料库及其完整配套数据**，模型默认目录也跟随该库，用户自选模型位置优先；应用设置和设备凭据等共用数据另行保留。当前布局混用全局应用根与 profile，不能只给 `.db` 加一个目录设置、修改全局 `PathUtil.getAppDir()`，或对数据库执行路径字符串替换。

建议采用三个配套措施：

1. **建立每库目录登记和显式作用域。** 主库、附件、会话、索引与本机文档状态随库走；不能把“当前活动库”当所有异步任务的隐式存储位置。
2. **把资源标识和磁盘位置分开。** 保留 `~/.editor/...` 的跨端资源格式，按资源所属库绑定到该库目录；HTTP 资源 URL 也必须有库作用域，不能按全局活动库挂载。
3. **分开处理存量拆分和后续迁盘。** 已独立库可保存后整目录迁移；旧共享资源与混存日志必须先按引用/身份提取，不能迁一个库就删除其他库仍使用的文件。
4. **首次建库先于业务启动。** 新用户先输入名称和选择位置，创建成功后进入现有用途选择；不能先自动生成 `data.db` 再补一个引导弹窗。

一个需要先纠正的范围认识：`.editor` **不等于** Electron 的 `userData`。目前模型默认目录就在后者。只迁移 `.editor`，不能承诺 C 盘上的全部 Tau 文件都会移走。

## 2. 当前目录的真实边界

### 2.1 两个数据根

| 根目录                    | 代码事实                                                   | 对本次需求的影响                                                                   |
| ------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 应用数据根                | `PathUtil.getAppDir()` = `join(process.env.HOME            |                                                                                    | homedir(), ".editor")` | 资料库、资源和大量本机状态直接依赖它；目前没有用户可配置根目录 |
| Electron profile          | `app.getPath("userData")`，正式入口未将它设为 `.editor`    | 模型配置、模型默认目录、部分运行包、插件身份与凭据等在这里；必须与上面的根分别对待 |
| 渲染端 `getUserDataDir()` | 经 `get-user-data-dir` IPC 返回的是 `PathUtil.getAppDir()` | 名字相同，语义却与 Electron API 不同；不能全局机械替换这个名字                     |
| 系统主目录                | `getHomeDir()`；少数代码直接使用 `os.homedir()`            | 外部 Markdown、关联 Skill 和用户自选目录仍须按真实 HOME 解释                       |

证据：[PathUtil](/apps/desktop/src-electron/main/utils/PathUtil.ts)、[资源 IPC](/apps/desktop/src-electron/main/modules/resource.ts)、[文件命令](/apps/desktop/src/commands/file.ts)、[主入口](/apps/desktop/src-electron/main/index.ts)。

### 2.2 `.editor` 下的消费者与迁移范围

下表是现有全局布局的消费者清单，不是“一个库迁移时整树搬走”的白名单。每库归属与混存拆分见第 10 节；不能把旧根下未知文件分配给某一库后删除源文件。

| 数据/目录                                                              | 代表性消费者                                           | 处理边界                                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| 根目录的资料库 `*.db`、`setting.json`                                  | `modules/database.ts`、`setting.ts`、`user-setting.ts` | `.db` 分别迁往各库目录；应用设置与目录登记共用，禁止整根删除       |
| `resources/`、`remote-resources/`                                      | 上传、批量导入、媒体、资源同步                         | 文件原名和相对布局保留，百分号文件名也不得重编码                   |
| `local-content/content.db`                                             | `content-runtime/composition.ts`                       | 本机正文状态、历史和待持久数据，不能当普通缓存丢弃                 |
| `collaboration/collaboration.db`、`collaboration/assets/`              | `collaboration/index.ts`、`asset-service.ts`           | 含待上传文件、会话和恢复状态；与文件和主库一起保全                 |
| `whiteboard-documents/state.db`、`journal.db`                          | 白板 `local-state.ts`、`index.ts`                      | 本机白板状态和耐久日志；单搬主库不够                               |
| `sessions/<库名>/`、`browser-sessions/`                                | `pi-session-paths.ts`                                  | 前者随库同步，后者仅本机；本次两者都随根目录迁                     |
| `pi/`、`subagents/`、`assistant-memory/`                               | `pi-session-host.ts`、`assistant-memory/index.ts`      | 会话运行配置、凭据、子 Agent 和记忆保留；不因此改变同步范围        |
| `.skills/`、`skill-links.json`、`plugins/`                             | `skill.ts`、`plugin-local.ts`                          | 当前为共用安装内容，不随某一库搬走；插件在主库中的私有业务数据随库 |
| `vibe-learning/<库名>/<项目>/`                                         | 学习资料转换和项目 Agent 工作目录                      | Markdown 及其配套资源迁移；根相对的 `markdown_path` 不需要换盘符   |
| `index/`、`pdf-thumbnails/`                                            | 索引管理器、`tables/pdf.ts`                            | 可派生，不意味着此次应默认删掉；能保留就保留                       |
| `cache/`、`online-video-cache/`、音视频远程缓存                        | 媒体缓存模块                                           | 文件可保留，索引内绝对路径要适配，否则启动后会被当作丢失删除       |
| `bin/`                                                                 | `FfmpegService.ts`、`YtDlpService.ts`                  | 共用运行工具不复制到每库；若以后迁应用共用目录，再适配其安装元数据 |
| `sync-status/`、`backup/`、`content-repairs/`、`discarded/`            | 同步、内容修复和保全                                   | 不丢账本、失败证据或备份；历史备份本体不改写                       |
| `git-publications/`、`git-cache-directories.json`、`publish-releases/` | Git 发布、发布历史                                     | 根内工作副本随迁移；外部自选发布目录不搬                           |
| `usage.db`、`logs/`、遥测/更新状态、`session.incomplete`               | 用量、日志、性能、更新模块                             | 共用设备数据保全，不随某一库搬走，不能把 `usage.db` 当用户主库升级 |

证据入口：[数据库](/apps/desktop/src-electron/main/modules/database.ts)、[正文运行时](/apps/desktop/src-electron/main/modules/content-runtime/composition.ts)、[协作](/apps/desktop/src-electron/main/modules/collaboration/index.ts)、[白板](/apps/desktop/src-electron/main/modules/whiteboard-documents/index.ts)、[白板本机状态](/apps/desktop/src-electron/main/modules/whiteboard-documents/local-state.ts)、[会话目录](/apps/desktop/src-electron/main/modules/pi-session-paths.ts)。

### 2.3 当前在 profile 下的内容

| 内容                                                                | 代码位置                                                                                  | 建议                                                                                  |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `model-storage.json`、默认 `models/`、`embedding-models/`           | `services/model-storage.ts`                                                               | 代码现状是 profile 全局默认；拟改为库内默认与按库自选，保留已有显式覆盖，见第 10.6 节 |
| Qwen 运行包与部分语音二进制 `bin/`                                  | `services/qwen/runtime.ts`、`whisper-engine.ts`、`modules/model-downloader.ts`            | 当前代码仍写 profile；建议随模型安装根收口，不能只改权重位置而漏掉这些安装资产        |
| `plugin-development/registry.json`、插件权限/秘密、插件后端工作目录 | `plugin-workspaces.ts`、`plugin-permissions.ts`、`plugin-secrets.ts`、`plugin-backend.ts` | 保持设备身份与授权，不能因为根目录改变重新生成                                        |
| 浏览器配对、反馈收件箱、后台偏好、窗口状态、最近项目、节假日缓存    | 各宿主服务                                                                                | 本次不改存储归属；profile 可作为不随数据根移动的启动定位点                            |
| Electron 自身的会话和浏览器持久状态                                 | Electron profile 与窗口 partition                                                         | 不通过更改 `userData` 顺带迁移；否则会扩大为浏览器 profile 迁移                       |

新的库内默认模型随库迁移，库外自选目录保持；旧共用目录中的模型不能未经引用核对就归给某一个库并删除源。自选目录在库内或被多个库引用时要区分位置规则与真实文件归属，不能以路径包含关系代替共享依赖判断。

## 3. 资源地址：生成与解析并没有统一

### 3.1 写入方

| 写入链路                                     | 现在持久化的形态                                                           | 换到 HOME 外后的问题                                         |
| -------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `useUploadResource → copyFileToLocal`        | HOME 内返回 `~` 相对路径，否则返回绝对路径                                 | D 盘将直接写进正文，破坏原来的跨设备资源定位                 |
| 主进程 `ImportWorkspace.resourceUrl`         | 无条件计算相对于 HOME 的路径再加 `~/`                                      | 跨盘结果可能带盘符，形成 `~/D:/...` 这类不能按 HOME 解释的值 |
| PDF `storeLocalCopy`                         | `pdfs.file_path` 保存 `resources/` 下文件的绝对路径                        | 改根后表中仍指向旧位置；显示“文件丢失”，重选文件只是补救入口 |
| 协作结束后资源本地化 `asset-service.persist` | 返回复制到 `resources/collaboration/` 的绝对路径                           | 托管资源可能已嵌入正文、白板和历史，不能假定全是 `~/.editor` |
| `convertFileSrc`                             | 根内路径转成 `http://localhost:24678/<相对路径>`，其他路径用 `ltoh:///...` | HTTP 地址本身可不变；旧根的绝对 `ltoh` 地址需要重新定位      |
| 移动上传、本地化                             | 直接产出 `~/.editor/resources/...`                                         | 已把这个前缀当跨端数据协议；桌面不能单方面换成新磁盘地址     |

证据：[上传入口](/apps/desktop/src/hooks/useUploadResource.ts)、[本地上传与远程映射](/apps/desktop/src/utils/resouce.ts)、[批量导入暂存](/apps/desktop/src-electron/main/services/import-workspace.ts)、[PDF 写入](/apps/desktop/src/features/pdfs/queries.ts)、[协作资源](/apps/desktop/src-electron/main/modules/collaboration/asset-service.ts)、[移动资源上传](/apps/mobile/src-tauri/src/resource_upload.rs)。

### 3.2 读取方

| 消费边界                                    | 当前行为                                          | 必须接入的适配                                                                |
| ------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------- |
| `utils/localMediaPath.ts`、`mediaSource.ts` | `~` 直接拼真实 HOME；覆盖图片、音视频、波形等链路 | 托管前缀先绑定数据根，其余 HOME 路径继续正常展开                              |
| `LocalVideo`、聊天附件与消息文件动作        | 存在各自拼 HOME 的代码                            | 预览之外的打开、定位、复制也要接入同一解析能力                                |
| 公共 `Webview`、编辑器图片菜单              | 通过 `FileService.getHomeDir` 手动展开 `~`        | 需要宿主资源解析接口，不能只修桌面 `<LocalImage>`                             |
| Markdown 导入/批量导入、导出/PDF 内联资源   | 把 `~` 当普通 HOME 引用；消费上传与媒体解析结果   | 托管资源和外部 Markdown 相对资源要分别保留语义                                |
| 学习后台索引队列                            | 用 `os.homedir()` 展开 `~`                        | 绕过 `PathUtil` 的分支也必须替换                                              |
| Agent 图片输入                              | `pi-session-host` 用 HOME 展开 `image.path`       | 聊天可见图片、模型实际读到的图片必须一致                                      |
| 发布 `publish-images.ts`                    | localhost 按当前根；`~/` 按 HOME                  | 两种引用目前解释不一致；发布后的资源收集也要适配                              |
| `CollaborationAssetService.localPath`       | 已单独把 `.editor/` 映射到传入的应用根            | 可作为已有语义参考；普通 HOME 分支目前把应用根父目录当 HOME，迁根后也不再成立 |
| 移动媒体和 Rust 协作资源                    | 各自解析应用内 `~/.editor/...`                    | 保持已有标识能避免本次强制升级所有移动客户端                                  |

证据：[媒体路径](/apps/desktop/src/utils/localMediaPath.ts)、[媒体来源](/apps/desktop/src/utils/mediaSource.ts)、[聊天附件](/apps/desktop/src/components/ChatInputArea/attachments.ts)、[视频](/apps/desktop/src/components/LocalVideo/index.tsx)、[Webview](/packages/shared/src/components/Webview/index.tsx)、[图片菜单](/packages/editor/src/extensions/media/src/extensions/image/utils/menu.tsx)、[导入解析](/apps/desktop/src/utils/content-transfer/import.ts)、[学习索引](/apps/desktop/src-electron/main/modules/vibe-learning-index-queue/queue.ts)、[发布图片](/apps/desktop/src-electron/main/modules/publish-images.ts)、[移动媒体](/apps/mobile/src/components/editor/localMedia.ts)。

`packages/shared/resource-path.ts` 目前只做分隔符和历史 `~.editor` 纠正，没有数据根绑定能力。它是可以复用的解析基础，不能误认为已有统一的路径服务。

### 3.3 各种地址的迁移语义

| 数据形态                                    | 推荐语义                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `~/.editor/resources/a.png`，历史反斜杠形态 | 标识不变，按所属库绑定新目录；不再按真实 HOME 拼物理位置                                     |
| `http://localhost:24678/resources/a.png`    | 在有库上下文的渲染/读取边界转为该库的运行时 URL；HTTP 请求本身不含库身份，不能直接映射活动库 |
| 指向旧根内文件的绝对路径、`file:`、`ltoh:`  | 按资源字段或本机元数据处理；需要识别旧根归属，不能简单全局替换                               |
| `vibe-learning/<库>/<项目>/a.md`            | 已经相对数据根，不变                                                                         |
| `~/Documents/a.pdf`、`D:/Books/a.pdf`       | 外部文件，不随应用数据迁移；真实 HOME 的含义不变                                             |
| 公网 URL、插件提供的云端资源、协作资源 ID   | 不变，不因本地目录变化触碰远端                                                               |
| 文本里写到旧路径的说明、代码示例、日志      | 历史文字保留；不是可定位资源字段                                                             |

## 4. 数据适配清单

### 4.1 明确存在本机绝对路径的记录

表中同时盘点库级和共用数据的路径风险；每库方案迁移库内默认模型及属于该库的项目。FFmpeg、库外自选模型和全局 Skill 配置不会因为迁一个库而跟着搬走。

| 存储                                                                            | 字段/内容                                                              | 风险与迁移方式                                                                                    |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `remote_local_map.json`                                                         | URL → 本机文件路径                                                     | 只调整旧根内的值；URL 键保留，避免变成重复下载                                                    |
| `remote-image-cache.json`、`remote-audio-cache.json`、`remote-video-cache.json` | `entries[*].localPath` 等各模块已定义字段                              | 启动时会检查可访问性并剔除失效记录；应在启动这些模块前适配                                        |
| `online-video-cache.json`                                                       | 条目的 `localPath`                                                     | 否则已下载视频会被当缓存未命中；保留其提供方 ID 和缓存键                                          |
| 三类本机内容/协作状态库                                                         | `resources.path`；`settings` 下 `owner-images:<文档>` 等结构化资源映射 | 按各自结构适配；待上传附件不能丢弃后假定能重下                                                    |
| `bin/ffmpeg-meta.json`                                                          | `binaryPath`                                                           | FFmpeg 会优先复用这个路径，旧文件尚未删除时甚至会继续从 C 盘启动                                  |
| `git-cache-directories.json`                                                    | 缓存 ID → 绝对目录                                                     | 根内值重定位，ID 保留；ID 初始由路径哈希产生，不应重算导致发布配置找不到目录                      |
| `setting.json`                                                                  | `agentWorkspace.defaultCwd` 以及已知的目录设置                         | 只重定位旧根内的真实路径；shell 可执行文件、外部目录、服务商 URL/配置不得盲改                     |
| `skill-links.json`                                                              | 关联目录 `path`                                                        | 仅旧根内部关联随迁；`~/.claude/skills`、`~/.codex/skills` 等外部关联不变                          |
| profile `model-storage.json`                                                    | 显式模型目录、保留目录记录                                             | 从全局目录规则升级为按库默认/覆盖；已有显式目录保留，隐式默认从库根计算，旧源清理要核对其他库依赖 |

证据：[图片缓存](/apps/desktop/src-electron/main/modules/remote-image-cache.ts)、[音频缓存](/apps/desktop/src-electron/main/modules/remote-audio-cache.ts)、[视频缓存](/apps/desktop/src-electron/main/modules/remote-video-cache.ts)、[在线视频缓存](/apps/desktop/src-electron/main/modules/online-video-cache.ts)、[FFmpeg](/apps/desktop/src-electron/main/utils/FfmpegService.ts)、[Git 发布](/apps/desktop/src-electron/main/services/git-publication.ts)、[Skill](/apps/desktop/src-electron/main/modules/skill.ts)、[设置](/apps/desktop/src/stores/useSettingStore.ts)。

### 4.2 主库中应逐项核对的字段

这些位置可能混合托管资源、外部文件和公网地址，不能以字段名包含 `path` 或 `url` 就修改。

| 领域       | 字段/结构                                                                                             | 适配重点                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 正文       | `contents.content`、`content_document_blocks.content` 与文档状态/历史                                 | 当前正文已拆块，不能只扫 `contents.content`；只按已声明资源槽位解释 |
| 白板       | `white_board_contents.data/img_url`、`white_boards.snapshot`、`whiteboard_documents.state/snapshot`   | 投影和二进制状态必须一致；截图类字段也可能只是 data URL，不能误改   |
| PDF        | `pdfs.file_path/remote_url`，批注中的嵌入内容                                                         | 新导入明确有托管绝对路径；也允许重选成外部文件，要区分归属          |
| 视频笔记   | `video_notes.meta_info.filePath`（`type: local`）                                                     | 提供方元数据不按本地文件解析                                        |
| 学习资料   | `vibe_learning_resources.original_path/markdown_path/source_meta_info`                                | 原始资源来源混合；`markdown_path` 已相对根，不应写成绝对路径        |
| 转录       | `transcriptions.source_path`                                                                          | 查询按原值等值匹配，读写规范需要一致，否则旧转录不能复用            |
| 网页与文章 | `web_link.url`（local）、`articles.banner_bg`、编辑器/白板 webview 等声明                             | 本地 HTML 和封面也要覆盖；外部网页、抓取来源 URL 原样保留           |
| 会话       | `chat_session.cwd`、JSONL 头 `cwd`、`desktop-display` 附件/Skill 记录                                 | `session_file` 已是相对文件名，不改；不要改历史模型原文与工具输出   |
| 插件数据   | `plugin_element_resources`、正文契约中的资源声明；`plugin_kv/records/entities/operations` 的私有 JSON | 声明的资源可解释；不透明插件私有数据没有通用安全改写器              |
| 发布       | `publish_history.file_path`、发布配置里的本机目录/资源                                                | 可能是站点输出的逻辑路径；按领域结构判断，不能按列名替换            |

证据：[核心表](/packages/db-schema/schema/main/10_core.sql)、[内容表](/packages/db-schema/schema/main/20_content.sql)、[资源表](/packages/db-schema/schema/main/40_resource.sql)、[学习表](/packages/db-schema/schema/main/50_learning.sql)、[插件表](/packages/db-schema/schema/main/60_plugin.sql)、[资源声明与映射](/packages/db-schema/content-resources.ts)、[视频类型](/apps/desktop/src/types/video-note.ts)、[转录查询](/apps/desktop/src-electron/main/modules/tables/transcription.ts)。

### 4.3 为什么不能做全库替换

正文至少同时涉及当前块、文档身份/修订、本机 Yjs 状态、耐久更新、编辑历史和压缩的历史载荷。白板也有完整二进制状态、快照投影和本机提交日志。只改 JSON 投影，重开或撤销后旧路径可能回来；改二进制字节会破坏格式、摘要或历史身份。

证据：[正文契约](/packages/db-schema/schema/main/11_content_contracts.sql)、[块与历史](/packages/db-schema/schema/main/13_content_blocks.sql)、[历史压缩载荷](/packages/db-schema/schema/main/14_content_history_versions.sql)、[白板文档](/packages/db-schema/schema/main/12_whiteboard_documents.sql)、[本机协作 Schema](/packages/db-schema/schema/collaboration.sql)。

因此正常的 `~/.editor/...` 引用应通过绑定解决，**完全不修改正文与历史**。遗留绝对路径要区分可修改的元数据和历史内容：后者需要受限的旧根绑定，或者完整的领域迁移，不能交给通用 SQL 替换。

## 5. 本地 HTTP 服务与启动期固定路径

`server.ts` 固定监听 `127.0.0.1:24678`，渲染端生成 `http://localhost:24678/<相对路径>`。端口既用于已保存的资源地址，也用于浏览器伴读发现，不能随迁移更改。

当前 `Express.static(appDir)` 在 `init()` 时捕获唯一根路径。同一进程里即使 `getAppDir()` 后续返回新目录，既有静态中间件仍指向旧目录。每库独立目录进一步要求分库路由：A、B 两库可同时有 `resources/a.png`，不能以全局活动库决定某个 HTTP 请求读哪一份。

服务的 CORS、WebSocket 来源检查和静态文件限制属于已有边界。迁移不能通过把整个新盘符映射为 HTTP 目录来解决资源访问，更不能增加旧目录的兜底静态挂载。数据库、凭据、会话和迁移暂存区不能被静态服务暴露。

证据：[静态服务](/apps/desktop/src-electron/main/modules/server.ts)、[访问规则](/apps/desktop/src-electron/main/modules/server-access.ts)。

还存在更早的路径固定：

- `logger.ts` 的 `LOG_DIR`、`EXIT_MARKER` 和 `perf-monitor.ts` 的事件存储在模块求值时构造。
- `publicationGitService` 在模块求值时接收 `getAppDir()`；媒体缓存类也会把根存在实例中。
- `index.ts` 在取得单例锁前已经导入日志和模块依赖；`module-config.ts` 又静态导入许多业务单例。
- `setting` 与 `user-setting` 在文件不存在时会创建默认设置。选中的数据盘暂时离线时，不能让正常初始化把“目录不可用”解释成“新用户”。

这些事实说明不能把全局 `getAppDir()` 动态改成当前库目录。每库方案保留应用共用根，允许共用日志正常启动；资料库登记和迁移恢复须先于库文件及文档状态打开。现有 BACKGROUND 模块可继续注册能力，但不能在未选库时提前打开共用的正文/白板数据文件。

## 6. 并发、保存与恢复边界

现有可复用能力：

| 能力                      | 已保证什么                                         | 没有保证什么                                                       |
| ------------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| `prepareDurableDocuments` | 多提供方的正文/白板保存与失败回滚                  | 不是整个进程的写入停止开关                                         |
| `database.closeForSync`   | 单库保存屏障、历史捕获、checkpoint、关闭与索引维护 | 不涵盖所有资料库、资源同步、usage.db、记忆、日志和外部任务         |
| `requestAppQuit`          | 文档保存、窗口收尾、插件/MCP/协作关闭              | 普通退出允许强制保全，并有超时后退出；迁移不能把超时视为可开始复制 |
| 数据库同步锁              | 桌面与其他库消费者之间的单库互斥                   | 不阻止资源缓存或旧版工具改整个目录；根迁移需要额外设备级门禁       |
| 模型 `use`/独占变更       | 模型下载/推理与同类目录变更互斥                    | 不覆盖其他数据写入；模型目录迁移需与根迁移互斥                     |

证据：[耐久生命周期](/apps/desktop/src-electron/main/modules/durable-document-lifecycle.ts)、[退出控制](/apps/desktop/src-electron/main/app-quit-controller.ts)、[退出保存决策](/apps/desktop/src-electron/main/modules/document-exit.ts)、[同步锁](/packages/db-schema/src/sync-lock.ts)。

每库迁盘也必须考虑 SQLite 的 WAL/SHM 和恢复日志。普通运行时复制 `.db` 文件不能证明已包含最后一笔提交。首版推荐旧进程确实退出后迁移；旧布局额外需要按库提取混存状态。副本按各自 SQLite 协议验证，不自行删除不认识的 WAL 或给所有 `.db` 执行主库升级。

## 7. 现有模型迁移的借鉴边界

模型目录实现值得复用的契约：绝对路径规范化和真实路径检查、禁止源目标重叠、实际写入探测、空间检查、流式复制并计算摘要、暂存后发布、提交后按身份检查旧文件再清理、进度和明确失败原因。

但它不能直接承担每库目录迁移与旧布局提取：

- 只挑模型目录和目录中的已识别模型；根迁移不能遗漏未知文件、隐藏目录和本机日志。
- 模型可逐个发布，配置提交后使用；某库的主库、会话和本机状态需要一起交接，同时保留其他库的共享依赖。
- 目录变更不需要重启或统一重新装配全部服务；数据根有模块求值期路径和多种长期连接。
- 模型目录错误可换空目录重新下载；资料库不可用时不能自动切空目录。
- 配置原子替换不等于跨文件系统事务；根迁移还需要持久迁移日志和启动恢复策略。

证据：[模型编排](/apps/desktop/src-electron/main/services/model-storage.ts)、[复制/校验/清理](/apps/desktop/src-electron/main/services/model-storage-migration.ts)、[宿主接线](/apps/desktop/src-electron/main/services/model-storage-host.ts)、[真实验证入口](/docs/guides/dev-model-storage-verification.md)。

## 8. 同步与身份的额外细节

- 云同步传主库和 `sessions/<库名>/`；资源同步以 `resources/` 为本机根，远端使用稳定对象名。它不传整个 `.editor`，也不该同步本机新根路径。纯本机迁盘不改远端版本或对象身份；为每库资源范围增加清单则是另一个明确的跨端契约改动，见第 10.4 节。
- 云端下载、导入和历史恢复会在迁移完成后重新引入旧标识。只做一次启动改写、保留老解析器，会再次出现问题；统一解析和写入契约必须持续有效。
- `chat_session.session_file` 是相对文件名，库名和文档/资源稳定身份不应因换盘改变。
- 插件 registry 以库名保存工作区 UUID；不能重新注册成新工作区，否则权限/私有数据归属会改变。但 `data-changes` 游标还绑定数据库文件的 `dev/ino/birthtime`，跨盘复制会合法使旧游标失效。应保留 UUID，允许游标按现有协议重新对账。
- 学习媒体缓存的 `sourceStableId` 使用 `local:<realpath>`，指纹还包含 `size/mtime`。只复制缓存目录未必还能命中；应明确允许这类派生缓存重算，避免承诺所有缓存键完全不变。
- Git 缓存目录 ID 虽然由原路径哈希生成，之后是登记表键；根迁移应保留键而只更改登记值。

证据：[同步架构](/docs/architecture/storage-sync.md)、[桌面同步](/apps/desktop/src/commands/sync.ts)、[资源同步](/apps/desktop/src-electron/main/modules/resource-sync.ts)、[插件 registry](/apps/desktop/src-electron/main/services/plugin-registry.ts)、[插件游标](/apps/desktop/src-electron/main/modules/task-assistant/index.ts)、[媒体来源身份](/apps/desktop/src-electron/main/modules/vibe-learning-index-queue/media-download.ts)、[媒体缓存](/apps/desktop/src-electron/main/modules/vibe-learning-media-cache.ts)。

## 9. 其他入口和调查限制

`apps/web-server` 使用 `DATA_DIR`，不是桌面的 HOME 数据根；本次不更改它。开发验证脚本和 E2E 中有故意隔离 HOME/profile 的夹具；不能把这些测试路径误认成产品硬编码，但新迁移应支持在隔离配置下验证。另有 `eval-llm.ts`、`verify-query-database-stress.mjs`、`verify-tau-markdown-copy.mjs` 直接找 HOME 下数据，实施时需更新为显式输入或定位器，避免对着旧副本做验证。

新 worktree 没有初始化插件子模块。通过共享 Git 对象库，对 33 个插件固定提交补做了 `~/.editor`、`.editor/` 和 `getHomeDir` 的源码检索，未找到这些直接耦合；`tau-plugin-expense`、`tau-plugin-images-seedream` 缺少本地 Git 对象，未覆盖。这个检索不替代对不透明插件私有数据的实际适配验证，也不能证明不存在动态构造的路径。

本次没有读取用户真实数据，以下事项不能仅凭代码声称已经解决：

- 存量库里绝对路径、旧式 `~` 引用和不透明插件值的实际数量，以及具体历史版本分布。
- 用户是否已通过目录联接、符号链接、挂载盘或文件夹同步软件改变了磁盘布局。
- 原始 HTML/CSS、Skill 正文或任意插件私有文件里是否嵌有绝对路径。不能为“全覆盖”而修改所有字符串。
- 全部平台和真实大体量数据的复制时间、磁盘权限、长路径、断电与重启行为。
- 旧版应用或未接入新门禁的外部工具是否同时访问数据；单实例锁无法替代对所有外部进程的判断。

实施中的预检应在本机返回路径分类、文件规模、链接和无法自动适配的项目；报告不收集正文或密钥。已知必要元数据无法解析时应阻止切换或按该域已有“备份后重建”契约处理，不能静默忽略后报告成功。

## 10. 每库独立目录与首次建库的补充调查

### 10.1 现在会自动创建默认库

- `useSettingStore.initialState` 内置 `active: "data.db"` 和一条同名登记。新用户设置目前仅含外观偏好，合并默认值后仍得到这条数据库配置。
- `AppShell → ensureDatabaseReady → connectDatabaseByName → create-or-connect-database` 会自动连接，主进程按全局应用根拼出 `.db` 路径，不存在时按现有建库流程初始化。
- `FeatureOnboarding` 位于连接成功之后，内容是选择用途，不是选择数据库名称或位置。
- `LocalDatabasePanel` 的“新建数据库”只将名称和版本写入设置、切为活动项，就报告成功；文件真正创建发生在后续连接。因此增加路径字段时还应把成功边界移到主进程实际建库完成，而不是只改弹窗。

证据：[设置默认值](/apps/desktop/src/stores/useSettingStore.ts)、[壳层](/apps/desktop/src/app/AppShell.tsx)、[连接就绪](/apps/desktop/src/app/databaseReady.ts)、[用途选择](/apps/desktop/src/app/FeatureOnboarding.tsx)、[数据库设置](/apps/desktop/src/features/settings/sections/LocalDatabasePanel.tsx)、[连接命令](/apps/desktop/src/commands/database.ts)。

### 10.2 位置不是数据库身份

目前 IPC、连接缓存、事件、插件工作区、会话目录等大量代码以标准化库名为键，许多消费者还用 `basename(db.name)` 取库名。若为了目录独立，把所有物理主库统一改成 `data.db`，它们会全部变成同一名字，造成串库风险。

本需求不必连带支持同名库。建议首版继续保持本机库名唯一和 `<库名>.db` 的物理文件名，只通过本机登记表把库名解析到不同目录；后续是否允许同名与重命名另行设计。位置变化只使该库的连接/路径代次失效，不能改变 `library_identity.source_id` 或插件工作区 UUID。

证据：[命令作用域](/apps/desktop/src/services/command-context.ts)、[连接类型](/apps/desktop/src/types/database-connection.ts)、[正文权限](/apps/desktop/src-electron/main/modules/content-runtime/agent/agent-permissions.ts)、[会话目录](/apps/desktop/src-electron/main/modules/pi-session-paths.ts)、[库身份](/apps/desktop/src-electron/main/modules/tables/content-identity.ts)。

### 10.3 难点在共用资源和混存日志

`resources/` 与远程缓存清单没有每库所有权分区。两个库可以引用同一个文件，历史版本和未知插件数据也可能引用当前正文已不再使用的附件。因此只扫描当前正文不能证明旧资源可删除。

`local-content/content.db`、协作库、白板 `state.db/journal.db` 也是多库混存。部分表带 `workspace_id`，部分只按文档 ID 关联，另有 `application` 作用域的草稿；白板日志的文档键包含库名、source/baseline/epoch。提取需要领域依赖闭包，不能对所有表统一执行 `WHERE workspace_id = 库名`，也不能复制整份混存库给每个独立库。

协作 `settings` 还混有设备身份 `identity:<server>` 和文档状态。设备凭据继续共用，不能随着某个库的文件夹迁走就让其他库丢失协作身份。

证据：[本机状态 Schema](/packages/db-schema/schema/collaboration.sql)、[正文状态](/apps/desktop/src-electron/main/modules/collaboration/content-local-state.ts)、[引用保留](/apps/desktop/src-electron/main/modules/collaboration/content-retention.ts)、[白板日志](/apps/desktop/src-electron/main/modules/whiteboard-documents/journal.ts)、[协作设备身份](/apps/desktop/src-electron/main/modules/collaboration/client.ts)。

### 10.4 同步不只是换一个本机根

`ResourceSyncOptions` 当前没有库名或连接身份，资源同步模块只有一套任务/进度/状态，扫描全局 `resources/`。状态文件键只有插件及配置；按库拆分后必须绑定任务发起时的库，切库不能把在途传输转到另一目录。

资源扫描当前只枚举根目录直接文件，不递归子目录；同步协议的文件名校验也拒绝路径分隔符。协作本地化却会产生 `resources/collaboration/<文件>`，所以“完整携带本库附件”还需要覆盖嵌套资源的逻辑路径与远端单文件标识映射，不能仅改一次扫描的根目录。

远端数据库对象按库名哈希分区，但资源清单按文件名哈希、内容块按摘要，未携带库身份。可以保留既有协议并明确“远端资源池共用”：库 A 只上传 A 的本机文件、已知引用按需下载，不能列出远端全池后全量下载到每一库。若要远端也按库精确隔离，则属于桌面/移动共同的同步协议升级，不能伪装为本机路径调整；未知插件的资源声明和手动资源浏览行为都需要一并定口径。

证据：[同步选项](/apps/desktop/src/types/resource-sync.ts)、[资源任务](/apps/desktop/src-electron/main/modules/resource-sync.ts)、[状态文件键](/apps/desktop/src-electron/main/services/plugin-sync-status.ts)、[远端资源协议](/packages/db-schema/src/chunked-storage.ts)、[远端库协议](/packages/db-schema/src/database-sync.ts)。

### 10.5 库记忆不能按“全局个人记忆”留在原位置

助手记忆虽然在全局 `assistant-memory/` 下，但 `openLibraryStore/openMemoryStoreForLibrary` 按库名、来源身份和文件出生时间区分存储，实际是库相关数据。应随库迁移匹配的记忆文件，保留用户手动修订/遗忘记录；有来源身份时按来源确认，没有时不能让跨盘后的新 birthtime 误开空记忆库。

证据：[记忆装配](/apps/desktop/src-electron/main/modules/assistant-memory/index.ts)、[记忆库选择](/apps/desktop/src-electron/main/modules/assistant-memory/store.ts)。

### 10.6 模型默认随库并非只改默认值

用户已确定模型默认安装位置跟随所选库目录，也保留手动改位置的能力。当前代码则是 `ModelStorage.directory(kind)` 先取全局 `model-storage.json` 覆盖，否则回落到 `app.getPath("userData")/models` 或 `embedding-models`，没有库作用域或“默认/自选”的独立表达。

`ModelStorageChange/Snapshot/Progress`、read/inspect/open 等命令和 changed 通知也只携带模型类型，使用计数和迁移状态按类型全局保存。新语义需要带库与位置代次，同时对多个库自选相同物理目录实施真实路径互斥，不能只加一个 UI 默认值。

下载器和 Whisper 服务仍通过动态 `modelsDir` getter 查全局目录；切库后的路径解析必须由任务发起时捕获，不能在传输/推理中途重新读活动库。嵌入服务已可显式接收 `modelDir`，可复用这一传递方式，但模型设置和通知归属也必须一起接通。仅移动相同模型字节不应改变嵌入身份或触发全库向量重建。

Qwen 运行包、部分语音二进制另有 profile `bin/` 路径，仅改权重默认路径仍会在 C 盘留下大安装资产。方案建议随模型下载的运行包也按最终模型安装根收口；应用随包程序和通用工具另外保留现有安装职责。新建/切库不自动下载模型；旧显式自选配置不被升级覆盖。

证据：[模型目录解析](/apps/desktop/src-electron/main/services/model-storage.ts)、[模型命令契约](/apps/desktop/src/commands/contracts/model-storage.ts)、[宿主通知](/apps/desktop/src-electron/main/services/model-storage-host.ts)、[下载器](/apps/desktop/src-electron/main/modules/model-downloader.ts)、[Whisper 服务](/apps/desktop/src-electron/main/services/whisper-engine.ts)、[嵌入模型路径](/apps/desktop/src-electron/main/modules/local-inference/index.ts)、[Qwen 运行包](/apps/desktop/src-electron/main/services/qwen/runtime.ts)。

### 10.7 共享资源扫描与远程缓存配置的实际含义

现有本地资源目录没有“文件 → 库”的所有权表。首次拆库需要按库读取内容、领域资源字段、会话、可恢复历史和未提交状态，才能建立清单；多库共用的文件要分别复制，不能按最后访问时间或文件名归属。已有 `ContentResourceSpec` 支持主地址和 preview 地址，数据表图片/附件字段也有资源声明，可复用但需要显式覆盖各类存储。

`PluginElementResourcesTable.catalog` 会跳过损坏声明，这适合已有读取方的容错，但迁移扫描不能据此断言“没有附件”。历史读取也不能只取当前投影；主库有分块和压缩历史，本机状态还可能含待提交的资源引用。库扫描失败或覆盖不全时，应保留源共享文件和未确认状态。

`remote_local_map.json` 是 URL → 本机绝对路径的全局映射；图片/音频/视频另有分类索引。映射不含库名，分类索引也不能单独证明归属。推荐将本库引用的 URL 与映射连接，再加上本库对缓存文件的直接本地引用，筛出已有文件及相应索引子集进行迁移。不能把整份全局映射复制到每库，也不能只移动文件不更新路径。

自动缓存开关位于 `misc.image/audio/video.autoCacheRemote`。图片/音频媒体解析按开关决定是否进入缓存路径；视频笔记入口另有缓存选择，通用媒体解析的视频分支则始终尝试缓存。导出、远程文件阅读等入口也会直接调用 `remoteResourceToLocal`。所以不能拿某个开关当作历史缓存归属或“用户同意丢弃”的证据。

另一个关联点是图片内存预览缓存：当前 key 仅为自动缓存开关与 URL，没有库身份。每库目录拆分后，即使磁盘映射正确，两库相同稳定后缀仍可能复用旧预览，需要把库与位置代次一起加入缓存作用域。

迁移推荐默认保留本库已引用且确实存在的缓存，不在迁移中联网重新下载；直接引用 `remote-resources` 本地文件的内容更应作为必需本地资源处理。没有本库引用的文件留在旧共享池，归属未确认不等于可删除。新目录下之后是否自动生成缓存仍遵循原配置，不随迁移偷偷改变使用行为。

证据：[资源声明与 preview](/packages/db-schema/content-resources.ts)、[插件资源声明容错](/apps/desktop/src-electron/main/modules/tables/plugin-element-resources.ts)、[数据表图片字段](/apps/desktop/src/features/shared/database/plugins/ImagePlugin/model.ts)、[数据表附件字段](/apps/desktop/src/features/shared/database/plugins/AttachmentPlugin/model.ts)、[远程映射](/apps/desktop/src/utils/resouce.ts)、[媒体缓存策略](/apps/desktop/src/utils/mediaSource.ts)、[视频笔记取源](/apps/desktop/src/components/VideoNotePanel/useVideoNoteSource.tsx)、[缓存设置](/apps/desktop/src/features/settings/sections/CacheSection.tsx)。

## 11. 本次交付与下一步

已完成：从上传/导入到持久化和读取的双向调用盘点；两套根目录核对；本机元数据、正文/白板历史、同步、HTTP、退出、模型和身份边界调查。

补充完成每库目录、默认建库、首次用途选择、库名身份、混存日志、资源同步、库记忆、模型默认/自选目录、共享资源扫描和远程缓存筛选调查。迁移方案已改为“共用应用数据 + 每库独立目录 + 首次建库 + 模型默认随库且可自选”，原先整根迁移不再作为主方案。方案未确认前不进入实现，不把尚未实现的设计写成架构现状，也不修改官网使用说明。

文档核验覆盖两份文档的本地链接与行尾空白。全库 `check:docs` 的既有失败为 46 处缺失引用，均指向新 worktree 尚未初始化的插件子模块；未因这些无关问题扩展修改范围。本次没有业务代码变更，未运行业务测试或构建。
