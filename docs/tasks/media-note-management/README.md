# 桌面端音视频笔记管理

> 状态：一期与进阶 6 项均已实现并完成类型/契约验证，待客户端验收 · 一期设计稿：[mockup.html](./mockup.html) · 进阶 6 项设计稿：[mockup-enhancements.html](./mockup-enhancements.html) · 参照设计：[桌面端 PDF 管理增强](/docs/tasks/pdf-management/README.md)

**一句话目标**：为桌面端建立独立的一级「音视频」管理模块（覆盖本地/远程/在线插件视频、本地/远程音频与实时录音），补齐层级标签、观看/收听状态、批量整理、轻量元数据与多源导入，点击条目直接进入与项目内一致的视频/音频笔记详情视图。

---

## 1. 可行性结论与待确认决策

### 1.1 可行性结论

**完全可行，且可高度复用现有底座与详情视图。**

- **数据层已独立**：视频笔记（`video_notes` + `video_note_item`）与音频笔记（`audio_note_sources` + `audio_note_entries`）已在 [10_core.sql](/packages/db-schema/schema/main/10_core.sql) 中独立建表，笔记正文复用共用 `contents.id`（带引用计数），时间戳与截图已具备稳定的跨文档引用身份（见 [视频笔记共享](/docs/tasks/video-note-sharing/README.md)）。
- **详情视图已接近就绪**：
  - 音频已具备独立详情页 [audio-note-detail.page.tsx](/apps/desktop/src/features/projects/pages/audio-note-detail.page.tsx) 与 [AudioNoteDetailView.tsx](/apps/desktop/src/features/projects/views/AudioNoteDetailView.tsx)（`pageKey="audio-note-detail"` 跳过项目树联动）。
  - 视频详情组件 [VideoNoteView](/apps/desktop/src/features/projects/components/ProjectView/VideoNoteView/index.tsx) 对 `ProjectContext` 的依赖极轻（仅标题兜底与项目树自动折叠），抽离 `pageKey` 即可推出独立 `video-note-detail.page.tsx`，与项目内保持同一套播放器、转写稿、多笔记 Tab、时间戳引用与 AI 助手体验。
- **真正需要补齐的核心工程项**：双表轻量管理字段扩展、项目项删除语义与 PDF 对齐（从级联删实体改为仅解绑引用）、独立库视图与侧栏标签树、跨文档视频跳转兜底。

### 1.2 待用户确认的 4 项决策

1. **一级入口命名与归组**：默认放在侧栏 `learning` 组（紧邻 PDF），入口名建议「音视频」或「音视频笔记」；功能开关归入 `learning` 预设。是否确认？
2. **项目内删除语义（关键）**：当前从项目删除音视频条目会直接级联删除底层音视频与笔记。升级为独立管理库后，建议与 PDF 一致：**从项目移除仅解除关联、保留库内资产与笔记；彻底删除统一在音视频库内经影响提示确认执行**。是否确认？
3. **存量项目/白板音视频归口**：库内是否默认自动收纳当前所有未删除的 `video_notes` 与 `audio_note_sources`（并回填其来源项目标题）？默认建议**是**（零迁移流失，可在卡片/信息弹窗查看关联项目）。
4. **自动完播阈值**：半自动状态机拟采用「打开播放 → 在看/在听；播放进度 ≥ 92%（或已播至结尾 30 秒内）→ 已看完/已听完」，支持 Toast 一键撤回；仅实际播放后自动完成，短媒体只按比例判定，撤回后离开完成区间前不再次自动完成。

---

## 2. 现有基线与架构约束

1. **保持双表不动，查询与 UI 层统一投影**：
   - `video_notes` 与 `audio_note_sources` 已有独立的索引队列、来源解析、音频波形峰值缓存与 `ContentIdentityTable` 绑定，**不合并表、不重命名表**。
   - 严禁复用 [legacy-tables.json](/packages/db-schema/src/legacy-tables.json) 中登记的退役表名（`audio_notes`、`audio_note_item`、`podcasts`）。
2. **保护 `update_time` 并发哨兵**：
   - [video-note.ts](/apps/desktop/src-electron/main/modules/tables/video-note.ts) 的字幕导入使用 `update_time` 做乐观并发校验。修改标签、观看状态、元数据、播放进度与封面时**严禁触碰 `update_time`**（与 `pdf-meta.ts` 保持同一规范）。
3. **解除项目删除级联耦合**：
   - [project.ts](/apps/desktop/src-electron/main/modules/tables/project.ts) 的 `cleanupDeletedItem` 当前对 `VideoNote` 与 `AudioNote` 直接执行底层硬删。必须改为只删 `project_item` 行，并扩展 [video-source.ts](/apps/desktop/src-electron/main/modules/tables/video-source.ts) 的删除影响评估以覆盖音频与关联项目计数。
4. **标题单源化与存量回填**：
   - 目前标题主要存在 `project_item.title` 或在线插件 `meta_info.title`。新增实体层 `title` 列并在迁移中按 `project_item.title → meta_info.title → 文件名` 幂等回填；同时 `video_notes` 已有 `summary`（AI 摘要），用户一句话备注列命名为 `memo` 避免冲突。
5. **跨文档跳转与多端协作衔接**：
   - [openVideoPage.ts](/apps/desktop/src/editor-extensions/video-ref/openVideoPage.ts) 当前在视频不属于任何项目（`place === null`）时按「已删除」处理，需改为打开独立 `video-note-detail` 页（与音频对齐）。
   - 在线批量导入直接衔接 [在线视频批量添加](/docs/architecture/desktop/plugins.md) 能力；来源丢失恢复衔接 [视频笔记共享](/docs/tasks/video-note-sharing/README.md) 契约。

---

## 3. 信息架构与交互设计

遵循 [个人偏好](/docs/preferences.md) 与暖纸视觉语言，结构与 PDF 管理保持家族一致：

- **一整张纸，不做双层侧栏**：层级标签树直接挂载在全局左侧栏「音视频」展开子节点下（支持 `技术/前端` 路径层级、拖拽移入、行内右键重命名与删除级联）；不做第二列内嵌侧栏，不做常驻右侧检查器。
- **顶部收紧与低饱和过滤**：
  - 标题行：当前视图标题 + 条目数；右侧单一主 CTA「添加 / 录音」（下拉含本地文件、文件夹导入、在线链接/合集、立即录音）。
  - 筛选行：媒体类型分段（`全部` / `视频` / `音频`）+ 状态 Chips（`全部` / `未看` / `在看` / `已看` / `归档`）+ 轻量「无笔记」开关；右侧搜索框、排序下拉与浏览/列表视图切换。
- **继续观看/收听轻量条**：在「全部」视图且存在进行中条目时，纸面顶部以单行紧凑卡片展示最近 1–3 条在看/在听条目（含真实进度与上次位置），一键续播。
- **两种视图各司其职**：
  - **浏览视图**：干净大卡片，**卡片表面不堆标签**。视频卡采用 16:9 封面帧（无封面回退纸感占位）+ 底部极细播放进度条 + 时长角标 + 来源图标；音频卡采用紧凑真实峰值波形缩略条 + 时长/说话人信息；下方仅 2 行标题 + 副行（作者/系列 · 笔记数 · 关联项目小标）；悬停轻展示快捷菜单与勾选框。
  - **列表视图**：高密度表格式清单，适合大批量整理；列含勾选框、类型+标题（含转写/缺失轻提示）、来源、时长、进度、标签（最多 2 枚 + `+N`）、状态、笔记数、更新时间。
- **批量整理**：勾选 1 条以上时，筛选行原地切换为批量操作条（改标签、改状态、批量转写、加入项目、删除）；支持 `Shift` 连选、`⌘A` 全选、`Esc` 逐层退出。
- **详情视图与项目内完全一致**：
  - 顶栏面包屑返回音视频库，紧邻展示轻量状态胶囊（点击切换状态/打开标签/打开信息弹窗）与「所属项目」跳转徽章。
  - **视频详情**：16:9 画面 + 画面下方独立暖纸控制栏（播放/暂停、带章节刻度和笔记标记的进度条、倍速、字幕、清晰度、截图、音量），下方为同步滚动转写稿（说话人标识、点击跳转、一键摘录/问 AI）；右侧为多笔记 Tab + 时间戳/截图工具栏 + 正文编辑器；AI 对话侧栏按需停靠展开。
  - **音频详情 / 实时录音**：真实峰值波形轨道（支持点击寻址、跳过静音、±15s、倍速与笔记时间戳锚点）；录音中态直接复用同一舞台，顶部展示柔和脉动录音条与实时波形，录音过程中即可在右侧记笔记与打点，结束录音后无缝转为可回放波形与转写。
- **半自动状态机**：

```mermaid
stateDiagram-v2
    [*] --> unwatched: 导入 / 添加 / 录音保存
    unwatched --> watching: 打开详情并播放
    watching --> done: 进度 >= 92% 或距结尾 <= 30s (Toast 可撤回)
    unwatched --> done: 手动标记已看/已听
    watching --> unwatched: 手动重置未看
    done --> watching: 手动改为在看 (重看不会自动回退)
    unwatched --> archived: 归档
    watching --> archived: 归档
    done --> archived: 归档
    archived --> watching: 取消归档 (恢复先前状态，默认在看)
```

---

## 4. 数据模型与 Schema 变更

严格遵循 [数据库变更开发手册](/docs/guides/db-change-manual.md)，仅在 `packages/db-schema/schema/main/10_core.sql` 为两张现有表做向后兼容的增量列扩展（所有新列均带安全默认值）：

```sql
-- 1) video_notes 新增管理列（注意避开已有 summary AI 摘要列）
ALTER TABLE video_notes ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE video_notes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE video_notes ADD COLUMN watch_status TEXT NOT NULL DEFAULT 'unwatched';
ALTER TABLE video_notes ADD COLUMN prev_watch_status TEXT NOT NULL DEFAULT 'watching';
ALTER TABLE video_notes ADD COLUMN auto_complete_suppressed INTEGER NOT NULL DEFAULT 0 CHECK(auto_complete_suppressed IN (0,1));
ALTER TABLE video_notes ADD COLUMN author TEXT NOT NULL DEFAULT '';
ALTER TABLE video_notes ADD COLUMN venue TEXT NOT NULL DEFAULT '';
ALTER TABLE video_notes ADD COLUMN memo TEXT NOT NULL DEFAULT '';
ALTER TABLE video_notes ADD COLUMN duration_ms INTEGER;
ALTER TABLE video_notes ADD COLUMN last_position_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE video_notes ADD COLUMN last_open_time INTEGER;
ALTER TABLE video_notes ADD COLUMN cover_path TEXT NOT NULL DEFAULT '';
ALTER TABLE video_notes ADD COLUMN content_hash TEXT NOT NULL DEFAULT '';

-- 2) audio_note_sources 新增管理列（duration_ms 已存在，不重复添加）
ALTER TABLE audio_note_sources ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE audio_note_sources ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE audio_note_sources ADD COLUMN watch_status TEXT NOT NULL DEFAULT 'unwatched';
ALTER TABLE audio_note_sources ADD COLUMN prev_watch_status TEXT NOT NULL DEFAULT 'watching';
ALTER TABLE audio_note_sources ADD COLUMN auto_complete_suppressed INTEGER NOT NULL DEFAULT 0 CHECK(auto_complete_suppressed IN (0,1));
ALTER TABLE audio_note_sources ADD COLUMN author TEXT NOT NULL DEFAULT '';
ALTER TABLE audio_note_sources ADD COLUMN venue TEXT NOT NULL DEFAULT '';
ALTER TABLE audio_note_sources ADD COLUMN memo TEXT NOT NULL DEFAULT '';
ALTER TABLE audio_note_sources ADD COLUMN last_position_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE audio_note_sources ADD COLUMN last_open_time INTEGER;
ALTER TABLE audio_note_sources ADD COLUMN content_hash TEXT NOT NULL DEFAULT '';
```

- **索引**：在 `video_notes(watch_status, last_open_time)`、`video_notes(content_hash)`、`audio_note_sources(watch_status, last_open_time)`、`audio_note_sources(content_hash)` 建轻量索引，支撑状态筛选、继续观看与导入去重。
- **幂等存量回填迁移**：
  - 优先用关联 `project_item.title`（按最近更新取首条）回填 `title`；仍为空则解析 `meta_info` JSON 的 `title` / `fileName` / `url` 末段。
  - 若某条目已存在 `video_note_item` 或 `audio_note_entries` 笔记记录，回填 `watch_status = 'watching'`（其余默认 `'unwatched'`），降低用户首次打开库的整理成本。
- **统一只读查询投影 `MediaNoteEntry`**（主进程聚合并返回渲染层，双表差异止步于数据层）：
  - `kind: 'video' | 'audio'`、`id: number`、`key: 'video:<id>' | 'audio:<id>'`
  - `title`、`author`、`venue`、`memo`、`tags: string[]`、`watchStatus`、`durationMs`、`lastPositionMs`、`lastOpenTime`、`createTime`、`updateTime`
  - `sourceKind: 'local' | 'remote' | 'plugin' | 'recording'`、`sourceLabel`、`sourceMissing: boolean`、`pluginDisabled: boolean`
  - `coverPath?`、`peaks?: number[]`、`transcriptStatus: 'none' | 'transcribing' | 'ready'`、`noteCount: number`、`linkedProjects: { id: number; title: string }[]`

---

## 5. 模块拆分与跨模块契约

### 5.1 主进程模块（`apps/desktop/src-electron/main/modules/`）

| 模块                                   | 职责与改动                                                                                                                                                                                                  |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tables/media-note-library.ts`（新增） | 统一聚合查询 `video_notes` + `audio_note_sources`（分页/筛选/排序/状态计数/继续观看/标签树聚合）；提供批量改标签、批量改状态、编辑元数据、重命名/删除层级标签级联、记录播放进度（**不改 `update_time`**）。 |
| `tables/project.ts`（修改）            | `cleanupDeletedItem` 中将 `EProjectItemType.VideoNote` 与 `EProjectItemType.AudioNote` 改为仅删 `project_item` 关联行，不再级联硬删音视频源与笔记；项目内「添加已有音视频」支持从库选取关联。               |
| `tables/video-source.ts`（扩展）       | 删除影响分析扩展支持 `audio-note` 与 `linkedProjects` 列表，返回关联项目数、共享笔记数与跨文档时间戳引用数；统一执行库内彻底删除与资产清理。                                                                |
| `media-thumbnails.ts`（新增）          | 视频首帧/关键帧异步抽帧并落盘库级缓存目录（按 `content_hash` 复用），失败静默回退纸感占位，不阻塞列表首屏。                                                                                                 |
| `database-notifications.ts`（扩展）    | 新增 `media-note:changed` 通知通道，任何单条/批量更新、导入、录音保存、进度变更后广播，保持库页、侧栏标签树、项目视图与详情页同步。                                                                         |

**核心 IPC 契约**：

- `media-note:list(filter)` → `{ items: MediaNoteEntry[]; total: number; counts: Record<WatchStatus, number>; continueItems: MediaNoteEntry[] }`
- `media-note:get-tag-tree()` → `TagTreeNode[]`（含每个前缀节点聚合计数）
- `media-note:update-meta(ref, patch)` / `media-note:batch-update(refs, patch)`（修改 `title`/`author`/`venue`/`memo`/`tags`/`watchStatus`，不改 `update_time`）
- `media-note:record-progress(ref, { positionMs, durationMs?, autoComplete? })` → 返回最新 `watchStatus`（仅当触发自动完播时返回 `autoCompleted: true` 以便弹可撤回 Toast）
- `media-note:rename-tag(oldPath, newPath)` / `media-note:delete-tag(path)`（双表事务级联）
- `media-note:import-folder(dirPath, options)`（扫描音视频文件、按 `content_hash` 去重、按子目录层级自动映射标签）
- `media-note:delete-impact(refs)` / `media-note:delete-batch(refs)`
- `media-note:link-to-project(refs, projectId)`（往 `project_item` 插入引用）

### 5.2 渲染层模块（`apps/desktop/src/`）

| 模块                                                                       | 职责与改动                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/media-notes/`（新增，照抄 `features/home/` 四件套）              | `pages/media-notes.page.tsx`（一级库页）、`pages/video-note-detail.page.tsx`（独立视频详情页）、`views/MediaNotesView.tsx`、`views/VideoNoteDetailView.tsx`、`components/`（`MediaCard`、`MediaListTable`、`ContinueStrip`、`BatchBar`、`MediaInfoDialog`、`MediaAddImportDialog`、`MediaDetailMetaPill`、`MediaSidebarTags`）。 |
| `features/projects/components/ProjectView/VideoNoteView/index.tsx`（微调） | 新增可选 `pageKey` 与 `headerExtra` props（与 [AudioNoteView](/apps/desktop/src/features/projects/components/ProjectView/AudioNoteView/index.tsx) 保持同一模式）：非项目场景跳过项目树自动折叠，标题优先取 `video_notes.title`；内部播放器、转写稿、多笔记 Tab 与 AI 停靠栏**零分叉复用**。                                      |
| `features/projects/views/AudioNoteDetailView.tsx`（微调）                  | 挂载 `MediaDetailMetaPill`（面包屑状态/标签/信息入口与所属项目徽章）并接入 `record-progress` 自动状态流转。                                                                                                                                                                                                                      |
| `app/navigation.ts` / `navSlots.tsx` / `features.ts`                       | 在 `learning` 组注册 `key: "media-notes"`（紧邻 `pdfs`）与 `children: "media-note-tags"` 侧栏层级标签树；在 `learning` 功能预设注册开关。                                                                                                                                                                                        |
| `components/AddTag/useTagManage.tsx`                                       | 扩展 `entity: "media-note"` 接入统一标签管理与路径补全。                                                                                                                                                                                                                                                                         |
| `editor-extensions/video-ref/openVideoPage.ts`                             | 当视频不属于任何项目（`place === null`）时改为打开 `video-note-detail` 页面，不再误报已删除。                                                                                                                                                                                                                                    |

---

## 6. 核心流程与关键逻辑

### 6.1 多源添加与目录导入流程

```mermaid
flowchart LR
    A["用户入口：本地文件 / 文件夹 / 在线链接或合集 / 立即录音"] --> B{"来源类型"}
    B -->|"本地文件 / 文件夹"| C["扫描支持的音视频格式<br/>异步计算完整文件内容哈希"]
    C --> D{"库内是否已存在相同 hash?"}
    D -->|"是"| E["标记重复并跳过<br/>汇总提示"]
    D -->|"否"| F["视频写 video_notes / 音频写 audio_note_sources<br/>可选：子目录路径 → 层级标签"]
    F --> G["后台入队：抽视频封面 / 算音频波形峰值<br/>（可选自动转写）"]
    B -->|"在线链接 / 合集"| H["复用在线视频插件协议与批量合集流<br/>写入 video_notes + 初始标签"]
    B -->|"立即录音"| I["新建 audio_note_sources 录音源<br/>直达 AudioNoteDetailView 实时录音态"]
```

### 6.2 项目解绑与库内彻底删除流程

```mermaid
flowchart TD
    P["在项目内删除音视频条目"] --> P1["仅删除 project_item 行"]
    P1 --> P2["音视频资产与笔记保留在音视频库<br/>Toast 提示「已从项目移除，库内仍保留」+ 撤回"]

    L["在音视频库发起删除（单条或批量）"] --> L1["调用 media-note:delete-impact"]
    L1 --> L2["汇总受影响项：关联项目数 / 共享笔记数 / 跨文档时间戳引用数"]
    L2 --> L3["弹窗二次确认（有影响时高亮风险摘要）"]
    L3 -->|"确认"| L4["事务清理 project_item 引用、源记录与无其它引用的正文/缓存"]
```

### 6.3 关键逻辑伪代码

```ts
// 播放进度上报与半自动完播判定（主进程，严禁修改 update_time）
function recordPlaybackProgress(table, id, { positionMs, durationMs }) {
  const row = getRow(table, id); // watch_status, prev_watch_status, duration_ms
  const total = durationMs ?? row.duration_ms ?? 0;
  let nextStatus = row.watch_status;
  let autoCompleted = false;

  if (row.watch_status === "unwatched" && positionMs > 0) {
    nextStatus = "watching";
  }
  const nearEnd =
    positionMs > 0 &&
    total > 0 &&
    (positionMs / total >= 0.92 || (total > 30_000 && total - positionMs <= 30_000));
  if (nextStatus === "watching" && nearEnd) {
    nextStatus = "done";
    autoCompleted = true;
  }
  // 仅当原状态不是 done/archived 时才自动推进；重看 done 不回退
  updateFieldsWithoutTouchUpdateTime(table, id, {
    last_position_ms: positionMs,
    last_open_time: Date.now(),
    duration_ms: total || row.duration_ms,
    watch_status: nextStatus,
  });
  return { watchStatus: nextStatus, autoCompleted };
}
```

---

## 7. 拆分为不同实施阶段

每个阶段均形成可独立编译、可验收、不破坏存量项目功能的垂直闭环：

### 阶段 1：数据底座、项目解耦与独立详情页闭环（MVP）

- **目标**：不破坏任何现有项目内音视频能力，打通独立库浏览与进入同款视频/音频详情页。
- **交付内容**：
  1. Schema 与迁移：`10_core.sql` 为 `video_notes` / `audio_note_sources` 增量加列、建索引、编写幂等存量回填迁移，同步执行 `pnpm db:schema:prepare`。
  2. 项目解耦：`project.ts` 删除项目项改为仅解绑 `project_item`；扩展 `video-source.ts` 支持音频与关联项目计数的影响检查。
  3. 独立视频详情页：抽离 `VideoNoteView` 的 `pageKey` 支持，新增 `video-note-detail.page.tsx` 与 `VideoNoteDetailView.tsx`；修复 `openVideoPage.ts` 在 `place === null` 时的独立页兜底。
  4. 基础音视频库与导航：新增 `media-note-library.ts`（统一列表查询、状态/类型过滤、搜索与排序）、`features/media-notes` 页面（浏览/列表双视图）、侧栏 `learning` 组入口与基础层级标签树、单条添加本地/在线/立即录音入口。
- **验收标准**：存量项目音视频全部可见；点击任意视频或音频进入与项目内一致的详情页；从项目删除音视频不再丢失库内记录与笔记；跨文档时间戳跳转在非项目视频上正常打开。

### 阶段 2：观看/收听状态机、批量整理与项目双向关联

- **目标**：补齐高频管理效率，形成完整的个人音视频学习工作流。
- **交付内容**：
  1. 半自动状态流转：接入播放器进度节流上报、`>= 92%`（或距结尾 `<= 30s`）自动完播 + Toast 撤回、顶栏「继续观看/收听」紧凑条。
  2. 详情页轻集成：在 `VideoNoteDetailView` 与 `AudioNoteDetailView` 面包屑嵌入 `MediaDetailMetaPill`（就地切状态、贴标签、开信息弹窗、点击所属项目跳转）。
  3. 批量整理与信息弹窗：勾选多选 / `Shift` 连选 / `⌘A`、批量改标签（三态选择框）、批量改状态、批量发起转写、批量加入项目、批量删除影响确认；信息弹窗编辑标题/讲者/系列/标签/状态/备注与失效本地文件重连。
  4. 标签树完整维护与项目互选：侧栏标签树支持拖拽打标、右键重命名与删除级联；项目内「添加内容」支持直接引用库内已有音视频（同步更新 `LinkProjectContentDialog`）。
- **验收标准**：观看进度与状态自动流转且不触发字幕导入乐观锁冲突；批量操作在 50+ 条目下流畅且可撤销；项目与音视频库双向关联一致。

### 阶段 3：多源目录导入、封面抽帧与全局能力打通

- **目标**：补齐大规模导入体验、视觉辨识度与跨模块检索体验。
- **交付内容**：
  1. 文件夹与合集批量导入：`media-note:import-folder`（递归扫描音视频、`content_hash` 去重、子目录路径自动转层级标签、导入预览与结果汇总），并衔接在线视频插件合集批量导入。
  2. 异步媒体视觉增强：`media-thumbnails.ts` 后台抽帧并缓存视频 16:9 封面；音频卡片直读既有 `audio-peaks` 缓存渲染真实峰值波形条；缺失文件/插件禁用提供就地恢复引导。
  3. 全局搜索与多端边界收口：全局搜索（`⌘K`）索引音视频实体标题、讲者、系列与标签并直达独立详情页；同步更新官网使用文档（如面向读者文档有新增说明）。
- **验收标准**：导入百级本地音视频目录无阻塞、重复文件准确去重且目录正确映射标签；无封面/缺失文件/插件禁用等异常态体验平滑无报错。

### 非目标（暂不纳入本期）

- 不重构视频/音频播放器底层内核与转写引擎，详情页严格复用现有组件。
- 不实现自动视频切片剪辑、字幕时间轴精修编辑器或播客 RSS 自动订阅轮询（后续可作为独立任务扩展）。
- 移动端同步与适配待桌面端模型稳定后单独推进（本次新增列保持向后兼容，不阻断移动同步）。

---

## 8. 验证方案

实施各阶段时按改动范围执行对应验证：

1. **Schema 与迁移检查**：修改 `10_core.sql` 后按手册执行 `pnpm db:schema:build`、`pnpm db:schema:check`、`pnpm db:schema:prepare`，并编写白名单迁移测试验证存量回填幂等性。
2. **核心契约单测（仅白名单高价值项）**：
   - 半自动观看/收听状态机与「不触碰 `update_time`」契约测试。
   - 项目删除解绑（保留源与笔记）vs 库内彻底删除影响评估与级联清理测试。
   - 文件夹导入 `content_hash` 去重与子目录层级标签映射测试。
3. **静态与构建验证**：`pnpm --filter @tau/desktop typecheck`、定向相关单测与 `pnpm check:docs`。
4. **视觉与交互验收**：由用户先基于 [mockup.html](./mockup.html) 确认交互与视觉，各阶段落地后由用户在桌面客户端实测验收。
