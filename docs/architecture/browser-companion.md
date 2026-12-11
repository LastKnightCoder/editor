# 浏览器伴读

「Tau 伴读」浏览器扩展（`apps/browser-extension`）在当前网页里提供悬浮球、选区工具条、高亮批注、页面笔记和对网页提问，另有扩展页「伴读库」汇总所有标注过的网页；AI 用的是 Tau 里配置的模型，标注与笔记存进 Tau 的当前库。扩展只通过 `ws://127.0.0.1:24678/browser` 与桌面主进程通信，必须先经用户一次性授权。

## 组成

| 端         | 位置                                                                        | 职责                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 协议       | `packages/shared/src/browser-companion/`                                    | 方法名、scope、帧信封、握手与数据类型，校验码推导（WebCrypto，两端共用）                                                                     |
| 桌面主进程 | `apps/desktop/src-electron/main/modules/browser-companion/`                 | `/browser` 握手、配对、token 校验、按 scope 分发，对话驱动 pi 宿主会话，标注 / 笔记写库                                                      |
| 授权存储   | `apps/desktop/src-electron/main/services/browser-clients.ts`                | `userData/browser-clients.json`：已授权实例、token 哈希、scope、拒绝记录；不进库、不同步                                                     |
| 桌面渲染端 | `apps/desktop/src/features/browser-companion/`、设置分区 `browserExtension` | 壳层挂载的授权弹窗（Esc / 关闭 = 拒绝）、外观与界面语言上报、打开扩展保存的卡片；设置里管理授权                                              |
| 扩展后台   | `apps/browser-extension/src/background/`                                    | 唯一持有 WebSocket；配对状态机、退避重连、20s 心跳；标注本机缓存与发件箱；按标签页路由消息                                                   |
| 扩展页内   | `apps/browser-extension/src/content/`                                       | closed Shadow DOM（`<tau-companion>`）里的全部 UI；正文提取、锚定、高亮渲染、页面工具                                                        |
| 扩展页面   | `apps/browser-extension/src/note/`、`src/library/`                          | 扩展自己的页面：页面笔记 `note.html`、伴读库 `library.html`；共用 `src/shared/extension-page.ts`（存储、经后台调 Tau、连接状态、主题与语言） |

## 连接与授权

```
扩展后台                                   Tau 主进程
  │ WS /browser  Origin: chrome-extension://…  │ ① 只放行扩展 Origin（chrome-extension / moz-extension），网页一律 403
  │ 首次：pair.request{clientId, info, nonceE} │
  │ ◀─ {status:"pending", nonceA} ─────────────│ ② 主窗口弹授权框；双方显示 SAS = SHA-256(nonceE‖nonceA) 的 4 位数
  │                                           │    用户允许
  │ ◀─ pair.granted{token, scopes} + ready ────│ ③ token 32 字节随机，Tau 只存 SHA-256 与授权时的 Origin
  │ 之后：hello{clientId, token}（3s 内首帧）──▶│ ④ 常量时间比较；clientId / Origin / token 任一不符即关闭
  │ ⇄ JSON-RPC 请求 / 响应 / 通知（对等，Tau 可反向请求 page.tool）
```

- 防护对象：网页（Origin 不可伪造）、其他扩展与本机进程（无 token；抢先发配对请求时校验码对不上）。已能读用户文件的本机恶意程序不在范围内。
- 频率闸：同一 clientId 10 分钟内被拒 3 次后冷却 10 分钟；同时待裁决的配对至多 3 个；「接受新的连接请求」关闭时直接拒绝不弹窗。
- 撤销：设置页撤销 → 推 `revoked` 并以 4006 关闭；扩展删除本地 token 回到未配对。hello 收到 `unknown-client` / `bad-token` 同样删 token。
- 通用路径（`/backendServer` 等）不再放行扩展 Origin，见 `server-access.ts`。

## 外观与界面语言

`AppearanceData.locale` 是可选的实际界面语言，通过 `ready.appearance` 首包及既有 `appearance.changed` 被动通知传递，不发送 `system` 配置值。主进程校验、缓存与去重包含 locale；冷启动只异步读取设置语言并解析系统语言，generation 与 rendererSeen 防止迟到快照覆盖新上报，不等待或修改鉴权。

扩展只在 ready 且宿主 locale 有效时跟随宿主，其余状态及缺字段时使用 `chrome.i18n.getUILanguage()`，统一归一为简体中文、繁体中文与英文，其他语言回退简体中文，不新增与 token 绑定的语言缓存。内容面板、笔记和伴读库各保留固定运行时/Provider，语言不进入 iframe URL、editorKey、QueryClient、重连或心跳身份；内容脚本只设置扩展容器 lang，自有扩展页面设置自身 lang/title，不修改第三方页面。

连接UI词典归扩展 content/locales；请求用的 QUICK_REQUEST_LABELS、QUICK_PROMPTS、PAGE_TOOLS、抓取原文与用户数据保持原值。locale 元数据更新只发布现有状态，不重新进入 ready/onReady，也不触发库数据失效。

## 唤起与启动等待

扩展未连接时提供「打开 Tau 并连接」，在用户点击的同步调用中打开固定的 `tau://browser-companion`，不携带网页内容或授权信息。桌面收到后创建或前置主窗口，保留应用工具、Skills、MCP、插件工具及资料库初始化能力；首次授权继续使用主窗口里的校验码弹窗。桌面协议注册与跨平台启动入口见[桌面架构](/docs/architecture/desktop/page-protocol.md#deeplink-唤起)。

打开协议后，扩展后台经 `connect.after-launch` 进入最多 30 秒的启动等待：已有 token 发 `hello`，否则发 `pair.request`；连接失败每秒再试，单次 WebSocket 建连最多 3 秒。开始配对、连接成功或收到拒绝/限流/撤销等状态即停止启动等待。超时只说明没有连上，不推断未安装或启动成功；用户可以再次打开 Tau 或「重新检测」。普通已授权断线仍沿用原退避重连。

## scope

| scope         | 方法                                                                                                                                                                                                                                                                                                      | 授予                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `chat`        | `ai.run.*`、`chat.history` / `chat.sessions` / `chat.session` / `chat.delete` / `chat.open`、`models.list`                                                                                                                                                                                                | 必需                                 |
| `annotations` | `annotations.list` / `annotations.sync`，伴读库的 `library.pages` / `library.sites` / `library.feed` / `library.rename`                                                                                                                                                                                   | 必需                                 |
| `notes`       | `note.save` / `note.open` / `note.context`、`library.notes`、`annotations.toCard`、`clip.targets` / `clip.uploadImage` / `clip.start` / `clip.open`、`pdf.inspect` / `pdf.import` / `pdf.open`、`video.inspect` / `video.import` / `video.open`、`plugins.open`、`notebook.list` / `notebook.batchImport` | 必需                                 |
| `tools`       | 对话时使用桌面对话的同一份应用工具（ToolRegistry、Skill、MCP、插件工具）                                                                                                                                                                                                                                  | 可选，授权弹窗里默认勾选；设置里可关 |

不在 `METHOD_SCOPES` 表里的方法一律拒绝；`models.list` 只返回模型名，不外发服务商配置。`ready` 首包除 `scopes` / `appVersion` / `appearance` 外还可选携带 `methods`（当前宿主 `METHOD_SCOPES` 键清单）与 `capabilities`（如 `["chat.images"]`）；连接未携带这两项的旧版 Tau 时，扩展连接层将其折算为 0.1.0 基础方法集与空能力集，所有新能力静默降级或提示升级，不弹出原始「未知方法」报错，并保留运行时错误兜底识别。

## 对话的工具与审批

- 一轮对话由主进程建 pi 宿主会话（`browser-companion/run-driver.ts`），`hostToolsOnly`：pi 自带的 read/edit/write/bash 等一律不启用（`restrictToHostTools`），对话上下文来自不可信网页。用户消息中的校验通过图片附件（`data:image/(png|jpeg|webp|gif);base64,...`，单轮至多 4 张）随本轮输入透传给 `PiSessionHostModule.prompt`；伴读不额外设置单图字节上限，仍受现有传输帧及模型服务限制。
- 工具 = 扩展的页面工具（`read_page`、`get_annotations`，经同一连接反向请求 `page.tool`）+ 授予 `tools` 时向主窗口要的应用工具清单与 Skills 清单（`browser-bridge:tool-catalog`，与桌面对话 `getToolRegistryAgentTools` 同口径）；应用工具由主窗口渲染端的工具桥执行，没有主窗口时不可用。多页对比阅读不新增 `tabs` 权限：后台 `CompanionHub` 复用已连接内容脚本端口的 URL/标题登记提供 `pages.listOpen` 与 `pages.readExcerpt`（经 `pageTool` 触发目标页的 `read_excerpt`），选中至多 3 篇其他打开标签页的正文摘录并入本轮 `systemPrompt`。
- 审批跟随桌面的工具权限模式（手动 / 自动允许编辑 / 跳过确认）；等待项（审批、ask-question）经 `ai.run.event` 的 interactions 推给扩展，扩展经 `ai.run.approve` / `ai.run.answer` 提交。

## 消息渲染

- 扩展的对话与桌面同一套 `@tau/chat-ui`：`MessageView`（消息、思考、工具行按内容块原序）、`ToolCallBlock` / `ToolCallRow`、`MarkdownRenderer`（含代码块、公式、内容引用）、审批条 `ToolApprovalBar` 与提问卡（`src/interactions/`）。扩展从 `@tau/chat-ui/conversation` 引入，不带聊天容器与 `@tau/shared` 主入口。
- 交互件经 `configureToolInteractions` 登记的宿主读写等待项：桌面是 `desktopToolInteractionHost`（pi 会话交互快照），扩展是 `content/state/interactions.ts`（本页对话的等待项，按 toolCallId 对应）。
- 桌面专用的工具卡片（待办、日程、知识检索、改稿提案、插件自定义卡片）依赖桌面能力，扩展里退回通用工具行，行尾「在 Tau 中查看」经 `chat.open` 打开桌面的只读页 `browser-chat`（`features/browser-companion/pages/`），用桌面 `MessageItem` 呈现完整卡片。
- 内容脚本体积：代码高亮换成只带常用语言的 PrismLight（`src/content/prism-light.ts`，经别名接管）；KaTeX 字体作为扩展资源（`web_accessible_resources`），`@font-face` 注入页面文档。

## 数据

- 伴读闪卡卡组列表返回当前 `connectionId`；`flashcards.create` 必须携带同一连接身份，切库、重连或指定卡组失效时拒绝写入。

- 网页页面键由 `packages/shared/src/browser-companion/url.ts`（`normalizeWebPageUrl` / `inspectWebPageUrl`）提供单一事实源，桌面端与扩展共用：去掉 `#hash`、保守剥离明确的全局追踪参数（如 `utm_*`、`fbclid`、`gclid`、`spm_id_from`、`vd_source`、`chksm` 等）与少量站点级短名追踪参数（微信 `from/scene`、YouTube `si`、B 站 `buvid`、X `s/t`、知乎 `s_r`），保留所有业务与鉴权参数（如微信 `__biz/mid/idx/sn`、B 站 `p`、小红书 `xsec_token`）并按字典序稳定排序，不改写非根路径尾斜杠、`www.` 与协议。扩展本机（`url-norm.v1`）与桌面主库（按已打开库实例做一次幂等合并）自动将存量含追踪参数的旧记录合并到规范化键下，保留全部标注、草稿、自定义标题与谱系。
- 标注 = `excerpt` 表 `source_type = 'web'` 的摘录，`source_key` 为规范化页面键。页面索引 = `web_page` 表（每页一行：域名、网页标题 `page_title`、用户起的名 `custom_title`）；显示名 = `custom_title` 否则 `page_title`，`annotations.sync` 先记网页标题再以显示名写该页摘录的 `source_title`，改名时同步改写，Tau 里其余读 `source_title` 的地方（搜索、脉络、移动端）直接读到显示名；`note.save` 的来源段同样用显示名。`annotations.sync` 是整页快照语义（`ExcerptTable.syncSource` 按 external_id diff），写后补发 `excerpt:sync-web-page` 写事件，索引与脉络随之刷新。锚点为 `{quote:{exact,prefix,suffix}, position:{start,end}}`，颜色只收编辑器行内色板的五个色相 id（yellow/green/blue/purple/red）。
- 划线转卡片与同页标注同步按序执行。`annotations.toCard` 在当前资料库内读取已同步的摘录，准备引用、批注与带 `#tau-hl=<id>` 的出处链接。主进程在提交前复核资料库连接、摘录身份与正文，网页登记、建卡与 `excerpt_of` 谱系在同一事务内提交。页面详情返回每条划线的全部存活衍生卡片，标注徽章与动态展示最新一张。打开衍生卡片时校验资料库连接身份。
- 批量导出与笔记汇总按原文位置处理当前筛选结果，可离线使用。笔记追加经扩展后台按页面键写入 `note-pending:<页面键>`。笔记编辑器把队首批次转换成草稿，后台核对该批次，将草稿和剩余队列一起写入本机存储。
- 页面笔记 = 扩展本机按页保存的草稿（Tau 编辑器的原生节点，`note:<页面键>`），草稿期暂存的标签与置顶状态随 `note-meta:<页面键>` 一起保存在本机。`note.save` 把节点与可选 `tags` / `isTop` 交给 Tau（主进程 `assertContentNodes` 校验、2 MB 上限），新建卡片并在正文末尾附「来源：<网页标题>」链接段落，同一事务内登记 `web_page` 并写入 `entity_lineage(web-page → card, saved_from)`。在线时，笔记页与伴读库通过 `note.context`（含最近常用卡片标签联想）和 `library.notes` 读取 Tau 中存活的笔记卡片实现跨浏览器回显，已删卡片自动过滤并回写本机离线缓存；仅存过笔记卡片的网页同样进入伴读库页面列表。
- 整页剪藏由主进程管理任务与提交：`clip.targets` 签发绑定扩展实例的目标快照身份，图片上传和 `clip.start` 携带该身份；受理前校验原库与目标，受理后固定数据库连接及资源位置身份，切换活动库不改变写入目标。目标更新必须匹配当前 URL、实体种类与所属容器，父目录必须属于所选项目；草稿节点在任何实体创建前校验结构与大小。主窗口渲染端仅执行 Defuddle 提取、AI 转换及图片上传，正文和实体写入经主进程任务提交入口，提交前再次校验连接与目标存活，归档谱系与实体元数据一并写入原库。项目保留原生 `web_link`、`project_item(WebView)`、`web_clip` 和可选 `web_note`；文章、卡片沿用正文写入服务；Notebook 使用库内独立 Markdown 文件与规范路径，自动进入索引队列。索引中更新正常保存，待处理更新合并为最新版本，旧任务不能提交覆盖新版本的索引。
- 剪藏任务按唯一任务 ID 区分，终态仅发送一次；关闭网页不取消已经受理的桌面任务，重连通过目标查询中的任务快照恢复状态。主窗口重载或原连接失效时任务明确失败，不转写活动库。整页图片在浏览器会话中获取，逐图失败保留原链，不限制总张数；主进程验证单图字节预算及实际格式后交给 `uploadResource`，正文转换完成后只替换图片节点引用。归档列表、筛选、分页计数与站点统计共用存活端点查询，弱引用不使已删除目标继续显示为已剪藏。

- 对话按页面存放在 `browser-sessions/<页面键>/` 的 pi 会话文件中。`chat.history` 取最近一段，`chat.sessions` 按最近活动列出全部，标题取会话名或首条用户消息。`chat.session` 和 `chat.delete` 按文件头精确匹配会话 ID。运行登记覆盖 pi 宿主释放，删除在同一主进程同步检查运行状态并删除文件。
- 新建对话先在扩展生成草稿 ID，`ai.run.start` 用 `sessionMode: "create"` 发起首轮。桌面在结束事件中确认文件是否落盘，扩展确认后按页记下仍选中的会话。继续已有会话用 `sessionMode: "continue"`，目标缺失时桌面返回 `missingSession`，扩展清理旧历史并进入空对话。未声明 `sessionMode` 的旧扩展沿用首次发送与续聊共用入口的行为。
- 当前选择保存在 `chrome.storage.local` 的 `chat-session:<页面键>`。刷新优先读取该会话，读不到则显示最近一段。内容脚本按页面和选择版本校验异步结果。运行事件和交互归属原连接、原标签页，其他标签页查询只能得知运行中。原标签页离开后，同一扩展连接下的标签页可凭 `ai.run.state` 快照接回运行，后续事件按序号衔接。
- 扩展离线时标注照常写本机并记待同步，就绪后按页补发；Tau 是真相源，连上后以 Tau 为准重载。

## 页内实现要点

- 高亮用 CSS Custom Highlight API（不改页面 DOM）；`::highlight` 样式注入页面文档，命中靠 `caretPositionFromPoint` 比对 Range。
- 锚定：先按偏移精确核对，失败在全文按原文查找、以前后文相似度挑选；DOM 变化（800ms 防抖）与 URL 变化时重锚，找不到的标注标为「页面上找不到这段原文」而不删除。
- 正文提取：`article` / `main` 里文字最多的容器，取最内层段落级块按序编号；对话的 `[n]` 引用回链第 n 段。
- 样式：Tailwind v4 + `@tau/themes` 的 `tokens.css` 内联进 shadow root（`:root` 改写为 `:host`、rem 换算 px，`@property` 另注入页面文档）；主题族与明暗跟随 Tau（未连接时暖纸 + 系统明暗）。
- 页面笔记页签是扩展自己的页面 `note.html`（iframe，`web_accessible_resources`；伴读库的笔记抽屉嵌的是同一个页面）：Tau 编辑器在独立文档里运行（选区读取与浮层按普通页面工作，不受网页与 Shadow DOM 影响），只在打开该页签时加载。组件为基础集：段落、标题、列表与待办、引用、代码块、链接、分割线、行内格式与着色、下划线，斜杠菜单与格式工具条，粘贴 Markdown 自动转换（`src/note/kit.ts`）。草稿只由笔记页写入；内容脚本的摘录与「存为笔记」往待追加队列 `note-pending:<页面键>` 放 Markdown，笔记页转换成节点接到末尾。笔记页写草稿或存卡片时顺带记 `note-meta:<页面键>`（页面标题与时间），供伴读库的笔记汇总；连接状态与主题经后台写入的 `companion.status` 读取。
- 扩展页面经 `runtime.sendMessage`（`page-rpc`）调后台；后台按发送方页面路径（`extensionPageOf`：`/note.html`、`/library.html`、`/handoff.html`）只放行各自白名单里的方法（`EXTENSION_PAGE_METHODS`），内容脚本与别的扩展页面一律拒绝。
- 在线 PDF 入口不新增浏览器权限：后台启动时扫描已有标签页，并按 `tabs.onUpdated` / `onActivated` 的标签页代次维护 `handoff.html` 弹窗和 `PDF` 角标。普通网页图标直接联系内容脚本切换面板，不依赖 worker 内存中的端口登记；没有接收方时检查响应类型，非 HTML 页进入交接，扩展重载后的 HTML 页提示刷新。学术摘要页通过 `citation_pdf_url` 提供面板内的 PDF 入口。
- `pdf.import` 与 `video.import` 携带检查阶段的 `connectionId`，受理时固定资料库连接和位置身份，提交前复核同一连接与目标存活。PDF 副本由扩展后台完整编排下载和导入，逐块限制实际字节数（≤ 40 MB）并设置响应与下载截止时间；popup 关闭不取消已受理任务，本机状态只保留进度与结果，不保存文件字节。主进程校验 PDF 文件头，文件写入受库执行上下文保护，建档和流水同事务提交，失败清理未提交文件；成功后广播 PDF 集合变化。
- 视频交接复用已启用的 `pluginVideoRelay` 提供方或直链 `remote`。提供方启动、解析失败与确实没有匹配插件分别反馈，可重新检查；查重优先使用精确谱系，并比较结构化视频身份，B 站历史笔记按 `bvid + cid` 区分分 P，结果限制在匹配后应用。`video_note`、`project_item`、可选页面笔记及 `saved_from` 谱系同事务提交，并广播项目和父目录变化。PDF、视频与插件页的导航请求保留在主进程，主窗口宿主就绪后补拉，核对连接身份并确认消费，窗口加载或重载不丢请求。
- 含 `<video>` 的网页通过限定父窗口及来源的 `postMessage` 同步有限播放秒数。笔记支持一键 / `Alt+T` 插入时间链接，按编辑器链接操作保留旧链接边界，代码块后的时间戳进入段落；普通点击仅在相同业务页面就地 seek，⌘/Ctrl 点击保留外部打开。切入视频交接前等待笔记刷新确认，复制快照合并草稿和待追加摘录并保留本机原内容；存卡片只清理仍与提交快照相同的草稿，保存期间的新编辑继续保留。

- Esc 仲裁：页内浮层自建 LIFO 栈，无浮层时不拦截网页的 Esc；`⌥J`（manifest `commands`）与工具栏按钮切换面板。
- 站点防打扰与阅读偏好：分站点配置保存在 `chrome.storage.local` 的 `site-pref:<host>`（兼容旧 `hidden:<host>`），区分「隐藏悬浮球」与「暂停选区工具条」且双向可逆；全局阅读偏好保存在 `reading.prefs`（默认开启选区单键快捷键与正文大图悬停胶囊），经 `chrome.storage.onChanged` 在所有已打开标签页与伴读库「阅读偏好」页之间实时同步。
- 选区单键快捷键与正文大图交互：仅在选区工具条出现且焦点不在可编辑控件、无修饰键、非输入法组合态时响应单键（`1`–`5` 高亮、`N` 批注、`Q` 摘录、`A` 问 AI、`C` 转卡片、`Backspace`/`Delete` 删除）。正文大图悬停胶囊仅作用于正文容器内渲染尺寸 ≥ 220×140 的图片（260ms 悬停延迟），经后台 `image.fetch`（复用登录态）附带进对话或直接以 Markdown 摘录到页面笔记；开启站点防打扰时自动静默。
- 选区快答：解释 / 翻译这类短问在选区下方就地气泡回答，气泡底部「在面板继续」接入浮窗面板；整页提问与多轮对话都在面板里。
- 浮窗面板的对话页签顶部是会话条（`SessionNav`，独立会话条并入页签行，可查看全部），空对话时显示「最近聊过」两条。

## 伴读库

- 入口：面板 ⋯ 菜单「在伴读库中查看本页」（带上页面键 `library.html?page=`）、快捷键 `⌥⇧J`（manifest `commands` 的 `open-library`）。后台 `LibraryTab` 记住打开过的标签页，再次打开时切过去，关掉了就新开。
- 视图：页面（列表 + 详情，支持多选批量送入已有或新建 Notebook，经 `notebook.list` / `notebook.batchImport` 写入 Markdown 资源、触发索引入队并在 Tau 打开目标 Notebook）、全部标注（跨页按时间倒序）、笔记（本机草稿与已存卡片）、阅读偏好（全局快捷键/大图胶囊开关与分站点防打扰管理）；左栏按站点筛选。数据走 react-query：页面、站点、全部标注由 Tau 分页给出（`library.*`，每次至多 100 条，按 `web_page` LEFT JOIN 摘录聚合；列出还有标注、改过名或已剪藏归档的页面，支持按「已剪藏」筛选，并在详情页右栏展示真实归档记录供直达 Tau；只有本机笔记的页面由扩展在列表加载完后接在末尾「只有笔记」组）；单页标注经后台 `annotations.load`（与内容脚本同一份缓存与发件箱）。没有标题的页面显示「域名 + 路径」。
- 改名：点详情标题就地改，回车保存、Esc 取消、清空恢复网页标题；`library.rename` 写 `web_page.custom_title`（页面还没记录时新建，只有笔记的页面也能改名）并改写该页摘录的 `source_title`，补发摘录写事件；`note.save` 同样记下页面。
- 离线：页面列表、详情与全部标注退回本机 `ann:*` 缓存（只含在这个浏览器里看过的页面，同口径筛选排序），不能改名；站点筛选要连上 Tau。本机笔记与缓存随 `chrome.storage` 变化失效重取。
- 不在伴读库里删标注：打开着该页的标签页会以内存里的快照写回。

## 分发

- 上架应用商店之前经官网分发：用户下载 zip，在浏览器开发者模式下「加载未打包的扩展程序」。Chrome 在 Windows、macOS 上不允许安装商店以外的打包扩展（crx），只能走这条路；商店上架后上传的也是同一份 zip。
- `pnpm publish:extension`（`scripts/publish-extension.mjs`，规则在 `scripts/extension-release.mjs`）用 `wxt zip` 产出 `Tau-Companion-v<版本>-chrome.zip`，上传到 R2 的 `browser-extension/`（不可变缓存），再写同目录的 `latest.json`（`version`、`releaseDate`、`file`、`size`、`sha256`，`no-cache`）。版本号只在 `apps/browser-extension/package.json`，`wxt.config.ts` 不另写。操作步骤见[客户端构建与安装](/docs/guides/ops-client-build-install.md#浏览器扩展发布到-r2)。
- 官网页尾下载卡读取这份清单渲染扩展入口（`apps/website/build/release.ts` 的 `renderExtensionDownload`，访问首页时由 Pages Functions 实时注入）；清单 404 时不渲染，不影响安装包的下载按钮。
- 未打包扩展的 ID 由所在文件夹的路径决定：一个路径就是一个扩展实例，各自授权；没有自动更新，更新是把新文件覆盖进原文件夹后手动重新加载，换路径等于新实例，浏览器本地数据（笔记草稿、未同步标注、配对凭据）不随之迁移。
