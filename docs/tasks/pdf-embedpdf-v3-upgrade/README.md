# EmbedPDF 1.4.1 → 3.5.0 升级

状态：进行中

目标：将桌面端 PDF 阅读器底层依赖从 `@embedpdf/*@1.4.1`（18 个分散包）升级到 `@embedpdf/react@3.5.0` + `@embedpdf/engine@3.5.0`，保持现有阅读、批注、白板与 AI 引用体验等价可用，且对存量 SQLite 数据与多端同步 100% 兼容。

本文自含本任务的目标、需求、用户决策、调用盘点、技术方案、分阶段进度与验证标准。

## 1. 需求与用户决策

- **本轮范围（决策：先做 Phase 1 + Phase 2 等价迁移）**：
  - 完成存储类型解耦、依赖升级与阅读器核心迁移，保持现有全部能力等价可用（渲染、缩放、双页、旋转、夜间反色、页边批注、图钉、选区高亮/下划线、Alt 区域截图、缩略图、目录、书签、关键词/语义查找、白板内嵌与拖出摘录卡、项目内独立阅读器、AI `:pdfref` 跳转）。
  - 清理 v1 遗留 Hack：删除 `useMarginFit.ts`、`usePinchZoom.ts` 以及手写 `copy` 事件兜底。
  - **本轮不做**：PDF 内链交互（`LinkLayer`）、加密 PDF 解锁 UI、可折叠目录树改造、导出带标注 PDF 等 v3 新增功能，以及 `pdfjs-dist` 升级或替换（待本轮稳定后再按独立任务推进）。
- **页边批注栏宽度（决策：用官方 `pageFrame`）**：放弃「按页宽 × 38% 缩放 + monkey-patch `computeZoomForMode`」，改用 v3 Stage 原生 `pageFrame: { right }`（屏幕像素预留，`MarginColumn` 渲染进 `<Stage pageChrome>`），缩放时批注字号与可读性更稳定。
- **PDF 原文件自带标注（决策：方案 A）**：打开外部工具（iPad / Zotero / Acrobat 等）已标过的 PDF 时，原文件标注照常渲染展示，但**不自动写入 Tau 数据库**（通过 `/NM` 与已知 DB 记录隔离），避免污染全局摘录与漫游；手动「导入原文件标注」留作后续功能。
- **中文回退字体包（决策：本轮不加）**：暂不引入 `@embedpdf/fonts-sc` / `@embedpdf/fonts-tc`，控制安装包体积；后续遇到缺字场景再按需评估。

## 2. 现有调用面与存量契约盘点

### 2.1 直接依赖 `@embedpdf/*` 的文件（共 16 个源码文件 + `package.json`）

| 层级         | 文件                                                                                                                                                                                                                                                                                  | 当前依赖                                                                                                                 | 迁移方式                                                                                                                                                        |
| :----------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 依赖声明     | `/apps/desktop/package.json`                                                                                                                                                                                                                                                          | 18 个 `@embedpdf/*@^1.4.1`                                                                                               | 替换为 `@embedpdf/react@^3.5.0`、`@embedpdf/engine@^3.5.0`                                                                                                      |
| 持久化类型   | `/apps/desktop/src/types/pdf.ts`                                                                                                                                                                                                                                                      | `PdfAnnotationObject`、`PdfBookmarkObject`                                                                               | 脱离 `@embedpdf/models`，定义为 Tau 自有存储类型                                                                                                                |
| AI 工具      | `/apps/desktop/src/tools/pdfSearchTool.ts`                                                                                                                                                                                                                                            | `PdfActionType`                                                                                                          | 改用 Tau 自有书签/目标页解析，去除 EmbedPDF 依赖                                                                                                                |
| 阅读器入口   | `/apps/desktop/src/features/pdfs/reader/PdfReader.tsx`                                                                                                                                                                                                                                | `EmbedPDF`、`usePdfiumEngine`、15 个插件包                                                                               | 改为共享 `localEngine()` 单例 + `<Viewer key="embed-pdf-${pdf.id}-${pdf.updateTime}">` + v3 插件                                                                |
| 阅读器主体   | `/apps/desktop/src/features/pdfs/reader/ReaderLayout.tsx`                                                                                                                                                                                                                             | `Viewport`、`Scroller`、`RenderLayer`、`TilingLayer`、`SelectionLayer`、`AnnotationLayer`、`MarqueeCapture`、`Rotate` 等 | 迁移到 `<DocumentGate>` + `<Stage>` + `<RenderLayer>` + `<SelectionLayer>` + `<SelectionClipboard>` + `<AnnotationLayer>` + `<SnapshotLayer>` + `<SearchLayer>` |
| 标注同步     | `/apps/desktop/src/features/pdfs/reader/useAnnotationSync.ts`                                                                                                                                                                                                                         | `useAnnotationCapability`、`importAnnotations`                                                                           | 改用 `useAnnotation()` + `annotation.import(bundle, { history: false })` + `engineAdapter.ts`                                                                   |
| 纯模型与数据 | `/apps/desktop/src/features/pdfs/reader/annotationModel.ts`、`/apps/desktop/src/features/pdfs/reader/data.ts`、`/apps/desktop/src/features/pdfs/reader/outline.ts`、`/apps/desktop/src/features/pdfs/reader/usePdfFile.ts`、`/apps/desktop/src/features/pdfs/reader/readerContext.ts` | `@embedpdf/models` 枚举与类型                                                                                            | 改为消费 Tau 自有存储类型 + v3 `OutlineItem` / `Uint8Array`                                                                                                     |
| UI 组件      | `/apps/desktop/src/features/pdfs/reader/components/LeftPanel.tsx`、`/apps/desktop/src/features/pdfs/reader/components/AnnotationMenu.tsx`、`/apps/desktop/src/features/pdfs/reader/components/PageLayer.tsx`                                                                          | `ThumbnailsPane`、`TrackedAnnotation`、`Rect`                                                                            | 缩略图改为独立 `<Stage token={ThumbsToken}>` + `<RenderLayer thumbnail />`；标注工具条改用 v3 `<AnnotationMenu>` / `useAnnotationState`                         |
| 可删除文件   | `/apps/desktop/src/features/pdfs/reader/useMarginFit.ts`、`/apps/desktop/src/features/pdfs/reader/usePinchZoom.ts`                                                                                                                                                                    | monkey-patch `computeZoomForMode`、手写双指捏合                                                                          | 删除，由 `StageSettings.pageFrame` 与 `zoomGestures: true` 替代                                                                                                 |
| 测试与旧文档 | `/apps/desktop/src/features/pdfs/reader/__tests__/annotationModel.test.ts`、`/apps/desktop/src/features/pdfs/reader/__tests__/localeState.test.tsx`、`/apps/desktop/docs/embedpdf/`                                                                                                   | v1 类型、mock 与文档                                                                                                     | 更新测试 mock、补 `engineAdapter.test.ts`；清理过时 v1 文档                                                                                                     |

### 2.2 存量持久化 JSON 消费方（不可破坏）

SQLite 的 `pdf_annotations.annotation_payload` 与 `pdf_bookmarks.bookmark_payload` 被多端、多模块直接读取：

- 主进程漫游：`/apps/desktop/src-electron/main/modules/tables/random-walk.ts` 通过 SQL `json_extract(annotation_payload, '$.custom.text')` 与 `'$.contents'` 读取原文长度；
- 主进程材料索引与检索：`/apps/desktop/src/entity/pdf-annotation-text.ts`、`/apps/desktop/src-electron/main/modules/material-index.ts`、`/apps/desktop/src-electron/main/modules/tables/material.ts`、`/apps/desktop/src-electron/main/modules/tables/entity-search.ts`；
- 桌面端 AI 工具：`/apps/desktop/src/tools/pdfSearchTool.ts` 读取 `annotation.pageIndex`、`annotation.contents`、`bookmark.target`；
- 移动端（Rust）：`/apps/mobile/src-tauri/src/database/entity_context.rs` 读取 `/custom/text` 与 `contents`。

因此本轮**不改动数据库 Schema，也不改变落库 JSON 契约**，通过适配层隔离 v3 引擎类型。

## 3. 技术方案

### 3.1 v1.4.1 → v3.5.0 能力映射

| 能力                             | v1.4.1                                                                 | v3.5.0                                                                                                                                                                                                                                                                 |
| :------------------------------- | :--------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 引擎实例                         | 每实例 `usePdfiumEngine({ worker: true })`                             | 模块级共享 `localEngine()` 单例（懒启动，跨视图/白板复用同一 Worker）                                                                                                                                                                                                  |
| 文档加载                         | `LoaderPluginPackage({ loadingOptions: { type: "buffer", pdfFile } })` | `<Viewer key="embed-pdf-${pdf.id}-${pdf.updateTime}" initialDocuments={[{ source: { kind: 'bytes', bytes }, name: pdf.fileName }]}>` + `<DocumentGate fallback error>`；保留 `id + updateTime` 重载键以应对改名/重定位/替换文件（`initialDocuments` 仅初始化读取一次） |
| 滚动 / 缩放 / 平移 / 双页 / 旋转 | 6 个独立插件 + `usePinchZoom` + `ctrl+wheel`                           | `@embedpdf/plugin-stage` 统一管理（`fitWidth` / `fitPage` / `zoomIn` / `rotateViewBy` / `updateSettings({ spread, zoomGestures: true })`）                                                                                                                             |
| 页边批注预留                     | `useMarginFit.ts` monkey-patch                                         | `stage.updateSettings({ pageFrame: { right: marginWidth } })` + `<Stage pageChrome>`                                                                                                                                                                                   |
| 阅读位置记忆与跳转               | `scroll.onScroll` 手算 `viewportGap / scale`                           | `stage.getViewpoint()` / `stage.goToPage(page, { viewpoint })`；`stage.reveal(page, { rect, align: { y: 'center' } })`                                                                                                                                                 |
| 页面与高清分块渲染               | `<RenderLayer scale={0.5} />` + `<TilingLayer />`                      | 单一 `<RenderLayer />`（内置全页底图 + 自适应分块 + `usePictureState()`）                                                                                                                                                                                              |
| 缩略图侧栏                       | `ThumbnailPluginPackage` + `ThumbnailsPane`                            | 第二个 Stage 镜头（`layout: 'grid', columns: 1, interaction: false`）+ `<RenderLayer thumbnail />`                                                                                                                                                                     |
| 文本选区与复制                   | `SelectionLayer` + 手写 `copy` 事件                                    | `<SelectionLayer />` + `<SelectionClipboard />` + `<SelectionMenu>`                                                                                                                                                                                                    |
| Alt 区域框选                     | `CapturePluginPackage` + `MarqueeCapture`                              | `@embedpdf/plugin-render` 内置 `snapshot` 工具 + `<SnapshotLayer />` + `useSnapshot()`                                                                                                                                                                                 |
| 关键词查找                       | 手调 `engine.searchAllPages` + 手绘高亮                                | `@embedpdf/plugin-search`：`useSearch()` + `useSearchHits()` + `<SearchLayer />`（语义搜索「按意思找」继续保留）                                                                                                                                                       |
| 存量标注恢复                     | `importAnnotations(...)`                                               | `annotation.import(bundle, { history: false, attribution: 'restore' })`（批量导入且不污染撤销栈）                                                                                                                                                                      |
| 切标注样式                       | `updateAnnotation(page, id, toggleStylePatch)`                         | `annotation.update(ref, { subtype, blendMode })`（官方原生支持文本标注间原地切换 `subtype`，保留 `ref`、身份与撤销语义）                                                                                                                                               |

### 3.2 新增与调整模块

| 模块                                                                                                                   | 职责与接口边界                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 失败与边界行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :--------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/apps/desktop/src/types/pdf.ts`                                                                                       | 定义 Tau 自有 `PdfAnnotationObject` / `PdfBookmarkObject` 存储结构（兼容所有既有 JSON 字段），不再 import `@embedpdf/*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 与历史数据库 JSON 完全兼容，无需数据迁移                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `reader/engine.ts`（新增）                                                                                             | 暴露共享 `getPdfEngine()` 单例（封装 `localEngine()`）；按需适配 Electron 生产包 `file://` 与 Vite dev 的 worker/WASM 加载                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Worker 初始化失败时上抛给 `<Viewer renderError>`，展示 `<ErrorState>` 并允许重试                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `reader/engineAdapter.ts`（新增，纯函数）                                                                              | 1. `toAnnotationBundle(records, pages)`：将 DB 中的存量文本标注打包为 v3 `AnnotationBundle`（`format: 'embedpdf/annotations'`, `version: 1`），`pageIndex → pages[pageIndex]`、`type(9/10/11/12) → subtype`（删除线补必填 `intent: null`）、`rect { origin, size } → { x, y, width, height }`、`segmentRects → quadPoints`、`id → nm`、完整 16 种 `BlendMode` 映射、优先保留非空 `contents` 否则回退非空 `custom.text`<br>2. `mergeEngineAnnotation(existing, annot, pageIndex, fallbackText?)`：**基于原存储对象 `existing` 无损合并引擎变更**（新建时 `existing` 为 `null`），保留原始 `contents`、`custom`（含 `custom.text` 空白/换行）、`created`、全部 16 种混合模式与未映射历史字段<br>3. `toEngineRollbackPatch(snapshot)` / `toEnginePatch(record)`：优先从操作前引擎快照（或与导入共用颜色/混合模式默认值解析的存储记录）构造 DB 写失败时的回滚补丁 | 1. `pageIndex` 越界或无有效矩形的记录在构造 bundle 时跳过并记日志，不中断其余标注导入<br>2. `segmentRects` 缺失时用 `rect` 兜底构造单条 `PageQuad`<br>3. 坐标均为 top-left y-down PDF point，无需翻转；单测校验四种 DTO、全部 16 种混合模式、缺色回滚与无损合并                                                                                                                                                                                                                                                          |
| `reader/useAnnotationSync.ts`（重构）                                                                                  | 文档就绪且 `records` 到达后，调用 `annotation.import(bundle, { history: false, attribution: 'restore' })` 批量恢复存量标注，维护 `nm → AnnotationRef` 映射表；监听引擎 `onUpdated` / `onDeleted` / `onWriteFailed`；协调引擎与数据库双向一致性                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 1. 仅同步 `nm` 在已追踪集合中的标注，外部 PDF 原自带标注不写回 DB<br>2. 恢复导入走 `import(..., { history: false })`，打开后撤销（`⌘Z`）绝不影响存量标注<br>3. 引擎拒绝写入（如签名保护/只读文档）时由 `onWriteFailed` 提示用户，不写脏 DB<br>4. **数据库写失败时的回滚策略**（见 3.3）：按新建 / 更新 / 删除分别回滚引擎状态并 toast 提示用户重试<br>5. **关闭/卸载前未完成写入**：IPC 写操作不绑定组件取消信号，在 `data.ts` 的 `serial()` 队列内自然落库；若组件已卸载才返回失败，跳过引擎回滚但仍 toast 提示保存失败 |
| `reader/PdfReader.tsx`、`ReaderLayout.tsx`、`LeftPanel.tsx`、`AnnotationMenu.tsx`、`PageLayer.tsx`、`MarginColumn.tsx` | 迁移到 `<Viewer>` + `<DocumentGate>` + `<Stage>`；`MarginColumn` 迁入 `pageChrome` 并按 `pageFrame.right` 预留宽度；保留 `WhiteboardPdfReader` 与 `PdfProjectItemView` 全部外部 props 契约                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 1. `<Viewer>` 保持 `key="embed-pdf-${pdf.id}-${pdf.updateTime}"`，确保文件变更时重新加载文档，普通翻页不重挂载<br>2. 页面保活（Activity 隐藏后恢复）重新对齐 `viewpoint`                                                                                                                                                                                                                                                                                                                                                 |

### 3.3 主流程与双侧一致性

```mermaid
flowchart TD
    A["PdfDetailView / WhiteboardPdfReader / PdfProjectItemView"] --> B["usePdfFile: 读取 PDF 字节 Uint8Array"]
    B --> C["<Viewer key='embed-pdf-id-updateTime' engine={sharedEngine} initialDocuments={[{ source: { kind: 'bytes', bytes }, name }]} />"]
    C --> D{"<DocumentGate>"}
    D -- "loading" --> E["<Loading />"]
    D -- "error" --> F["<ErrorState />"]
    D -- "ready" --> G["ReaderLayout (LeftPanel | Stage | Chat)"]
    G --> H["Stage.children: RenderLayer + SelectionLayer + AnnotationLayer + PageLayer + SnapshotLayer + SearchLayer"]
    G --> I["Stage.pageChrome: MarginColumn (宽由 pageFrame.right 预留)"]
    G --> J["Stage.overlay: SelectionMenu + AnnotationMenu + SnapshotMenu + FindBar + Hud"]
```

核心标注同步与失败回滚伪代码：

```ts
// 1. 打开文档：批量导入 DB 存量文本标注，不进撤销栈（history: false）
onDocumentAndRecordsReady(pages, dbRecords):
  pending = dbRecords.filter(r => isEngineAnnotation(r) && !nmToRef.has(r.annotation.id))
  if pending.length === 0: return
  bundle = toAnnotationBundle(pending, pages) // 带入 nm = record.annotation.id 与 contents = annotationText(...)
  if bundle.items.length === 0: return
  // 记录导入期 nm，避免监听到同步回写
  for item of bundle.items: importingNms.add(item.data.nm)
  try:
    { annotations } = await annotationCap.import(bundle, {
      history: false,
      attribution: 'restore',
    })
    for annot of annotations:
      if annot.nm: nmToRef.set(annot.nm, annot.ref)
  finally:
    for item of bundle.items: importingNms.delete(item.data.nm)

// 2. 划词高亮 / 下划线：引擎创建 → DB 落库；若 DB 失败则回滚引擎标注
onMarkSelection(color, style):
  text = await selectionCap.readText()
  annotationCap.tools.updateDefaults(style, { color: COLOR_SPECS[color].pdfHex })
  { annotations } = await annotationCap.createFromSelection(style, { clear: true })
  for annot of annotations:
    nm = annot.nm ?? uuid()
    if !annot.nm: await annotationCap.update(annot.ref, { nm })
    nmToRef.set(nm, annot.ref)
    stored = mergeEngineAnnotation(null, { ...annot, nm }, pageIndexOf(annot.page), text)
    try:
      await dbAnnotations.upsertObject(stored, color)
    catch:
      // DB 写失败：回滚引擎刚创建的标注，保持双侧一致
      if mountedRef.current:
        ignoringNms.add(nm)
        await annotationCap.delete(annot.ref).finally(() => ignoringNms.delete(nm))
        nmToRef.delete(nm)
      toast.error('划线保存失败，请重试')

// 3. 改色 / 原地切样式：基于原存储对象合并后写 DB；若 DB 失败则回滚引擎属性
onUpdateMarkup(record, patch, nextColor?):
  ref = nmToRef.get(record.annotation.id)
  if !ref: return
  previous = record.annotation
  previousSnapshot = annotationCap.get(ref)
  if !previousSnapshot: return
  rollbackPatch = toEngineRollbackPatch(previousSnapshot)
  { annotation } = await annotationCap.update(ref, patch) // 切样式直接传 { subtype, blendMode }
  merged = mergeEngineAnnotation(previous, annotation, pageIndexOf(annotation.page))
  try:
    await dbAnnotations.upsertObject(merged, nextColor ?? record.color)
  catch:
    if mountedRef.current:
      ignoringNms.add(previous.id)
      await annotationCap.update(ref, rollbackPatch).finally(() => ignoringNms.delete(previous.id))
    toast.error('标注更新保存失败，请重试')

// 4. 删除：引擎删 → DB 删；若 DB 失败则 import(..., { history: false }) 恢复引擎标注
onDeleteMarkup(record):
  ref = nmToRef.get(record.annotation.id)
  if !ref: return
  ignoringNms.add(record.annotation.id)
  await annotationCap.delete(ref).finally(() => ignoringNms.delete(record.annotation.id))
  nmToRef.delete(record.annotation.id)
  try:
    await dbAnnotations.removeByObjectId(record.annotation.id)
  catch:
    if mountedRef.current:
      bundle = toAnnotationBundle([record], pages)
      { annotations } = await annotationCap.import(bundle, { history: false, attribution: 'restore' })
      if annotations[0]?.nm: nmToRef.set(annotations[0].nm, annotations[0].ref)
    toast.error('删除标注失败，请重试')
```

## 4. 分阶段进度

- [x] **Phase 1：存储模型解耦与适配层**
  - `/apps/desktop/src/types/pdf.ts`、`/apps/desktop/src/tools/pdfSearchTool.ts` 与纯逻辑模块（`outline.ts`、`data.ts`、`annotationModel.ts`、`annotationModel.test.ts`）均已脱离 `@embedpdf/models`
  - 新增 `reader/engineAdapter.ts`（`toAnnotationBundle`、`mergeEngineAnnotation`、`toEnginePatch`）及契约单测 `reader/__tests__/engineAdapter.test.ts`（5 条用例全部通过）：
    - 存量 JSON 导入 → `AnnotationBundle` round-trip（含 `segmentRects ↔ quadPoints`、缺失 `segmentRects` 兜底、越界页过滤）；
    - 旧数据导入 → 改色 / 切样式 → `mergeEngineAnnotation` 合并后 `custom.text`、历史 `contents`、`created` 及未映射字段不丢失。
- [ ] **Phase 2：依赖升级与阅读器核心迁移**
  - `/apps/desktop/package.json` 切换到 `@embedpdf/react@^3.5.0` + `@embedpdf/engine@^3.5.0`
  - 新增 `reader/engine.ts`，迁移 `PdfReader.tsx`、`ReaderLayout.tsx`、`useAnnotationSync.ts`、`LeftPanel.tsx`、`AnnotationMenu.tsx`、`PageLayer.tsx`、`MarginColumn.tsx`、`outline.ts`、`usePdfFile.ts`、`data.ts`
  - 删除 `useMarginFit.ts`、`usePinchZoom.ts`，更新既有测试 mock，补充「打开后撤销不影响存量标注」与「DB 写入失败回滚引擎状态」的行为测试
  - 清理过时的 `/apps/desktop/docs/embedpdf/` v1 文档
- [ ] **Phase 3：验证与验收**
  - 跑通类型检查、PDF 域单测、文档检查与 Electron 生产构建（重点确认 WASM / worker 产物加载正常）
  - 核对安装体积变化（参考 `/docs/guides/ops-build-size.md`）

## 5. 验证标准

- **静态检查与单测**：
  - `pnpm --fail-if-no-match --filter desktop exec tsc --noEmit`
  - `pnpm --fail-if-no-match --filter desktop exec vitest run src/features/pdfs`
  - `pnpm check:docs`
- **构建与打包产物**：
  - `pnpm --fail-if-no-match --filter desktop build` 通过，确认渲染产物中的 `embedpdf-worker.js`、`encoder-worker.js` 与 PDFium WASM 在开发态和打包态均可正常加载。
- **核心行为与回归清单（用户验收）**：
  - 存量已有高亮/下划线/页边批注/区域截图/书签的旧 PDF 打开后位置、颜色、笔记完全还原；
  - **打开含存量标注的 PDF 后立即按 `⌘Z` 撤销**：不会删除或影响任何存量标注及数据库记录；
  - **对存量旧标注执行改色或高亮⇄下划线切换**：原文摘录（`custom.text` / `contents`）、页边笔记及历史元数据完整保留；
  - 新建五色高亮与下划线、写页边批注、删除与撤销删除；
  - 外部已标注 PDF 打开后正常显示且不自动污染 Tau 标注列表；
  - 改名/重定位/替换 PDF 文件后阅读器正确重新加载新内容（`id + updateTime` 重载键生效）；
  - `Alt` 拖动框选区域 → 存为区域标注 / 问 AI / 复制图片；
  - 页边展开/收起（`M`）下官方 `pageFrame` 适宽/适页缩放正常，双页（`D`）、旋转（`R`）、夜间反色、触控板双指缩放、`⌘C` 复制选区正常；
  - `⌘F` 关键词查找与「按意思找」语义查找、AI `:pdfref` 引用跳转与闪烁定位正常；
  - 三个宿主入口均正常：独立 PDF 阅读页（`PdfDetailView`）、白板内嵌阅读与拖出摘录卡（`WhiteboardPdfReader`）、项目内 PDF 条目（`PdfProjectItemView`）。

## 6. 后续可扩展能力（本轮不做）

本轮稳定合入后，可直接基于 v3.5.0 底座按独立需求推进：

1. 接入 `<LinkLayer />`（PDF 内页跳转与参考文献/图表悬停预览）；
2. 接入 `<DocumentGate locked>`（加密 PDF 密码解锁）；
3. 升级 `useOutline()` 树形目录折叠与后端推断章节兜底；
4. 导出带标注的标准 PDF 与手动导入原文件已有标注；
5. 评估用 `@embedpdf/engine`（含原生 Node 运行时）替换 `pdfjs-dist`，统一两套 PDF 引擎。
