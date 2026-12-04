# 数据库关联内容与脉络闭环

状态：待验收
设计稿：`apps/desktop/mockups/database-content-link/index.html`（启动 `python3 -m http.server 8872 --bind 127.0.0.1 -d apps/desktop/mockups/database-content-link` 打开 `http://127.0.0.1:8872/`，支持浅色 / 深色切换与屏内真实交互）。

## 目标与范围

目标：让数据库记录可以直接关联资料库中的卡片、文章、项目文档、白板、PDF 与日记，并在被关联内容的「脉络」面板中自动反向展示所属数据库行，点击直达对应行详情。

### 本批范围

- **数据库侧（正向）**：
  - 新增桌面宿主字段类型「关联内容（`content-link`）」，在独立数据库、项目表格、文档内嵌表中均可使用。
  - 支持默认「全部内容」混联（卡片、文章、项目文档、白板、PDF、日记），也支持在列配置中按需收窄允许类型与设置「多项 / 仅一项」。
  - 表格内以带中性类型图标的纸面描边胶囊展示，点击胶囊直达原文，点单元格打开轻量内联选择器（复用 `EntitySearchTable` 检索语义），支持关键词搜索、类型筛选与「新建卡片 / 文章并关联」。
  - 行详情展开为带图标与次级归属的关联列表；看板、画廊、筛选（包含任一 / 为空 / 不为空）、排序、搜索、分组、批量改值（替换 / 追加 / 移除）、复制行与导出（可读标题）均可用。
- **内容侧（反向闭环）**：
  - 卡片、文章、项目文档、日记（含共用正文的投影身份）的「脉络 › 被使用」分区自动列出关联了它的数据库记录（`行标题` + `数据库名 · 列名`），点击跳转到目标数据库并自动展开该行详情。

### 明确不在本批

- **正文嵌入「已有数据库的关联视图（Linked View）」**：属于编辑器块与跨页引用协议，单独立项放在下一批。
- **从内容端直接向数据库「反向添加」行关联**：脉络的「被使用」与白板、待办、Notebook 一致，保持只读导航；编辑关联统一在数据库侧完成。
- **对「关联内容」列做跨实体 Lookup 汇总**：不同实体（PDF、白板、卡片、日记）没有统一结构化字段表，Lookup 仍专属于 `relation`（数据库 ↔ 数据库）。
- **移动端**：移动端暂无数据库编辑界面，本批不改 Rust 端，且主库零 Schema 变更，不影响双端同步。

---

## 待用户确认的设计分歧

动工前请确认以下 4 个设计裁决：

1. **独立字段类型「关联内容（`content-link`）」 vs 合并进现有「关联（`relation`）」**
   - **建议**：独立为「关联内容」字段类型，在建列面板的「计算与关联」分组与「关联」「引用」并列。
   - **理由**：现有 `relation` 绑定单一目标数据库、维护双向列、支撑 `lookup` 聚合；「关联内容」需要同格混联多种异构内容、无需选目标表即可 1 步秒建，且归属桌面宿主扩展，不破坏 `@tau/database` 无业务依赖的包边界。
2. **首期支持关联的内容类型**
   - **建议**：6 类核心知识内容——`card`（卡片）、`article`（文章）、`project_item`（项目文档）、`white_board`（白板）、`pdf`（PDF）、`diary-moment`（日记）。
   - **待确认**：是否需要同时放开 `notebook`（Notebook）或 `project`（整个项目）？
3. **反向展示是否同步进入「知识图谱」**
   - **建议**：本批先接入「脉络 › 被使用」分区（与白板、待办、Notebook 语义完全一致）；知识图谱暂不新增数据库节点，避免节点类型激增，后续按需单独接入。
4. **选择器内「快捷新建并关联」覆盖哪些类型**
   - **建议**：仅对**卡片**与**文章**提供一键新建并关联（输入标题即可落库，无额外必填归属）；项目文档（需选所属项目）、PDF（需选文件）等不放进内联快捷新建。
5. **与既有「富文本（`rich-text`）」列的职责边界（已确认）**
   - **裁决**：「富文本」去掉「关联文档」入口，点 `+` 直接新建格内独立富文本并弹窗编辑（历史表已关联的条目继续正常展示与编辑）；关联库内已有卡片、文章、项目文档、白板、PDF 与日记统一归入「关联内容」列。

---

## 数据模型与存储设计

### 1. 主库（`main.db`）：零 Schema 变更

列配置与单元格值沿用 `data_tables.columns` / `data_tables.rows` JSON：

```ts
export type ContentLinkKind =
  | "card"
  | "article"
  | "project_item"
  | "white_board"
  | "pdf"
  | "diary-moment";

export interface ContentLinkItem {
  kind: ContentLinkKind;
  id: number;
  /** 选中时记录的展示标题缓存，仅作离线/导出/加载中兜底，不作为定位身份 */
  title?: string;
}

export interface ContentLinkColumnConfig {
  /** 缺省或空数组表示允许全部 6 类 */
  allowedKinds?: ContentLinkKind[];
  limit?: "one" | "many";
}

// 单元格值：ContentLinkItem[]（按用户选择顺序，按 `${kind}:${id}` 去重）
```

> 为什么在值上保留非权威 `title` 兜底：当目标被删除后，单元格能把删除线胶囊渲染为「原标题（已删除）」而不是无意义的空壳；同时导出 CSV / Excel 或未加载完实时快照时，纯函数 `model.toText` 仍能输出可读文本。正常渲染与脉络反查始终以 `(kind, id)` 实时查询为准。

### 2. 索引库（`index.db`）：可重建的反向索引

完全复用 `whiteboard_refs`（[60_whiteboard_refs.sql](/packages/db-schema/schema/index/60_whiteboard_refs.sql)）的设计模式，新增 `packages/db-schema/schema/index/70_data_table_entity_refs.sql`：

```sql
-- 数据表「关联内容」列的反向引用：脉络的「被使用 · 数据库」从这里查。
-- 可由主库 data_tables 全量重算，丢失后连库自动对账重建，因此放在索引库。
CREATE TABLE IF NOT EXISTS data_table_entity_refs (
  table_id INTEGER NOT NULL,
  row_id TEXT NOT NULL,
  column_id TEXT NOT NULL,
  dst_kind TEXT NOT NULL,
  dst_id INTEGER NOT NULL,
  PRIMARY KEY (table_id, row_id, column_id, dst_kind, dst_id)
);
CREATE INDEX IF NOT EXISTS idx_dt_entity_refs_dst
  ON data_table_entity_refs(dst_kind, dst_id);

-- 每张数据表上次对账时的 data_tables.update_time
CREATE TABLE IF NOT EXISTS data_table_ref_sources (
  table_id INTEGER PRIMARY KEY,
  update_time INTEGER NOT NULL
);
```

> `dst_kind` 统一规范化存 `ContentLinkKind`（如 `card` / `article` / `project_item` / `diary-moment`），查 `usagesOf` 时复用现有 `PICKER_KIND` 映射，与 `EntitySearchTable` 完全一致。修改索引库 SQL 时同步执行 `pnpm db:schema:build`、`pnpm db:schema:check` 与 `main-content-index-db.ts` 清表清单。

---

## 模块方案与跨模块接口

### 现有架构约束

- `@tau/database` 与 `@tau/database/model` 严禁依赖桌面业务、SQLite 或 React/UI（后者），由 `pnpm check:database-boundaries` 守护。
- 桌面私有字段统一经 `desktopDatabaseExtension`（UI）和 `desktopFieldModels`（主进程/MCP 纯数据模型）接入，如现有的 `ImagePlugin` / `AttachmentPlugin` / `RichTextPlugin`。
- 脉络后台由 `entity-context` 模块维护 `indexDb` 对账队列，变更后广播 `entity-context:changed`。

### 新增与调整的模块

| 层级                 | 模块                                                                                                                                                                             | 职责与变更                                                                                                                                                                                                                                                                                                           |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@tau/database`      | `src/types.ts`、`InlineColumnCreator.tsx`、`core/batchEdit.ts`                                                                                                                   | 最小通用能力扩展（零业务感知）：① `CellPlugin` 新增可选 `category?: "common" \| "media" \| "computed"`（默认 `"common"`），使宿主扩展列可归类进「计算与关联」且不强制弹窗；② `CellPlugin` 新增可选 `batchOperations`（或 `mergeItems` / `removeItems` 协议），让多值宿主字段复用底部批量改值的「替换 / 追加 / 移除」 |
| `packages/db-schema` | `schema/index/70_data_table_entity_refs.sql`、`schema/index.sql`                                                                                                                 | 新增 `data_table_entity_refs` 与 `data_table_ref_sources` 派生索引表                                                                                                                                                                                                                                                 |
| 主进程 · 实体检索    | `modules/tables/entity-search.ts`、`commands/entity-search.ts`                                                                                                                   | 新增批量解析 `entity-search:resolve-batch`：输入 `Array<{ kind, id }>`，按 `kind` 分组 `IN (...)` 批量查 SQLite，返回 `Record<key, { kind, id, title, meta, missing, openTarget }>`；消除大表逐格 IPC（N+1）                                                                                                         |
| 主进程 · 脉络索引    | `modules/entity-context/data-table-indexer.ts`、`index.ts`、`write-events.ts`                                                                                                    | 仿 `whiteboard-indexer.ts`：连库时对账全部 `data_tables`（跳过查询表与 `ref_count <= 0`），监听 `data-table` 写事件防抖 2 秒后增量重解析变化表；引用集合变化时广播 `entity-context:changed`                                                                                                                          |
| 主进程 · 脉络查询    | `modules/entity-context/context-lineage.ts`、`types/entity-context.ts`                                                                                                           | `usagesOf` 新增 `databaseUsagesOf(mainDb, indexDb, identities)`：按 `identities`（含共用正文投影）反查 `data_table_entity_refs`，解析每张表的宿主归属（独立数据库 `database_item` / 项目表格 `project_item` / 文档内嵌表）、行主列标题与列名，返回 `ContextUsage` 新变体 `kind: "database"`                          |
| 主进程 · 查询与 MCP  | `modules/tables/data-table-query.ts`、`mcp/providers/data-table-tools.ts`                                                                                                        | 读取普通表时，对 `content-link` 列批量解析最新标题（兜底用缓存 `title`），投影为可读多选/文本值，保持与 `relation` 列一致                                                                                                                                                                                            |
| 桌面宿主 · 能力层    | `features/shared/database/ContentLinkHostContext.tsx`、`useDesktopContentLinks.ts`、`DesktopDatabase.tsx`                                                                        | 为整张表维护批量解析快照 `resolved: Map<string, ResolvedContentLink>`；监听内容变更事件防抖刷新；提供 `search(kinds, keyword)`、`open(item)`、`create(kind, title)` 能力；不依赖 `tableId`（文档内嵌表与项目表格同样生效）                                                                                           |
| 桌面宿主 · 字段插件  | `features/shared/database/plugins/ContentLinkPlugin/`（`model.ts`、`index.tsx`、`Renderer.tsx`、`Editor.tsx`、`ContentLinkPicker.tsx`、`DetailRenderer.tsx`、`ConfigPanel.tsx`） | 注册到 `desktopDatabaseExtension` 与 `desktopFieldModels`；复用 `RelationChip` 视觉语言（纸面描边 + 左侧中性 `ENTITY_KIND_META` 图标 + 悬停跳转箭头）；支持表格、看板、画廊、行详情、筛选、排序、搜索、分组与批量改值                                                                                                |
| 桌面 · 脉络前端      | `features/context/model.ts`、`open.ts`、`ContextPopoverContent.tsx`                                                                                                              | `USAGE_KIND_ICON` 新增 `database: Table2`；`openContextTarget` 新增 `page: "database-detail"` 分支，写入 `queueRowOpenIntent(scope, tableId, rowId)` 后导航到目标数据库并自动展开行详情                                                                                                                              |

### 关键跨模块接口契约

1. **批量解析 IPC：`entity-search:resolve-batch`**
   - **输入**：`{ refs: Array<{ kind: ContentLinkKind; id: number }> }`（去重后由调用方传入，单次上限 1000，超出分片）
   - **输出**：`Record<string, { kind: ContentLinkKind; id: number; title: string; meta: string; missing: boolean }>`（key 为 `${kind}:${id}`）
   - **调用时机**：表加载、单元格新增未知引用、`entity-context:changed` 或实体更新事件到达（防抖 400ms）
   - **失败行为**：保留上次已解析快照，未命中项退化显示单元格内缓存的 `item.title`（不白屏、不抛未捕获异常）

2. **宿主上下文：`ContentLinkHost`**
   - `resolved: ReadonlyMap<string, ResolvedContentLink>`（仅当前表引用的项）
   - `search(kinds: ContentLinkKind[], keyword: string): Promise<EntityCandidate[]>`（直调现有 `searchEntities`，空关键词按最近更新）
   - `open(item: ContentLinkItem): Promise<void>`（卡片/文章/项目文档/日记走 `openEntity`，白板走 `openPage("whiteboard-detail")`，PDF 走 `openPage("pdf-detail")`；目标不存在时 toast 提示「该内容已删除」）
   - `create?(kind: "card" | "article", title: string): Promise<ContentLinkItem | null>`（调用现有新建卡片/文章命令落库并返回 `{ kind, id, title }`；失败 toast 报错并返回 `null`，不写入坏引用）

3. **脉络反向打开：`ContextOpenTarget` 扩展**
   - 独立数据库：`{ page: "database-detail"; id: number; tableId: number; rowId: string }` → `queueRowOpenIntent` + `openPage("database-detail", { id })`
   - 项目表格：`{ page: "project-detail"; id: number; itemId: number; tableId: number; rowId: string }` → 跳到项目表格条目并排队展开对应行
   - 文档内嵌表：`{ page: "entity"; ref: EntityRef }` → 打开承载该内嵌表的文档

---

## 主流程

### 流程 A：数据库内选择/新建并关联内容 → 脉络实时收敛

```mermaid
flowchart TD
  A[用户点击「关联内容」单元格] --> B[弹出 ContentLinkPicker]
  B --> C{选择已有 或 快捷新建?}
  C -->|输入搜索/切换类型| D[调 entity-search:search 按最近更新/关键词返回]
  D --> E[点选条目写入单元格值 ContentLinkItem数组]
  C -->|点击新建卡片/文章并关联| F[调主进程新建卡片/文章]
  F -->|失败| F1[toast 提示失败, 单元格不变]
  F -->|成功返回 id| E
  E --> G[DatabaseStore 一步提交, 支持 ⌘Z 撤销]
  G --> H[DesktopDatabase applyChanges 写入 data_tables]
  H --> I[主进程触发 data-table 写事件]
  I --> J[EntityContextModule 2秒防抖调用 reconcileDataTableRefs]
  J --> K{该表引用集合有变化?}
  K -->|否| L[仅更新 data_table_ref_sources.update_time]
  K -->|是| M[事务重写该表 data_table_entity_refs + 广播 entity-context:changed]
  M --> N[打开中的卡片/文章脉络查询失效重读, 被使用分区出现该行]
```

### 流程 B：整表批量解析与脉络反查伪代码

```text
// 1. 渲染侧整表批量解析（useDesktopContentLinks）
function syncResolved(columns, rows):
  refs = collectUniqueRefs(columns, rows)           // 遍历 type === "content-link" 列
  if refs is empty: return
  seq = ++readSequence
  result = await commands.resolveEntityBatch(refs)  // 单次 IPC 按 kind 分组 IN 查询
  if !isCurrent() || seq !== readSequence: return   // 切库/连接代次变化直接丢弃
  setResolved(result)

// 2. 脉络反向查询（context-lineage.ts -> databaseUsagesOf）
function databaseUsagesOf(mainDb, indexDb, identities):
  pairs = identities.map(ref => [PICKER_KIND[ref.kind], ref.id])
  hits = indexDb.query(
    "SELECT table_id, row_id, column_id FROM data_table_entity_refs WHERE (dst_kind, dst_id) IN (?)"
  )
  byTable = groupBy(hits, hit => hit.table_id)
  usages = []
  for [tableId, tableHits] of byTable:
    table = loadActiveDataTable(mainDb, tableId)    // 跳过 ref_count <= 0 或查询表
    owner = locateTableOwner(mainDb, tableId)       // 独立库 database_item > 项目表格 > 文档内嵌表
    if !table || !owner: continue
    for hit of tableHits:
      row = findRow(table.rows, hit.row_id)
      col = findCol(table.columns, hit.column_id)
      if !row || !col: continue
      usages.push({
        kind: "database",
        key: `database:${tableId}:${row.id}:${col.id}`,
        title: primaryTitleOf(table.columns, row) || "未命名记录",
        meta: `${owner.title} · ${col.title}`,
        open: owner.openTarget(row.id),
      })
  return deduplicateAndLimit(usages, LIMIT)
```

---

## 边界与一致性

- **目标删除**：被关联的卡片/文章/文档进入回收站或被删除后，`resolve-batch` 返回 `missing: true`，表格胶囊显示灰字删除线（保留上次缓存的 `title` 或「已删除内容」），不触发跳转；悬停或打开选择器/行详情可直接点击 `×` 清理，不静默抹掉用户数据。
- **配置收窄**：将列从「全部内容」改为「仅文章」后，单元格内已关联的卡片/PDF 保持正常显示和跳转，仅在选择器与批量改值中限制新选范围。
- **多行改一格为「仅一项」**：已有多项的单元格改为 `limit: "one"` 时，不静默截断既有数据，下次编辑或点选新项时替换为单一项。
- **共用正文多身份**：`usagesOf` 天然传入 `[ref, ...projectionRefs]`，一张卡片投影为文章或项目文档时，看任一身份的脉络都能看到所属数据库行。
- **复制行 / 撤销重做**：`cloneRowsForDuplicate` 深拷贝 `ContentLinkItem[]`（纯值数组，不涉及正文持有计数）；撤销/重做通过常规 `applyChanges` 写回 `data_tables`，触发索引防抖对账，脉络自动同步回退。
- **数据表被删除或移入待回收**：对账时 `ref_count <= 0` 的表会清掉其 `data_table_entity_refs`，被关联文章的脉络不再显示幽灵数据库行。
- **切库与连接代次隔离**：`useDesktopContentLinks` 与 `EntityContextModule` 均按 `databaseName + connectionId / generation` 丢弃过期异步结果。

---

## 分步实施与验证计划

1. **步骤 1：索引库 Schema 与主进程后端**
   - 新增 `70_data_table_entity_refs.sql` 并运行 `pnpm db:schema:build && pnpm db:schema:check`；
   - 实现 `entity-search:resolve-batch`、`data-table-indexer.ts`、`databaseUsagesOf`、MCP/实时查询标题投影。
2. **步骤 2：`@tau/database` 最小扩展与桌面 `ContentLinkPlugin`**
   - 补 `CellPlugin.category` 与多值批量编辑协议；
   - 实现 `ContentLinkHostContext`、`useDesktopContentLinks` 与 `ContentLinkPlugin` 全套组件（表格/详情/选择器/列配置/筛选/排序/搜索/批量改值/三语词典）。
3. **步骤 3：脉络面板接入与跳转闭环**
   - `ContextPopoverContent`、`model.ts`、`open.ts` 接入 `database` 类型的 `ContextUsage` 与 `rowOpenIntent` 定位展开。
4. **步骤 4：验证与文档同步**
   - 契约单测（仅覆盖白名单状态转换与契约对账）：`data-table-indexer.test.ts`（增删改表对账、软删表清理、签名幂等）、`databaseUsagesOf`（独立库/项目表/内嵌表与共用正文投影）、`ContentLinkPlugin/model.test.ts`（去重、限项、批量追加/移除、纯文本导出）；
   - 运行 `pnpm check:database-boundaries`、`pnpm db:schema:check`、类型检查与相关单测；
   - 同步官网使用文档 [database.md](/apps/website/content/docs/database.md)。

## 进度

- [x] 现状调研与架构边界盘点
- [x] 交互设计稿（`apps/desktop/mockups/database-content-link/index.html`）
- [x] 技术方案文档编写
- [x] 用户评审设计稿并确认 4 项设计分歧（全部按建议落地）
- [x] 索引库 Schema 与主进程后端实现
- [x] 桌面 `ContentLinkPlugin` 与宿主批量解析实现
- [x] 脉络反向展示与跳转闭环
- [x] 契约测试、类型/边界/Schema 检查与官网文档同步
- [ ] 用户视觉验收与任务退役
