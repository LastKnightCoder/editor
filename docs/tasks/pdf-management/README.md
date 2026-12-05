# 桌面端 PDF 管理增强（学习资料组织、批量整理与元信息）

状态：代码实现完成，待视觉验收
目标：把桌面端 PDF 页面从扁平文件墙升级为面向学习场景（课程资料、教材、论文混合）的可整理资料库，在保持暖纸「一整张纸」布局的前提下，补齐层级标签树、半自动阅读状态、批量整理、导入自动归类及轻量学术元信息能力。
设计稿：[mockup.html](./mockup.html)（直接用浏览器打开即可交互体验，支持 Paper 浅色 / 深色切换，涵盖侧栏层级标签树、阅读状态筛选、封面墙 ⇄ 列表、批量整理模式、单篇信息与 DOI/BibTeX 弹窗、文件夹导入弹窗与阅读页联动）。

---

## 一、需求与用户决策

### 使用场景

- **面向学习为主**：课程讲义 / PPT 转 PDF、教材 / 电子书、学术论文混合存放，数量变多后难以整理和查找。
- **首要痛点**：文件太多不好整理（导入即散乱、存量无批量操作、读完的旧资料与在读资料混在一起、文件名如 `lec04.pdf` / `2305.10601v2.pdf` 难以辨认）。

### 已确认的决策

| 维度             | 决策                                                   | 说明                                                                                                                                                                        |
| ---------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 分类体系         | 先用**一套层级标签树**                                 | 复用卡片库 / 文章的 `a/b` 层级标签树（如 `课程/机器学习/讲义`、`教材/数学`、`论文/RAG`），一篇可挂多标签；暂不引入独立的文件夹 / 合集第二套概念，后续按真实体验决定是否扩充 |
| 阅读状态         | **半自动**（含「归档」）                               | 未打开 = 待读，首次打开自动变在读，翻到末页自动推进已读（重读不倒退），随时可手动改任意状态或归档隐藏                                                                       |
| 元数据与学术能力 | 轻量元数据为主，**DOI / arXiv 识别与 BibTeX** 锦上添花 | 标题、作者、年份、出处/课程、一句话备注作为核心字段；DOI/arXiv 抓取与 BibTeX 复制/粘贴作为低耦合增强，不引入完整 CSL 引文生态                                               |
| 布局原则         | 遵循 [个人偏好](/docs/preferences.md)                  | 保持「一整张纸」，不开第二条侧栏、不做右栏常驻检视器；标签树进全局侧栏 `PDF` 子项，状态筛选进纸顶 chips，封面卡保持干净不重复挂标签                                         |

---

## 二、现状调研与关键约束

### 现有代码基线

- **数据库表**（[10_core.sql](/packages/db-schema/schema/main/10_core.sql#L107-L121)）：`pdfs` 表已包含 `tags TEXT`、`category TEXT`、`file_name`、`file_path`、`remote_url`、`page_count`、`last_open_time`、`last_page`，目前写入层（[queries.ts](/apps/desktop/src/features/pdfs/queries.ts#L145-L152)）传空值且列表未消费。
- **侧栏扩展机制**（[navigation.ts](/apps/desktop/src/app/navigation.ts)、[navSlots.tsx](/apps/desktop/src/app/navSlots.tsx)）：`cards`、`articles`、`diary`、`whiteboard` 均已通过 `NAV_CHILDREN_SLOTS` 在全局侧栏入口下方挂载标签树子项，复用 `useTagManage`（[useTagManage.tsx](/apps/desktop/src/components/AddTag/useTagManage.tsx)）与 `TagManageDialogs` 完成重命名 / 删除。
- **PDF 列表页**（[PdfsView.tsx](/apps/desktop/src/features/pdfs/views/PdfsView.tsx)、[pdfs.page.tsx](/apps/desktop/src/features/pdfs/pages/pdfs.page.tsx)）：原 `params: {}`、无多选态、纸顶 chips 为「全部 / 本地 / 远程」、搜索只匹配 `fileName`、编辑仅支持重命名弹窗（原 `RenamePdfDialog.tsx`，已替换为 [PdfInfoDialog.tsx](/apps/desktop/src/features/pdfs/components/PdfInfoDialog.tsx)）。
- **PDF 阅读页**（[PdfDetailView.tsx](/apps/desktop/src/features/pdfs/views/PdfDetailView.tsx)、[PdfReader.tsx](/apps/desktop/src/features/pdfs/reader/PdfReader.tsx)）：打开与翻页走 `pdf:record-open` / `pdf:record-page`，缩略图生成时回写 `page_count`。

### 必须守住的架构约束

1. **`update_time` 是阅读器文件重载键**：`PdfReader.tsx`、`usePdfFile.ts`、`pdfPage.ts` 与索引管线均以 `pdf.updateTime` 作为文件重载键与 `sourceVersion`。因此**改标签、改阅读状态、改展示标题/作者/年份/备注等元数据操作，绝不能修改 `update_time`**，避免后台 Activity 保活中的阅读器重新解码整个 PDF 字节或误触发重建索引。只有底层文件身份变更（重定位路径、上传云端、替换远程地址）才更新 `update_time`。
2. **数据隔离与广播**：PDF 写操作需按当前活动资料库连接绑定（`bindDatabaseCommands`），主进程写库完成后经通知总线按库广播 `pdf:changed`，多窗口和保活页面只失效对应资料库缓存，切库后的在途回调不得污染新库。
3. **跨模块边界**：`features/pdfs` 不直接引用其他业务域 store；标签管理复用公共组件 `components/AddTag/`；页面参数遵循栈机契约（`pdfs` 页增加可选 `id` 参数承载当前标签路径，与 `cards` / `articles` 一致）。

---

## 三、信息架构与交互设计

### 1. 页面布局：一整张纸 + 全局侧栏子项

```text
全局左侧栏                        主内容纸（一整张纸，不拆第二侧栏 / 右检视栏）
├─ 学习                           ┌──────────────────────────────────────────────────────┐
│  ├─ Notebook                    │ PDF   148 份 · 12 在读 · 9 未整理   [搜索…]  [+ 添加] │
│  ├─ PDF（栈顶时展开子项）        ├──────────────────────────────────────────────────────┤
│  │   ├─ ▾ 课程           62     │ (全部 124) (未整理 9) (在读 12) (待读 48) (已读 55)    │
│  │   │   ├─ 机器学习     24     │ (归档 24)                  [来源/排序 ▾] [封面|列表]  │
│  │   │   └─ 操作系统     18     ├──────────────────────────────────────────────────────┤
│  │   ├─ ▾ 教材           21     │ [仅选中态出现] 已选 4 份 · [打标签] [设状态] [归档]    │
│  │   └─ ▾ 论文           41     │               [建索引] [复制 BibTeX] [删除]  [取消]   │
│  ├─ 漫步                        ├──────────────────────────────────────────────────────┤
│  └─ 闪卡                        │ 最近打开（仅全部/无筛选+封面墙展示，最多 3 份）         │
│                                 ├──────────────────────────────────────────────────────┤
│                                 │ 全部文件（封面墙：干净无标签 | 列表：高密度带标签/进度） │
│                                 └──────────────────────────────────────────────────────┘
```

关键取舍：

- **纸顶状态 chips 替代「本地 / 远程」**：学习场景下「本地/远程」极少作为第一检索维度，降级收进筛选/排序下拉菜单（缺失文件仍保留行内红字提示与快捷重定位）。
- **「全部」默认排除「归档」**：已结课、读完封存的资料放进「归档」，保持主视图清爽；切到「归档」chip 或通过侧栏选中某旧课程标签时可随时查看（在某标签下如果该标签下只有已归档文件，展示温和提示并提供「包含已归档」一键切换）。
- **封面墙 vs 列表视图分工**：
  - **封面墙（浏览形态）**：用于挑教材、续读；封面保持干净（不堆标签、不堆状态角标），仅在选中模式或悬停左上角勾选框时露出选择态，下方保留两行标题 + 单行轻信息（进度 / 页数 / 批注数 / 缺失提示）。
  - **列表视图（整理形态）**：高密度表格行，列为：`勾选框（悬停或选中态可见）` · `封面缩略 + 标题（副行轻灰：作者 · 年份 · 出处）` · `标签（最多 2 枚精简胶囊 + +N，点击可就地编辑）` · `阅读状态与进度` · `批注` · `索引点` · `最近打开` · `···`。
- **阅读页联动（[PdfDetailView.tsx](/apps/desktop/src/features/pdfs/views/PdfDetailView.tsx)）**：面包屑标题右侧放一枚克制的「信息 / 状态」轻入口，读完某篇 PDF 时无需退回列表页，就地即可点「标为已读」「归档」或补打标签。

### 2. 半自动阅读状态机

存储单列 `reading_status`：`unread`（待读）| `reading`（在读）| `done`（已读）| `archived`（归档）。

```mermaid
stateDiagram-v2
  [*] --> unread: 新导入 PDF
  unread --> reading: 首次打开 (pdf:record-open 自动)
  reading --> done: 翻至末页且 pageCount > 1 (pdf:record-page 自动)
  unread --> done: 用户手动标记
  reading --> unread: 用户手动重置
  done --> reading: 用户手动重读
  unread --> archived: 用户手动归档
  reading --> archived: 用户手动归档
  done --> archived: 用户手动归档
  archived --> reading: 取消归档 (有打开记录且未到末页)
  archived --> done: 取消归档 (曾读至末页)
  archived --> unread: 取消归档 (从未打开)
```

边界规则：

- **只前进不倒退**：处于 `done` 或 `archived` 的 PDF 被重新打开查阅某页时，`record-open` 与 `record-page` **不会**把它退回 `reading`。
- **单页 PDF 防误触**：`pageCount === 1` 时打开即在第 1 页，不自动标 `done`，由用户手动标已读，避免刚点开看一眼就消失在「在读」里。
- **「未整理」是派生筛选而非独立状态**：`tags.length === 0 && readingStatus !== "archived"`。只要给文件打上至少一个标签，它就会自动离开「未整理」，形成轻量清零反馈。

### 3. 批量整理交互

- **进入方式**：悬停条目勾选左上角复选框、按住 `⌘/Ctrl` 点击条目、`Shift` 连续区间勾选、或 `⌘A` 全选当前筛选结果。
- **工具条位置**：选中数 > 0 时在纸顶筛选行下方平滑展开一行固定操作条（不浮在内容上遮挡底部条目）；按 `Esc` 退出多选（接入现有退场仲裁，不退出页面）。
- **批量动作**：
  - **添加标签 / 移除标签**：复用 `TagPickerPanel` 支持搜索与新建层级标签，展示当前选中集合的共有/部分标签状态（三态勾选：全有 / 部分有 / 无）。
  - **设为状态**：`待读 / 在读 / 已读 / 归档`（若全部已归档则显示「取消归档」）。
  - **建立 AI 索引**：跳过已就绪和缺失文件，仅对剩余条目入队。
  - **复制 BibTeX**：为选中项拼接多条 BibTeX 写入剪贴板。
  - **删除**：汇总篇数与总标注数走应用内 `ConfirmDialog`。

### 4. 导入即整理 + 去重

- **标签自动继承**：当前侧栏选中了某个标签（如 `课程/操作系统`）时，无论拖入页面还是点击「+ 添加」，新导入的 PDF 默认自动带上该标签（弹窗内可见且可删改）。
- **拖入文件夹自动映射标签**：通过拖放 `DataTransferItem.webkitGetAsEntry()` 或弹窗「选择文件夹…」递归扫描 `.pdf` 文件，把相对子目录路径规范化为层级标签（例如拖入 `机器学习/讲义/lec01.pdf` → 自动生成标签 `机器学习/讲义`，若当前已有前置标签则按用户勾选拼接或替换）。
- **按文件内容哈希去重**：导入本地文件时计算 SHA-256（`content_hash`）；若当前资料库已存在同 hash 条目，不重复创建记录，并在导入结果 toast 中提示跳过数量，提供「查看已有」或合并标签（若本次导入带了新标签，默认把新标签追加到已有条目，避免用户拖文件夹归类时漏掉旧文件）。

### 5. 单篇信息维护与学术增强（锦上添花）

将原有仅支持改名的 `RenamePdfDialog.tsx` 升级为轻量 **「PDF 信息」弹窗**（[PdfInfoDialog.tsx](/apps/desktop/src/features/pdfs/components/PdfInfoDialog.tsx)），列表菜单与阅读页入口共用：

- **核心字段**：显示标题（空则回退去后缀文件名）、标签（支持层级输入与推荐已有标签）、阅读状态、作者、年份、出处/课程、一句话备注；底部弱展示只读元事实（原文件名、页数、本地路径 / 链接、索引状态）。
- **DOI / arXiv 一键识别**：在弹窗提供「DOI / arXiv」输入框与「识别补全」按钮（也可一键「从首页提取」扫描前 2 页文本中的 DOI / arXiv ID），调用主进程网络查询 Crossref / arXiv API 回填标题、作者、年份、出处与 DOI；已有手填值时提供明确覆盖确认或仅补空字段，离线/超时给简洁错误提示，不阻断保存。
- **BibTeX 支持**：弹窗底部次级动作提供「复制 BibTeX」与「粘贴 BibTeX 填充」（纯前端解析器解析 `@article / @book / @inproceedings / @misc` 常见字段，零外部服务依赖）。

---

## 四、数据模型与 Schema 变更

按 [数据库变更开发手册](/docs/guides/db-change-manual.md)，在 `packages/db-schema/schema/main/10_core.sql` 为 `pdfs` 表增量补列，并在迁移脚本为存量库安全回填：

| 列名             | 类型            | 默认值     | 说明                                                                 |
| ---------------- | --------------- | ---------- | -------------------------------------------------------------------- |
| `title`          | `TEXT`          | `NULL`     | 可读展示标题；为空时前端回退 `pdfTitle(file_name)`                   |
| `reading_status` | `TEXT NOT NULL` | `'unread'` | `'unread' \| 'reading' \| 'done' \| 'archived'`                      |
| `author`         | `TEXT`          | `NULL`     | 作者 / 讲师（多个用逗号分隔展示）                                    |
| `pub_year`       | `INTEGER`       | `NULL`     | 年份（4 位整数）                                                     |
| `venue`          | `TEXT`          | `NULL`     | 期刊 / 会议 / 出版社 / 课程名                                        |
| `summary`        | `TEXT`          | `NULL`     | 一句话备注 / 摘要                                                    |
| `doi`            | `TEXT`          | `NULL`     | DOI 或 arXiv 标识（如 `10.1145/...`、`arXiv:2305.10601`）            |
| `content_hash`   | `TEXT`          | `NULL`     | 本地文件 SHA-256，用于导入去重（建普通索引 `idx_pdfs_content_hash`） |

已有列说明：

- `tags TEXT`：继续存 JSON 字符串数组（如 `'["课程/机器学习","论文/RAG"]'`），写入前统一经 `normalizePdfTags` 规范化（去首尾空白、折叠连续 `/`、去首尾 `/`、保序去重）。
- `category TEXT`：保持原样兼容存量库，不再强推第二套平行分类。

存量数据迁移回填逻辑（幂等）：

```sql
UPDATE pdfs
SET reading_status = CASE
  WHEN last_open_time IS NULL THEN 'unread'
  WHEN page_count IS NOT NULL AND page_count > 1 AND last_page IS NOT NULL AND last_page >= page_count THEN 'done'
  ELSE 'reading'
END
WHERE reading_status IS NULL OR reading_status = '';
```

---

## 五、模块划分与跨模块接口

### 1. 主进程模块（`apps/desktop/src-electron/main/`）

| 模块                                            | 职责与改动                                                                                                                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modules/tables/pdf.ts`                         | 新增不改动 `update_time` 的元数据/标签/状态写入命令；扩展 `recordOpen` / `recordPage` 半自动推进状态；提供按 `content_hash` 查找；支持标签树聚合与层级改名/删除事务；每次提交广播 `pdf:changed` |
| `modules/pdf-metadata-lookup.ts`（新，Phase 2） | 封装 Crossref / arXiv 元数据拉取（带超时、取消信号与规范化映射），仅做只读外部查询，不直接写库                                                                                                  |
| `modules/database-notifications.ts`             | 登记 `pdf:changed` 按库广播通道（复用现有日程 / 闪卡通知底盘）                                                                                                                                  |

新增 / 调整 IPC 契约：

| IPC 通道                           | 输入                                                                                          | 输出                                             | 关键语义与失败行为                                                                                                         |
| ---------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `pdf:import`                       | `PdfCreateInput`（含 `contentHash` 与初始标签）                                               | `{ pdf: Pdf, created: boolean }`                 | 在同一事务内按 hash 查重；已存在则仅追加标签并返回原记录，否则创建；并发导入不重复建，合并不改 `update_time`               |
| `pdf:patch-meta`                   | `{ id, patch: { title?, tags?, readingStatus?, author?, pubYear?, venue?, summary?, doi? } }` | `Pdf`                                            | **不动 `update_time`**；在当前行上合并补丁，记录 operation，广播 `pdf:changed`；记录不存在时抛明确错误，前端保留表单不关闭 |
| `pdf:batch-update`                 | `{ ids: number[], addTags?, removeTags?, readingStatus? }`                                    | `{ updatedIds: number[], skippedIds: number[] }` | 单事务执行、**不动 `update_time`**；忽略已删除 id；失败整体回滚，前端保持选中态并提示重试                                  |
| `pdf:rename-tag`                   | `{ from: string, to: string }`                                                                | `{ affected: number }`                           | 单事务重写命中 `tag === from \|\| tag.startsWith(from + "/")` 的所有 PDF，合并去重、**不动 `update_time`**                 |
| `pdf:delete-tag`                   | `{ tag: string }`                                                                             | `{ affected: number }`                           | 单事务移除命中 `tag` 及其后代的路径、**不动 `update_time`**                                                                |
| `pdf:find-by-hash`                 | `{ hashes: string[] }`                                                                        | `Array<{ hash: string, id: number }>`            | 导入预览与逐文件处理时查重，只读无副作用；最终去重由 `pdf:import` 事务裁决                                                 |
| `pdf:lookup-identifier`（Phase 2） | `{ identifier: string }`                                                                      | `PdfBibMetadata \| null`                         | 查询 Crossref / arXiv；网络失败或 404 返回清晰错误码，交由用户手填或重试                                                   |

### 2. 渲染端模块（`apps/desktop/src/features/pdfs/` 及宿主装配）

| 模块                                                | 职责                                                                                                                                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `features/pdfs/model.ts`（纯函数核心）              | `PdfEntry` 扩展新字段、`PdfReadingStatus`、筛选（标签子树 + 状态 + 来源 + 多字段检索）、排序、标签树构建 `buildPdfTagTree`、标签规范化 `normalizePdfTags`、BibTeX 序列化/解析 `formatBibtex` / `parseBibtex` |
| `features/pdfs/pages/pdfs.page.tsx`                 | 增加可选参数 `id: paramOptional(paramString())`（当前选中标签路径），遵循与 `articles.page.tsx` 相同的栈机原位更新契约                                                                                       |
| `features/pdfs/components/PdfsNav.tsx`（新）        | 侧栏 `pdf-tags` 层级标签树组件，结构与 `CardsNav.tsx` 对齐，接入 `useTagManage`（扩展 `entity: "pdf"`）                                                                                                      |
| `app/navigation.ts` & `app/navSlots.tsx`            | 为 `pdfs` 声明 `children: "pdf-tags"` 并注册 `NAV_CHILDREN_SLOTS["pdf-tags"]` 与 `useNavChildrenContent`                                                                                                     |
| `features/pdfs/views/PdfsView.tsx`                  | 接入 `id` 标签参数、纸顶状态 chips、多选状态与批量动作条、当前标签继承导入、文件夹拖入                                                                                                                       |
| `features/pdfs/components/PdfItems.tsx`             | 封面卡（干净形态 + 选择态）、列表行（增补作者/年份、标签胶囊、阅读状态与进度、行内多选）                                                                                                                     |
| `features/pdfs/components/PdfInfoDialog.tsx`（新）  | 替换 `RenamePdfDialog`，承载单篇信息编辑、标签选择、状态切换、DOI/arXiv 补全与 BibTeX 动作                                                                                                                   |
| `features/pdfs/components/BatchActionBar.tsx`（新） | 多选工具条 + 批量打标弹窗（三态勾选）                                                                                                                                                                        |
| `features/pdfs/views/PdfDetailView.tsx`             | 面包屑补轻量「信息 / 状态」入口，不打断阅读；取消因元数据变更导致的误重载                                                                                                                                    |

---

## 六、主流程与伪代码

### 1. 导入与自动归类流程

```mermaid
flowchart TD
  A[用户拖入文件/文件夹 或 点击添加] --> B[扫描 PDF 列表 + 解析相对目录为候选标签]
  B --> C[合并当前侧栏选中标签 / 弹窗自选标签]
  C --> D[逐文件读取与计算 SHA-256，再按绑定库查重]
  D --> E{是否命中已有文件?}
  E -->|否| F[写入资源 + pdf:import 原子创建或合并 + 保存缩略图]
  E -->|是 且本次带新标签| G[pdf:batch-update 为已有条目追加新标签并跳过重复建库]
  E -->|是 且无新标签| H[跳过重复条目]
  F & G & H --> I[汇总 toast: 新增 X 份 · 合并/跳过 Y 份]
```

### 2. 列表筛选与半自动状态伪代码

```ts
// 纯函数：列表过滤与计数（model.ts）
function filterEntries(all: PdfEntry[], filter: PdfFilter): PdfEntry[] {
  return all.filter(entry => {
    // 1. 侧栏标签树筛选（含子标签）
    if (filter.tag && !entryMatchesTagSubtree(entry.tags, filter.tag)) return false;

    // 2. 状态筛选（「全部」默认隐藏已归档；单独切到「归档」时只看归档）
    if (filter.status === "all" && entry.readingStatus === "archived") return false;
    if (
      filter.status === "unsorted" &&
      (entry.tags.length > 0 || entry.readingStatus === "archived")
    ) {
      return false;
    }
    if (
      filter.status !== "all" &&
      filter.status !== "unsorted" &&
      entry.readingStatus !== filter.status
    ) {
      return false;
    }

    // 3. 来源次级筛选（默认 all）
    if (!matchSource(entry, filter.source)) return false;

    // 4. 多字段搜索（展示标题 / 原文件名 / 作者 / 出处 / 标签 / 备注 / DOI）
    return matchQuery(entry, filter.query);
  });
}

// 主进程：翻页半自动推进（tables/pdf.ts，事务内执行、不动 update_time）
function recordPage(db: Database, id: number, page: number) {
  const row = db.prepare("SELECT reading_status, page_count FROM pdfs WHERE id = ?").get(id);
  if (!row) return;
  const shouldMarkDone =
    row.reading_status === "reading" &&
    row.page_count != null &&
    row.page_count > 1 &&
    page >= row.page_count;

  if (shouldMarkDone) {
    db.prepare("UPDATE pdfs SET last_page = ?, reading_status = 'done' WHERE id = ?").run(page, id);
    emitPdfChanged(db, [id]);
  } else {
    db.prepare("UPDATE pdfs SET last_page = ? WHERE id = ?").run(page, id);
  }
}
```

---

## 七、分期实施计划

### 第一期（核心整理闭环）

- [x] **Schema 与主进程**：`pdfs` 表补齐字段与回填迁移；实现 `pdf:patch-meta`、`pdf:batch-update`、`pdf:rename-tag`、`pdf:delete-tag`、`pdf:find-by-hash` 及 `recordOpen` / `recordPage` 半自动推进与 `pdf:changed` 广播（严格不改 `update_time`）。
- [x] **侧栏层级标签树**：扩展 `pdfs.page.tsx` 参数 `id`，新增 `PdfsNav.tsx` 并接入 `navigation.ts` / `navSlots.tsx` 与 `useTagManage`。
- [x] **列表页与批量整理**：纸顶状态 chips（全部 / 未整理 / 在读 / 待读 / 已读 / 归档）、多字段搜索、多选与 `BatchActionBar`、列表视图展示标签与阅读进度、当前标签下导入自动继承。
- [x] **信息弹窗与阅读页联动**：`PdfInfoDialog` 替换 `RenamePdfDialog`，阅读页顶部面包屑补轻量状态与信息入口。

### 第二期（降噪增强 & 学术锦上添花）

- [x] **文件夹拖入映射标签 + 导入哈希去重**：支持直接拖入课程目录自动生成层级标签，同文件自动去重并按需合并新标签。
- [x] **DOI / arXiv 识别与 BibTeX**：信息弹窗支持输入或从首页提取 DOI / arXiv 一键补全，以及单篇 / 批量复制 BibTeX 与粘贴 BibTeX 填充。
- [x] **PDF 内置 Metadata 预读**：导入时从 PDF 自身信息字典预填 `title` / `author`（过滤掉无意义的模板名如 `Microsoft Word - ...`、`Slide 1`）。

### 暂不纳入（留待后续评估）

- 独立的「合集 / 书架」第二套分类体系（先用一套层级标签树验证体验）。
- 完整学术引文生态（CSL 样式库、Word 插件、Zotero 双向同步）。
- 跨 PDF 全文与批注聚合搜索页（可作为后续独立任务接入现有 `pdf-index`）。

---

## 八、验证计划

- **Schema 一致性**：`pnpm db:schema:build`、`pnpm db:schema:check`、`pnpm db:schema:prepare`。
- **针对性单测**（按根规则白名单：状态机转换、数据迁移、纯函数边界）：
  - 半自动状态转换与防倒退（`unread → reading → done`、`done/archived` 重读不倒退、单页 PDF 不误标已读、取消归档回落）。
  - 层级标签树构建、路径规范化、层级重命名与删除同步。
  - `pdf:patch-meta` / `pdf:batch-update` 不修改 `update_time` 守卫（防阅读器重载回归）。
  - BibTeX 格式化与解析 round-trip。
- **静态检查与构建**：桌面端 `typecheck`、相关 vitest 套件与 `pnpm check:docs`。
- **用户视觉验收**：在桌面端按 [mockup.html](./mockup.html) 核对浅色 / 深色纸面层次、侧栏展开与批量整理手感。
