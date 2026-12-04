# Notebook 回答质量与上下文工程优化

状态：Phase 1 代码与自动验证已完成；人工质量验收未执行

目标：在不撑爆上下文、不破坏 Prompt Prefix Cache 的前提下，系统性提升 Notebook 对话在局部检索、章节理解、小资料精读和跨多文档综合四类问题上的回答准确度与引用保真度。

---

## 一、背景与改造前诊断

核对当前 Notebook 索引、检索与对话链路后，影响回答质量的核心瓶颈并不是“缺少工具”，而是**上下文信噪比偏低、缺少文档结构地图、以及动态 System Prompt 破坏前缀缓存**：

1. **检索结果存在 3 倍正文重复，严重稀释上下文**
   - `apps/desktop/src/tools/vibeLearningSearchTool.ts` 的 `normalizeSearchResults` 对每条命中同时返回 `content`、`displayContent`、`searchContent`（jieba 空格分词串），各截断 3000 字符——单条命中最高消耗 ~9000 字符，其中 2/3 是重复或噪声。`batch_search` 一次即可灌入数万字符垃圾。
2. **单次读取上限过大，缺少渐进式防爆闸**
   - `apps/desktop/src-electron/main/modules/vibe-learning-index-queue/utils.ts` 中 `MAX_RESOURCE_READ_CHARS = 100 * 1024`（100KB）。模型直接调用 `read` 时会一次性塞入数万 tokens，不仅稀释注意力（Lost in the Middle），还会把原本十几轮才触发的 `compact` 提前到第 2～3 轮，导致原文细节过早丢失。
3. **分块丢失文档层级与边界上下文**
   - `apps/desktop/src-electron/main/modules/vibe-learning-index-queue/indexing.ts` 当前使用 `smartChunkWithRanges(content, { minLength: 1000, maxLength: 2000, overlap: 0, splitter: "sentence" })`：
     - 忽略了 Markdown `#` / `##` / `###` 标题边界与段落结构；
     - `overlap: 0` 容易把跨块边界的完整论述腰斩；
     - chunk 不含章节路径（`文档名 > H1 > H2`），遇到指代词段落（如“它的复杂度为 O(log N)”）时 FTS 与向量召回均容易失准。
4. **模型缺少全局与结构视野（盲搜）**
   - `list` 仅返回 `resourceId / name / type / fileSize / duration`，模型看不到文档目录（TOC）、行数规模或主题概览；遇到“总结第 3 章”“对比这 8 份资料的分歧”时，`search` / `grep` 天生覆盖不全。
5. **动态状态注入 `systemPrompt` 持续击穿 Prefix Cache**
   - `apps/desktop/src/components/ChatSidebar/hooks/prepareChatSession.ts` 已专门按 `chat.id` 缓存 `baseSystem` 以保护前缀缓存；
   - 但 `apps/desktop/src/features/vibe-learning/views/VibeLearningView/ChatPanel.tsx` 将频繁变化的 `activeReading`（当前阅读资料）与勾选的 `resources` 列表直接拼接进 `systemPrompt`。用户在对话中途点击引用跳转或增减勾选时，`systemPrompt` 发生变化，整条对话缓存从第 1 个 token 全量失效。

---

## 二、核心设计原则（已对齐约束）

1. **复用现有 `compact` 基座，不做滑动窗口 Observation Masking**
   - 历史消息防爆由现有 Pi `compact` 能力兜底；平时保持历史前缀 100% 不可变，吃满 Prompt Prefix Cache，避免每轮改写旧 `tool_result` 造成缓存反复失效。
2. **保留受控工具视图，不裸开放真实资料目录给通用文件系统工具**
   - 保证勾选范围硬隔离（`allowedResourceIds`）、多资料库隔离、逻辑资料名映射、混合语义检索（跨语言/同义改写）以及结构化 `:vlref` 坐标与音视频 `timeMs` 不断链；同时吸收 Coding Agent 的「先看地图 → 搜索/定位 → 按需精读」探索范式。
3. **以「零 LLM 成本确定性结构」为主，不做重型多层摘要树**
   - 不做 RAPTOR / 多层 chunk 离线摘要（导入慢、耗 Token、易引入二次幻觉且丢细节）。优先用零成本的 Markdown 标题大纲（TOC）+ 章节路径前缀（Contextual Chunking）+ 精确原文补读；仅在整篇资料级别按需补充轻量 Document Card。
4. **本地索引库自包含，不触碰同步主库 Schema**
   - 新增结构化元数据（`heading_path`、大纲、名片）全部存于各 Notebook 独立的本地索引库 `{mainDbName}-project-{projectId}.db`（`vibe-learning-db.ts`），零同步冲突、零主库迁移风险。

---

## 三、完整技术方案与分阶段清单

按 ROI 和依赖关系拆为 **Phase 1（零 LLM 成本、立竿见影）** 与 **Phase 2（全局视角与多文档深研）**。

### Phase 1：检索瘦身、结构导航、分块升级与缓存保护（优先落地）

#### 1.1 检索与读取工具瘦身 + 防爆闸

- **清理 `vibe_learning_query` 冗余字段**（`apps/desktop/src/tools/vibeLearningSearchTool.ts`）：
  - `normalizeSearchResults` 移除重复的 `searchContent`（分词噪声串）与重复正文；每条命中只保留单一精简正文 `content`（单条上限收紧至 **1200 字符**，默认摘要型检索给足上下文同时砍掉 >70% 冗余），并新增 `headingPath?: string` 字段。
  - 保留 `resourceId`、`resourceName`、`chunkIndex`、`chunkStartLine`、`chunkEndLine`、`startOffset`、`endOffset`、`score`、`citation`。
  - 检查并更新 `vibeLearningSearchTool.test.ts` 中对应的字段契约断言。
- **收紧单次读取上限并增加超长回退机制**（`apps/desktop/src-electron/main/modules/vibe-learning-index-queue/utils.ts`、`reading.ts`）：
  - 区分“工具单次读取上限”与“阅读区加载上限”：
    - `MAX_TOOL_READ_CHARS = 12_000`（约 6k–8k 中文 tokens）；`read_lines` / `read_range` 遵循该上限并返回实际 `startOffset/endOffset`、末行、`partialLine` 与 `nextLine/nextOffset`。行中截断后使用 `read_range(startOffset=nextOffset)` 继续，保证长单行也能读完。阅读区共用接口仍默认允许 `100 * 1024` 字符，工具显式传入 12k 预算；预算常量由前后端共用。
    - `read`（全文读取）分流：
      - 若文档总字符数 ≤ `MAX_TOOL_READ_CHARS`（12k），直接返回全文；
      - 若文档 > 12k，**不再截断前 100KB**，而是返回：**有界、可分页的文档大纲（TOC）+ 前 60 行原文（上限 3000 字符）+ `truncated: true` + 明确引导使用 `outline` / `read_lines` 按章节读取**。
  - `batch_read` 增加单次调用总字符硬预算（如 `20_000` 字符），按命中顺序分配原文预算，截断后同步修正引用范围及续读位置，附带 `omittedCount` 提示。提示放在正文外，返回的正文始终是准确的原文切片。
- **单次工具返回规模统计与提醒**：
  - 统一工具每次返回 `returnedChars`，与本次返回 JSON 的字符长度一致；单次结果超过 `28_000` 字符时附带 `budgetHint`，提醒模型收拢证据。
  - 不使用 15 秒空闲窗口推断回合，不维护跨调用累计计数。不同聊天、并发子代理和工具重注册之间没有计数状态可串扰；12k 单次读取与 20k 批量原文的硬预算独立生效。

#### 1.2 结构导航：零成本目录大纲（`outline`）与按节读取

- **新增纯函数大纲提取器**（建议：`apps/desktop/src-electron/main/utils/markdown-outline.ts`）：
  - 解析 Markdown ATX 标题（`#` ～ `######`），**严格跳过 fenced code block（` ``` ` / `~~~`）内部行**，避免把代码注释误判为标题。
  - 每个大纲节点产出：`{ level, title, headingPath, startLine, endLine, charCount }`（`endLine` 为下一个同级或更高级标题的前一行，或文档末行）。
  - **时间轴与无标题文档兜底**：
    - 音视频逐字稿（包含 `[MM:SS]` / `[HH:MM:SS]` 时间戳行，分钟可超过两位，也识别现有转换器的包装标题和加粗时间戳）：按固定时间窗（如每 5 分钟或每 ~2500 字符）自动切分时间轴分段，产出起始时间戳 + 行号区间 + 首句预览；
    - 无标题纯文本长文档：按固定行段/字符窗（如每 ~2500 字符）切分虚拟段落，产出行号区间 + 首句预览。
  - **超长目录压缩**：当单篇文档标题数超过默认阈值（80 条）时，优先按 H3/H2/H1 逐级折叠，仍超限则分页；支持传入 `maxDepth` 展开子级。默认折叠层级只取决于文档和固定阈值，`maxSections` 只限制每页条数，`read`、多份及单份 `outline` 共用同一目录视图。按序列化后的 JSON 控制单份大纲在 2000 字符以内，展示标题与路径可显式省略，但原章节范围和 `charCount` 不变。返回 `nextSection` 时以同一资料、同一 `maxDepth` 和 `startSection=nextSection` 继续。
- **索引库持久化与实时兜底**（`vibe-learning-db.ts`、`indexing.ts`、`reading.ts`）：
  - 在项目索引库新增表：
    ```sql
    CREATE TABLE IF NOT EXISTS vl_resource_outline (
      resource_id INTEGER PRIMARY KEY,
      total_lines INTEGER NOT NULL,
      total_chars INTEGER NOT NULL,
      outline_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
    ```
  - 建索引时同步写入 `vl_resource_outline`；查询时若老资源尚未写入（向后兼容存量索引），实时读取 Markdown 解析并回填缓存。缓存携带本地文件的规模和修改指纹；文件变化时重解析，回填前复核文件指纹，并以读取时的缓存值做条件写入，迟到回填不能覆盖完整重索引的结果。并发回填冲突时复用指纹一致的胜出缓存；无法安全复用或读取失败时整个查询明确失败，不返回缺少资料的成功目录与零字符统计。指纹仅在本地索引 JSON 中保存。
- **扩展 `vibe_learning_query` 协议**：
  - `list` 增强：每条资源补充返回 `totalLines`、`totalChars`（以及是否适合直接通读的规模参考）。
  - 新增 `operation: "outline"`：
    - 入参：`{ resourceIds?: number[], resourceId?: number, maxDepth?: number, startSection?: number }`（不传则默认列出已勾选范围内最多 10 份资料的精简目录）。
    - 出参：顶层返回 `totalChars` 和 `statsComplete`；每份资料返回 `resourceId`、`resourceName`、`totalLines`、`totalChars`、`sections: [{ headingPath, level, startLine, endLine, charCount, startOffset, endOffset }]`，目录截断时补充 `nextSection`。
  - 复用现有 `read_lines` 直接按大纲给出的 `startLine` / `endLine` 精读任意章节（不额外堆砌冗余 operation，保持工具面精简）。

#### 1.3 分块与索引质量升级（标题感知 + Overlap + Contextual Prefix）

- **升级切块器**（`apps/desktop/src-electron/main/utils/smart-chunk.ts`）：
  - 在 `SmartChunkRange` 上扩展可选字段 `headingPath?: string`（通过扫描全文标题栈并跳过 code fence，按 chunk 覆盖正文跨度确定完整章节路径，如 `第 5 节 共识算法 > 5.2 Leader 选举`）。
  - 调整 `indexing.ts` 的切块参数：
    - `splitter: "paragraph"`（启用 `smart-chunk.ts` 已有的标题与段落断点权重，并补充中英文句末兜底断点）；
    - `minLength: 600`、`maxLength: 1400`、`overlap: 150`（缩小过大的单块粒度，减少无关稀释，并用 150 字重叠修复跨块断句）。
- **Contextual Chunking（零 LLM 成本前缀注入）**（`indexing.ts`、`vibe-learning-db.ts`、`search.ts`）：
  - 构造索引文本时，拼装上下文前缀：
    - `prefix = [resourceNameWithoutExt, chunk.headingPath].filter(Boolean).join(" > ")`
    - 传给 Embedding 与 FTS 分词的文本为 `[${prefix}]\n${chunk.text}`；
    - 存入 `vl_chunk_metadata.display_content` 的仍是**纯粹原文 `chunk.text`**（保证引用高亮与行号/偏移映射 100% 精确，不发生偏移错位）。
  - `vl_chunk_metadata` 增量兼容增加 `heading_path TEXT` 列（打开旧库时通过 `PRAGMA table_info` 检测缺失并 `ALTER TABLE ADD COLUMN`，无需删旧库）。
  - 检索返回时将 `headingPath` 带给模型，并在 `vibe-learning-index-queue` 的现有“重建索引”入口中自然生效；存量旧索引保持完全可读、不强制全量阻塞重算。
- **保留旧索引的块身份与引用契约**：
  - 新建或完整重索引使用 `VL_INDEX_CHUNK_OPTIONS`；小尾块合并按联合偏移重新切取原文，并重新计算章节路径。
  - `createEmbeddingOnly` 直接消费已经持久化的块与编号，以事务替换向量；生成或写入失败保留原索引，不重新切全文或压缩稀疏编号。
  - `readSearchHitContext` 按持久化块读取原有范围，旧资料不会因新策略改变引用落点。

#### 1.4 小资料集自适应直通 + System Prompt 检索策略路由

- **计算勾选范围的总规模**：
  - 由 `list` 或未指定资料子集的 `outline` 统计完整勾选范围。只有统计完整时才声明 `smallScopeDirectRead`；局部目录请求不作范围级判断，缺失或不可读资料不能按零字符累计。`statsComplete=false` 表示规模尚不完整。
  - 当勾选资料总规模较小（如 ≤ **15,000 字符**，约 1～2 篇短文）时，提示模型优先调用 `read`；单篇超过 12k 时仍须按目录和续读坐标补齐，不能把截断预览当成全文。
- **重构 Notebook 检索策略指引**（静态写入 `systemPrompt`）：
  - 清晰定义 4 类问题的标准动作流：
    1. **小总量资料（总字数 ≤ 15k）**：优先 `read`，若截断则继续读取，补齐全文后作答；
    2. **局部事实 / 术语 / 精确数字**：先 `search` 或 `grep` 定位，再用 `read_lines` 补读上下文；
    3. **单篇结构 / 指定章节 / 表格定位**：先调用 `outline` 查看目录与行号，再用 `read_lines` 精确读取目标章节；
    4. **跨多份资料总结 / 对比**：先 `outline` 摸清各资料相关章节，再分批 `batch_search` / `read_lines` 覆盖每一份关键资料，不得只凭单份资料以偏概全。

#### 1.5 Prefix Cache 保护：静 / 动态上下文彻底分离

- **问题根因**：当前 `ChatPanel.tsx` 将 `activeReading` 与勾选的 `resources` 清单直接拼在 `systemPrompt` 里，导致 `prepareChatSession.ts` 中 `cached.base === base` 在每次切换阅读资料或修改勾选时失效，触发全对话 Prefix Cache 击穿。
- **改造方案**：
  1. **`systemPrompt` 严格只保留会话级稳定内容**：角色定义、工具使用路由策略、`:vlref` 引用规范、回答门槛、课题标题与目标（`goalSection`）。在同一次会话中，无论用户怎么切换阅读文档或勾选左侧资料，`systemPrompt` 保持**字节级不可变**。
  2. **动态上下文走回合级注入（Turn-Level Context Injection）**：
     - 将以下易变状态组装为紧凑的 `<notebook_context>` 块（仅几十到几百字符）：
       - 当前勾选范围（范围模式 + 已勾选的 `resourceId` 与名称列表 + 总字数级别）；
       - 当前正在阅读的条目（若 `includeReading` 为 true 且存在 `activeReading`）。
     - **关键体验约束（防 UI 泄漏）**：不能把 `<notebook_context>` 直接拼进用户可见气泡文本，否则用户界面和 JSONL 重载后会看到内部 XML 标签。
     - 落地方式：在 `ChatContainer` / `useChatSending.ts` 增加一个可选的回合隐藏上下文回调（如 `getTurnContext?: () => string | null`），仅在构造发给 Pi 的 `promptText` 时（或在协议允许的隐藏系统提醒块中）拼接，**不写入前端乐观展示的用户可见文本**；用户展示内容通过既有 `desktop-display` entry 与模型文本分开保存，JSONL 投影使用该展示内容。普通发送、队列发送、插话、编辑重发和重新生成均在实际提交时取得当前上下文；已落盘失败请求的原位重试把当前上下文写入隐藏重试消息，不改原用户 entry、附件或历史前缀。插话使用实际发送文本匹配送达事件，同时保留干净展示内容，避免重复入队。
  3. **增量去重优化（可选）**：仅在首轮或 `activeReading` / `scopeKey` 相对上一轮发生变化时附加完整 `<notebook_context>`，连续追问同一状态时不重复占 token。

---

### Phase 2：全局视角与多文档深度综合（按需迭代）

#### 2.1 轻量文档名片（Document Card）

- **目标**：解决“10+ 份资料里不知道哪份讲什么”的盲区，同时避免重型多层摘要。
- **设计**：
  - 在索引库新增 `vl_resource_card (resource_id PRIMARY KEY, summary TEXT, keywords_json TEXT, model TEXT, content_hash TEXT, updated_at INTEGER)`。
  - 索引完成后（异步低优先级后台任务，不阻塞资料就绪状态），取文档的「完整大纲 + 开头 1500 字 + 结尾 800 字」（大文档无需喂全文），用一次轻量 LLM 调用生成约 **100～150 字结构化名片**（一句话主题 + 3～5 个核心要点 + 关键术语）。
  - 仅在配置了可用对话模型且开启该能力时运行；未生成或关闭时无缝降级为大纲前几项，不影响任何现有流程。
  - 在 `list` 返回与 L0 资料清单中附带该名片（每份资料 1～2 行），让模型开局即掌握全局地图。

#### 2.2 跨多文档并发只读 Subagent 调研（Map-Reduce）

- **目标**：彻底解决“用户勾选 10～30 份长资料，要求横向对比 / 提炼全景报告”的上下文天花板问题。
- **设计**：
  - 复用现有 Subagent 基座（参考 `/docs/architecture/subagents.md`），为 Notebook 暴露一个受控的只读调研能力（或在 Notebook 对话中按需启用限定工具集的调研 Subagent）：
    - 子代理仅拥有当前勾选范围内子集 `resourceIds` 的只读 `vibe_learning_query` 权限（天然继承资料硬隔离与数据库隔离）；
    - 主 Agent 将多份资料分片（如每 2～3 份资料一个子代理）并发调研，每个子代理在独立上下文中用 `outline + search + read_lines` 细读，输出**严格附带 `:vlref` 证据的结构化摘要**；
    - 子代理结束后其几万字原始工具输出随子上下文回收，主对话只消费精炼结果并汇总成最终回答，既不漏资料，也不污染主对话缓存或过早触发 `compact`。

---

## 四、关键参数与契约一览

| 项目                    | 改造前                                                             | Phase 1 目标值                                      | 目的                         |
| :---------------------- | :----------------------------------------------------------------- | :-------------------------------------------------- | :--------------------------- |
| `search` 单条文本字段   | `content` + `displayContent` + `searchContent`（3 份，各 3000 字） | 仅 `content`（1 份，上限 1200 字）+ `headingPath`   | 砍掉 ~75% 重复噪声           |
| `read` 单次硬上限       | `100 * 1024`（100KB）                                              | `12_000` 字符；超长自动返回 TOC + 前 60 行          | 杜绝模型一口气读爆上下文     |
| `batch_read` 单次总预算 | 无总预算上限                                                       | `20_000` 字符（超限截断并提示）                     | 防止批量补读瞬间打满窗口     |
| 切块粒度与策略          | `sentence`、`1000-2000`、`overlap: 0`                              | `paragraph`（标题感知）、`600-1400`、`overlap: 150` | 保持章节完整性，修复跨块断句 |
| 索引文本前缀            | 无                                                                 | `[文档名 > H1 > H2]\n{chunk}`                       | 提升指代词与子章节召回率     |
| 小资料集直通阈值        | 无                                                                 | 勾选总字数 ≤ `15_000` 字符                          | 避免短资料强走碎片搜索漏信息 |
| 动态阅读/范围注入位置   | `systemPrompt`                                                     | 回合级隐藏上下文块（`systemPrompt` 固定不变）       | 保住长对话 Prefix Cache      |

---

## 五、任务内已确认边界

- 本次完成 Phase 1 及其审查缺陷修复，不实施 Phase 2。
- 存量索引不自动全量重算；补向量保留旧块身份，手动完整重索引才升级分块。
- 动态阅读与勾选范围通过 `getTurnContext` 送达模型，用户展示及历史前缀保持独立。
- 工具规模统计按单次结果返回，取消 15 秒空闲累计策略。
- Phase 2 的文档名片和跨文档调研优先级，待 Phase 1 人工验收后确定。

---

## 六、执行进度清单

### Phase 1

- [x] **1.1 工具瘦身与读取防爆闸**：重构 `vibeLearningSearchTool.ts` 返回结构（去重 + 1200 字上限 + `headingPath`），收紧 `MAX_TOOL_READ_CHARS = 12_000`，实现超长 `read` 返回 TOC + 前 60 行、`batch_read` 总预算、准确续读坐标和单次返回规模统计
- [x] **1.2 零成本大纲导航（`outline`）**：新增 `markdown-outline.ts`（含 code fence 屏蔽与音视频/无标题兜底），在 `vibe-learning-db.ts` 新增 `vl_resource_outline` 表及按需回填，为 `vibe_learning_query` 新增 `outline` operation 并增强 `list` 规模字段
- [x] **1.3 分块与 Contextual Chunking**：升级 `smart-chunk.ts` 支持 `headingPath` 与统一配置常量，在 `indexing.ts` 切换标题感知切块 + overlap + `[文档名 > 章节]` 索引前缀，`vl_chunk_metadata` 增量兼容 `heading_path` 列并透传至搜索结果
- [x] **1.4 小总量直通与 Prompt 路由**：按勾选范围总字数判定小总量直通，重构 Notebook 静态 `systemPrompt` 的四类问题路由指引
- [x] **1.5 Prefix Cache 保护**：将 `activeReading` 与勾选范围从 `systemPrompt` 迁出至回合级隐藏上下文（确保前端用户气泡与 JSONL 回放干净），保持 `systemPrompt` 在整个会话中稳定不变
- [x] **1.6 自动验证**：契约与行为回归、范围内静态检查、定向构建、文档检查及全桌面类型检查已通过，见下方验证记录
- [ ] **1.7 人工质量验收**：完成四类问题的真实资料对照与服务商 Prefix Cache 命中检查；自动验证不替代这项验收

### 本次修复的验证记录

| 检查                            | 结果                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 相关契约与行为回归              | 15 个文件、119 个测试通过；新增并发首次查询、与完整重索引竞争、读取失败及 `read` / 多份 `outline` 跨到单份 `outline` 续页回归，五个新增用例均先复现缺陷再通过；既有迁移、引用坐标、读取预算、JSONL 回放及阅读区契约均通过 |
| Notebook 上下文行为测试         | 普通发送、插话、失败重试、队列、纯图片及编辑/重新生成使用虚拟时钟驱动挂载与异步收尾，不依赖真实 sleep                                                                                                                     |
| 定向构建                        | 本轮 Notebook 主进程读取链路构建通过；Agent runtime worker、索引与前端查询工具已在前轮通过；输出放在临时目录，未覆盖桌面构建产物                                                                                          |
| 范围内 Oxlint 与格式            | 本轮 5 个 TypeScript 文件检查通过，0 error、0 新增 warning；保留旧测试已有 warning                                                                                                                                        |
| 质量与边界                      | `pnpm test:quality`（103 项）、数据库边界、插件进程边界通过                                                                                                                                                               |
| 文档                            | `pnpm check:docs` 通过，仅有无关旧 notes 超期警告                                                                                                                                                                         |
| 全桌面 TypeScript               | `pnpm --filter desktop exec tsc --noEmit --pretty false` 通过；此前无关模块诊断已不再出现，未修改这些文件                                                                                                                 |
| 人工回答质量与真实 Prefix Cache | 未执行，保持 1.7 未完成；Phase 2 未启动                                                                                                                                                                                   |

### Phase 2（待 Phase 1 验收后启动）

- [ ] **2.1 轻量文档名片（Document Card）**：索引库 `vl_resource_card` 表 + 异步后台生成 + 接入 L0 清单
- [ ] **2.2 跨多文档只读 Subagent 调研**：复用现有 Subagent 基座实现分片调研与 `:vlref` 证据透传

---

## 七、验证与效果评估方案

### 1. 工程验证

- **定向单测**（遵循 `AGENTS.md` 测试白名单——解析、边界、契约）：
  - `markdown-outline`：多层标题、`code fence` 内伪标题及嵌套/缩进边界、空文档和长单行、实际媒体逐字稿格式、目录预算与分页；
  - `smart-chunk` & `indexing`：`headingPath` 准确归属、overlap 场景下 `startOffset`/`endOffset`/`startLine`/`endLine` 与原文 100% 精确对齐（确保 `:vlref` 跳转不漂移）、索引前缀不污染 `displayContent`、旧库增量迁移、补向量保留编号与失败事务回滚、大纲条件回填与文件更新失效；
  - `vibeLearningSearchTool` & `reading`：搜索结果去重无 `searchContent`、超长 `read` 回退为 TOC + 开头、`batch_read` 总预算截断、`outline` 受 `allowedResourceIds` 硬隔离、截断后坐标准确且可续读、统计不完整不误报小范围、无跨调用计数状态；并发首次查询复用有效缓存且范围/规模完整，与完整重索引竞争或文件不可读时明确失败，跨入口目录续页无重复遗漏；
  - `ChatPanel` / `prepareChatSession`：切换 `activeReading` 或资料勾选后 `customSystemPrompt` 保持不变，且动态上下文随普通发送、排队、插话、编辑重发、重新生成及失败重试送达；插话只消费一次，重开 JSONL 后展示与附件不变。Notebook 回合上下文行为测试用虚拟时钟推进异步收尾。
- **静态检查与类型检查**：
  - `pnpm --filter desktop exec tsc --noEmit`
  - `pnpm exec oxlint` 覆盖全部修改与新增文件（0 error、0 新增 warning）

### 2. 回答质量人工对比验收（同题集优化前后对照）

准备 1 个包含 5～8 份长短混合资料（PDF 论文 + 网页文章 + 视频逐字稿）的测试 Notebook，实测 4 类典型问题并记录对比：

1. **局部细节题**（含代词/子章节上下文）→ 验证召回准确度、是否直接命中带正确 `headingPath` 的段落与 `:vlref` 精准落点；
2. **章节结构题**（“总结第 X 章核心论点”）→ 验证模型是否先调用 `outline` 再精确 `read_lines`，不再盲搜漏段；
3. **小资料精读题**（仅勾选 1 篇 5000 字资料）→ 验证模型是否直接通读完整回答、无碎片化遗漏；
4. **多轮切换追问题**（先问 A 文档 → 点引用跳到 B 文档追问 → 改勾选范围再问）→ 核对单轮工具返回字符数明显下降（预期降幅 ≥ 60%），且底层请求日志中 Prefix Cache 保持稳定命中。
