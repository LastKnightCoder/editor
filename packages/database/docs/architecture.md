# @tau/database 架构文档

本文档拆解 `packages/database`（`@tau/database`）组件包的架构、数据流、插件体系与多视图实现，并提供维护、缺陷修复与功能扩展的实践指南。桌面宿主装配见 `apps/desktop/src/features/shared/database/`。

## 技术栈

React 19（peerDependency，宿主提供）+ TypeScript + Zustand（状态与快照）+ ahooks；UI 与主题用 `@tau/ui` / `@tau/themes`（颜色只消费 `--tau-*` 语义类）；react-dnd（列/视图拖拽，宿主提供 DndProvider，peerDependency）；@tanstack/react-virtual（表格/画廊虚拟滚动）；dayjs（日历视图）；immer / lucide-react / uuid。

## 文件结构

以下相对路径均在 `packages/database/src/` 下：

- 入口：`Database.tsx`——装配扩展（`extensions.ts` 的 installDatabaseExtensions）、创建 Zustand store、绑定键盘/列宽事件、渲染视图与 tabs。
- 状态：`DatabaseStore.ts`——单一数据源（columns/rows/views/viewConfig/history/selection/query/projection）。
- 插件：`plugins/*`——内置列类型、过滤/排序/分组/搜索策略、beforeSave/afterLoad；公式引擎在 `core/formula/*`。
- 视图：`views/TableView | GalleryView | CalendarView | KanbanView | TimelineView | ChartView`——同源数据（store 内统一投影）不同呈现；各视图通过 `definition.ts` 合并声明组件、配置面板和投影行为，`views/builtInViews.ts` 汇总内置定义，`ViewRegistry` 管理实例注册表。
- 组件：`components/RowDetailModal`、`components/FormulaBuilder`、`ViewTabs`、`FilterPanel/GroupPanel/SortPanel`、`ViewTypeSelectModal` 等。
- Hook：`hooks/*`（单元格编辑、列宽、可见列、键盘导航、校验、行详情开合）。
- 常量：`constants/select.ts` 的 SELECT_COLORS 与 `@tau/ui` Tag 七色板对应。
- 桌面宿主：`DesktopDatabase.tsx` 装配 tau.desktop 扩展并做切库保护；`desktopExtension.tsx` 贡献资源字段、link 覆盖、正文会话与应用内链接；`plugins/*`（宿主侧）提供 image/attachment/rich-text 字段与 link 渲染覆盖。

## 数据模型与对外 API

- `ColumnDef`：id/title/type/config/width/hidden/isPrimary/validation；`config` 由插件自定义。
- `RowData`：`{ id, [columnId]: CellValue }`；CellValue 形态由插件决定（date 为 `{start,end}`，select 为 optionId，multiSelect 为 optionId 数组 等）。
- `TableViewConfig`（@tau/shared）：columnOrder/columnWidths/rowOrder/groupBy/sorts/filters（FilterGroup 条件树）/footer（表尾汇总：单列聚合或以各列汇总为叶子的组合表达式）+ galleryConfig（封面类型/图片列）、calendarConfig（日期列）、kanbanConfig（分组列/列顺序）。
- Props 要点：`dataTransfer` 导入导出的宿主能力（见「选区、复制粘贴与导入导出」）；`data/columns/views/activeViewId/viewConfig` 必填；`extensions` 声明式扩展集合（必须引用稳定，变更即报错）；`relations` 关联宿主（见「关联与引用」）；`config` 控制增删行列开关（`allowAddRowInGroup` 可单独关闭无法消费默认值的宿主组内新增）；`onDataChange`（仅用户操作触发）/`onViewConfigChange`；视图 CRUD 回调（onCreateView 等）；行回调（onRowDetailOpen/onRowAdd/onRowDelete/onRowCleanup/onDetachedRowPatch）；`theme/readonly/bare/className`。
- `DatabaseRef`：`deleteRow/addRow/updateRow/getRows/getColumns`、`subscribeData(listener)`（订阅实例列与行的变化）、`openRowDetail(rowId)`（按当前视图的详情形态打开某行）、`dispatch(command, source?)`（外部变更入口：`rows.apply` 差量 / `rows.receive` 确认快照 / `dataset.receive`（整体替换，如只读查询结果）/ `dataset.reconcile`（三方合并持久化表快照，submitted 标识保存确认）/ `related.receive` 关联快照 / `column.configure` / `column.resize` / `view.receive` / `view.remove` / `views.reorder`）、`setQuery(query)`（会话查询，不写入视图配置）。

## 状态管理与数据流

- 初始化 `createDatabaseStore`：合并列宽（viewConfig.columnWidths ‖ col.width ‖ 200）、行/列顺序回落初始数据序、filters 深拷贝。
- 用户编辑：store 更新行列数据后 `commitHistory`（最多 50 条，redo 栈遇新操作截断）；Database.tsx 订阅 store 按 `lastChange`（source 为 "user"）触发 onDataChange/onViewConfigChange。
- 外部更新：必须经 `ref.dispatch(command, "external")`——改 props 不会覆盖本地编辑；桌面适配以 `dataset.reconcile` 合并列与行，确认基线之外的新本地修改保持不变；保存确认按 submitted 校正已有撤销快照，真正的外部变更重建撤销基线。行字段差量携带 expected，列变化携带 expectedColumns，供宿主拒绝过期覆盖。
- 保存与失败：用户数据变更携带修改前的数据和稳定的历史操作身份；宿主拒绝保存时，实例回退该差量与对应历史，保留随后独立编辑。桌面宿主串行保存，并从后续排队差量中剔除已拒绝的修改；保存确认仅发给发起操作的同一实例与连接。
- 查询投影：store 的 `commit` 在数据/视图/查询变化时经 `core/projection.ts` 的 `projectDatabase` 重算一次，管线为：关联标题与引用派生 → 公式派生 → filters → search → sorts → rowOrder 合并 → groupBy；四种视图、键盘导航与拖拽共用投影结果。组间可出现同一记录，`projection.allRows/rows/rowIds` 均按记录 ID 去重。表格折叠组从 `projection.rows/rowIds` 中省略，选区、勾选与填充只消费该可见行序；`projection.allRows` 和各组的 `rows` 保留完整筛选结果，供表尾、组小计与整表导出使用。通用分组键包含字段 id、类型、日期分组依据与粒度，并区分空值和同名文本；Store 按未筛选的分组身份清理失效折叠键，定位折叠组内的格子会先展开该组。
- 日期筛选：日期列与日期公式按宿主本地自然日求值，周一为自然周起点，滚动窗口包含今天；区间列的整段「是」按重叠判定。视图或会话查询包含相对日期时，本地午夜、前台唤醒及保活恢复会静默刷新投影，清理填充等临时交互状态，不写入保存事件或撤销历史。
- 行/列生命周期：删列是纯数据操作（正文引用由主进程按差集维护并延迟回收，无插件清理钩子）；删行经宿主 `onRowCleanup`（删除前行快照）；新增正文一律 `createPendingContent`（ref 0 + 待回收登记），保存进表时由主进程差集 retain。

## 插件体系（CellPlugin）

- `CellPlugin`：type/name/Icon/Renderer（必需）/Editor（可选，editable）/DetailRenderer（可选，行详情里替代单元格渲染与编辑）/beforeSave/afterLoad（格式归一化）/getGroupKey/sort/filters（按列及可选的当前列集合、关联快照、插件管理器上下文给出）/search/valueType/toScalar/formatScalar（参与汇总与公式的值口径，未声明 valueType 只能计数）/capabilities（date/singleOption/multiOption/boolean/images 字段能力声明）。
- 筛选定义：`ValueEditor` 提供条件值编辑器，`labelKey` 在渲染层翻译操作符，协议值不随语言改变；`hidden` 规则继续服务历史条件，不出现在新增菜单。投影按列解析一次规则，面板与投影使用同一份筛选上下文。
- 注册：`PluginManager.registerPlugin` 遇重复 type 报错，显式替换用 replacePlugin；内置插件与扩展贡献（fieldTypes/fieldOverrides）在装配扩展时统一注册。字段插件无 onMount/onUnmount，实例级启停由扩展 activate() 承担。
- 能力查询：视图与面板只经 `hasCapability(type, capability)` 判定（日历日期列、看板分组列、封面图片列），不按列类型名特判；搜索未实现时回落字符串包含。
- 内置列类型：text / number / date（单/区间，兼容旧数据）/ select / multiSelect / checkbox / link / star / progress / formula（表达式存 config，值只在投影派生 `{value, error?}`，可筛选/排序/搜索/分组）/ relation / lookup（见「关联与引用」）。
- 图片、附件与富文本字段不在包内：由桌面扩展 tau.desktop 经 fieldTypes/fieldOverrides 贡献，缺失插件的字段不可编辑并保留原值。
- 主列保留字段类型与原始值，表格沿用字段 Renderer 并附加详情入口。画廊、日历和详情标题经 `PluginManager.getCellText` 读取字段 model 的 `toText`，未提供 model 时转为字符串；展示不改写行值或视图配置。

## 关联与引用

- relation 列的值是目标表行 id 数组，config 为 `RelationColumnConfig`（targetTableId、limit、双向时的 reverseColumnId；新建双向列时带 reverseTitle，由宿主写路径建好反向列后换成 reverseColumnId）。lookup 列 config 为 `LookupColumnConfig`（relationColumnId、targetColumnId、op：show 或 9 个汇总算子），值不落库。
- 包内不读取其他表：宿主经 `relations`（`DatabaseRelationHost`）提供 `related` 快照（selfId、目标表的列与行、已确认删除的目标）以及 listTargets / openRow / openTable / createRow / patchRow。`related` 变化经 `related.receive` 进入 store 并重新投影，不进撤销与保存。
- `core/relations.ts` 的 `deriveRelatedRows` 在公式之前派生：关联列的目标行标题写在派生行的隐藏键上（只供搜索、筛选、排序、分组），lookup 列写成 `{ values, value, error? }`。引用与其依赖的公式通过显式栈按实际字段依赖求值，公式列排序也使用显式栈，长依赖链不占用 JavaScript 调用栈，未选中的条件分支不触发依赖；循环依赖返回稳定错误码；自关联读实例内的最新行；lookup 不能直接引用另一个 lookup。派生结果按列定义、关联快照缓存，依赖本表（含间接依赖）时同时以全部行失效缓存。纯数据入口 `deriveTableRows` 与逐行入口 `createTableRowDeriver` 复用同一求值器；非 UI 宿主可通过 `RelatedTables.resolveTable` 按需提供目标表，通过共享 `budget` 限制公式节点、依赖遍历与派生文本。字段 model 的 `afterLoad` 与 UI 插件共用，可接收同一预算；model 公式编译、派生与 Markdown 导出共用唯一求值上下文。
- 日期引用筛选读取目标日期字段（含日期公式）的规则，对每个来源原值求值，任一来源满足即命中；空值条件仍判断整个引用结果。原样显示的文本标量与历史文本筛选保持原语义；目标暂未加载或失效时，已有日期比较条件不命中行。
- 列失效（目标表已删除、关联列或目标字段不存在）由 `relationColumnIssue` 返回错误码、展示层翻译：表头换成警示样式，关联的数据库已删除时视图上方给出说明与删除此列。
- 没有宿主的实例不提供关联与引用类型；引用要先有关联列。行详情里关联字段显示为关联行列表，点击后在同一个详情里叠开目标行的字段（经宿主 patchRow 写回），可逐层返回或在原表中打开。
- 自关联的本地反向差量在生成保存事件前同步，进入同一撤销步。双向同步、反向列维护与删行清理属于宿主写路径；两端单行约束冲突整笔拒绝，撤销恢复关联列时重新建立双方指针。桌面实现见 `apps/desktop/src-electron/main/modules/tables/data-table-relations.ts`。 删行确认的正文与入链影响由宿主 `getRowDeleteImpact` 读取，读取失败可重试且不能确认删除。主进程删除行时返回不透明的跨表入链撤销凭据，桌面宿主按历史操作保存并在对应的撤销／重做请求中回传 `restore`；主进程在同一事务内校验关联字段配置和被清理后的格子值，再恢复入链，外部变更冲突整笔拒绝，不覆盖他人修改。凭据不持久化，公共包不解析桌面字段与凭据内容。

## 选区、复制粘贴与导入导出

- 选区：store 的 `selectedCell` 是当前格，`selectionAnchor` 是区域的另一端（null 时只选这一格）；`core/selection.ts` 按投影的行序与列序求矩形。拖选、Shift 点击、Shift + 方向键、点表头选整列、⌘A 全选；视图切换或任一端离开投影时锚点失效。
- 多行勾选与批量操作：store 的 `checkedRowIds` 与单元格选区严格互斥（勾选行清除格子选区，框选格子清除行勾选），视图切换或外部更新时清空，投影过滤后自动收敛。表头与数据行共享 `52px` 双槽位对齐（手柄位 + 行号/复选框位）；勾选态底部渲染常驻不透明 `BatchActionBar`（批量改值 / 复制行 / 删除 / 取消），`BatchEditPopover` 按 `core/batchEdit.ts` 复用字段编辑器，多选与多行关联支持替换 / 追加 / 移除，单列多格选区也可经状态行或 Enter 直接触发免选列改值；勾选态 `⌫` 走应用内确认框后调 `deleteRows` 一步撤销；自定义 `onRowDelete` 宿主逐行等待完成，失败保留未完成行供重试，不承诺本地撤销。
- 填充柄与复制行：单格与多格选区右下角渲染填充柄，`core/fill.ts` 支持单轴拖拽预览、双击向下填满当前视图/分组、自动跳过只读/公式/引用/含 `contentRefs` 字段，并在数字/日期填充完成后提供「填充选项」以 `applyCellChanges(..., { replaceHistory: historyRevision })` 原地切换模式且不新增撤销步；历史修订号独立递增，其他编辑使填充上下文失效。复制行经 `core/duplicate.ts` 生成新行并通过 `applyCellChanges(..., { insertAfterRowId })` 紧贴插在原行后；宿主经可选插槽 `prepareDuplicateRow`（桌面端深拷贝行内正文与富文本单元格正文）与 `hasRowBody` 隔离持久化实体字段，包内不感知 `detailContentId`；缺失插件的字段在副本中留空，避免复制无法识别的正文引用。
- 批量写入统一为 `CellChanges`（新列、已有列的新配置、格子补丁、新行），经 `applyCellChanges` 一次提交、一步撤销。粘贴、⌫ 清空、填充、批量改值、复制行与导入都走它；转换不了的格子记在 `cellMarks`，下一次用户编辑时清除。定位可见问题格时由表格虚拟列表先挂载再滚动；视图外的问题格打开所在行的详情，保持当前视图的数据范围。
- 文本转值由字段 model 声明：`fromText(text, column)` 接收保留首尾空白的非空文本，返回值或 undefined，`withTextOptions(texts, column)` 在写入前补齐配置（单选、多选新建选项）。关联按目标行标题匹配、匹配不到留空，不在目标表新建行；只读列、公式、引用与未声明 `fromText` 的字段不接受文本写入；清空独立判断可写性，不依赖文本转换能力。表格文件里已带类型的数字、布尔与日期先按类型直取。
- 复制写制表符文本与 HTML 表格，外部表示中日期为本地绝对日期、选项与关联为名字；HTML 同时携带字段类型、必要配置及原值，Tau 内部粘贴保留日期范围和关联行身份，跨类型或外部粘贴按文本转换。HTML 表格展开跨行、跨列合并；富格式剪贴板写入失败时降级到纯文本。剪贴板比剩余列宽时先问新建列（类型按内容推断）还是截断。
- 导入导出：文件的选择、读取与保存由宿主经 `dataTransfer`（`DatabaseDataTransferHost`）提供，包内收到的是按工作表分好的格子（`ImportFile`）。导入到已有表由 `planImport` 生成 `CellChanges` 与撤销信息，重名按目标字段转换后的值匹配新增、更新（空值不覆盖）或跳过；撤销导入按前后差量恢复格子与选项配置，保留后续手工改值、配置修改及仍被使用的新选项；导入为新数据库用 `buildImportedTable` 推断每列类型，独立组件 `ImportNewDatabaseDialog` 不依赖 Database 实例。导出取派生并按字段读取规则归一化后的值，CSV 由 `toCsv` 生成（UTF-8 带 BOM），文本空白原样保留。桌面文件宿主支持 UTF-8、GB18030/GBK 与带 BOM 的 UTF-16 文本；Excel 完整加载前流式校验每表 20 万行、整本展开 100 万格、解压 128 MB 的读取限额（含隐藏表），导入规划上限为 5 万行；无缓存结果的公式明确报错。

## 视图系统

- **表格**：列拖拽/列宽调整（最小 50）/异构虚拟滚动（`core/tableGroups.ts` 生成 `group-header` 与 `row` 确定高度项，展开组后留 `16px` 顶间距，折叠组直接省略其全部行，折叠键存 `viewOptions.table.collapsedGroups`）/分组头 `GroupHeaderRow`（纯纸底、吸左控制区含计数/折叠/组内添加/全部折叠展开，仅对可视挂载组按 `viewConfig.footer` 记忆化计算所有可见列的组小计；有小计时控制区与小计在同一内容高度内分层占位，小计沿列宽横向滚动）/行拖拽与上下精确插行（继承可写分组值；排序、搜索或不可写分组下禁用位置插行；被筛选隐藏的新行打开详情并提示）/行首手柄与行右键共享统一菜单（打开详情、上下插行、复制行、删除）/首列正文标识与整行悬停「打开」胶囊/表头 `+` 与列头左右插列走 `InlineColumnCreator`（普通类型一步直建，必填配置类型带入列名切进 4 列类型网格的 `ColumnEditModal`）/表尾汇总行（配置存 `viewConfig.footer`，汇总输入是投影后的行）；主列不可删。
- **画廊**：响应式列数（ResizeObserver，最小 320px，1~6 列）+ 以卡片行为虚拟项；分组头用插件 Renderer + 计数；分组下新增行继承分组字段值；封面正文/资源预览由宿主 GalleryCover 插槽提供。
- **日历**：依赖声明 capabilities.date 的日期列（isRange 决定 endDate）；行映射为事件（title 取主列）；点击日期/拖拽区间创建行。
- **看板**：按单选、多选、复选框、日期、关联或布尔及枚举公式分列，可用次级分组生成泳道；多选列通过 `capabilities.multiOption` 识别，按有效选项展开，同一记录可跨列、跨泳道出现。分组与列序配置存 `viewOptions.kanban`；多选跨列拖动替换来源选项并保留其余选项，拖入未分类清空该字段；列与泳道同时变化经 `updateCells` 一次提交和撤销，公式及只读字段不回写。
- **图表**：`ChartView` 消费筛选后的投影，聚合层保留数值精度并提供稳定系列 key 与下钻成员；分组维度、散点 X/Y 和热力日期字段分别保存在 `viewOptions.chart`。图表在展开分类与系列的成员交集前检查展示预算，超限时提示筛选；KPI 仍使用完整统计。缺失值与同名文本分别分桶，下钻成员按页显示。原始多值维度按成员拆项，同一行在同一类别与系列中只记一次；跨类别的合计表示类别归属数量，可能大于原始记录数。
- 视图管理：ViewTabs 处理切换、拖拽排序、内联重命名、ConfirmDialog 删除、ViewTypeSelectModal 创建（类型卡片与必填列校验由视图定义驱动）；创建时复制当前配置并附加专属配置。只有使用通用分组的视图提供分组工具，`grouping: "none"`、`"view"` 与自定义分组视图不消费通用 groupBy。

## 交互

- 键盘导航 `useKeyboardNavigation`：箭头/Enter/Space，按实例根节点仲裁（让位输入与输入法组合）；非编辑态进入编辑（若插件 editable）。
- 删除等确认走 `@tau/ui` ConfirmDialog/Dialog；readonly 禁用交互入口。

## 行详情与富文本

- `RowDetailModal` 包内骨架（左正文右属性栏，<960 容器查询退化单栏，同一棵树重排）。打开来源：行点击或宿主 onRowDetailOpen 接管。
- 正文由宿主插槽 RowDetailBody 提供（桌面为 ContentEditor 会话）；关闭/切换行前等待插槽 flush()；卸载后补丁经 onDetachedRowPatch 提交（带原行预期值，迟到结果不重建已删除行）。
- 派生数据宿主可声明 slots.retainRowDetail，在结果移除当前行时保留打开时的行快照和正文实例；宿主核对来源是否仍存在并解释结果变化。普通数据库默认仍在行删除时关闭详情。保留快照不把已消失的行重新写入 store。
- 字段渲染器与正文插槽可消费 RowDetailCloseContext，在打开来源前等待当前正文 flush 并关闭详情；导航仍由宿主处理。
- 正文 flush 失败时保留当前行和详情，不继续关闭、切换行或来源导航。插槽经 onSaveFailureChange 报告失败与恢复：失败期间头部的上一条 / 下一条 / 关闭不可用并说明原因，恢复入口由插槽原位提供。
- 宿主可声明 slots.rowDetail：hostLead 把头部左侧交给插槽（经 leadSlot portal 渲染来源导航）；compactProperties 让窄窗口把属性折成标题下的摘要行与原位展开，正文紧随标题；useForm 按行返回 "fields" 时不挂正文插槽，弹窗收窄只展示字段；返回 "panel" 时不开弹窗，改渲染宿主 Panel（拿到行、位置、上一条 / 下一条、关闭与只读属性列表），主列入口图标随形态变化。
- 当前行离开投影但详情保留时，头部以「不在结果中」代替计数，上一条 / 下一条从它最后所在的位置继续。
- 属性与标题实时写回 store；详情侧可增删列（受 readonly/allowDeleteColumn 限制）；属性栏上移/下移排序（非拖拽）；上一条/下一条按当前视图投影后的行序。
- 文本主列使用标题输入框；其他类型的主列使用 PropertyRow，沿用字段的 Renderer、Editor 和保存转换，禁止将对象、日期或布尔值通过标题输入框保存为字符串。

## 扩展指南

**新列类型**：实现 CellPlugin（Renderer 必需、Editor 可选）；需要持久化格式转换提供 beforeSave/afterLoad；需要作为日历/看板/封面列时声明 capabilities；在 plugins/index.ts 注册到 builtInPlugins，或业务专属字段经宿主扩展 fieldTypes 贡献（不必进包）；自定义筛选在插件 filters 加操作符与初始值（operator 文本唯一）。

**新视图类型**：声明 `DatabaseViewDefinition`，组件参考 Table/Gallery 透传 pluginManager/theme/readonly 与行列回调；内置定义加入 `views/builtInViews.ts`，扩展定义由实例注册表装配。创建弹窗由注册表驱动，不在 ViewTabs/Database.tsx 加类型分支；专属配置保存到 `viewConfig.viewOptions[type]`。

## 排查与调试

- 数据不同步：用户编辑只经 lastChange（source "user"）上行；外部变更必须经 ref.dispatch(command, "external")。
- 列类型缺失/渲染异常：检查 builtInPlugins 或扩展 fieldTypes 注册（重复类型装配时报错）；column.type 与插件 type 对齐。
- 筛选不生效：插件 filters 的 operator 与 FilterPanel 下拉一致，处理 requiresValue。
- 日历/看板无法创建：至少一列声明 capabilities.date/singleOption（公式列结果为日期也不算）；查 views/registry.ts 元数据。
- 列删除后正文疑似泄漏：删列为纯数据操作，contentId 由主进程 DataTableTable 在写路径事务内按新旧差集 retain/releaseDeferred，释放到 0 只登记 content_pending_releases，开库回收超 7 天宽限且仍为 0 的正文；宽限期内撤销/粘贴会重新引用并撤销登记。
- 行详情未保存：查插槽 flush()、createPendingContent 成功与 detailContentId 回写、onDetachedRowPatch 是否被主进程拒绝（行已删或旧值冲突）。
- 键盘导航失效：按实例根节点仲裁，焦点在其他实例或输入框时不响应。
- 虚拟滚动错位：调 estimateSize、保持行高稳定。

## 关键调用链

- 入口事件流：Database.tsx → 视图组件回调 → store commit → lastChange → onDataChange/onViewConfigChange。
- 投影管线：projectDatabase（关联与引用 → 公式 → filters → search → sorts → rowOrder → groupBy）→ 各视图按 projection.rowIds/groups 渲染。
- 视图创建：ViewTabs → handleCreateView（registry createConfig 追加专属配置）→ onCreateView → view.receive → set*Config。
- 行详情：RowDetailModal → 属性实时写回（卸载后经 DatabaseWriteContext 的 commitRowPatch）→ 正文插槽 flush() → 宿主 createPendingContent + onRowChange 回写 detailContentId。
- 列宽：useColumnResize → store.resizeColumn → columnWidths + viewConfig。
