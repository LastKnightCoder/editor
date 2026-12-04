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

| 模块                                                                                                                   | 职责与接口边界                                                                                                                                                                             | 失败与边界行为                                                                                                                                                           |
| :--------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/apps/desktop/src/types/pdf.ts`                                                                                       | 定义 Tau 自有 `PdfAnnotationObject` / `PdfBookmarkObject` 存储结构（兼容所有既有 JSON 字段），不再 import `@embedpdf/*`                                                                    | 与历史数据库 JSON 完全兼容，无需数据迁移                                                                                                                                 |
| `reader/engine.ts`（新增）                                                                                             | 暴露共享 `getPdfEngine()` 单例（封装 `localEngine()`）；按需适配 Electron 生产包 `file://` 与 Vite dev 的 worker/WASM 加载                                                                 | Worker 初始化失败时上抛给 `<Viewer renderError>`，展示 `<ErrorState>` 并允许重试                                                                                         |
| `reader/engineAdapter.ts`（纯函数）                                                                                    | `toAnnotationBundle` 与 `toEnginePatch` 将存量 JSON 转为 v3 类型；`mergeEngineAnnotation` 无损合并回存储结构，保留摘录、笔记关联和扩展字段                                                 | 存储类型与数据库 Schema 不变；缺省颜色与混合模式统一解析，无效页码或几何跳过                                                                                             |
| `reader/useAnnotationSync.ts`、`annotationSync.ts`、`annotationHistory.ts`                                             | React 接线、标注事务、原生 journal 协调三层；只将 Tau 显式动作接入历史，所有引擎变更与 DB 提交串行执行                                                                                     | 初始导入不进入历史；写 DB 失败通过原操作 id 撤回，保留原 ref；历史与 Toast 撤销共享记录，失败可重试；文档关闭后不再调用引擎                                              |
| `reader/PdfReader.tsx`、`ReaderLayout.tsx`、`LeftPanel.tsx`、`AnnotationMenu.tsx`、`PageLayer.tsx`、`MarginColumn.tsx` | 迁移到 `<Viewer>` + `<DocumentGate>` + `<Stage>`；`MarginColumn` 迁入 `pageChrome` 并按 `pageFrame.right` 预留宽度；保留 `WhiteboardPdfReader` 与 `PdfProjectItemView` 全部外部 props 契约 | 1. `<Viewer>` 保持 `key="embed-pdf-${pdf.id}-${pdf.updateTime}"`，确保文件变更时重新加载文档，普通翻页不重挂载<br>2. 页面保活（Activity 隐藏后恢复）重新对齐 `viewpoint` |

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

标注写入由 `annotationHistoryPlugin` 协调 Tau 持久化与 v3 原生 undo journal，不同时装配独立的 `historyPlugin`：

```text
打开文档 / 记录异步到达
  → 在同一队列内静默恢复未知的 Tau nm
  → 已知 nm（包括待提交删除）不因旧查询结果重新导入

新建 / 改色 / 切样式 / 删除
  → 捕获引擎 change 的 opId、正向与反向预测
  → 引擎拒绝：不写数据库
  → DB 成功：登记原生 change 与 DB undo/redo 操作
  → DB 失败：通过 undoOf 原 opId 撤回，不重新 import，不登记失败历史

快捷键撤销 / 重做 / Toast 撤销删除
  → 进入同一队列
  → 原生 undoOf 恢复原 ref
  → DB 恢复完整记录（含原 id、摘录、笔记）
  → DB 失败：通过原生 journal 撤回本次历史重放，保持历史位置，可安全重试
```

- 原文件标注由 `editable: false` 限制手工修改，Tau 工具条继续使用程序 API；原文件标注不会混入 Tau 的历史与数据库。
- 最近阅读位置保存在 `Viewer` 外的会话中；文档子树重建时重新读取。持久化位置兼容旧的 `page + y`，新记录保留 `x` 与视图旋转，恢复使用同一页面坐标系。
- 页边锚点通过页面 transform 双向转换，批注 JSON 的 `rect.origin` 保存完整页面坐标点；无需 Schema 迁移。
- 临时工具按当前 Alt / Space / 抓手状态仲裁，不依赖松键顺序。完成框选后使用独立图片请求保留快照，松开 Alt 或点击页面不取消已经开始的保存 / 复制 / 问 AI。

## 4. 分阶段进度

- [x] **Phase 1：存储模型解耦与适配层**
  - `/apps/desktop/src/types/pdf.ts`、`/apps/desktop/src/tools/pdfSearchTool.ts` 与纯逻辑模块（`outline.ts`、`data.ts`、`annotationModel.ts`、`annotationModel.test.ts`）均已脱离 `@embedpdf/models`
  - 新增 `reader/engineAdapter.ts`（`toAnnotationBundle`、`mergeEngineAnnotation`、`toEnginePatch`）及契约单测 `reader/__tests__/engineAdapter.test.ts`（5 条用例全部通过）：
    - 存量 JSON 导入 → `AnnotationBundle` round-trip（含 `segmentRects ↔ quadPoints`、缺失 `segmentRects` 兜底、越界页过滤）；
    - 旧数据导入 → 改色 / 切样式 → `mergeEngineAnnotation` 合并后 `custom.text`、历史 `contents`、`created` 及未映射字段不丢失。
- [x] **Phase 2：依赖升级与阅读器核心迁移**
  - `/apps/desktop/package.json` 切换到 `@embedpdf/react@^3.5.0` + `@embedpdf/engine@^3.5.0`（移除 18 个 v1 `@embedpdf/*` 包）
  - 新增 `reader/engine.ts`（基于 `@embedpdf/engine/portable` 共享引擎单例，兼容 Electron `file://` 协议），迁移 `PdfReader.tsx`、`ReaderLayout.tsx`、`useAnnotationSync.ts`、`LeftPanel.tsx`、`AnnotationMenu.tsx`、`PageLayer.tsx`、`MarginColumn.tsx`、`outline.ts`、`usePdfFile.ts`、`readerContext.ts`
  - 删除 `useMarginFit.ts`、`usePinchZoom.ts` 及对应死导出，更新 `localeState.test.tsx` 与 `annotationModel.test.ts`，维护 `useAnnotationSync.test.tsx`，使用真实 v3 引擎覆盖静默恢复、原生历史、DB 失败回滚、并发、跨页创建、工具组合、截图生命周期与旋转坐标往返
  - 清理过时的 `/apps/desktop/docs/embedpdf/` v1 文档
  - 已通过验证：`tsc --noEmit`（0 错误）、`vitest run src/features/pdfs/reader`（6 文件 / 51 用例通过）、`DocumentReader.test.tsx`（10 用例通过）、`vite build` 生产构建与 `verify-renderer-startup.mjs` Electron 生产启动验收、`pnpm check:docs`、阅读器相关文件 lint 与数据库边界检查
- [ ] **Phase 3：用户验收与收尾**
  - 按第 5 节回归清单完成桌面端交互与视觉验收
  - 评估安装包体积（当前 `@embedpdf/engine/portable` 运行时走 4.29 MB 内联 `wasm-inline`，但引擎默认回退路径仍会触发 Vite 额外产出 7.91 MB 的 `embedpdf.wasm` 静态文件，若需瘦身可在 Vite 层裁剪未使用的 `wasm-url` 入口；参考 `/docs/guides/ops-build-size.md`）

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
