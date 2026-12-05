# Notebook 阅读底座统一与学习闭环多阶段演进方案

状态：Phase 1–2 已完成并通过自动验证，Phase 3–4 待排期

目标：基于 Notebook 已落地的「目录大纲 + 资料名片 + 混合检索 + `:vlref` 全链路溯源」资产，通过四个独立阶段完成 **长文档阅读器统一（复用 `MarkdownViewportSurface`）→ 资料名片与目录透出 → 跨资料主动检索 → 划词摘录与错题入闪卡**，消除重复渲染栈并打通完整的自主阅读与复习闭环。

---

## 一、背景与现状盘点

经过前期多轮建设，Notebook 后端与 AI 侧能力已经比较完备，但在**用户直接阅读与自主沉淀**侧仍有四处高价值断层：

1. **两套 Markdown 渲染栈并存**：
   - 独立 Markdown 窗口（`apps/desktop/src/features/markdown-window/markdown/`）已经沉淀了块级虚拟化视口（`MarkdownViewportSurface`）、虚拟视口跨块拖选与复制、全文档 `⌘F` 查找（`markdownFind` + `GlobalFindBar`）和大纲目录（`ContentOutline`）；
   - 而 Notebook 资料阅读器（`apps/desktop/src/features/vibe-learning/views/VibeLearningView/stage/MarkdownReader.tsx`）仍基于无虚拟滚动的 `react-markdown` + 60KB 触底分段懒加载，导致**后半段 `:vlref` 跳转需串行翻页、原生 `⌘F` 搜不到未加载段落、且排版样式与编辑器割裂**。
2. **结构化资产只服务 LLM，用户看不到**：
   - 本地索引库已落库每份资料的 `vl_resource_outline`（标题树 + 精准行号/偏移 + 音视频时间轴分段）和 `vl_resource_card`（一句话摘要 + 关键词 + 字数规模），且已具备老 Notebook 可控升级入口，但前端界面尚未展示。
3. **缺少用户侧跨资料主动检索**：
   - FTS + 向量混合检索与精确 `grep` 已稳定运行，但目前仅挂在 AI 工具上；用户自己在 10+ 份资料里查术语或原句时只能发对话问 AI。
4. **阅读摘录与长期记忆复习存在最后两步断层**：
   - 阅读区划词仅有「问 AI」，尚不能一键摘录为自带 `:vlref` 溯源的笔记；
   - 测验交卷已有错题复盘，且 `VLQuizItem.data` 与 FSRS 闪卡的 `FlashcardData` 同构（均含 `citations`），但错题尚不能一键转入闪卡牌组进行间隔复习。

---

## 二、阶段总览与依赖关系

| 阶段        | 主题                             | 核心产出                                                                                                                       | 依赖关系                                              | 价值定位                                 |
| :---------- | :------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------- | :--------------------------------------- |
| **Phase 1** | **统一长文档阅读底座**           | 复用 `MarkdownViewportSurface` 替换 `MarkdownReader` 60KB 分段加载；`positionMap` 秒级跳引用；接入 `GlobalFindBar` 全文档 `⌘F` | 无前置依赖                                            | 消除重复实现，解决长文跳转慢与 `⌘F` 失效 |
| **Phase 2** | **资料名片与目录（TOC）透出**    | 阅读区可折叠暖纸导读卡 + 章节/时间轴目录跳转 + 左栏资料悬停名片预览                                                            | 依赖 Phase 1（文档 TOC 与虚拟视口联动）               | 零后端成本把已有索引资产转为肉眼可见体验 |
| **Phase 3** | **Notebook 跨资料检索面板**      | 精确 `grep` + 语义混合双模式搜索弹层，命中带 `headingPath` 并点击直达高亮                                                      | 独立可并行；配合 Phase 1 后半段跳转更丝滑             | 补齐主动查资料能力，复用现有混合索引     |
| **Phase 4** | **摘录带 `:vlref` + 错题入闪卡** | 阅读区划词「摘录到笔记（附 `:vlref`）」+ 测验错题一键导入 FSRS 闪卡                                                            | 独立可并行；复用已有 `vl-citation` 与 `FlashcardData` | 打通「读 → 记 → 测 → 复习」长期记忆闭环  |

---

## 三、分阶段详细方案

### Phase 1：统一 Notebook 长文档阅读底座（复用 `MarkdownViewportSurface`）

**目标**：彻底替代 `MarkdownReader.tsx` 的 `react-markdown` + 60KB 分段懒加载方案，与独立 Markdown 窗口共用一套块级虚拟化渲染、全文档查找与行号定位底座。

#### 1.1 公共虚拟化组件下沉（遵守 feature 分层边界）

- 将 `apps/desktop/src/features/markdown-window/markdown/` 中与「独立文件窗口」解耦的通用能力抽到共享目录（建议 `apps/desktop/src/components/MarkdownViewport/`）：
  - `markdownViewport.ts`（块级虚拟化视口状态机与高度估算）
  - `MarkdownViewportSurface.tsx`（虚拟视口编辑器渲染壳）
  - `markdownFind.ts`（跨未挂载 spacer 块的全文查找与高亮）
  - `useMarkdownDragSelection.ts`、`markdownClipboard.ts`、`prepareMarkdownContent.ts`
- `markdown-window` 与 `vibe-learning` 均单向依赖该共享层，杜绝跨 feature 反向依赖。

#### 1.2 补齐轻量只读模式（Read-Only Surface）

- 当前 `MarkdownViewportSurface` 面向可编辑场景，绑定了 Yjs `createLocalYjsDocument`、撤销栈和增量回写序列化。
- 为只读场景扩展轻量分支：直接接收解析后的 `Descendant[]`（不建 Yjs `Y.Doc` 与回写订阅），以 `readonly={true}` 挂载 `@tau/editor` + 虚拟视口块包装，降低大文档内存占用并加快切资料首帧响应。
- 全文解析与位置映射构建复用独立内容执行进程，沿用内容插件启动快照；主窗口只运行 `createMarkdownContentPreparer` 的轻量规范化。资料切换或卸载时取消在途读取与解析，迟到结果按请求代次丢弃。

#### 1.3 读取通道与超大文件兜底

- 阅读区通过 `readVLResourceDocument` 一次请求最多 400 万字符及对应的正文、位置映射，不再按 60KB 串行续读；超出上限时显示截断提示，用户可通过既有入口用默认程序打开原文件。

#### 1.4 `:vlref` 引用跳转切到 `@tau/markdown` `positionMap`

- 使用 `importFromMarkdownWithPositions` 解析资料 Markdown，拿到 `{ content, positionMap }`：
  - 收到 `jumpTarget`（含 `startLine` / `endLine` 或 `startOffset`）时，优先用 `positionMap.markdownToSlate({ line: startLine - 1, ch: 0 })` 直接定位目标 Slate 顶层 block index；
  - 调用 `viewport` 立即挂载目标块（必要时顺带挂载 `endLine` 覆盖块），平滑滚动居中并施加高亮态（CSS Highlight API 或块级 `data-vl-cited`）；
  - 彻底移除 `remarkCitationPosition` 与 `while (offset < target)` 串行拉块循环，长文档尾部引用跳转降为毫秒级。

#### 1.5 接入全文档 `⌘F` 与保留「划词问 AI」

- 在阅读区注册 `useFindSource` + `createRichFind`，自动对接现有 `GlobalFindBar`，搜全篇（含未挂载 spacer 块）并支持上下跳转高亮。
- 核对 `ResourceStage.tsx` 的 `onMouseUp` 划词浮出「问 AI」与虚拟视口选区兼容（包括跨块划词）。

#### Phase 1 验收标准

- 打开 300KB+ 长 PDF 转换稿首屏流畅，滚动无掉帧，无两套排版差异；
- 点击指向文末第 1000+ 行的 `:vlref` 引用可直达高亮，不再逐块懒加载；
- 按 `⌘F` 可搜到文档尾部尚未滚到的段落并自动滚动高亮；
- 独立 Markdown 窗口原有编辑、撤销、源码双栏与性能测试零回归。

---

### Phase 2：让用户可见「资料名片（Document Card）+ 目录大纲（TOC）」

**目标**：把 Phase 2 索引库已持久化好的 `vl_resource_outline` 与 `vl_resource_card` 透出到阅读与浏览界面，降低多资料学习的认知负荷。

#### 2.1 阅读区顶部可折叠「暖纸导读卡」

- 在 `ResourceStage.tsx`（标题栏与正文之间）增加默认轻量收起或紧凑展示的导读区（记忆折叠偏好）：
  - 有名片时：展示一句话摘要、关键词胶囊、总字数/音视频时长规模；
  - 无名片的老资料：不占大面积空白，仅在右上角或摘要位给一个极轻提示入口，点击可打开已有的 `IndexUpgradeDialog` 补齐名片。

#### 2.2 章节目录（TOC）与音视频时间轴目录

- **文档类资料**：复用现有 `ContentOutline` / `ContentOutlineRail`（宽屏右侧常驻目录列，窄栏收起为顶部刻度/下拉目录），与 Phase 1 虚拟视口联动跳转与滚动高亮。
- **音视频资料**：直接消费 `vl_resource_outline` 中的时间轴分段列表（起始时间戳 + 首句预览），在 `VideoPreview` / `AudioPreview` 提供可点击的章节/时间段目录，点击直接 seek 到对应 `timeMs`。

#### 2.3 左侧资料树名片预览

- 在 `ResourceGroup.tsx` 的资料行增加轻量悬停/触发预览（延迟 Popover 或扩展 Tooltip），显示该资料的一句话摘要与关键词，方便在 10+ 份资料中快速回忆每份讲什么与决定勾选范围。

#### Phase 2 验收标准

- 含名片的资料打开即可查看导读摘要与关键词，切换资料时数据按库/项目隔离不串台；
- 文档标题目录与音视频时间轴分段点击均能精准定位；
- 无名片老资料界面保持干净，无多余报错或加载闪烁。

---

### Phase 3：Notebook 跨资料检索面板（精确 + 语义混合）

**目标**：给用户提供与 AI 同等强大的 Notebook 级主动检索能力，一键在当前项目的所有（或已勾选）资料中定位原句与概念。

#### 3.1 入口与检索范围

- 入口：左侧目录资料组顶部搜索按钮 + 快捷键（例如在 Notebook 页内 `⌘⇧F` 或面板搜索框，不与文档页内 `⌘F` 冲突）。
- 范围切换：默认跟随左栏当前勾选的资料范围（与对话一致），提供一键切换「当前勾选 / 全部资料」；空勾选时自动回落全部已就绪资料或给出清晰提示。

#### 3.2 双模式检索与结果呈现

- 支持「关键词精确（`grep`）」与「语义混合（`search`）」切换，直接复用主进程现有 `vibe-learning` 搜索 IPC（不新增索引表）。
- 命中列表按资料或相关性分组，每条结果展示：
  - 资料名称 + 行号/时间戳坐标；
  - 章节路径 `headingPath`（来自 Phase 1 Contextual Chunking 持久化字段）；
  - 关键词高亮的上下文摘录。
- 点击任意命中调用统一的 `handleCitationClick`，直达目标资料对应段落高亮并弹出顶部「返回原阅读位置」返回条。

#### Phase 3 验收标准

- 精确模式可秒查术语、代码符号、精确数字；语义模式可用自然语言跨多份资料召回相关段落；
- 点击结果跨资料跳转定位准确，关闭/重开搜索面板保留最近一次查询上下文。

---

### Phase 4：阅读摘录带 `:vlref` + 测验错题一键入闪卡

**目标**：复用已建好的 `vl-citation` 节点和同构的 `FlashcardData` 模型，把「阅读划词 → 笔记沉淀」和「测验查漏 → 长期记忆」串成闭环。

#### 4.1 阅读区划词「摘录到笔记（自带 `:vlref`）」

- 在 `ResourceStage.tsx` 现有的划词浮条（目前只有「问 AI」）新增「摘录」动作：
  - 基于 Phase 1 虚拟视口/选区反查当前选中段落对应的源码行号（经 `positionMap.slateToMarkdown`），自动构造精确的 `VLCitationTarget`；
  - 支持一键追加到「当前/最近使用的摘录笔记」或「新建 Notebook 笔记」；
  - 写入格式为引用块（`blockquote`）+ 句末可点击的 `vl-citation` 行内角标，点击即可从摘录笔记回到原资料该句。

#### 4.2 测验错题一键导入 FSRS 闪卡

- 在 `QuizTestModal.tsx` 交卷后的「错题复盘」头部增加动作按钮：**「将错题加入闪卡复习（N 题）」**（支持单题加入或批量导入本次全部错题）。
- 选择目标闪卡牌组（或一键以当前 Notebook 标题新建/复用同名牌组）：
  - 直接将 `VLQuizItem` 的 `type`、`prompt`、`detail`、`data`（**天然包含 `explanation` 与 `citations`**）、`tags`、`difficulty` 写入闪卡表，零格式转换损耗；
  - 去重保护：同一测验题重复点击加入时提示或跳过，避免刷出重复卡；
  - 闪卡复习页解析区若存在 `data.citations`，复用同款暖纸角标点击跳回对应 Notebook 原文。

#### Phase 4 验收标准

- 阅读区划词点「摘录」后，笔记中保留原句引用块与可点击 `:vlref` 角标，点击可精准跳回原资料；
- 测验错题一键导入闪卡后，可在 FSRS 复习队列正常作答并从解析出处跳回原资料。

---

## 四、进入开发前待确认的小决策

每个阶段真正动工前只需快速拍板 1–2 个交互细节即可（不阻塞提前规划）：

1. **Phase 2**：阅读区「导读卡」默认是**折叠成一行摘要条（点击展开）**还是**默认展开 2–3 行**？
2. **Phase 4**：划词「摘录到笔记」是默认自动归集到当前 Notebook 一篇固定「阅读摘录」笔记（减少弹窗打断），还是每次让用户选目标笔记？

---

## 五、执行进度与收尾条件

- [x] **Phase 1**：统一 Notebook 长文档阅读底座（下沉 `MarkdownViewportSurface` + 只读模式 + `positionMap` 跳转 + `GlobalFindBar`）
- [x] **Phase 2**：资料名片导读卡 + 文档/音视频目录（TOC）+ 左栏资料名片悬停预览
- [ ] **Phase 3**：Notebook 跨资料检索面板（精确 `grep` + 语义混合 + 点击直达）
- [ ] **Phase 4**：阅读划词带 `:vlref` 摘录 + 测验错题一键导入 FSRS 闪卡

**收尾沉淀条件**：四阶段全部完成并经桌面端人工验收后，将「Notebook 统一长文阅读底座、索引结构资产消费边界、以及测验/闪卡共享引用契约」沉淀进 `/docs/architecture/desktop/` 对应分篇，退役本任务目录并更新 `/docs/README.md`。
