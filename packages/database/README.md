# @tau/database

仓库内 React 多视图组件包，提供表格、画廊、日历、看板、字段插件、查询投影与通用行详情。源码由宿主构建，不单独发布 npm。包架构、插件体系与扩展指南见 [docs/architecture.md](./docs/architecture.md)。

## 宿主接入

组件需要宿主提供 React、React DOM、react-dnd，以及已有的 DndProvider。UI 与主题使用 `@tau/ui`、`@tau/themes`；主题运行时由宿主初始化并清理，Database 不创建全局 Provider。

```tsx
import Database, { type DatabaseRef } from "@tau/database";

<Database
  ref={databaseRef}
  columns={columns}
  data={rows}
  views={views}
  activeViewId={activeViewId}
  viewConfig={viewConfig}
  onDataChange={saveData}
  onViewConfigChange={saveViewConfig}
/>;
```

所有组件、类型、插件管理、store、Context、hooks、DateValue 与 DatePluginConfig 均从根入口导入；不深引 src。视图协议为 DatabaseView / CreateDatabaseView，只含界面需要的标识、名称、类型、顺序与配置；表身份、时间戳、引用计数和正文身份均由宿主掌握。根入口导出内置通用字段插件及 builtInPlugins。

## 字段 model 子入口（`@tau/database/model`）

字段的纯数据部分与 React 组件分文件（D-137）：`defineFieldModel` 声明 `DatabaseFieldModel`（`toText` 值转纯文本、可选 `contentRefs` 正文引用、`resources` 文件资源声明、`valueType` / `toScalar`），内置字段经 `builtInFieldModels` 提供（relation 的 toText 输出行 id，需要标题的消费方先按目标表换成标题）；根入口的 CellPlugin 从同一份 model 组装纯成员，行为不变。主进程与 MCP 等非 UI 消费方只依赖该子入口。子入口的运行时依赖闭包不可达 React / DOM 与 UI、状态库（type-only 导入不计入），由 `scripts/check-database-boundaries.mjs` 守护；新增成员时保持 model 文件零 `.tsx`、零 UI 导入。

字段还可声明 `ConfigPanel`（列配置编辑面板，受控组件，ColumnEditModal 在类型区下方渲染；未声明的字段保存时不改动 config）与可选 `validateConfig` 保存前最终校验（可同时返回 `cellValues`，即随配置一起改的本列单元格值，如数字列改成百分比时 80 → 0.8，与列修改同一步撤销）；面板需要更宽弹窗时在组件上挂 `dialogWidth` 静态属性（如公式构造器 880）。

筛选定义可通过 `filters(column, context)` 读取当前列集合、关联快照和插件管理器；投影与筛选面板传入相同上下文。定义可指定 `ValueEditor`、词典键 `labelKey`，以及仅供历史条件展示和求值的 `hidden` 规则。日期引用按来源日期规则逐值判断，任一来源满足即命中，原样多值显示及文本运算口径保留。

文件资源沿用 `@tau/db-schema/content-resources` 的静态声明和解析器，路径以 `{ value: 单元格值 }` 为根，例如图片字段 `resources: [{ path: "value[].url", kind: "image" }]`；不增加资源枚举回调。

字段配置按当前结构直接读写：Database 初始化保留输入配置，外部 `column.configure` 原样应用配置；配置相同时不提交，避免宿主刷新清空撤销栈。字段 model 不声明历史配置升级器。 日期以 `{ start, end }` 范围保存；早期单个时间戳读作同一天的范围，时间戳和 Date 输入在保存入口归一化。

宿主 Tailwind v4 入口导入主题 token、主题 Tailwind 桥接和 UI 公共样式，并显式扫描本包与 UI 源码：

```css
@import "tailwindcss";
@import "@tau/themes/tokens.css";
@import "@tau/themes/tailwind.css";
/* 下列路径相对宿主 CSS 文件；examples/database/src/style.css 使用这组路径。 */
@source "../../../packages/database/src";
@source "../../../packages/ui/src";
```

宿主入口另需导入 `@tau/ui/styles.css`。Web 接线示例位于 `examples/database`，启动命令：`pnpm --filter @example/database dev`。

## 数据与状态

- data、columns、views、activeViewId、viewConfig 提供实例初始状态，重渲染不覆盖本地编辑。
- 用户编辑经 onDataChange/onViewConfigChange 通知宿主持久化；行差量携带被修改字段的 expected 原值，列变化携带 expectedColumns，宿主在事务内拒绝过期覆盖。onDataChange 可返回已保存的列与行，供宿主确认回写；会话查询不写入视图配置。
- 外部确认更新经 `ref.dispatch(command, "external")`，不触发保存回调；使用 rows.apply 提交字段差量，rows.receive 提交行快照；持久化表使用 dataset.reconcile 合并确认的列与行，保留读取期间的本地修改。保存确认携带 submitted（该次提交的数据），保留并校正撤销历史；真正的外部变更仍重建撤销基线。
- 查询经 `ref.setQuery()` 接入；四种视图、键盘与拖拽共用内部 projection。
- 键盘仅作用于事件目标所在实例，输入、输入法组合及导航组合键让行。
- Cmd/Ctrl+Z 撤销、Shift+Cmd/Ctrl+Z 或 Ctrl+Y 重做，只覆盖行与列数据（经 user 变更落库，视图配置不回滚）；真正的外部数据变更到达时撤销栈以新数据重建基线。
- 行详情的卸载草稿和异步正文经 onDetachedRowPatch 提交行标识、字段补丁与原行预期值；父级订阅退出后不再调用整表 onDataChange。宿主检查最新目标并返回是否应用，缺少该能力或目标删除时拒绝提交。宿主只按实体身份建立实例，不按活动视图重挂载。
- 表格视图底部有表尾汇总行，配置存 `viewConfig.footer`（列 id → `{ kind: "aggregate", op }`），按视图持久化；汇总输入是投影后（筛选后）的行。宿主持久化视图配置时须保留 `footer` 键。
- 通用字段、查询配置经 shared 的纯类型入口复用；本包不消费持久化模型，也不访问 SQLite、Electron 或业务页面。插槽接收的行字段是不透明数据，不读取业务标识。

## 宿主能力

宿主经 `extensions` 装配字段、视图与插槽，集合在实例内必须引用稳定（模块级常量或 useMemo），变化即报错（D-135）：

```tsx
const acmeExtension = defineDatabaseExtension({
  id: "acme.fields", // 必须带命名空间
  create: () => ({
    fieldTypes: [RatingPlugin], // 新增类型，与内置或其它扩展重复即报错
    fieldOverrides: [{ type: "link", patch: { Renderer: LinkRenderer } }], // 浅合并改造已有类型
    views: [timelineViewDefinition], // 贡献视图（见下），与内置或其它扩展重复即报错
    aggregates: [
      {
        op: "acme.range", // 必须带命名空间，与内置 9 个或其它扩展重复即报错
        label: "极差",
        valueTypes: ["number"], // 缺省表示适用所有类型（含未声明值类型的列）
        resultKind: "numeric", // count：整数不按列格式化；numeric：按列 formatScalar 格式化
        compute: values => {
          const numbers = values.filter((v): v is number => typeof v === "number");
          return numbers.length ? Math.max(...numbers) - Math.min(...numbers) : null;
        },
      },
    ],
    commands: [
      {
        id: "acme.markDone", // 必须带命名空间，与其它扩展重复即报错
        label: "标记完成",
        placement: "row", // row：行菜单；column：列头菜单；toolbar 暂无承载点
        when: ({ api, rowId }) => Boolean(rowId && api.getRow(rowId)),
        run: ({ api, rowId }) =>
          api.updateCells([{ rowId: rowId!, columnId: "done", value: true }]),
      },
    ],
    slots: { RowDetailBody }, // 每个插槽键只能由一个扩展提供
    activate: () => () => {}, // 每实例挂载启动，返回值在卸载时清理
  }),
});
const extensions = [acmeExtension];
<Database extensions={extensions} {...props} />;
```

`create()` 每个实例调用一次，实例级状态放在其闭包内。覆盖在全部 `fieldTypes` 注册后应用；目标不存在、同一类型被两个扩展覆盖均报错。扩展不从本包获得文件、导航或模型等宿主能力，所需能力由宿主侧扩展自行持有。图片、附件、富文本与卡片业务字段由宿主扩展提供；缺失插件的字段不可编辑并保留原值。

扩展可贡献表尾聚合算子（D-137）：算子经每实例的 `AggregateRegistry` 登记（内置 9 个走同一结构同一注册路径），表尾菜单在内置分组后追加扩展算子组、按列 valueType 过滤，计算经登记表求值。只有表尾使用扩展算子——`FooterSpec` 的 `op` 放宽为 string，公式（含表尾组合表达式的 aggregate 节点）仍只认内置 `AggregateOp`（D-121），`FormulaBuilder` 与公式校验不开放扩展算子。配置了未登记算子（扩展被移除）的表尾格显示为空、菜单不选中，配置原样保留不清除；主进程 `normalizeFooter` 对 op 只校验字符串。

扩展可贡献命令（D-137）：`commands` 声明出现位置（`row` 行菜单、`column` 列头菜单、`toolbar` 工具栏），经 `CommandContext` 收到受控的 `DatabaseCommandApi`（`getColumns`/`getRows` 返回副本；`updateCells`/`deleteRows` 批量提交且只产生一次撤销步；readonly 实例写方法直接返回、不显示任何扩展命令）。行菜单扩展项排在「删除」之前、列头扩展项排在「编辑」之后「删除」之前，与内置项之间有分隔线；内置的编辑/删除保持原确认流程，不改为命令。`run` 抛错或 reject 经 `@tau/ui` toast 报错，不影响表格。toolbar 当前没有现成的溢出菜单承载点，placement 类型保留、暂不渲染。

插槽 `useFormulaAssist` 是 hook：返回调用模型的函数，返回 undefined 时公式构造器不显示 AI 输入框。

字段插件经 `capabilities`（`FieldCapabilities`：date / singleOption / multiOption / boolean / images）静态声明值格式与内置同名字段兼容，视图与面板只经 `PluginManager.hasCapability` 判定可用性（日历日期列、看板分组列与完成列、日期分组粒度、封面图片列），不按列类型名特判。能力不从 `valueType` 推断：公式列结果为日期也不能作日历列。

扩展可贡献视图（D-137）：视图定义把元数据与组件合一（`DatabaseViewDefinition`），内置四视图（table / gallery / calendar / kanban）走同一注册路径。

```tsx
import type { DatabaseViewDefinition } from "@tau/database";

interface TimelineOptions {
  granularity: "day" | "week" | "month";
}

const timelineViewDefinition: DatabaseViewDefinition<TimelineOptions> = {
  type: "acme.timeline", // 扩展视图必须带命名空间（含 "."），否则装配时报错
  name: "时间线",
  icon: TimelineIcon, // ComponentType<{ className?: string }>，不限定 lucide 图标
  Component: TimelineView, // 接收 DatabaseViewComponentProps（pluginManager/theme/readonly/行回调等）
  createOptions: () => ({ granularity: "month" }), // 创建视图时写入 viewOptions[type]
  OptionsPanel: TimelineOptionsPanel, // 编辑面板的专属配置区块（受控，可经 setCanSave 阻止保存）
  grouping: "none", // 投影行为：缺省走通用 groupBy；"none" 禁用通用分组；"view"/函数由视图自带分组
};
```

视图注册表（`ViewRegistry`）是每个 Database 实例的运行时对象，由 `installDatabaseExtensions` 装配内置与扩展视图；重复 type、扩展视图缺命名空间均报错。`ViewOptionsPanelProps` 的 `setCanSave` 供「必须选分组列才能保存」类校验（看板用它）。内置视图定义在各视图目录（`views/<View>/definition.ts` + `OptionsPanel.tsx`），`views/builtInViews.ts` 聚合——视图组件只 import `views/types` 的类型，不与定义聚合形成环；`ViewTabs`、`ViewTypeSelectModal`、`ViewEditPanel` 经 props（如同 pluginManager）、`RowDetailHeader` 经 `ViewRegistryContext` 读取注册表实例，不静态 import 定义。

视图类型不再受内置枚举限制（`DatabaseViewType` 为 string，内置四值见 `@tau/shared` 的 `BUILT_IN_VIEW_TYPES`）。残留的未知视图类型（如扩展被移除）渲染通用占位（「此视图类型不可用」）：标签仍可见、可删除、可改为其它类型，数据与 `viewOptions` 原样保留。

字段插件可选声明 `valueType`（number / text / boolean / date，可按列给出）、`toScalar`（存储值 → 参与运算的标量，空为 null）与 `formatScalar`（数值汇总的展示文本），以参与表尾汇总与公式。未声明 `valueType` 的字段只能计数。汇总与公式引擎在 `core/formula`，只经这三个成员读取字段，不认识具体插件。`filters` 也可按列给出，读取统一经 `PluginManager.getFilterDefinitions(column)`。

内置 `formula` 字段：表达式存 `config`（`FormulaColumnConfig`），值只在投影中派生（`{ value, error? }`），不写入行数据；可筛选、排序、搜索、分组。表尾除单列汇总外支持以各列汇总为叶子的组合表达式（`FooterSpec` 的 `expr` 形态）。

内置 `relation` 与 `lookup` 字段需要宿主经 `relations`（`DatabaseRelationHost`）提供目标表快照和跨表动作；没有宿主的实例不提供这两种类型。宿主负责写路径上的双向同步与删行清理，包内只派生与展示：

```tsx
const relations: DatabaseRelationHost = {
  related: {
    selfId: 12,
    tables: new Map([[7, { id: 7, title: "作者", columns, rows }]]),
    missing: new Set(),
  },
  listTargets: async () => [{ id: 7, title: "作者", rowCount: 6 }],
  openRow: (targetId, rowId) => openDatabase(targetId, rowId),
  createRow: async (targetId, title) => insertRow(targetId, title), // 返回新行 id
  patchRow: async (targetId, rowId, patch, expected) => patchRow(targetId, rowId, patch, expected),
};
<Database relations={relations} {...props} />;
```

`related` 引用变化即重新投影；其余成员缺省时对应入口不出现。

导入导出经 `dataTransfer`（`DatabaseDataTransferHost`）接入：宿主负责选择、读取与保存文件，包内负责对应列、类型转换、写入与生成导出内容。成员缺省时对应菜单项不出现，「复制整个视图」总是可用：

```tsx
const dataTransfer: DatabaseDataTransferHost = {
  title: "书单", // 导入对话框与导出文件名用
  pickFile: async () => readSheets(await chooseFile()), // 返回 ImportFile，取消为 null
  readDroppedFile: async file => readSheets(file), // 不支持的文件返回 null
  saveExport: async ({ format, fileName, headers, rows }) => save(format, fileName, headers, rows),
};
<Database dataTransfer={dataTransfer} {...props} />;
```

字段 model 可选声明 `fromText` 与 `withTextOptions`，以接受粘贴与导入；未声明的字段在粘贴与导入时跳过。宿主需提供目标的关联依赖快照，供继续叠开与跨表公式求值；自关联写入在本地同步反向差量，保存确认不清空本次撤销。关联和引用的异常以稳定错误码返回，由展示层翻译。

`slots` 按实例提供以下能力：

- RowDetailBody：接收 row、readonly、onRowChange、isRowPresent，以及宿主声明 rowDetail 后的 leadSlot 与 onSaveFailureChange，ref 暴露异步 flush；关闭与切换行前等待 flush。rowDetail 选项见 [架构说明](./docs/architecture.md#行详情与富文本)。卸载补存由宿主正文组件负责。异步创建后必须再次检查所属行，不得用迟到结果重建行。
- GalleryCover：接收行、列和画廊封面配置，提供正文或资源预览。
- Image：提供图片地址解析与加载错误回调；缺省使用浏览器 img。
- coverGradient：按行身份提供封面空态背景；缺省消费主题语义底色。
- formulaAssist：把消息交给模型并返回回答文本，失败时抛错；提供时公式构造器顶部出现「用一句话描述」输入框。提示词、解析与校验在包内，消息只含列结构不含行数据；缺省不提供。

`onRowCleanup` 接收删除前的行快照，宿主决定如何释放资源引用。只在实例 deleteRow 时调用，external 移除不重复清理；删除接口保持同步，异步清理错误单独报告。桌面持久化表的行清理由原子删除读取最新记录完成。字段正文引用由宿主数据层在保存时按差集维护，组件不做资源清理。

桌面统一使用 `features/shared/database/DesktopDatabase` 装配已有能力。业务页面、持久化 hook、卡片偏好与 SQLite 留在宿主。

## 验证

```sh
pnpm --filter @tau/database check
pnpm --filter @tau/database test
pnpm check:database-boundaries
pnpm --filter @example/database build
```

Web 构建同时检查实际模块图，禁止引入桌面、正文编辑器、SQLite 和 shared 运行时桶入口。视觉验收由用户完成。
