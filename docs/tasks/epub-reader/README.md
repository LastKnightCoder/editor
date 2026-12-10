# 桌面端「电子书」统一入口与 EPUB 阅读、标注、笔记能力

状态：主体方案与细节补全已实现（待用户验收与合并后收尾）  
目标：将原侧栏「PDF」入口升级为统一的 **「电子书」** 入口（聚合 PDF、EPUB 及后续扩展格式），底层保持分表隔离并在查询与界面层统一投影；引入基于 `foliate-js` 的 EPUB 流式阅读、五色四样式划线，并完整复用 PDF 既有的三层记笔记（页边批注 / 关联文档 / 关联白板）与「问 AI / AI 对话」体系。  
交互设计稿：[mockup.html](./mockup.html)（直接用浏览器打开即可交互体验，支持 Paper 浅色 / 深色切换，涵盖统一「电子书」书库、EPUB 阅读与划线批注、排版 `Aa` 实时重排、脚注预读与全书检索、关联文档双向引用、问 AI 与 AI 对话 6 个完整场景）。

---

## 一、现状对照（参考 PDF 与音视频统一范式）与历史约束

### 1. 统一入口策略：参照「音视频」双表投影 +「Notebook」稳定内部键

将 PDF 与 EPUB（及后续 MOBI / AZW3 / FB2 / CBZ / TXT 等格式）收敛到同一个「电子书」入口，仓库已有两项完全成熟的先例可直接复用：

1. **内部路由与功能开关键保持稳定（参照 `vibe-learning` → 对外名 `Notebook`）**：
   - `navigation.ts` 与 `features.ts` 中沿用内部 key `"pdfs"`（对外三语展示名改为 **`电子书` / `電子書` / `Ebooks`**），**不破坏存量用户的侧栏自定义排序（`sidebarOrder`）、功能开关（`disabledFeatures`）、历史快捷键与 `navigator.push("pdfs")` 调用方**。
   - 阅读页按格式分发独立路由：PDF 沿用 `pdf-detail`（EmbedPDF v3），EPUB 及后续流式电子书走 `ebook-detail`（`@tau/epub-engine`），两者面包屑统一返回 **`电子书`**。
2. **底层分表隔离、上层统一书库投影（参照 [音视频笔记管理](/docs/tasks/media-note-management/README.md) 投影 `video_notes` + `audio_note_sources`）**：
   - 保留现有 `pdfs` / `pdf_annotations` / `pdf_bookmarks` 表结构与全部插件/白板/同步契约**零侵入不动**。
   - 新增通用流式电子书三表 `ebooks`（含 `format` 字段，首期 `'epub'`，天然可扩展 `'mobi' | 'azw3' | 'fb2' | 'cbz' | 'txt'`）、`ebook_annotations`、`ebook_bookmarks`。
   - 书库层聚合两类资产，提供统一的侧栏层级标签树、格式筛选分段（`全部 / PDF / EPUB`）、阅读状态 chips、混合文件夹拖入与统一批量整理。

### 2. PDF 与 EPUB 能力对照矩阵

| 维度            | 现有 PDF 实现基线                                                                                    | EPUB 方案（同一入口下的继承与演进）                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 书库组织        | `PdfsView` 一整张纸 + 侧栏标签树 + 状态 chips + 封面/列表 + 统一多选                                 | **合并为统一「电子书」书库**：共享侧栏层级标签树、新增格式筛选分段（`全部/PDF/EPUB`）、混合文件夹导入与混合批量整理 |
| 元数据与封面    | 首页渲染缩略图 + 手填/DOI/arXiv/BibTeX 补全（`PdfInfoDialog`）                                       | **自动提取 OPF 元数据**（标题、作者、出版社、年份、语言、ISBN、简介）与原生高清封面（`EbookInfoDialog`）            |
| 阅读器底座      | `pdf-detail`：`@embedpdf/react` v3（PDFium WASM，固定页面坐标）                                      | `ebook-detail`：**`foliate-js`（封装为 `@tau/epub-engine`）**，流式多栏分页 + 连续滚动无缝切换，零本地代理          |
| 定位与锚点      | `pageIndex + PdfOriginRect / PdfQuad`                                                                | **EPUB CFI + 文本引文三元组（exact / prefix / suffix）双锚定**，字号/窗口重排永不漂移                               |
| 划线与样式      | 5 色 × 4 样式（高亮 / 下划线 / 波浪线 / 删除线）+ 连续划线模式 (`A`)                                 | **完全一致**：相同色板、快捷键 (`1–5 / A / N / C / Q`)、基于 `Overlayer` SVG 非侵入绘制                             |
| 记笔记体系      | 选区 `NoteCard` + 页边图钉/页边栏 (`M`) + 右侧关联文档 (`ContentDock`) / 关联白板 (`WhiteboardDock`) | **完全复用同一概念**：页边图钉 / 页边批注 (`M`) + 关联文档 (`摘入「标题」` + CFI 回跳) + 关联白板 (`直落右侧白板`)  |
| 缩放与排版      | 固定缩放比 (`+/-` / 适宽) + 旋转 + 夜间反色滤镜                                                      | **`Aa` 排版面板**：字体、字号、行距、段距、栏宽、翻页⇄滚动、单/双页、**原生暖纸主题 CSS 注入**                      |
| 区域框选 / 插图 | `BoxSelect` (`Alt` 拖框截图公式/图表)                                                                | **原生插图点击灯箱**（缩放、复制图片、摘入笔记、问 AI 解读插图），无需手动框选截图                                  |
| 导航与内链      | 左面板 5 签（目录/页面/标注/书签/关联）+ 内链裁剪预读 + 返回历史胶囊                                 | 左面板 **4 签（目录/标注/书签/关联）**（无固定页缩略图）+ **原生脚注悬停/点击预读卡（支持钉住）** + 返回胶囊        |
| AI 索引与引用   | `pdf-extract-worker` 按页抽文本建向量索引，引用到页码                                                | **主进程直接解析 ZIP + XHTML 按章抽取**（复用已有 `yauzl` + `parse5`），引用直达章节与 CFI                          |

### 3. 必须守住的 3 条仓库硬约束

1. **禁止复用已退役表名（关键）**：经查 [legacy-tables.json](/packages/db-schema/src/legacy-tables.json#L18-L20)，Tau 曾在 D-052（2026-09-26）退役过旧版 EPUB 阅读器，`epubs`、`epub_annotations`、`epub_bookmarks` 三张表名均已列入退役清单。按 [裁决规则](/docs/decisions.md#数据语义)，重新引入时**绝不能复用这三张表名**（防止老用户库内残留不兼容旧表导致 `CREATE TABLE IF NOT EXISTS` 跳过建表），采用全新通用表名 `ebooks`、`ebook_annotations`、`ebook_bookmarks`，并在 [row-id-high-water.sql](/packages/db-schema/schema/row-id-high-water.sql) 登记高水位映射。
2. **保护 `update_time` 重载键**：与 [PDF 管理约束](/docs/tasks/pdf-management/README.md) 一致，阅读器以 `database + connectionId + id + updateTime` 作为底层字节重载键。修改标签、阅读状态、标题/作者/备注、阅读进度 (`last_cfi` / `progress`) **绝不触碰 `update_time`**，避免后台 Activity 保活中的阅读器反复解压整书。
3. **跨端与壳层边界**：AI 对话、关联文档、关联白板均复用壳层唯一 `AssistDock`（`ChatDock` / `ContentDock` / `WhiteboardDock`），`features/ebooks` 与 `features/pdfs` 通过统一书库投影层组合，不互引其他业务域 store；阅读内核须纯 Web/DOM 可运行，确保后续移动端 WebView 与桌面共用同一实现（遵循 [裁决规则](/docs/decisions.md)）。

---

## 二、已确认决策与待确认项

### 已确认

- **入口合并为「电子书」**：原侧栏 `学习 › PDF` 升级为统一入口 **「电子书」**（内部 key 维持稳定不破坏存量设置），汇聚 PDF、EPUB 以及后续新增的全部电子书格式（MOBI / AZW3 / FB2 / CBZ / TXT 等）。

### 待用户确认的 3 项细节

| 序号 | 决策项                   | 推荐方案                                                                                                                                                                  | 备选方案与权衡                                                                                                 |
| ---- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1    | **EPUB 引擎选择**        | 采用 **`foliate-js`**（锁上游 commit 纳入内部包 `@tau/epub-engine` 并补全 TS 契约），复用仓库已有 `@zip.js/zip.js`；**天然一并具备后续拓展 MOBI/AZW3/FB2/CBZ 的底层能力** | **备选**：Readium Web Toolkit（仅聚焦 EPUB/WebPub，需自建本地 RWPM 协议代理，难以低成本扩展 MOBI/AZW3 等格式） |
| 2    | **新表命名与格式扩展**   | 保持现有 `pdfs*` 三表不动；新建 `ebooks`（带 `format` 字段，首期 `'epub'`）、`ebook_annotations`、`ebook_bookmarks`（避开 `legacy-tables.json` 的 `epubs*`）              | 后续接入 MOBI / AZW3 / FB2 / CBZ / TXT 均直接复用 `ebooks*` 三表，不再按格式重复建表                           |
| 3    | **标注双锚定与自动已读** | 标注同时保存 **CFI + 原文前后文三元组**；阅读状态与 PDF 统一采用半自动：**首次打开 → 在读，进度 ≥ 96% 且触达末章结尾 → 已读**（Toast 可撤销，重读不倒退）                 | 单章或极短内容不自动标已读（与单页 PDF 防误触规则对齐），由用户手动标记                                        |

---

## 三、EPUB 阅读库深度调研与选型

结合 Electron 43 + React 19 + TypeScript + 本地 SQLite + 未来移动端 WebView 复用需求，对当前主流 Web / TypeScript EPUB 阅读引擎做了横向对比调研：

### 1. 主流候选库对比矩阵

| 维度             | `foliate-js` (★ 首选推荐)                                                                                                                | Readium Web (`@readium/navigator`)                                                          | `@likecoin/epub-ts`                                                     | `futurepress/epub.js` + `react-reader`        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------- |
| **维护活跃度**   | **活跃**（1.1k+ Stars，MIT，Foliate 与 Readest 核心引擎）                                                                                | **非常活跃**（Readium 基金会/EDRLab，BSD-3，Thorium 底座）                                  | **活跃**（2025–2026 持续更新，BSD-2，970+ 单测）                        | **基本停滞**（多年未发主版本，PR 积压严重）   |
| **本地离线加载** | **原生零服务端**：直接读 `File` / `Blob` / `ArrayBuffer`（配 `@zip.js/zip.js`，Tau **已安装**）                                          | 强依赖 **RWPM 清单 + URL 流式服务**（需 Electron 自建本地 HTTP 代理或自定义协议实时解 ZIP） | 原生支持 `ArrayBuffer` / `jszip`                                        | 原生支持 `ArrayBuffer` / `jszip`              |
| **分页与滚动**   | **CSS 多栏分页 + 连续滚动无缝切换**（`paginator.js` 二分法精准追踪可见范围，重排不跳页）                                                 | 完整 Readium CSS 分页与滚动，支持单双栏                                                     | 沿袭 `epub.js` 渲染模型，但优化了定位计算速度                           | 翻页/重排易闪烁，窗口缩放后经常跳错位         |
| **标注与高亮**   | **`overlayer.js` 独立 SVG 叠加层**：原生提供 `highlight` / `underline` / `squiggly`（易扩展 `strikeout`）+ `.hitTest()`，**零 DOM 污染** | **`@readium/decorator` API**：分组管理高亮/下划线/自定义模板，事件完备                      | 沿袭 `epub.js` `annotations.add` SVG 方案                               | `annotations` 层在重排/跨页时易错位或丢失事件 |
| **CFI 与搜索**   | 完整 `epubcfi.js`（生成/解析/排序/Range 互转）+ 内置 `search.js`                                                                         | 标准 Readium `Locator` 模型（含 progression / text）                                        | 标准 CFI，大幅提速 `locations.generate()`                               | `locations.generate()` 慢且复杂 DOM 易漂移    |
| **特色原生能力** | **内置 `footnotes.js` 脚注识别**、CJK 竖排 (`vertical-rl`)、RTL、Fixed-Layout、顺带支持 MOBI/AZW3/FB2/CBZ                                | 企业级无障碍 (a11y)、Readium LCP DRM、有声书 Navigator                                      | 完整 TypeScript 类型、无遗留 Node 依赖                                  | 社区教程多，但 React 19 严格模式下挂载坑多    |
| **跨端复用**     | **极佳**：纯 ESM 浏览器引擎，桌面 Electron 与移动 WebView 同套代码                                                                       | 中等：移动端需同样桥接 RWPM 协议层，架构偏重                                                | 良好：纯浏览器可跑                                                      | 一般：移动端触摸翻页与选区适配较脆            |
| **主要短板**     | 上游无官方 `.d.ts` 且声明 API 可能演进（官方建议 vendor / submodule 锁版本）                                                             | 接入复杂度高、概念重（Manifest/Fetcher/Server/ReadiumCSS），对无 DRM 的个人知识库过重       | 仍背负旧 `epub.js` 架构包袱，滚动切换、脚注与 CJK 竖排弱于 `foliate-js` | 停止维护，不适合新项目                        |

> 行业参考：**Readest**（Tauri + React + TS 跨端现代阅读器）直接以 `packages/foliate-js` 锁版本封装；**Zotero 7** 采用 Gecko 内核 + 深度魔改 `epub.js` + Readium CSS v1（重耦合其 XUL 底座，不具通用迁移性）；**Thorium Reader** 使用 Readium 栈以支撑图书馆 LCP DRM 与无障碍合规。

### 2. 选型结论与工程防护策略

**结论：选用 `foliate-js` 作为 EPUB 内核，并吸取 Tau 此前 D-052 旧实现的教训，做干净的分层封装：**

1. **锁版本独立封装为 `@tau/epub-engine`（或 `features/epubs/reader/engineAdapter.ts`）**：
   - 参考 Readest 做法与 `foliate-js` 作者建议，将锁定 commit 的 `foliate-js` 源码（MIT）纳入独立内部包，复用仓库现有 `@zip.js/zip.js`，**不把原始无类型 JS 细节暴露给业务组件**。
   - 在适配层补全严格 TypeScript 接口（对齐 PDF 的 `engineAdapter.ts`）：`openBook(bytes)`、`goTo(cfi)`、`setFlow("paginated" | "scrolled")`、`applyThemeAndTypography(prefs)`、`syncAnnotations(records)`、`search(query)`、`resolveFootnote(href)`。
2. **自定义 `strikeout` 绘制函数 + 主题变量桥接**：
   - `foliate-js` 的 `Overlayer` 已内置 `highlight` / `underline` / `squiggly`，我们只需补充 15 行 `Overlayer.strikeout` SVG 绘线函数，即可与 PDF 的 4 种划线样式 100% 统一。
   - 书籍章节 iframe 内注入轻量样式表，把 `--tau-bg-surface`、`--tau-ink-1`、`--tau-ink-2`、`--tau-accent` 映射进去，实现与 Tau 暖纸主题浑然一体（不再出现 PDF 式「反色滤镜」妥协）。
3. **补强标注可靠性（CFI + TextQuote 双锚定）**：
   - 渲染时优先用 `epubcfi` 还原 DOM `Range`；当极少数不规范 EPUB 或文件修订导致 CFI 解析失败时，自动降级用 `spineIndex + prefix + exact + suffix` 在章节 DOM 内重新定位并静默自愈，避免标注丢失。

---

## 四、信息架构与交互设计

严格遵循 [个人偏好](/docs/preferences.md#设计语言) 与 [批量选择规范](/docs/decisions.md#交互与反馈)：「一整张纸」、不做双侧栏、不做常驻右检查器、常态零占位、悬浮层不透明。

### 1. 书库页（统一「电子书」库）：聚合 PDF、EPUB 与后续扩展格式

参照 [音视频笔记管理](/docs/tasks/media-note-management/README.md) 的统一投影范式，原侧栏「PDF」就地升级为 **「电子书」**，底层 `pdfs` 与 `ebooks` 分表独立，界面呈现同一张纸上的统一书库：

```text
全局左侧栏                        主内容纸（一整张纸，PDF + EPUB + 后续格式统一投影）
├─ 学习                           ┌──────────────────────────────────────────────────────┐
│  ├─ Notebook                    │ 电子书  52 本 · 6 在读 · 4 未整理   [搜索…] [批量] [+添加]│
│  ├─ 电子书（栈顶展开统一标签树）  ├──────────────────────────────────────────────────────┤
│  │   ├─ ▾ 技术           22     │ [全部|PDF|EPUB]  (全部 46) (未整理 4) (在读 6) (待读 18)│
│  │   │   ├─ 系统设计     10     │ (已读 18) (归档 6)           [来源/排序 ▾] [封面|列表] │
│  │   │   └─ 产品设计     12     ├──────────────────────────────────────────────────────┤
│  │   ├─ ▾ 论文           14     │ [仅多选态出现] 暖灰批量条：圆点计数 · 全选 · 打标签 ·   │
│  │   ├─ ▾ 社科           11     │   设状态 · 归档 · 建 AI 索引 · 复制 BibTeX(含PDF时) ·  │
│  │   └─ ▾ 文学            7     │   删除 (N) ⌫                                  [退出] │
│  ├─ 音视频                       ├──────────────────────────────────────────────────────┤
│  ├─ 漫步                        │ 最近阅读（最多 3 本，PDF/EPUB 混合按最近打开排；多选折叠）│
│  └─ 闪卡                        ├──────────────────────────────────────────────────────┤
│                                 │ 全部书籍（封面墙：干净无标签 | 列表：带格式微标与进度） │
│                                 └──────────────────────────────────────────────────────┘
```

- **格式筛选分段 + 面向未来扩展**：纸顶左侧放轻量格式分段 **`全部` / `PDF` / `EPUB`**（对齐「音视频」的 `全部 / 视频 / 音频`）；后续新增 MOBI、AZW3、FB2、CBZ、TXT 时，仅展示库中实际存在的格式（超过 4 种时其余收入 `更多格式 ▾`），绝不堆空标签或撑爆筛选行。
- **统一层级标签树**：侧栏「电子书」下展示 `pdfs` 与 `ebooks` 合并计数后的同一棵 `a/b` 标签树；重命名或删除标签在主进程单事务内同步改写两表且**不动 `update_time`**。
- **混合文件与文件夹拖入导入**：拖入单个或多个 `.pdf` / `.epub`（以及未来 `.mobi`/`.azw3` 等），或直接拖入**混装 PDF 与 EPUB 的课程/阅读文件夹**，统一走同一导入预览弹窗（子目录自动映射层级标签、分别按 SHA-256 去重并合并标签）；`.pdf` 自动生成首页缩略图，`.epub` 自动解析 `OPF` 元数据与原生高清封面。
- **封面墙 vs 列表视图**：
  - 封面墙保持「封面绝对干净、不贴标签和角标」原则，仅在下方单行轻信息区以极轻字样区分格式与进度（如 `唐·诺曼 · EPUB · 34% · 5 标注`、`Vaswani et al. · PDF · 第 6/15 页 · 8 标注`）；常态零勾选框占位，多选态在右上角原 `⋯` 槽位展示无白底 `SelectionCheckbox`。
  - 列表视图含格式微标（`PDF` / `EPUB`）、封面缩略 + 书名/副行、标签胶囊、统一阅读状态与进度、标注数、AI 索引点、最近阅读；多选态展开勾选列 + 5px 行间隙 + 双桶 `BatchDeleteDialog`（汇总各格式篇数与累计批注数）。
- **按格式分发详情页与信息弹窗**：
  - 点击 PDF 进 `pdf-detail`（EmbedPDF v3），点击 EPUB（及后续流式格式）进 `ebook-detail`（`@tau/epub-engine`），**两者顶栏面包屑均返回「电子书」**，共享同一套阅读井视觉语言与快捷键心智。
  - 点击单条「信息」弹窗时按格式呈现对应表单：PDF 沿用 `PdfInfoDialog`（含 DOI / arXiv / BibTeX），EPUB/电子书打开 `EbookInfoDialog`（含出版社 / 出版年 / ISBN / 语言 / 格式 / OPF 简介）。

### 2. 阅读页（`EpubDetailView`）：三栏对称「阅读井」

- **自动收起全局侧栏**：进入阅读页即调用 `useSidebarCollapsedWhile(true)`，释放宽屏空间。
- **顶栏面包屑**：`[PanelLeft 开关] 电子书 / 《书名》 [在读 ▾ 轻胶囊]`（点击就地切状态、改标签、开信息弹窗，不打断阅读、不重载文件）。
- **左面板（264px，44px 栏头纯文字页签，与右栏等高对齐）**：
  - **目录 (`toc`)**：完整多级章节树，支持关键词筛选、折叠/展开全部、高亮当前阅读章节，并在行尾弱显该章标注小点或进度。
  - **标注 (`anns`)**：按全书阅读顺序（CFI 排序）分章聚合所有划线与批注，支持 `全部 / 有笔记 / 5 色` 筛选；悬停单条提供「转为卡片」「摘入右侧笔记」快捷按钮；顶部提供「导出笔记…」。
  - **书签 (`marks`)**：记录章节名、该处首句摘录、阅读进度 % 与创建时间，点击直达 CFI；阅读中按 `B` 一键添加/取消当前页书签。
  - **关联 (`links`)**：集中列出与本书关联的 AI 对话、卡片、文章、项目文档、白板，一键在右侧 `AssistDock` 打开或新建。
- **中间阅读井（暖纸沉浸舞台）**：
  - 书页内容默认**原生继承 Tau 暖纸主题**（亮色纸面 + 可可棕墨色；深色暖褐底 + 奶油墨字），无生硬白块或反色失真。
  - 顶缘极淡显示当前章名（小号 `--ink-3`），底缘在非 HUD 干扰区弱显页内/全书进度（如 `第 3 章 · 34%`），翻页/滚动流畅不跳动。

### 3. 排版与阅读模式面板（`Aa` Popover）

EPUB 相比 PDF 最大的阅读体验跃升来自流式重排。点击底部 HUD 的 **`Aa`** 按钮弹出不透明暖纸卡片（所有改动实时生效、持久化到阅读器偏好，且自动保持当前可见首句 CFI 不丢失位置）：

| 分组     | 控件与取值                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------ |
| 阅读方式 | **翻页（单页）** / **翻页（双栏对页，快捷键 `D`）** / **连续滚动**（无缝切换，无需重载书本）     |
| 书页纸色 | **跟随暖纸（默认）** / **纯白纸** / **淡绿护眼** / **深夜暖黑**（仅作用于阅读内容区）            |
| 字体家族 | **跟随 Tau 正文** / **衬线宋体** / **无衬线黑体** / **楷体** / **保留出版商字体**                |
| 版式微调 | 字号 `14–26px`（步进 `1px`）、行高 `1.4–2.2`、段距 `紧凑/适中/舒展`、栏宽 `窄/适中/宽`、对齐方式 |

### 4. 五色四样式划线与三层记笔记体系

完全对齐 PDF 的操作直觉，同时针对 EPUB 流式内容做好「不占阅读宽度」与「深入记笔记」的平衡：

1. **选区浮动工具条 (`FloatToolbar`)**：
   - 拖选任意文字原地弹出：5 色圆点 (`1`–`5`：黄/红/绿/蓝/紫) + 4 档样式菜单（**高亮 / 下划线 / 波浪线 / 删除线**）+ **写笔记 (`N`)** + **转为卡片 (`C`)** + **问 AI (`Q`)** + **复制**。
   - 右侧开着 `ContentDock` 时，高亮呈现主按钮 **`摘入「文档标题」`**；开着 `WhiteboardDock` 时呈现 **`直落右侧白板`**。
   - 点击已有划线同样弹出工具条（当前色打勾，多出删除按钮，删除支持 Toast 撤销并保留原 `id` 以免断链）。
   - **连续划线模式 (`A`)**：按 `A` 或点 HUD 划线按钮开启，HUD 上方展开色板+样式条，拖选松手直接落标，`Esc` 退出。
2. **第一层笔记 — 页边轻量批注（常态图钉 + 按需页边栏）**：
   - **常态（遵循「批注不占阅读宽度」）**：有笔记的划线在正文右缘留一枚与划线同色的迷你图钉；悬停浮出不透明 `NotePreview` 预览，点击原地打开 `NoteCard`（复用 `@tau/editor` Slate 富文本，`⌘↵` 保存、`Esc` 关闭）。
   - **页边批注栏 (`M`)**：在单栏翻页或连续滚动且视口足够宽时，按 `M` 可在正文右侧展开 220px 虚线分隔页边栏，将当前可见段落的笔记直接对齐呈现（与 PDF `MarginColumn` 体验一致；双栏或窄屏时自动退回图钉并提示）。
3. **第二层笔记 — 关联文档（与 PDF 完全同一概念，右侧 `ContentDock`）**：
   - 沿用 PDF HUD 末尾的 **「关联文档」** 下拉菜单（带关联数角标）与左栏「关联」页签，可打开已有或新建卡片、文章、项目文档，在右侧并排编辑。
   - 选中文字或点选已有标注时，浮条高亮主按钮 **`摘入「标题」`**，一键插入原文引用 + 可点击的 **电子书出处节点**（如 `《设计心理学》· 第 3 章 · 34%`），点击出处原地跳回精确 CFI 并轻闪定位。
4. **第三层笔记 — 关联白板（与 PDF 完全同一概念，右侧 `WhiteboardDock`）**：
   - 沿用 PDF HUD 末尾的 **「关联白板」** 下拉菜单（带关联数角标），打开已有或新建白板；选中段落或已有标注一键 **`直落右侧白板`**，生成带章节与 CFI 来源的摘录卡，点击来源同样回跳原书。

### 5. EPUB 原生阅读增强与 AI 对话（与 PDF 同体系）

- **脚注 / 尾注智能预读 (`footnotes.js`)**：鼠标悬停或点击书内脚注上标（如 `[1]`、`*`）时，直接在原位弹出不透明暖纸**脚注预读卡**（展示完整注脚富文本），支持右上角「钉住」对照长注释，或点「前往」并激活底部 HUD 左侧的 **`返回 第 X 章 · 34%`** 胶囊（`⌘[` / `⌘]` 历史栈）。
- **插图灯箱（替代 PDF 区域框选）**：点击书内插图/SVG 图表进入沉浸灯箱，支持缩放、复制图片、**「摘入关联文档」**与**「问 AI → 解读图表」**（调用识图模型流式解读）。
- **全书检索 (`⌘F`)**：顶部浮出紧凑 `FindBar`，支持键入即搜、上/下一个命中导航，并可一键展开按章节分组的上下文片段清单，点击任意命中直达 CFI 并瞬时高亮。
- **底部悬浮 HUD（40px 圆角胶囊，尾端三入口与 PDF `Hud.tsx` 100% 同构）**：
  - `[‹ 上一页] [第 3 章 · 34% ▾] [下一页 ›] | [Aa 排版] [连续划线 A] [查找 ⌘F] [··· 更多 (页边批注 M / 双页 D / 全屏 / 导出… / 在文件夹中显示 / 重建 AI 索引)] | [关联文档(数)] [关联白板(数)] | [AI 对话 ⌘J]`
  - 点击中间 **`第 3 章 · 34% ▾`** 弹出 **进度跳转滑块卡**：标出章节刻度线，拖拽即时预览目标章节名与百分比，带「上一章 / 下一章」快捷按钮。
- **问 AI 与 AI 对话（直接复用 PDF 同一套术语与能力）**：
  - 选区 **问 AI** 轻气泡（`QuickAiBubble`）：选文字点 `问 AI` → `翻译成中文 / 解释这段内容 / 概括要点`，气泡以动作名流式渲染 Markdown，完成后一键「复制」「存为页边批注」或「转入右侧深聊 ↗」。
  - 右侧 **AI 对话 (`⌘J`)**：自动注入当前书名与章节上下文，支持开启 **「带入我的标注 (N)」**（全部 / 有笔记 / 按色筛选，并提供「串联我的重点 / 解答批注疑问 / 按重点出 3 道题」快捷提示）；AI 回答里的章节引用点击直跳对应章节/段落。
  - **标注笔记导出**：复用 `PdfExportDialog` 思路，支持按颜色与「仅含批注」筛选，按章节或平铺预览 Markdown，一键复制、保存 `.md` 或直接「生成文章」收入 Tau。

---

## 五、数据模型与 Schema 设计

按 [数据库变更开发手册](/docs/guides/db-change-manual.md) 与 [裁决规则](/docs/decisions.md#数据语义)（**严禁复用 `legacy-tables.json` 中的 `epubs`、`epub_annotations`、`epub_bookmarks`**），现有 `pdfs` / `pdf_annotations` / `pdf_bookmarks` 保持零破坏不动；在 `packages/db-schema/schema/main/10_core.sql` 新增 3 张面向 EPUB 及后续多格式电子书的通用表，并在 `row-id-high-water.sql` 登记实体别名：

### 1. `ebooks`（非 PDF 电子书主表，天然扩展多格式）

| 列名                 | 类型            | 默认值     | 说明                                                                                   |
| -------------------- | --------------- | ---------- | -------------------------------------------------------------------------------------- |
| `id`                 | `INTEGER`       | `AUTOINC`  | 主键                                                                                   |
| `format`             | `TEXT NOT NULL` | `'epub'`   | 格式标识：`'epub'`（首期），后续直接扩展 `'mobi' \| 'azw3' \| 'fb2' \| 'cbz' \| 'txt'` |
| `create_time`        | `INTEGER`       | `NOT NULL` | 创建时间戳（ms）                                                                       |
| `update_time`        | `INTEGER`       | `NOT NULL` | **仅底层文件替换/重定位时变更**（阅读器文件重载键）                                    |
| `is_local`           | `INTEGER`       | `NOT NULL` | `1` 本地副本 / `0` 远程 URL                                                            |
| `file_name`          | `TEXT`          | `NOT NULL` | 原始文件名                                                                             |
| `file_path`          | `TEXT`          | `''`       | 资料库资源目录内相对/绝对路径                                                          |
| `remote_url`         | `TEXT`          | `''`       | 远程地址（可选）                                                                       |
| `title`              | `TEXT`          | `NULL`     | 展示标题（导入自 OPF `dc:title`，可编辑）                                              |
| `author`             | `TEXT`          | `NULL`     | 作者（导入自 OPF `dc:creator`）                                                        |
| `publisher`          | `TEXT`          | `NULL`     | 出版社（导入自 OPF `dc:publisher`）                                                    |
| `pub_year`           | `INTEGER`       | `NULL`     | 出版年份                                                                               |
| `isbn`               | `TEXT`          | `NULL`     | ISBN / OPF identifier                                                                  |
| `language`           | `TEXT`          | `NULL`     | 书籍语言（如 `zh-CN` / `en`）                                                          |
| `summary`            | `TEXT`          | `NULL`     | 一句话备注或导入的书目简介                                                             |
| `tags`               | `TEXT`          | `'[]'`     | JSON 层级标签数组（`["技术/系统设计"]`）                                               |
| `reading_status`     | `TEXT NOT NULL` | `'unread'` | `'unread' \| 'reading' \| 'done' \| 'archived'`                                        |
| `last_open_time`     | `INTEGER`       | `NULL`     | 最近打开时间                                                                           |
| `last_cfi`           | `TEXT`          | `NULL`     | 上次阅读位置标准定位串（EPUB CFI / 后续格式等价定位）                                  |
| `last_chapter_title` | `TEXT`          | `NULL`     | 上次所在章节标题（用于书库「最近阅读」展示，免解压）                                   |
| `progress`           | `REAL`          | `0`        | 全书阅读进度 `0.0–1.0`                                                                 |
| `chapter_count`      | `INTEGER`       | `NULL`     | OPF spine 章节数（用于单章不自动标已读判断）                                           |
| `cover_path`         | `TEXT`          | `NULL`     | 抽取的封面图缓存路径                                                                   |
| `content_hash`       | `TEXT`          | `NULL`     | 本地文件 SHA-256（建索引 `idx_ebooks_content_hash` 用于去重）                          |

### 2. `ebook_annotations`（划线与批注表）

| 列名            | 类型      | 说明                                                                       |
| --------------- | --------- | -------------------------------------------------------------------------- |
| `id`            | `INTEGER` | `PRIMARY KEY AUTOINCREMENT`（撤销删除复用原 id 防止引用断链）              |
| `create_time`   | `INTEGER` | 创建时间                                                                   |
| `update_time`   | `INTEGER` | 更新时间                                                                   |
| `book_id`       | `INTEGER` | 关联 `ebooks(id)`（建索引 `idx_ebook_annotations_book_id`）                |
| `cfi`           | `TEXT`    | 标准 EPUB CFI Range（如 `epubcfi(/6/8!/4/2/1:12,/4/2/1:86)`）              |
| `spine_index`   | `INTEGER` | 所在 spine 序号（用于快速分章拉取与排序）                                  |
| `chapter_title` | `TEXT`    | 所在章节名（列表展示、导出、搜索无需打开电子书文件）                       |
| `progress`      | `REAL`    | 标注在全书中的大概进度 `0.0–1.0`                                           |
| `quote_text`    | `TEXT`    | 选中原文（支持全局搜索、AI 注入与导出）                                    |
| `quote_context` | `TEXT`    | JSON `{ prefix, suffix }`，当 CFI 失效时的文本重定位兜底                   |
| `color`         | `TEXT`    | `'yellow' \| 'red' \| 'green' \| 'blue' \| 'purple'`                       |
| `style`         | `TEXT`    | `'highlight' \| 'underline' \| 'squiggly' \| 'strikeout'`                  |
| `notes`         | `TEXT`    | JSON `Note[]`（与 PDF 完全一致的 Slate 富文本数组结构，复用 `NoteCard`！） |

### 3. `ebook_bookmarks`（书签表）

| 列名            | 类型      | 说明                             |
| --------------- | --------- | -------------------------------- |
| `id`            | `INTEGER` | `PRIMARY KEY AUTOINCREMENT`      |
| `create_time`   | `INTEGER` | 创建时间                         |
| `update_time`   | `INTEGER` | 更新时间                         |
| `book_id`       | `INTEGER` | 关联 `ebooks(id)`                |
| `cfi`           | `TEXT`    | 书签锚定 CFI                     |
| `spine_index`   | `INTEGER` | 章节序号                         |
| `chapter_title` | `TEXT`    | 章节标题                         |
| `excerpt`       | `TEXT`    | 该处首句摘要（方便辨认书签位置） |
| `progress`      | `REAL`    | 全书进度 `0.0–1.0`               |

---

## 六、模块划分、IPC 契约与主流程

### 1. 模块职责与依赖边界

| 位置                                                     | 职责                                                                                                                                                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/epub-engine/`（新）                            | 锁版本封装 `foliate-js`（原生支持 EPUB 及后续 MOBI/AZW3/FB2/CBZ）+ TS 契约 + `strikeout` SVG + 暖纸 CSS 注入                                                                                                                          |
| `apps/desktop/src-electron/main/modules/tables/ebook.ts` | `ebooks*` 读写事务、SHA-256 去重导入、OPF 元数据与封面提取、半自动状态推进、`ebook:changed` 广播；与 `pdf-meta.ts` 协同支持跨表标签改名/删除事务                                                                                      |
| `apps/desktop/src-electron/main/modules/ebook-index.ts`  | 基于已有 `yauzl` + `parse5` 直接解析章节纯文本与字符偏移，复用现有向量索引管线，供 AI 对话与全局搜索                                                                                                                                  |
| `apps/desktop/src/features/ebooks/`                      | 统一书库投影层（聚合 `pdfs` + `ebooks` 列表、统一标签树、混合文件夹导入与混合批量整理）+ `ebook-detail.page.tsx` + 流式阅读器；`pdfs` 页面 key 接管并升级为统一「电子书」书库（原 `pdf-detail` 保留不动，仅面包屑文案切为「电子书」） |
| `apps/desktop/src/editor-extensions/ebook-ref/`          | 编辑器内联电子书出处节点（仿 `pdf-ref`），点击直达对应书本 + CFI + 标注高亮闪烁                                                                                                                                                       |
| `apps/desktop/src/mcp/providers/ebook-tools.ts`（新）    | 注册 `ebookToolsProvider`（对齐 `pdf-tools.ts`），为 AI 对话与 Agent 提供电子书检索、读章、结构与标注工具；同步扩展 `context-tools.ts`                                                                                                |

### 2. 核心 IPC 契约摘要

| IPC 通道                                              | 输入 / 输出                                                                 | 关键语义与失败行为                                                                                                          |
| ----------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `ebook:import`                                        | `{ format, filePath / remoteUrl, tags, contentHash }` → `{ book, created }` | 单事务按 `content_hash` 查重；已存在则追加新标签且**不动 `update_time`**；解析 OPF 提取元信息与封面，损坏包明确报错不落脏行 |
| `ebook:patch-meta` / `ebook:batch-update`             | `{ id / ids, patch }`                                                       | **不动 `update_time`**；事务更新并按库广播 `ebook:changed`                                                                  |
| `ebook:rename-tag` / `ebook:delete-tag`               | `{ from, to }` / `{ tag }` → `{ affectedPdfs, affectedEbooks }`             | **单事务同时改写 `pdfs` 与 `ebooks` 两表**、均不动 `update_time`，同时广播 `pdf:changed` 与 `ebook:changed`                 |
| `ebook:record-open` / `ebook:record-progress`         | `{ id, cfi, chapterTitle, progress }` → `nextReadingStatus`                 | 防抖写入；`unread→reading`、`reading→done`（`progress >= 0.96` 且非单章）；`done`/`archived` 不倒退                         |
| `ebook:annotation-upsert` / `ebook:annotation-delete` | 标注增删改，删除撤销支持带回原 `id`                                         | 同步更新全局摘录搜索投影；失败保留 UI 态并提示重试                                                                          |
| `ebook:list-related`                                  | `{ bookId }` → `{ chats, documents, whiteboards }`                          | 复用 `entity_lineage` 与 `chat_session`，与 PDF 关联同构                                                                    |

### 3. MCP 工具与上下文接入（对齐 `pdf-tools.ts` 与 `context-tools.ts`）

保留现有 [pdf-tools.ts](/apps/desktop/src/mcp/providers/pdf-tools.ts) 零改动以兼容既有提示词、技能与单测；新增 `apps/desktop/src/mcp/providers/ebook-tools.ts`（`id: "ebook-tools"`，在 [providers/index.ts](/apps/desktop/src/mcp/providers/index.ts) 注册），覆盖 EPUB 及后续所有非 PDF 电子书格式，所有执行均按 `context.databaseName` 经 `bindDatabaseCommands` 做资料库隔离：

| 工具名                               | 风险级别 | 输入参数                                                                  | 返回与行为（对齐 PDF 对应工具）                                                                                                                          |
| ------------------------------------ | -------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_ebook`                       | `read`   | `{ bookId, query, limit? }`                                               | 检索全文与章节向量索引，返回相关片段、`chapterIndex`、`chapterTitle`、`cfi`、`progress` 及可直接复用的 `:ebookref` 引用（对齐 `search_pdf`）             |
| `read_ebook_chapters`                | `read`   | `{ bookId, startChapter, endChapter?, charOffset?, maxChars? }`           | 按章节范围读取正文并输出 `:ebookref` 引用；提供 `charOffset` / `maxChars`（默认 8,000、上限 20,000 字符）防止超长章节撑爆上下文（对齐 `read_pdf_pages`） |
| `get_ebook_structure`                | `read`   | `{ bookId, include?: ["info","outline","bookmarks"] }`                    | 一次性按需返回书目元信息（含 `format`、章节数、状态、进度、索引状态）、多级目录树及用户书签（对齐 `get_pdf_structure`）                                  |
| `get_ebook_annotations`              | `read`   | `{ bookId, color?, hasNote?, chapterIndex?, limit? }`                     | 读取用户划线与批注（原文、样式、颜色、章节、`cfi`、`progress`、`notes`），支持按颜色、是否含笔记与章节筛选（对齐 `get_pdf_annotations`）                 |
| `update_ebook_meta`（可选，Phase 3） | `write`  | `{ bookId, patch: { title?, author?, tags?, readingStatus?, summary? } }` | 供 Agent 协助批量归类书库或改状态；内部走 `ebook:patch-meta` **不动 `update_time`**，按写工具审批规范执行                                                |

同步扩展 [context-tools.ts](/apps/desktop/src/mcp/providers/context-tools.ts) 与 Schema 文档：

- **当前页上下文感知 (`get_current_context`)**：`EbookDetailView` 注册 `useAppContextProvider("ebook-detail", "电子书阅读", ...)`，自动上报 `bookId`、`format`、`title`、`author`、`currentChapterIndex`、`currentChapterTitle`、`progress`、`lastCfi`、`readingStatus`、`tags`。
- **界面跳转 (`open_app_target`)**：`targetType` 新增 `"ebook"`，支持 `id`（`bookId`）及可选 `chapterIndex`、`cfi`、`annotation` 直达打开对应阅读页并定位；`page: "pdfs"` 描述更新为统一「电子书」书库。
- **只读 SQL 对账**：按 [数据库变更开发手册](/docs/guides/db-change-manual.md) 随 SQL 同一提交更新 AI Schema 文档，使 `sql_query` 可查询 `ebooks` / `ebook_annotations` / `ebook_bookmarks`。

### 4. 主流程流程图与伪代码

```mermaid
flowchart TD
  A[拖入 PDF / EPUB 或混合文件夹] --> B[扫描文件类型、计算 SHA-256 与子目录标签]
  B --> C{按格式分流导入}
  C -- .pdf --> C1[走现有 pdf:import + 首页缩略图]
  C -- .epub 等 --> C2[主进程 ebook:import 按 hash 查重]
  C2 -- 已存在同 hash --> D[合并新标签，不改 update_time，返回原书]
  C2 -- 新书 --> E[yauzl 解析 OPF 元信息 + 抽取封面落盘]
  E --> F[写入 ebooks，状态 unread，广播 ebook:changed]
  F --> G[在统一「电子书」库点击 → 按格式路由至 pdf-detail / ebook-detail]
  G --> H[record-open：unread 自动变 reading + Toast 撤销]
  H --> I[foliate-js 加载字节 + 注入暖纸 CSS + 恢复 last_cfi]
  I --> J[渲染当前章 Overlayer 标注（CFI 优先，失败降级 TextQuote）]
  J --> K{用户交互}
  K -- 选区/连续划线 --> L[写 ebook_annotations + 刷新 Overlayer]
  K -- 写笔记/摘入关联文档 --> M[NoteCard 保存 Slate / 插入 ebook-ref 进 ContentDock]
  K -- 悬停脚注 --> N[footnotes.js 弹出预读卡 / 钉住 / 跳转记历史栈]
  K -- 翻页达末章 96%+ --> O[record-progress：自动变 done + Toast 撤销]
```

```ts
// 打开并恢复阅读与标注（渲染端伪代码）
async function mountEpubSession(book: EpubBook, bytes: Uint8Array, prefs: EpubReaderPrefs) {
  const engine = await createEpubEngine(containerEl, bytes);
  engine.applyPresentation(resolveThemeCss(tauTheme, prefs));
  engine.setFlow(prefs.flow); // "paginated" | "scrolled"

  engine.on("section-load", ({ spineIndex, doc, overlayer }) => {
    const chapterAnns = annotations.filter(a => a.spineIndex === spineIndex);
    for (const ann of chapterAnns) {
      const range = engine.resolveCfi(doc, ann.cfi) ?? fallbackLocateByQuote(doc, ann.quoteContext);
      if (range)
        overlayer.add(ann.id, range, DRAWERS[ann.style], { color: COLOR_SPECS[ann.color] });
    }
    syncMarginAnchors(chapterAnns, doc);
  });

  engine.on(
    "relocate",
    debounce(({ cfi, fraction, tocItem }) => {
      recordEpubProgress(book.id, { cfi, progress: fraction, chapterTitle: tocItem?.label });
    }, 1500)
  );

  await engine.goTo(targetAnnotation?.cfi ?? book.lastCfi ?? 0);
}
```

---

## 七、分期实施建议

- **Phase 1（统一入口 + EPUB 核心闭环）**：`packages/epub-engine` 封装、`ebooks*` 三表迁移与主进程命令、侧栏原「PDF」升级为统一 **「电子书」**（聚合 PDF + EPUB 列表、格式分段、合并层级标签树、混合文件夹导入与统一多选）、`ebook-detail` 阅读页左面板（目录/标注/书签）、`Aa` 排版面板（翻页/滚动/双页/暖纸主题）、五色四样式划线、连续划线、图钉/页边批注与进度滑块。
- **Phase 2（知识沉淀与 EPUB 原生增强）**：关联文档（`ContentDock` + `ebook-ref` 双向回跳）、关联白板（`WhiteboardDock` + 直落右侧白板）、标注转卡片、`footnotes.js` 脚注预读与钉住、插图灯箱、全书检索 `FindBar`、Markdown 导出与生成文章。
- **Phase 3（AI 索引、MCP 工具、多格式扩展与跨端延伸）**：主进程章节抽取接入向量索引与右侧 `AI 对话`（带入我的标注 + 章节引用跳回）、选区 `问 AI` 轻气泡、接入 `ebook-tools.ts` 与 `context-tools.ts`（`get_current_context` / `open_app_target(targetType="ebook")`）及 AI Schema 文档、全局搜索收纳电子书与摘录、基于 `ebooks.format` + `foliate-js` 渐进开放 MOBI / AZW3 / FB2 / CBZ / TXT、移动端复用 `@tau/epub-engine`。
