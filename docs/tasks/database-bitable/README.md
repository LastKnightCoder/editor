# 数据库补齐多维表格能力

目标：补上数据库相对专业多维表格缺少的字段、数据进出、批量编辑与视图能力，并改进表格的分组、行操作和建列交互。第一项是关联与引用。

设计稿：关联与引用在 `apps/desktop/mockups/database-relation/`，数字格式在 `apps/desktop/mockups/database-number-format/`，数据进出（选区、复制粘贴、导入导出）在 `apps/desktop/mockups/database-io/`，批量编辑（填充柄、多行操作、复制行）在 `apps/desktop/mockups/database-batch-edit/`，表格高频交互（分组表头、行操作、表头内联建列）在 `apps/desktop/mockups/database-table-ux/`。用 `python3 -m http.server 8872 --bind 127.0.0.1 -d <目录>` 启动后打开 `http://127.0.0.1:8872/`。左栏按状态排列，每屏顶部的「设计说明」写该屏规则，右上角切换浅色 / 深色。

## 现状

已有：表格、看板、画廊、日历四种视图；带条件组的筛选、多级排序、按日 / 周 / 月分组；表尾汇总与汇总公式；构造器式公式与 AI 生成；行详情带正文；撤销重做；方向键导航；表格虚拟滚动；实时查询数据库。

缺少（代码中均无对应实现）：

- 表与表之间无法引用，没有关联、查找引用、汇总字段。
- 没有 CSV / Excel 导入导出，表格内没有复制粘贴。
- 没有多行选择、区域选择、批量删除或改值、填充柄、复制行。
- 没有创建时间、修改时间、自动编号；字段没有默认值和描述。
- 没有时间线视图；日历只有月视图；看板只能按单选列分组。
- 没有条件格式、冻结列、行高与换行设置。

交互问题：

- 分组表头只渲染分组值，没有行数、折叠、组内添加和组小计。
- 行操作菜单只有「删除」，打开详情要悬停首列才能发现。
- 新建列必须走弹窗，简单类型也要多一步。

不做：自动化（触发器 + 动作）与表单视图，二者服务团队协作，单人使用价值低。

## 分批

| 批次 | 内容                                                                      | 状态                       |
| ---- | ------------------------------------------------------------------------- | -------------------------- |
| 1    | 关联与引用（本篇下文）                                                    | 待验收                     |
| 2    | 单元格选区、复制粘贴（与 Excel / 网页表格互通）、填充柄、批量操作、复制行 | 待验收                     |
| 3    | CSV / Excel 导入新数据库与导入到已有表、导出                              | 待验收                     |
| 4    | 系统字段（创建时间、修改时间、自动编号）、数字格式、默认值与字段描述      | 数字格式待验收，其余待设计 |
| 5    | 分组表头（计数、折叠、组内添加、组小计）、行操作补全、表头内联建列        | 待验收                     |
| 6    | 时间线视图、日历周视图、看板按多选与复选框分组                            | 待设计                     |
| 7    | 条件格式、冻结列、行高与换行                                              | 待设计                     |

每批开工前单独确认范围；批次之间无依赖的可以并行。

## 关联与引用

### 用户可见结果

拿「书单」和「作者」两个数据库举例：

- 在书单里加一列「关联」，指向作者库。每本书的「作者」格子里点选一位或几位作者，显示为可点击的行胶囊。
- 作者库自动多出一列「书单」，列出关联到这位作者的所有书。两边任意一边改，另一边同步。
- 在作者库加一列「引用」，选「书单 → 评分」，汇总方式选「平均」，得到这位作者的平均评分；选「书单 → 书名」、汇总方式「原样显示」，列出书名。
- 公式可以使用引用列的结果，例如「读完本数 ÷ 书单 · 计数」。
- 行详情里，关联字段显示为关联行的列表，点一行在详情内叠开它的详情，可返回。

### 决策（已确认，按设计稿实现）

1. **关联目标只能是数据库列表里的数据库**（`database_item`，查询数据库除外）。文档内嵌表和项目表格可以作为关联的发起方，不能作为目标。
2. **默认双向**。建列时「在『作者』中也显示」默认开，对方列名默认取本库名；关闭后只是单向关联。
3. **查找引用与汇总合成一个「引用」类型**。第一项「原样显示」，其余沿用表尾汇总的 9 种。
4. **关联数量**：「多行」或「只关联一行」，默认多行。
5. **关联卡片、文章等内容不在本批**。

实现时相对设计稿的调整：

- **删除双向关联列时不删对方的反向列**，对方列降为单向并保留数据。原因：跨表删列会删掉另一张表里用户的数据，且本表撤销删列无法恢复对方的列。
- **叠开的关联行只显示字段，不显示正文**，正文经右上角「在原表中打开」查看。原因：正文会话属于目标表的页面，在本表详情里挂另一张表的正文会话需要额外的会话归属处理。
- **列类型仍用下拉选择**，没有改成设计稿里的类型网格；建列弹窗的重排属于批次 5。
- **关联格子放不下时不显示「+N」**，超出部分被截断，完整列表在选择框和行详情里。

### 数据模型

列配置与单元格值仍放在 `data_tables.columns` / `rows` 的 JSON 中，不新增表、不改 Schema：

```text
relation 列  config = { targetTableId, limit: "one" | "many", reverseColumnId? }
             新建双向列时客户端带 reverseTitle，写路径建好反向列后换成 reverseColumnId
             值     = string[]              // 目标表行 id，按用户选择顺序
lookup 列    config = { relationColumnId, targetColumnId, op: "show" | AggregateOp }
             值     = 不持久化，投影时计算
```

类型定义在 `@tau/shared/database-types`（`RelationColumnConfig`、`LookupColumnConfig`、`LookupOp`）。

### 模块

| 模块                                                                      | 职责                                                                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/database/src/core/relations.ts`                                 | 纯函数：关联标题与引用值派生（公式之前）、列失效判定、目标表 id 收集                                    |
| `packages/database/src/plugins/RelationPlugin`、`LookupPlugin`            | 字段 model、单元格渲染与选择弹层、建列面板、行详情关联列表                                              |
| `packages/database/src/RelationHostContext.ts`                            | 宿主能力协议 `DatabaseRelationHost`：related 快照、listTargets、openRow、openTable、createRow、patchRow |
| `packages/database/src/components/RowDetailModal/RelatedRowFrame.tsx`     | 详情内叠开关联行                                                                                        |
| `apps/desktop/src-electron/main/modules/tables/data-table-relations.ts`   | 写路径：建反向列、双向同步、删行清理；update / applyChanges / patchRow 三条写入同一事务调用             |
| `apps/desktop/src/features/shared/database/useDesktopRelations.ts`        | 桌面宿主：读目标表快照、收到 `query-database:changed` 后刷新目标表与本表、跳转并打开行                  |
| `data-table-query.ts`（tables 来源）、`mcp/providers/data-table-tools.ts` | 关联投影为目标行标题                                                                                    |

移动端不写数据表的行与列，也没有数据库界面，本批不涉及 Rust。

### 主流程

```mermaid
flowchart TD
  A[用户在书单的「作者」格子选中 2 位作者] --> B[apply-changes 提交本表差量]
  B --> C[主进程事务: syncRelationWrite]
  C --> D{该列有 reverseColumnId 且对方列存在?}
  D -->|是| E[对新增 id 在作者行反向列加入本行, 对移除 id 删去]
  D -->|否, 对方列已不存在| F[本列降为单向]
  E --> G[removeRowReferences: 本次删掉的行从所有指向本表的关联列中清除]
  F --> G
  G --> H[写书单与被改动的表, 提交后逐表广播 query-database:changed]
  H --> I[打开着的书单 / 作者页面重读快照, 引用列重算]
```

### 边界

- 目标数据库被删除或进入待回收：关联格子保留原值并显示为失效，表头警示，视图上方提示并提供「删除此列」。归档的数据库照常关联和显示。
- 目标行被删除：同一事务清除所有指向它的 id（含其他表的单向关联和对方反向列）。
- 关联格子只保留目标表现存的行；「只关联一行」在写路径截断为一个。
- 关联到自身表：允许；双向时反向列建在同一张表。
- 撤销：撤销本表的关联修改会再走一次写路径，反向列随之还原；对方表收到外部更新后按现有规则重建撤销基线。
- 引用的目标字段被删除：引用列显示「引用的字段已不存在」，可在列配置中重选；引用列不能引用另一个引用列。
- MCP 导出与实时查询：关联显示为目标行标题。引用列不进入 MCP 导出；MCP 沿用公式现算导出的行为。实时查询的 tables 来源不暴露引用列和公式列。

## 数字格式（批次 4）

### 决策（已确认，按设计稿实现）

1. **三种格式**：数字（小数位、千分位、单位在前或后）、货币（币种、小数位、千分位）、百分比（小数位）。在编辑列弹窗的「格式」区设置，预览用本列前 4 行真实值。
2. **小数位默认「自动」**：整数不带小数，其他保留两位。切到货币时跟随币种（日元 0 位，其余 2 位），用户改过就不再跟随。小数位只影响显示，不截断存的值。
3. **百分比按小数存**：0.8 显示为 80%；编辑与筛选按百分数输入，敲 80 存 0.8。
4. **改成百分比时换算已有值**：原本不是百分比的数字列里有大于 1 的值时，提示「把现有值除以 100」，默认勾选；勾选时整列数值除以 100，与格式修改同一步撤销。
5. **表格里数字右对齐、等宽数字、负数用 danger 色**；行详情和卡片保持原对齐。表尾汇总沿用列的格式。

### 数据模型

不改 Schema，仍在列 `config` 中：

```text
number 列  config = { format?: "number" | "currency" | "percent", precision?, thousandSeparator?,
                      currency?: ISO 4217（缺省 CNY）, prefix?, suffix? }
           缺省 format 为 number、precision 为自动；prefix / suffix 是数字格式的单位，切到其他格式时保留不显示
```

字段的 `validateConfig` 可返回 `cellValues`（本列单元格新值），`editColumn` 在同一次提交里写入列配置与这些值。

## 数据进出（批次 2 的选区与复制粘贴、批次 3）

### 现状

- 表格只有单个单元格的选中与方向键移动，没有区域选区，也没有复制、剪切、粘贴的处理。
- CSV 只能经全局导入窗口导入为新数据库，所有列都是文本，不能导入到已有的表。
- 没有 Excel 导入，也没有任何导出。

### 用户可见结果

- 表格里拖选、Shift 扩展、点行号选整行、点表头选整列；⌘C / ⌘X / ⌘V / ⌫ 作用于选区，各只产生一步撤销。
- 从 Excel、Numbers、飞书表格、网页表格复制的内容可以直接粘进来：按列类型转换，超出行数自动新增行，超出列数先问是新建列还是截断；转换不了的值留空、标出并计数。
- 复制出去时同时写制表符文本和 HTML 表格；在 Tau 里粘回时保留原值。
- 工具栏「⋯」里导入 CSV 或 Excel 到当前表（对应列、新建列、按某列匹配更新已有行），或把文件拖到表格上；数据库列表可以从文件新建数据库，并在预览里确认每列推断出的类型。
- 导出 CSV 或 Excel：默认当前视图（筛选、排序、显示的列），也可以复制到剪贴板。

### 决策

1. **Excel 用 `exceljs`**（已确认）：在主进程读写 .xlsx，渲染进程只拿解析后的行。不支持旧版 .xls。
2. **导入到已有表时的重复行**（已确认）：默认「新增一行」；「更新已有行」按单列匹配，文件里的空值不覆盖已有值。
3. **粘贴到关联列**（已确认）：按目标行标题匹配，匹配不到的留空，不在别的数据库里自动新建行。
4. **范围**：本稿不含填充柄、批量改值和复制行，这几项留在批次 2 另出设计。

实现时相对设计稿的调整：

- 粘贴时新建的列标题为「列 N」，不从剪贴板第一行取名：剪贴板第一行是不是表头无法可靠判断，取作标题会少粘一行数据。
- 粘贴结果条写「N 个值没能转换，已留空」，不分列说明；导入对话框里逐列说明。
- 富文本、图片与附件列不接受粘贴与导入，计入「未粘贴」。
- Excel 只支持 .xlsx（exceljs 不读旧版 .xls）；单次导入上限 50,000 行、文件 64 MB。

模块：`packages/database/src/core/`（`textValues`、`cells`、`infer`、`cellChanges`、`paste`、`clipboard`、`importPlan`、`selection`）、`hooks/useCellClipboard.ts`、`components/DataTransfer/`；桌面主进程 `modules/data-table-io.ts`（exceljs 读写、CSV / TSV 读取、保存位置），渲染端 `commands/data-table-io.ts`、`features/databases/ImportDatabaseFromFile.tsx`，建库经 `database-item:create` 的 `initialData`。

验证：`core/__tests__/dataTransfer.test.ts`（剪贴板与 CSV 解析、文本转值边界、粘贴与导入规划、复制后粘回保持原值）、`modules/__tests__/data-table-io.test.ts`（.xlsx 写出读回保留类型、CSV 引号与 BOM）。

## 批量编辑、填充柄与复制行（批次 2 剩余）

设计稿：`apps/desktop/mockups/database-batch-edit/index.html`（已确认；表头 `#` / 全选框与行复选框共用双槽位布局，垂直对齐）。

### 用户可见结果

- **填充柄**：单格与多格选区右下角出现 8×8 填充柄；锁定单轴拖动时显示虚线预览框、目标格淡墨预览值与光标序列提示，双击填充柄向下填满当前视图或分组。数字/日期填充完成后，右下角浮出轻量「填充选项」按钮支持原地切「复制相同值 / 按序列递增 / 按周 / 按月」，重算替换同一步撤销。
- **多行勾选与批量操作**：未勾选时行首只显示行号，悬停或进入勾选态在固定槽位切为复选框（表头 `#` 变为全选/半选框），支持不连续勾选与 Shift 连选；底部居中浮出常驻不透明操作条（批量改值 / 复制行 / 删除 / 取消）。
- **批量改值**：多行操作条点「批量改值」向上展开面板，只列可编辑列并复用真实字段编辑器，单值列支持统一赋值或清空，多选与关联列额外提供「替换为 / 追加 / 移除」；应用后保持勾选，方便连续改下一列。框选同一可编辑列的多格时，底部状态行直接给「统一改这 N 格…」（或按 Enter），省去选列一步。
- **批量删除**：点「删除」或勾选态按 `⌫` 弹出应用内确认框，列出删除行数、含行内正文条数及双向关联同步清理影响，确认后一步撤销。
- **复制行**：行手柄菜单补「复制行 `⌘D`」，多行勾选态也可在操作条点「复制行」或按 `⌘D`；单行紧插原行正下方，多行按原序紧插最后选中行之后并自动勾选新副本，同一底条合并提示「已复制 N 行 · 撤销」与后续批量动作。

### 决策（已确认，按设计稿实现）

1. **格子选区与行勾选互斥**：框选单元格按 `⌫` 永远只清空格子值；勾选行复选框按 `⌫` 才触发删除整行，避免误删。
2. **填充柄默认行为**：单格数字默认复制，连续 2 格及以上等差数字自动按步长递增，单格日期默认按天 `+1`（2 个日期按间隔递增），按住 `⌥` 拖单格数字可直接 `+1`；不符合预期时点右下角「填充选项」原地重算，拖回源选区内取消预览不误清空。
3. **复制行数据规则**：主列原样复制（不追加「的副本」后缀）；行内正文与富文本单元格正文深拷贝独立一份，改副本不影响原行；双向关联同步写进对方表；公式与引用自动重算。
4. **不改 Schema、不新增主进程表或新 IPC 通道**：复用 `applyCellChanges`、`deleteRows`、`TableSnapshot` 撤销栈，以及主进程 `DataTableTable.applyChanges` 的双向关联与正文引用差集维护。

### 模块与接口

| 模块                                                                                                              | 职责                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/database/src/core/fill.ts`                                                                              | 纯函数：`resolveFillTarget`（单轴锁定，拖回源内返回 null）、`resolveAutoFillDown`（双击填至视图/分组末行）、`availableFillModes`、`planFill`（生成 `CellChanges`、预览值与跳过数，跳过只读/公式/引用列，关联遵守 `limit: "one"`）                                                                                                                 |
| `packages/database/src/core/batchEdit.ts`                                                                         | 纯函数：`editableColumnsOf`（过滤只读/派生/缺失插件列）、`planBatchEdit`（`set` / `clear` / `append` / `remove`，其中 `append`/`remove` 仅面向 `multiSelect` 与多行 `relation`）                                                                                                                                                                  |
| `packages/database/src/core/duplicate.ts`                                                                         | 纯函数：`cloneRowsForDuplicate`（生成新 `row.id`、深拷贝普通字段、跳过派生列、清空含 `contentRefs` 字段并合并宿主返回的深拷贝补丁）                                                                                                                                                                                                               |
| `packages/database/src/DatabaseStore.ts`                                                                          | 新增 `checkedRowIds`、`lastCheckedRowId`、`lastFill`、`batchFeedback`；与 `selectedCell`/`selectionAnchor` 严格互斥并在视图切换/外部更新/数据过滤后自动收敛；扩展 `applyCellChanges(changes, { insertAfterRowId?, replaceHistory? })` 支持指定位插入行序与填充模式按独立历史修订号校验后原地替换当前撤销快照                                      |
| `packages/database/src/DatabaseHostContext.tsx` & `apps/desktop/src/features/shared/database/DesktopDatabase.tsx` | `DatabaseSlots` 与 `DatabaseProps` 新增可选 `prepareDuplicateRow` 与 `hasRowBody`，隔离持久化实体字段（包内不感知 `detailContentId`）；桌面端基于当前 `databaseName`/`connectionId` 调 `getContentById` + `createPendingContent` 深拷贝行内正文与富文本单元格正文（ref_count 0，随 `applyChanges` 差集自动 `retain`，撤销自动 `releaseDeferred`） |
| `TableView/index.tsx`、`Row.tsx`、`Cell.tsx`、`SelectionStatus.tsx`                                               | 表头与行共享 `52px` 双槽位对齐（`16px` 手柄位 + `20px` 行号/复选框位）；行菜单补「复制行」；选区右下角填充柄、拖拽虚线预览、淡墨预览值与「填充选项」按钮；单列多格选区在状态行提供「统一改这 N 格…」                                                                                                                                              |
| `TableView/components/BatchActionBar.tsx`、`BatchEditPopover.tsx`                                                 | 常驻不透明底部批量操作条（合并复制反馈与撤销，不叠双条）；向上弹出的批量改值面板（按列复用字段编辑器，单列多格入口复用并隐藏选列框）                                                                                                                                                                                                              |
| `hooks/useKeyboardNavigation.ts`、`hooks/useCellClipboard.ts`                                                     | 接入 `⌘D`（复制行）、勾选态 `⌫`（批量删行确认）、`Esc`（退出勾选/取消填充预览）、单列多格 `Enter`（打开快捷改值）                                                                                                                                                                                                                                 |

### 主流程

#### 填充柄拖拽与原地重算

```mermaid
flowchart TD
  A[按下填充柄并拖动] --> B[resolveFillTarget 锁定单轴]
  B -->|回到源选区内| C[清空预览]
  B -->|进入目标格| D[planFill 计算预览值与默认模式]
  D --> E[渲染虚线框 + 目标格淡墨预览 + 光标提示]
  E --> F[松手]
  F --> G[applyCellChanges 一次提交并记录 lastFill]
  G --> H{存在多种可选模式?}
  H -->|否| I[结束]
  H -->|是| J[选区右下角显示「填充选项」按钮]
  J -->|用户切换模式| K[基于源快照重算 planFill]
  K --> L[applyCellChanges 校验 historyRevision 后替换当前撤销]
  J -->|任意编辑或选区变化| M[清空 lastFill 并收起]
```

#### 复制行（含正文深拷贝与双向关联）

```text
async function duplicateRows(sourceRowIds):
  if readonly || !allowAddRow || hasCustomOnRowAdd: return
  rows = 按当前投影顺序取出 sourceRowIds 对应的真实行
  source = 记录源行、列、视图与实例生命周期
  if slots.prepareDuplicateRow:
    hostPatches = 逐行 await slots.prepareDuplicateRow(row, columns)（加忙态防重复触发）
    if 任一失败 || 源快照失效 || 实例已卸载: 中止，不生成共享正文引用的行
  newRows = cloneRowsForDuplicate(rows, columns, plugins, hostPatches)
  anchorId = sourceRowIds 在当前投影中的最后一行
  store.applyCellChanges({ insertRows: newRows, ... }, { insertAfterRowId: anchorId })
  // 主进程 applyChanges 同一事务：retain 新正文 + 同步双向关联反向列
  hiddenCount = newRows 中未出现在更新后 projection.rowIds 的行数
  store.setCheckedRowIds(visibleNewRowIds)
  store.setBatchFeedback({ kind: "duplicated", count: newRows.length, hiddenCount })
```

#### 批量删除与影响说明

```text
function openBatchDelete(rowIds):
  bodyCount = 选中行中 detailContentId > 0 的行数
  relationTargets = 从本地带 reverseColumnId 的关联列与 related 汇总双向关联表名和受影响行数
  打开应用内 ConfirmDialog 展示 bodyCount 与 relationTargets
  确认后:
    if onRowDelete（自定义宿主，如卡片视图）:
      逐行 await onRowDelete(id)（弹窗不承诺 ⌘Z 撤销）
    else:
      store.deleteRows(rowIds)   // 一步撤销；主进程事务清理关联引用 + 正文延迟回收
      store.clearCheckedRows()
      store.setBatchFeedback({ kind: "deleted", count: rowIds.length })
```

### 边界

- **自定义行生命周期宿主（如 `CardDatabaseView`）**：传入 `onRowAdd` 时隐藏「复制行」；传入 `onRowDelete` 时批量删除逐行调用回调且确认框不提示可 `⌘Z` 撤销；填充柄与批量改值均走 `applyCellChanges`，正常可用。
- **正文克隆失败**：不静默共享 `contentId`，直接中止并提示重试；中途已创建的 pending 正文（ref_count 0）由开库回收自动清理。无 `prepareDuplicateRow` 能力的非桌面宿主不共享宿主正文引用，缺失插件的字段在副本中留空。
- **筛选 / 排序 / 分组视图下复制行**：新行按视图规则落位；若不满足当前筛选导致不可见，给出明确提示条（「已复制 N 行，当前筛选下不可见」+ 撤销）。
- **只读与未知插件列**：填充柄与批量改值均跳过公式、引用、只读及缺失插件列，保留原值。
- **双向关联同步**：填充柄、批量改值（含追加/移除）、复制行与批量删行全部经 `applyCellChanges` / `deleteRows` 落盘，主进程 `data-table-relations.ts` 同一事务维护反向列。

## 分组表头、行操作与表头内联建列（批次 5）

设计稿：`apps/desktop/mockups/database-table-ux/index.html`（已确认；分组表头改为纯纸底 + 展开组 16px 上留白分层，不铺灰/米黄横带）。

### 用户可见结果

- **分组表头增强**：纯纸白底色 + 组间留白与细底线分层；左侧（吸左）展示折叠箭头、分组值（空值标斜体「未分组」，日期分组按粒度显示清晰日/周/月标题）、淡墨等宽行数计数，悬停计数旁出现 **+**（组内添加行，自动预填分组字段值）与 **⋯**（折叠全部 / 展开全部）；组小计自动跟随表尾汇总（`viewConfig.footer`），在对应列对齐展示本组实时小计，折叠后仍可见；配置小计时在同一 40px 内容区内分开占用控制区与小计高度，避免首列汇总丢失和吸左标题遮挡。
- **行操作补全**：有行内正文的条目在首列标题旁展示淡墨正文小图标；悬停整行任意位置时，首列右侧叠出带名字的「打开」胶囊。点击行首手柄或右键行内非编辑单元格呼出统一行菜单：**打开详情**、**在上方插入行**、**在下方插入行**、**复制行 `⌘D`**、**删除**（排序/搜索生效时禁用上下插入并给出原因；只读表仅留「打开详情」）。
- **表头内联建列与弹窗重排**：点表头 `+` 锚定浮出紧凑内联建列面板（顶部自动聚焦列名输入框，下方分类类型网格），点击普通类型或回车 1 步秒建列；点击必填配置类型（公式 / 关联 / 引用）或「先配置格式或选项…」带入列名无缝切进新版列编辑弹窗。列头 `⋯` 菜单同步补「在左侧插入列 / 在右侧插入列」。`ColumnEditModal` 用 4 列可视化类型网格取代旧下拉框，并移除冗余「列宽度」数字框。

### 决策（已确认，按设计稿实现）

1. **分组表头纯纸底留白分层**：与正文行同底色（`bg-surface`），展开组后下一组上方留 `16px` 呼吸间距，连续折叠组紧凑排布，不铺灰/米黄条带。
2. **组小计跟随表尾汇总**：不另建独立的分组小计配置，读取 `viewConfig.footer` 自动在每组表头对应列对齐计算与格式化；表尾无汇总时分组头右侧留空。
3. **行菜单与右键统一**：右键行内非编辑单元格呼出与行首手柄相同的完整菜单；整行悬停首列即叠出「打开」胶囊。
4. **内联建列分层**：无需必填配置的类型（文本、数字、单选、多选、日期、复选框、评分、进度、链接、富文本、图片、附件）1 步直接建列；有必填配置的类型（公式、关联、引用）自动带入列名切进编辑弹窗。
5. **列编辑弹窗重排**：4 列类型网格取代下拉框，移除「列宽度」输入框（列宽直接拖表头竖线调）。

### 模块、虚拟列表扩展与性能设计

| 模块                                                                                                 | 职责                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/database/src/core/tableGroups.ts`                                                          | 纯函数：`buildTableVirtualItems(groups, isGrouped, collapsedKeys)` 生成异构虚拟项（`group-header` \| `row`）并给确定高度（普通行 `40px`、首组/紧邻折叠组的分组头 `40px`、展开组后的分组头 `56px` 含 `16px` 上留白），折叠组省略其全部行；`groupInitialCellValue(column, group, granularity)` 推导组内新增行的默认字段值（日期按日/周周一/月 1 日归一化，空组留空，派生/只读列返回不可写）；`core/grouping.ts` 生成包含字段与日期口径的分组身份，明确区分空值与同名文本 |
| `packages/database/src/DatabaseStore.ts`                                                             | 新增 `addRow(rowData, anchor?: { beforeRowId?: string; afterRowId?: string })`（支持在指定行正上方/下方插行并一步撤销）；`addColumn(column, insert?: { beforeColumnId?: string; afterColumnId?: string })` 支持在任意列左/右插列并一步撤销；折叠状态随视图存 `viewOptions.table.collapsedGroups`（经现有 `setViewOptions("table", ...)` 持久化）                                                                                                                       |
| `packages/database/src/views/TableView/components/GroupHeaderRow.tsx`                                | 独立分组头组件（`React.memo`）：纯纸底 + 可选 `16px` 顶留白、吸左控制区（折叠箭头 / 分组值 / 计数 / 悬停 `+` 与 `⋯` 全部折叠展开）+ 按列对齐的组小计槽；小计只对当前可视区挂载的分组头按 `[group.rows, footer, columns]` 记忆化求值，复用 `evaluateFooter` 与列 `formatScalar`，避免万行表滚动/选格重算                                                                                                                                                                |
| `packages/database/src/views/TableView/components/InlineColumnCreator.tsx`                           | 锚定在 `+` 或列头的内联建列浮层：自动聚焦名称框（留空按类型自动避重命名）、分组类型网格、回车/点普通类型一步建列、点公式/关联/引用或「先配置格式或选项…」切进 `ColumnEditModal`                                                                                                                                                                                                                                                                                        |
| `packages/database/src/views/TableView/components/ColumnEditModal.tsx`、`ColumnHeader.tsx`           | 弹窗改为 4 列类型网格、移除列宽数字框、支持外部带入初始 `initialTitle` / `initialType` / `initialTitleTouched`，插列锚点由 TableView 保存并在提交时传给 Store；列头 `⋯` 菜单新增「在左侧插入列 / 在右侧插入列」                                                                                                                                                                                                                                                        |
| `packages/database/src/plugins/TextPlugin/PrimaryColumnRenderer.tsx`、`TableView/components/Row.tsx` | 首列含正文行显示淡墨正文小图标，整行悬停右侧绝对定位叠出「打开」胶囊；行手柄菜单与行右键菜单共用完整菜单项（打开详情 / 在上方插入行 / 在下方插入行 / 复制行 / 删除）                                                                                                                                                                                                                                                                                                   |
| `packages/database/src/views/TableView/index.tsx`                                                    | 改用 `buildTableVirtualItems` + 异构确定高度 `estimateSize: index => virtualList[index].height`（零 DOM `ResizeObserver` 测量开销），虚拟项按组/行身份提供稳定 key，虚拟项结构变化时调用 `rowVirtualizer.measure()`；单份 `FormulaContext` 供 `FooterRow` 与可见 `GroupHeaderRow` 共享                                                                                                                                                                                 |

### 边界

- **性能防退化**：单滚动容器 + `@tanstack/react-virtual` 异构确定高度（单项高度 O(1)，仅结构变化重建列表，不挂动态 DOM 测量）；折叠组直接不进虚拟列表及交互行序，完整筛选结果仍用于汇总与导出；`FormulaContext` 按 `[columns, pluginManager]` 记忆化且仅可视区挂载的分组头在配置了 `footer` 时才计算小计。
- **自定义宿主与只读视图**：传入 `onRowAdd` 时，组内 `+` 调用 `onRowAdd({ [groupCol.id]: defaultVal })`，不强行操控内部 `rowOrder`；无法消费默认值的宿主配置 `allowAddRowInGroup: false`（卡片数据库），保留普通新增入口；排序/搜索生效时禁用行菜单「在上方/下方插入行」并给出提示；只读表隐藏组内 `+`、隐藏上下插入/复制/删除与内联建列，保留折叠/展开、组小计与「打开详情」。
- **派生列分组**：按公式/引用或只读列分组时，不显示组内 `+`，禁用上下位置插行并说明原因（分组值无法反写）。可写组上下插行继承组字段值；新行被筛选或搜索隐藏时提示并打开详情。
- **分组内新增行且组处于折叠态**：自动展开该组，插在组末（或顶部），并聚焦/滚动定位到新行主列。分组身份绑定字段、类型与日期口径，失效折叠键由 Store 清理；reveal 请求先展开目标组再定位。

## 进度

- [x] 现状盘点与分批
- [x] 关联与引用设计稿评审与决策确认
- [x] 关联与引用实现：字段、写路径、桌面宿主、行详情、MCP 与查询来源、使用文档
- [ ] 关联与引用用户视觉验收
- [x] 数字格式设计稿与实现：配置面板、表格显示与编辑、改百分比时换算已有值、使用文档
- [ ] 数字格式用户视觉验收
- [x] 数据进出决策确认
- [x] 数据进出实现：选区与复制粘贴、导入到表、导入为新数据库、导出（CSV / Excel）、拖入文件、使用文档
- [ ] 数据进出用户视觉验收
- [x] 批次 2 剩余（填充柄 / 批量操作 / 复制行）设计稿评审与决策确认
- [x] 批次 2 剩余技术方案确认与实现（纯函数核心、Store、桌面正文克隆宿主、TableView 交互与测试、使用文档）
- [ ] 批次 2 剩余用户视觉验收
- [x] 批次 5（分组表头 / 行操作 / 表头内联建列）设计稿评审与决策确认
- [x] 批次 5 技术方案实现（异构虚拟项与分组头、行操作与右键菜单、内联建列与弹窗重排、文档与测试）
- [ ] 批次 5 用户视觉验收

## 验证

- 写路径契约：`data-table-relations.test.ts` 覆盖反向列创建、双向增删、删行清理（含单向关联）、删列降为单向、格子过滤与截断、自关联。
- 派生：`packages/database/src/core/__tests__/relations.test.ts` 覆盖平均跳过空值与已删行、目标删除、自关联读最新行、公式引用引用列。
- 数字格式：`field-model.test.ts` 覆盖货币负号、百分比浮点、舍入为 0 的负数；`NumberPlugin/__tests__/ConfigPanel.test.ts` 覆盖改百分比时何时换算；`undo-order.test.ts` 覆盖格式与换算同一步撤销。
- 批量编辑、填充柄与复制行（实现后验证）：`core/__tests__/fill.test.ts`（数字复制 vs 等差递增、负步长、日期按天/周/月与月末边界、跳过只读列、关联 `limit: "one"`、拖回源内取消、模式切换替换栈顶撤销）、`core/__tests__/batchEdit.test.ts`（设值/清空、多选与关联替换/追加去重/移除、只读过滤）、`core/__tests__/duplicate.test.ts`（深拷贝、跳过派生列、正文 id 替换、`rowOrder` 紧贴插入与撤销复原）。
- 分组表头、行操作与内联建列（实现后验证）：`core/__tests__/tableGroups.test.ts`（异构虚拟项高度与折叠省略、连续折叠组紧凑高度、组内新增行默认值推导含日/周/月与空组与派生列过滤、上下插行与左右插列顺序及一步撤销）；`core/__tests__/projection.test.ts` 覆盖折叠后的导航、选区、填充、勾选、导出、定位与键清理；`views/TableView/__tests__/grouped-interactions.test.tsx` 以真实虚拟器验证等数量重新分组、组内插行和宿主能力；列编辑与内联建列现有/新增交互测试覆盖草稿、名称来源、输入法和还焦。
- 界面由用户视觉验收。
