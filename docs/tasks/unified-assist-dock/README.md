# 统一右侧栏（AssistDock）、主对话与静态工具底座

状态：进行中

目标：将全应用的伴读对话、卡片伴写与白板整理收口到唯一右侧栏 `AssistDock` 和唯一主对话 `main-chat`，把 PDF / 音视频 / 白板的动态作用域工具统一迁移为启动静态注册，根治切页与切换上下文导致的 LLM Prompt Cache 失效，并落地 PDF「左读右写卡片 / 左读右理白板」闭环。

---

## 一、背景与需求范围

### 1. 要解决的核心痛点

1. **右侧栏与对话分裂**：`PdfDetailView`、`VideoNoteView`、`AudioNoteView` 各自在页内维护独立右栏与 `useOwnAssist`，与壳层 `AssistDock`（`ChatDock` / `ContentDock` / `WebDock`）形态、宽度、交互栈割裂；PDF/音视频对话拆在 `pdf-chat` / `video-note-chat` / `audio-note-chat` 桶里，切页断片、全屏对话页查不到、跨文档无处归属，也无法复用主对话基建（放大全页、块预览、子 Agent、终端交互）。
2. **动态工具插拔导致 Prompt Cache 失效**：PDF（6 个）、视频（2 个）、音频（2 个）、白板（5 个）目前都在组件 `useEffect` 里按实例动态 `registerScopedTools` / `unregisterSource`；特别是白板切页或进出页面时，`useChatSending` 传给 `main-chat` 的 `toolScope` 变化，直接触发 `piChatSession` 销毁重建进程并击穿 KV Prompt Cache。同时 PDF「带入我的标注」目前拼在 `customSystemPrompt` 中，开关标注也会破坏系统提示前缀缓存。
3. **PDF 阅读后的沉淀断层**：用户反馈阅读 PDF 时不仅想写页边批注，还希望直接写卡片/笔记、在右侧开白板边读边整理，但不能因此为 PDF 私有化出第二套笔记或第二套白板。

### 2. 明确边界（做什么 / 不做什么）

- **纳入统一**：PDF 阅读页、视频笔记页、音频笔记页、独立白板页、卡片/文章页的右侧伴读交互、对话会话与静态工具。
- **保持独立**：Notebook（学习项目）本身是封闭多资料研究空间，自带项目 Markdown 目录作为 `cwd`，继续保留独立 `vibe-learning` scope 与其作用域工具，不硬合并。
- **暂缓不做**：PDF 内重度手写（Ink 压感/套索/笔刷）；自由手写推导由右侧 `WhiteboardDock` 承载，未来按需仅在 PDF 标记栏补标准 PDF 轻画笔/矩形。

---

## 二、已敲定的产品与架构决策

1. **四层内容归属（绝不新造 PDF 专属私有笔记表或专属白板）**：
   - 原页痕迹 → PDF 标注（高亮/下划线/区域截图/页边批注）；
   - 独立沉淀 → **关联文档**（直接复用 Tau 正文三类一等公民：**卡片 / 文章 / 项目文档**，不再像历史视频笔记那样先建私有 `*_note_item` 再手动转换）；
   - 空间整理 → 既有白板（多对多关联 PDF，不建 PDF 专属隐藏白板）；
   - 伴读交互 → 全应用唯一右侧栏 `AssistDock`（复用既有无边框 `ContentDock` 编辑器）。
   - **文档自动关联的 3 条途径**：① 在 PDF 内点 `+` 直接新建卡片 / 新建文章 / 新建项目文档或「关联已有文档」→ 自动写 `entity_lineage`；② 划词/框选点「转为卡片」或导出「生成图文文章」→ 自动写 `entity_lineage`；③ 右侧开着任意卡片/文章/项目文档时，在左侧 PDF 点「摘入右侧」插入 `:pdfref` → 自动纳入关联反查。
2. **全局顶栏零新增按钮**：`Titlebar.tsx` 保持原有纯图标组（`搜索 ⌘K`、`知识地图`、`AI 对话 ⌘J`、`明暗切换`）。PDF 的「关联笔记 / 关联白板」入口放在 PDF 左面板「关联」页签与 PDF 底部悬浮 HUD 的两个纯图标按钮中。
3. **取消「当前文档 | 全局」模式切换，采用单对话 + 上下文胶囊**：
   - 不向用户暴露“单篇模式 vs 全局模式”的二元切换；
   - `ChatDock` 输入框上方自动附着当前打开页面的上下文胶囊（如 `Attention Is All You Need · P4 ×`，PDF 有标注时旁置 `带入标注 (N)`），点 `×` 即可本轮移出；
   - 让用户一眼找到本文档关联历史对话的 3 个自然入口：
     1. PDF 左面板「关联」页签第一组 **`关联对话 (N)`**（与 **`关联文档`**（含卡片/文章/项目文档）、**`关联白板`** 并列，点击直接切到右侧 `ChatDock` 续聊，点 `+` 围绕本 PDF 新开对话）；
     2. 右侧 `ChatDock` 顶栏下方**克制续接提示条**：仅当用户当前正停在一条与本 PDF 无关的对话、且本文档存在关联历史对话时显示一行 `本文档有 N 条历史对话 · [切到最近一条] · [全部 ▾] ×`，切过去后自动消失；
     3. `ChatDock` 顶部会话标题下拉菜单自动置顶「与当前文档相关」分组。
4. **会话彻底归并进 `main-chat` + 复用既有 `entity_lineage`**：
   - `pdf-chat` / `video-note-chat` / `audio-note-chat` 的 JSONL 文件原本就和 `main-chat` 同目录存储，差异仅在 `chat_session.scope` 字段；
   - 经幂等数据库迁移，把存量旧 `pdf-chat` / `video-note-chat` / `audio-note-chat` 行先补写 `entity_lineage`（`discussed_in`），再原地改为 `scope = 'main-chat', domain_ref = NULL`（JSONL 文件不动、零丢失、前端不留历史分桶兼容代码）；
   - 新对话附带 PDF / 音视频发送时，幂等写入 `entity_lineage`（`src: { kind: "pdf" | "video-note" | "audio-note", id }` → `dst: { kind: "chat-session", id }`, `relation: "discussed_in"`），天然支持一条对话多对多关联多份资料，不改 SQL 表结构。
5. **所有领域工具按 `MCP_PROVIDERS` 静态注册，动态状态全走 `getTurnContext`**：
   - `pdf-tools`（4 个只读工具）、`media-note-tools`（2 个只读工具）、`whiteboard-tools`（5 个读写工具，路由到运行时活跃白板宿主池）全部随 `MCP_PROVIDERS` 在启动时注册一次，永不插拔；
   - 当前页元信息、选区引用、PDF「带入我的标注」、音视频时间戳全部走既有 `getTurnContext` 注入当轮 user 消息，系统提示整场锁定，KV Prompt Cache 0 失效。

---

## 三、目标架构与核心接口

```mermaid
flowchart TD
    subgraph Pages["主窗口内容页"]
        PDF["PdfDetailView"]
        VID["VideoNoteView"]
        AUD["AudioNoteView"]
        WB["WhiteboardDetailView"]
        OTH["卡片 / 文章 / 首页"]
    end

    subgraph Bridges["渲染端运行时桥 (不触碰 toolRegistry)"]
        PCTX["ActivePageChatContextStore\n当前页上下文 + getTurnContext + 引用跳转"]
        WBH["ActiveWhiteboardHostRegistry\n活跃白板句柄池 (target -> host)"]
        DTGT["ActiveDockTargetStore\n当前右栏编辑目标 (ContentDock / WhiteboardDock)"]
    end

    subgraph StaticTools["启动一次性静态注册 (MCP_PROVIDERS)"]
        T_PDF["pdf-tools (4 Read)"]
        T_MED["media-note-tools (2 Read)"]
        T_WB["whiteboard-tools (3 Read + 2 Write)"]
        T_EX["既有 card / article / content-edit / context 等"]
    end

    subgraph Dock["全应用唯一右侧栏 AssistDock (单历史栈)"]
        D_CHAT["ChatDock (唯一 main-chat)\n上下文胶囊 + 续接提示条 + 分组下拉"]
        D_NOTE["ContentDock (既有)\n卡片 / 文章伴写"]
        D_WB["WhiteboardDock (新增)\n宽分屏白板"]
    end

    PDF & VID & AUD & OTH -->|"注册页面上下文"| PCTX
    WB & D_WB -->|"注册/释放活跃白板句柄"| WBH
    D_NOTE & D_WB -->|"上报当前右栏编辑目标"| DTGT
    D_CHAT -->|"发送轮次读取 getTurnContext"| PCTX
    D_CHAT -->|"工具全集永不变"| StaticTools
    T_WB -->|"按 target / 活跃句柄路由"| WBH
    PDF -.->|"按 DTGT 自适应: 问 AI / 摘入笔记 / 直落白板"| Dock
    Dock -.->|"点击 :pdfref / 时间戳回跳"| PCTX
```

### 1. 静态工具集清单（新增 3 个 Provider 接入 `MCP_PROVIDERS`）

| Provider           | 工具名                                |  风险   | 参数与职责                                                                                                                |
| :----------------- | :------------------------------------ | :-----: | :------------------------------------------------------------------------------------------------------------------------ |
| `pdf-tools`        | `search_pdf`                          | `read`  | `{ pdfId, query, limit? }` — 按必填 `pdfId` 检索单篇 PDF，返回含来源 `pdfId` 的 `:pdfref`                                 |
| `pdf-tools`        | `read_pdf_pages`                      | `read`  | `{ pdfId, startPage, endPage }` — 按页范围读取正文                                                                        |
| `pdf-tools`        | `get_pdf_structure`                   | `read`  | `{ pdfId, include?: ("info"\|"outline"\|"bookmarks")[] }` — 合并原 info / outline / bookmarks，单次调用拿齐               |
| `pdf-tools`        | `get_pdf_annotations`                 | `read`  | `{ pdfId, color?, hasNote? }` — 读取高亮、区域截图与批注                                                                  |
| `media-note-tools` | `search_media_transcript`             | `read`  | `{ media: "video"\|"audio", noteId, query, limit? }` — 统一检索音视频转录与说话人                                         |
| `media-note-tools` | `read_media_transcript_range`         | `read`  | `{ media: "video"\|"audio", noteId, startTime, endTime, paddingSeconds? }` — 按毫秒范围扩读上下文                         |
| `whiteboard-tools` | `get_whiteboard_context`              | `read`  | `{}` — 定位当前活跃白板宿主并签发带宿主绑定的 `target` 句柄；无活跃白板返回 `{ ok: false, code: "NO_ACTIVE_WHITEBOARD" }` |
| `whiteboard-tools` | `read_whiteboard_elements`            | `read`  | 原契约不变，按 `target` 路由到对应存活宿主                                                                                |
| `whiteboard-tools` | `apply_whiteboard_operations`         | `write` | 原契约不变，按 `target` 路由并复核 `databaseName` / `pageId` / `lifetime`                                                 |
| `whiteboard-tools` | `read_whiteboard_mindmap`             | `read`  | 原契约不变，按 `target` 路由                                                                                              |
| `whiteboard-tools` | `apply_whiteboard_mindmap_operations` | `write` | 原契约不变，按 `target` 路由                                                                                              |

### 2. 核心运行时接口

- **`ActiveWhiteboardHostRegistry`**（重构 `apps/desktop/src/services/whiteboard-documents/agent-scope.ts`）：
  - `registerActiveWhiteboardHost(host)`：在 `DocumentBoardCanvas` 挂载/切页时注册 `{ hostId, documentId, pageId, databaseName, lifetime, executors }`，卸载/切页时 `abort(lifetime)` 并清理该 `hostId` 签发的所有 `target` 映射。
  - `executeWhiteboardTool(toolName, args, ctx)`：`get_whiteboard_context` 在同库存活宿主中优先取 `priority` 较高者，平级取最后登记者；其余工具按 `args.target` 精确找回原宿主，失效保留既有错误与取消标记。阶段 3 接入 `WhiteboardDock` 时显式指定优先级，阶段 1 不引入聚焦追踪。
- **`ActivePageChatContextStore`**（新增 `apps/desktop/src/services/active-page-chat-context.ts`）：
  - 页面经 `useActivePageChatContext(descriptor)` 注册 `{ entityKey, lineageNode, kind, title, badgeLabel, beforeSend, buildTurnContext, pdfAnnotations, statusHint, onNavigateRef }`；
  - 对外提供 `openChatWithQuote(pending, source)` 供 PDF 选区与轻量气泡直接唤起 `AssistDock -> ChatDock` 并注入待发引用。
- **`Lineage` 扩展**（`apps/desktop/src/entity/lineage.ts` 与主进程 `lineage` 查询）：
  - `LineageNode` 增补 `{ kind: "pdf"; id: number }` 与 `{ kind: "whiteboard"; id: number }`（均走 `entity_lineage` 既有 `TEXT` 列，零 SQL schema 变更）；
  - 暴露按源实体反查关联目标（`findLineageDst(src, relation, dstKind)`）与按 PDF 聚合「关联对话 / 关联卡片与文章 / 关联白板」的查询接口。

---

## 四、分阶段实施计划

### 阶段 1：静态工具底座与白板 `scoped` 彻底清理

**目标**：为 PDF / 音视频 / 白板新增静态 `MCP_PROVIDERS`，移除白板动态 `registerScopedTools` 与主对话的白板作用域切换，消除白板切页与进出页面造成的 Prompt Cache 失效与宿主重建。PDF / 音视频旧页面对话的作用域工具保留至阶段 2，同名时覆盖全局版本。

**改动清单**：

- 新增：
  - `apps/desktop/src/mcp/providers/pdf-tools.ts`（4 个无状态 PDF 只读工具，复用 `commands/pdf.ts` 并按 `context.databaseName` 绑定命令）
  - `apps/desktop/src/mcp/providers/media-note-tools.ts`（2 个无状态音视频转录工具，统一视频/音频分支）
  - `apps/desktop/src/mcp/providers/whiteboard-tools.ts`（5 个静态白板工具壳，路由至 `ActiveWhiteboardHostRegistry`）
- 修改：
  - `apps/desktop/src/mcp/providers/index.ts`：注册上述 3 个 Provider
  - `apps/desktop/src/services/whiteboard-documents/agent-scope.ts`：升级为 `ActiveWhiteboardHostRegistry`（维护活跃宿主与 `target -> hostId` 映射）
  - `apps/desktop/src/features/whiteboards/components/DocumentBoardCanvas.tsx`：改为调用 `registerActiveWhiteboardHost`，移除 `toolRegistry.registerScopedTools` / `unregisterSource`
  - `apps/desktop/src/components/ChatSidebar/hooks/useChatSending.ts`、`apps/desktop/src/features/chat/components/QuickChatInput.tsx`：移除 `currentWhiteboardToolScope()` 动态切换 `toolScope`
  - `apps/desktop/src/features/mcp/scopedToolCatalog.ts`：仅保留 `scoped-vibe-learning`（PDF / 音视频工具自动出现在标准 MCP 内置工具列表）
  - `apps/desktop/src/utils/pdfCitation.ts`：构造 `:pdfref` 时可携带来源 `pdfId`，保持旧引用格式兼容；统一来源解析与跨 PDF 跳转在阶段 2 接入
- 架构同步：在本阶段更新 `docs/architecture/desktop/ai-chat.md` 与 `whiteboard.md` 中的静态工具装配、作用域共存及白板宿主生命周期事实。
- 测试与验证：
  - 新增 `pdf-tools` / `media-note-tools` / `whiteboard-tools` 路由与句柄失效边界测试；
  - 更新受影响的 `DocumentBoardCanvas.test.tsx`、`drag-realtime.test.tsx` 等既有白板测试；
  - 运行 `tsc --noEmit`、目标 `vitest`、`vite build`、`check:desktop-startup`。

---

### 阶段 2：唯一 `AssistDock -> ChatDock` 统一改造与旧会话无损归并

**目标**：所有阅读页（PDF / 视频笔记 / 音频笔记）统一使用壳层唯一的 `AssistDock -> ChatDock` 和 `main-chat`；完成存量旧会话原地归并；彻底退役重复的 `*ChatPanel` 右栏外壳与 `useOwnAssist`。

**改动清单**：

- 后端 / 数据层：
  - `apps/desktop/src/entity/lineage.ts` 与主进程 `lineage` 校验白名单：补齐 `pdf` / `whiteboard` 节点类型及按实体反查接口（`lineage:find-dst` / `lineage:find-src` 及关联会话查询）
  - 主进程开库幂等迁移（`apps/desktop/src-electron/main/modules/database.ts` / 迁移模块）：单事务把存量 `chat_session` 中 `scope IN ('pdf-chat', 'video-note-chat', 'audio-note-chat')` 的行写入 `entity_lineage (discussed_in)` 并原地更新为 `scope = 'main-chat', domain_ref = NULL`（JSONL 文件不动）
  - 调整 `pdf-delete-cleanup` / `project-video-note-delete`：删除文档时清理 `entity_lineage` 关联，不误删用户跨文档的 `main-chat` 会话
- 渲染层公共底座：
  - 新增 `apps/desktop/src/services/active-page-chat-context.ts`（`ActivePageChatContextStore`、`useActivePageChatContext`、`openChatWithQuote`）
  - 改造 `apps/desktop/src/components/RightChatSidebar/index.tsx` 与 `apps/desktop/src/components/ChatDropdownSelector/`：
    - 输入框上方展示当前页上下文胶囊（默认附着，可一键 `×` 移出）+ PDF 场景下的「带入标注」胶囊（走 `getTurnContext`，0 破缓存）+ 待发引用 chip；
    - 顶栏下方在「当前会话与当前文档无关且文档有历史关联对话」时展示单行克制续接提示条；
    - 会话下拉菜单按「与当前文档相关 / 最近对话」自动分组；
    - 发送或排队前捕获 `ChatSubmission`（原始输入、合并引用、页面隐藏上下文、资料库连接、目标会话、引用序号）；排队只交接引用，模型受理后才按捕获身份写入 `discussed_in`，失败保留原始输入和引用；
    - 引用保存来源文档，切页不改归属，切库清理并拒绝旧库引用；替换引用后旧回执不能消费新引用；纯截图可直接发送；
  - 改造 `apps/desktop/src/components/ChatUI/useChatMarkdownComponents.tsx`：统一渲染 `:pdfref`（优先页内跳页闪烁，否则跨页打开目标 PDF 并定位）；无来源旧引用只在会话 PDF 来源唯一时定位，无法确定时明确提示
- 页面接入与退役清理：
  - `apps/desktop/src/features/pdfs/views/PdfDetailView.tsx`：接入 `useActivePageChatContext`，移除纸内 `PdfChatPanel` 右栏、`chatWidth` 与 `useOwnAssist`；
  - `apps/desktop/src/features/projects/components/ProjectView/VideoNoteView/index.tsx`、`AudioNoteView/index.tsx`：接入 `useActivePageChatContext`，移除各自右栏与 `useOwnAssist`；
  - 消费者清零复核（`rg`）后删除 `PdfChatPanel.tsx`、`usePdfChatTools.ts`、`VideoNoteChatPanel.tsx`、`useVideoNoteChat.ts`、`apps/desktop/src/app/assistOwner.ts` 及 `assistStack.ts` 中的 `PAGE_CHAT_ENTRY`；`Titlebar.tsx` 的 `AssistToggle` 在所有非对话页统一常显。
- 迁移失败边界：归并在所有开库模式中作为连接前置步骤执行。缺失血缘表由 schema 修复；非法十进制归属或中途写入失败整批回滚，错误向开库界面传播，原行、归属与 JSONL 原样保留供修复重试。
- 页面生命周期：上下文按实例登记，嵌入音视频抽屉在打开期间优先，关闭后恢复底层页面；PDF 路由定位消费后移除，恢复保活页不重复跳转；旧搜索和通知 `chatId` 交给主对话。
- 测试与验证：
  - 新增主进程旧会话原地归并迁移单测（含幂等重复执行与 JSONL 保持不变断言）；
  - 新增 `ActivePageChatContext` + `getTurnContext` 注入与跨页 `:pdfref` 跳转测试；
  - 更新 `assistStack` / `ChatContainer.behavior` 相关既有测试；
  - 运行 `tsc --noEmit`、相关 `vitest`、`vite build`、`check:desktop-startup`。

---

### 阶段 3：PDF 伴写卡片（`ContentDock`）与伴理白板（`WhiteboardDock`）闭环

**目标**：在同一套 `AssistDock` 栈上打通 PDF「左读右写卡片」与「左读右理白板」，实现左摘右落与点击节点回跳原页。

**改动清单**：

- `AssistDock` 宽分屏能力：
  - `apps/desktop/src/app/assistViews.ts`、`apps/desktop/src/app/AssistDock.tsx`、`apps/desktop/src/app/shellStore.ts`：`AssistViewDefinition` 支持可选 `defaultWidthRatio` / `maxWidthRatio`（供白板视图默认 50%、最大 60% 宽分屏，切回普通视图恢复原栏宽）
- `ActiveDockTargetStore` + `ContentDock` 伴写联动：
  - `apps/desktop/src/features/content-dock/components/ContentDock.tsx`：挂载时上报当前编辑中的卡片/文章目标与插入接口（插入带 `:pdfref` 页码回链的引用块或区域截图，复用现有编辑器事务与撤销栈）
  - `apps/desktop/src/services/material-to-card.ts`：PDF 场景「转为卡片」的 toast「打开」支持在 `ContentDock` 侧栏打开而非跳离 PDF
- 新增全局 `WhiteboardDock`：
  - 新增 `apps/desktop/src/features/whiteboards/assist/whiteboard.assist.tsx`（`defineAssistView({ id: "whiteboard", ... })`，复用 `DocumentBoardCanvas`）及 `openWhiteboardInDock`
  - 支持在右侧直接插入 PDF 摘录卡 / 截图节点（带 `pdfId` + `page` + `rect` 来源信息），点击节点优先触发左侧已打开 PDF 跳页闪烁，否则导航打开对应 PDF
- PDF 侧入口与浮条智能适配：
  - `apps/desktop/src/features/pdfs/reader/components/LeftPanel.tsx`：新增「关联」页签，统一展示 `关联对话` / `关联文档`（卡片、文章、项目文档） / `关联白板`；其中「关联文档」的 `+` 展开清晰四项菜单：`新建卡片`、`新建文章`、`新建项目文档…`（复用 `InsertNoteToTreeModal`）、`关联已有文档…`，点击直接创建真实实体并在无边框 `ContentDock` 打开，无需二次手动转换
  - `apps/desktop/src/features/pdfs/reader/components/Hud.tsx`：末尾新增「关联文档」与「关联白板」两个纯图标按钮（带数量角标与快捷菜单），左面板收起时仍可一步直达
  - `apps/desktop/src/features/pdfs/reader/components/FloatToolbar.tsx` & `ReaderLayout.tsx`：订阅 `ActiveDockTargetStore`，右侧开着 `ContentDock` 时浮条高亮主按钮 `摘入「标题…」`，右侧开着 `WhiteboardDock` 时「放到白板」升级为免弹窗的 `直落右侧白板`
- 文档与官网同步（收尾）：
  - 各阶段随实际变化同步对应架构文档，本阶段更新右侧栏与白板联动新增的架构事实；
  - 同步 `apps/website/content/docs/reading.md`；
  - 按 [任务收尾规则](/docs/tasks/README.md) 退役本任务目录。

---

## 五、实施进度

- [x] **阶段 1**：静态工具底座（`pdf-tools` / `media-note-tools` / `whiteboard-tools`）与白板 `scoped` 清理
- [x] **阶段 2**：唯一 `AssistDock -> ChatDock` 统一改造、旧会话原地归并、`useOwnAssist` 退役
- [ ] **阶段 3**：PDF 关联页签/HUD、`ContentDock` 伴写联动与 `WhiteboardDock` 宽分屏联动
- [ ] **收尾**：核对架构与官网文档、全链路验证、任务目录退役

---

## 六、验证清单

每阶段完成均需通过对应检查：

- `pnpm --fail-if-no-match --filter desktop exec tsc --noEmit`
- 对应模块 `pnpm --fail-if-no-match --filter desktop exec vitest run <paths>`
- `pnpm --fail-if-no-match --filter desktop exec vite build --configLoader runner`
- `pnpm -w check:desktop-startup`
- `pnpm check:docs`（文档变动时）及 `pnpm --filter @tau/website test`（阶段 3 官网同步时）

### 阶段 1 验证结果

- `tsc --noEmit` 与 `vite build --configLoader runner` 通过。
- `static-domain-tools.test.ts`、`DocumentBoardCanvas.test.tsx`、`mindmap-agent.test.ts` 共 37 项通过；保留 1 项环境门控的数据库重连压力用例未运行。覆盖转录区间越界、导图取消标记、真实命令绑定的跨库读取、Activity 隐藏与恢复、并发取句柄及宿主释放后的迟到返回。
- 本次文件的 lint 与格式检查通过；白板组件测试文件保留既有 lint 警告。
- `pnpm test:quality` 的 103 项检查通过；文档、白板、数据库与桌面启动边界检查通过。

### 阶段 2 验证结果

- 桌面 `tsc --noEmit`、本次文件 lint 与格式检查通过；lint 保留既有警告。
- 桌面 11 个定向测试文件共 134 项通过，共享聊天组件 3 项通过。覆盖真实 JSONL 字节保持、幂等归并、异常归属与中途失败回滚、缺表补齐、引用替换与拒绝恢复、原库原会话血缘、队列上下文快照、胶囊移出、Activity 隐藏恢复、抽屉优先级、PDF 旧来源解析和一次性跳转。实际发送验证切页与标注筛选不重建会话，系统提示内容与工具清单保持稳定。
- 桌面 Vite 构建与生产入口启动验证通过；桌面启动、数据库、白板边界及 schema 对账通过。
- `check:docs` 通过，保留一项与本任务无关的过期 notes 警告；官网 74 项单测与 5 项发布验证通过。阅读、对话、音视频使用文档及对应架构事实已同步。
- `video-note-delete-cleanup.test.ts` 的既有 `contentCount === 0` 失败不属于本次改动；本次未扩大到正文延迟释放行为。
