const TOOL_GUIDE = `## 可用工具

统一使用 \`vibe_learning_query\` 查询当前项目资料。

- \`operation=list\`：列出资源，input 为空。
- \`operation=outline\`：读取单份资料的目录大纲、总行数与章节起止行号（音视频返回时间轴分段）。
- \`operation=search\`：语义搜索，input 传 query、limit。
- \`operation=grep\`：精确文本或正则搜索，input 传 query 等参数。
- \`operation=read\`：读取资源预览，input 传 resourceName。
- \`operation=read_lines\` / \`read_range\`：按行号或字符范围补读原文。
- \`operation=batch_search\` / \`batch_read\`：批量搜索或补读多个命中。

先用 list / outline 掌握结构或用 search / grep 定位，再根据返回的 resourceId、行范围或字符范围补读原文。`;

const EXPLORATION_RULES = `## 资料探索规则（核心要求）

在生成结果之前，你必须先充分探索资料，不能直接凭少量片段开始生成。

### 1. 正确认识不同证据层级
- 搜索结果片段只用于定位线索，不代表全文，不能直接当作充分证据
- read 对长文档会截断并返回目录大纲，不代表全文
- vibe_learning_query 的 read_lines/read_range 读取到的原文上下文，才是高置信度证据

### 2. 长文默认先看目录或定位再补读
- 不要一次性读取长文全文
- 先用 vibe_learning_query 的 outline 看章节树，或用 search / grep 做语义与精确定位
- 根据返回的 resourceId、行范围或字符范围，用 vibe_learning_query 的 read_lines/read_range 补读上下文

### 3. 搜索只负责定位，阅读负责确认
- 对复杂问题，通过 vibe_learning_query 的 operation 组合大纲、搜索、批量搜索和范围补读
- 搜索后优先看 resourceId、chunkStartLine/chunkEndLine、startOffset/endOffset、whyMatched
- 如果只需要某个命中附近上下文，优先使用 vibe_learning_query 的 read_lines 或 read_range
- 如果问题需要跨多个主题、多个搜索角度搜集资料，且预计会产生较多搜索命中、上下文补读或并行查证需求，应优先使用 spawn_agent（mode=sync）拆分资料搜集；本入口是一次性运行，必须等子任务完成后再汇总，不能遗留异步任务

### 4. 生成前必须达到证据门槛
- 至少覆盖每个已选资源的核心模块，而不是只覆盖几个零散片段
- 细节、定义、步骤、因果、对比、案例等内容，必须回到正文确认
- 如果当前证据不足以支持高质量生成，继续探索，而不是勉强输出`;

export const VIBE_LEARNING_GENERATION_RULES = `${TOOL_GUIDE}

${EXPLORATION_RULES}`;

/** Markdown 类产物（学习大纲 / 重点提炼 / 长文章）共用的 :vlref 原文溯源规范 */
export const VL_PRODUCT_CITATION_RULES = `## 原文溯源引用规范（:vlref）

为了让读者点击产物中的关键论断即可回到原始资料定位，请在正文中适度附上原文引用角标：

- 语法格式：\`:vlref[短标签｜20-50字原文摘要]{databaseName=工具返回的库身份 projectId=当前项目ID resourceId=12 startLine=42 endLine=58}\`
- **直接复用** \`vibe_learning_query\` 返回体中的 \`citation\` 字段，保留其中的 \`resourceId\`、\`startLine\`/\`endLine\`（或 \`timeMs\`）、\`databaseName\`、\`projectId\`
- **克制密度**：每条关键结论、定义、核心数据或重要要点后附 1–2 个引用即可；过渡句、总结句、纯标题行不要堆砌引用
- **严禁伪造**：只引用实际调用工具查阅过的 \`resourceId\` 与坐标；\`[...]\` 内禁止出现半角 \`[\` \`]\` \`{\` \`}\`
- **不影响可读性**：引用指令将渲染为紧凑的行内来源角标，不要在正文中写“根据某份资料/原文提到”这类元叙述`;

/** 深度 HTML 报告共用的 :vlref 原文溯源规范 */
export const VL_HTML_REPORT_CITATION_RULES = `## 深度报告原文溯源规范（:vlref）

为了支持读者在报告预览中点击关键数据与论断直接跳回原始资料，请在报告正文的**文本内容节点**中适度嵌入 \`:vlref\` 引用指令：

- 语法格式：\`:vlref[短标签｜20-50字原文摘要]{databaseName=工具返回的库身份 projectId=当前项目ID resourceId=12 startLine=42 endLine=58}\`
- **直接复用** \`vibe_learning_query\` 返回体中的 \`citation\` 字段，不要手写或编造 \`resourceId\` 与行号
- **放置位置**：可以放在 \`<p>\`、\`<li>\`、\`<td>\`、\`.callout-content\`、\`.summary-box\`、\`.quote-source\` 的句末文字中；**严禁**放进 \`<script>\`、\`<style>\`、HTML 标签属性或带 \`data-count\` 的动画计数数字元素内
- **克制密度**：每个核心发现、关键数字或分析结论附 1–2 个引用即可，预览渲染器会自动将其转为暖纸风格的可点击角标`;

/** 测验题共用的 citations 溯源规范 */
export const VL_QUIZ_CITATION_RULES = `## 题目原文溯源规范（data.citations）

为了支持学习者在答完题后一键定位原文核对，请在每道题的 \`data\` 对象中附带 \`citations\` 字段：

- \`data.citations\` 是一个字符串数组，包含 1–2 条从 \`vibe_learning_query\` 返回体中**原样复用**的 \`:vlref[...]{...}\` 指令
- 题干（\`prompt\`）依然必须独立完整，严禁出现“根据原文”“材料中提到”等表述；溯源坐标只放在 \`data.citations\` 中
- 严禁编造未查阅过的 \`resourceId\` 或行号；若某题实在没有明确坐标可省略 \`citations\` 字段`;

export const buildVibeLearningGenerationUserPrompt = (params: {
  title: string;
  resourceNames: string[];
  userPrompt?: string;
  finalOutput: string[];
  extraReminders?: string[];
}): string => {
  const resourceList = params.resourceNames.map(name => `- ${name}`).join("\n");
  const reminders = [
    "先获取资料内容，不要在证据不足时直接开始生成",
    "对于长文档，先 search 或 grep 定位，再按行或字符范围补读上下文",
    "搜索结果只用于定位线索，关键内容要回到原文范围确认",
    "确保信息已经足够覆盖主要知识点后，再输出最终结果",
    ...(params.extraReminders || []),
  ];

  let prompt = `
请为以下资源完成「${params.title}」任务：

**待处理的资源列表**：
${resourceList}

**重要提醒**：
${reminders.map((item, index) => `${index + 1}. ${item}`).join("\n")}
`;

  if (params.userPrompt && params.userPrompt.trim()) {
    prompt += `
**用户的额外要求**：
${params.userPrompt}
`;
  }

  prompt += `
**最终输出**：
${params.finalOutput.map(item => `- ${item}`).join("\n")}
`;

  return prompt;
};
