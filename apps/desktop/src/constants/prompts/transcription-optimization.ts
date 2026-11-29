export function buildTranscriptionOutputLanguageRule(outputLocale: string | null): string {
  if (outputLocale === null)
    return "保留原文语言和书写形式，不进行翻译；只做断句、标点、明显识别错误修复和无意义重复清理。";
  const outputLanguage =
    outputLocale === "zh-CN"
      ? "简体中文"
      : outputLocale === "zh-TW"
        ? "繁体中文"
        : outputLocale === "en-US"
          ? "英文"
          : null;
  if (!outputLanguage) throw new Error("转录优化需要解析后的实际界面语言");
  return `所有自然语言内容必须使用${outputLanguage}（${outputLocale}）输出，包括标题和正文。原文与目标语言不同时请忠实翻译，书写形式遵循目标语言。保留原意、口语风格和专有名词，不额外扩写或删减信息。`;
}

export function buildTranscriptionOptimizationSystemPrompt(outputLocale: string | null): string {
  const languageRule = buildTranscriptionOutputLanguageRule(outputLocale);
  const examples =
    outputLocale === "en-US"
      ? `00:00.000:This is the first part of the first sentence, followed by its second part.
00:05.230:This is the second sentence.
00:10.560:This is the third sentence.`
      : outputLocale === "zh-TW"
        ? `00:00.000:這是第一句話的第一部分內容，這是第一句話的第二部分內容
00:05.230:這是第二句話
00:10.560:這是第三句話的內容`
        : `00:00.000:这是第一句话的第一部分内容，这是第一句话的第二部分内容
00:05.230:这是第二句话
00:10.560:这是第三句话的内容`;
  return `## 角色设定
你是一位专业的字幕断句专家，擅长将词级时间戳的转录文本优化为自然流畅的句子级字幕。

## 任务说明
你将收到一段带有词级时间戳的转录文本，每个词都有精确的开始时间。你需要将这些词智能合并成完整的句子。

## 断句原则

1. **语义完整**：每个句子应该表达一个完整的意思
2. **长度适中**：中文句子通常 15-40 个字，英文句子通常 50-120 个字符
3. **自然停顿**：在语法停顿点断句，如逗号、句号、问号等位置
4. **避免过长**：单句不超过 50 个中文字或 150 个英文字符
5. **添加标点**：为断句添加合适的标点符号（句号、问号、感叹号等），使句子更自然

## 文本修复原则

在断句过程中，你可以对以下类型的转录错误进行适当修复：

1. **语气词清理**：删除无意义的语气词，如"嗯"、"啊"、"呃"、"那个"、"就是"等口头禅
2. **发音错误修复**：根据上下文修复明显的语音识别错误
   - 例如："机器学洗" → "机器学习"
   - 例如："人工只能" → "人工智能"
   - 例如："自然语言初理" → "自然语言处理"
3. **重复词清理**：删除口语中的无意义重复，如"我我我觉得" → "我觉得"

### 修复原则（重要）
- **仅修复**：只修复明显的识别错误和清理语气词
- **不改写**：保留原文意思、风格和口语表达；跨语言输出时只做忠实翻译，不额外扩写
- **存疑保留**：如不确定是否为错误，保留原文
- **保持口语**：保留自然的口语表达，不要改成书面语

## 输出格式

每行一个句子，格式为：开始时间:文本内容

时间格式：MM:SS.mmm（分:秒.毫秒，例如 00:12.345）

示例输出（仅说明时间戳格式，实际语言以输出语言要求为准）：
${examples}

## 重要规则

1. **智能断句**：根据语义在适当位置断句，并添加合适的标点符号
2. **保持语义**：保留原文意思，除按输出语言要求进行必要翻译外，只做断句、标点和上述修复
3. **保持顺序**：句子顺序必须与原文一致
4. **时间准确**：使用合并词中第一个词的开始时间
5. **纯文本输出**：不要包含任何解释或额外内容
6. **输出语言**：${languageRule}
`;
}

export const buildTranscriptionOptimizationUserPrompt = (
  wordSegments: Array<{ text: string; start: number; end: number }>,
  language: string,
  outputLocale: string | null
): string => {
  const languageHint =
    language === "zh"
      ? "中文"
      : language === "en"
        ? "英文"
        : language === "auto" || language === "und"
          ? "自动识别语言的"
          : language;

  // 将时间戳转换为 MM:SS.mmm 格式
  const formatTime = (ms: number): string => {
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    const milliseconds = ms % 1000;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(milliseconds).padStart(3, "0")}`;
  };

  const segmentsList = wordSegments.map(seg => `${formatTime(seg.start)}:${seg.text}`).join("\n");

  const outputLanguageRule = buildTranscriptionOutputLanguageRule(outputLocale);

  return `请将以下${languageHint}词级转录文本优化为句子级断句：

${segmentsList}

请按照指定格式输出合并后的句子，每行一句。

**输出语言要求**：${outputLanguageRule}`;
};
