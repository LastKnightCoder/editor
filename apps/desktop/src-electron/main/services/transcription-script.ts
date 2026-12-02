import type { TranscriptionResult, TranscriptionSegment } from "./whisper-engine";

type TextConverter = (text: string) => string;
const converters = new Map<string, TextConverter>();

function convertSegments(segments: TranscriptionSegment[], convert: TextConverter) {
  const lengths = segments.map(segment => Array.from(segment.text).length);
  const text = segments.map(segment => segment.text).join("");
  const converted = Array.from(convert(text));
  if (converted.length !== lengths.reduce((total, length) => total + length, 0)) {
    return segments.map(segment => ({ ...segment, text: convert(segment.text) }));
  }
  // 整段转换后按字符分回，保留跨词上下文及原时间轴。
  let offset = 0;
  return segments.map((segment, index) => {
    const end = offset + lengths[index];
    const text = converted.slice(offset, end).join("");
    offset = end;
    return { ...segment, text };
  });
}

function convertTranscriptText(
  text: string,
  original: TranscriptionSegment[],
  converted: TranscriptionSegment[],
  convert: TextConverter
) {
  const parts: string[] = [];
  let offset = 0;
  for (let index = 0; index < original.length; index++) {
    const start = text.indexOf(original[index].text, offset);
    if (start < 0) return convert(text);
    parts.push(convert(text.slice(offset, start)), converted[index].text);
    offset = start + original[index].text.length;
  }
  parts.push(convert(text.slice(offset)));
  return parts.join("");
}

export async function normalizeChineseTranscript(result: TranscriptionResult, locale: string) {
  if (!/^(zh|yue)(?:-|$)/i.test(result.language) || (locale !== "zh-CN" && locale !== "zh-TW")) {
    return result;
  }
  let convert = converters.get(locale);
  if (!convert) {
    const { Converter } = await import("opencc-js");
    convert = Converter(locale === "zh-CN" ? { from: "t", to: "cn" } : { from: "cn", to: "t" });
    converters.set(locale, convert);
  }
  const segments = convertSegments(result.segments, convert);
  const wordSegments = result.wordSegments && convertSegments(result.wordSegments, convert);
  const original = result.wordSegments?.length ? result.wordSegments : result.segments;
  const converted = wordSegments?.length ? wordSegments : segments;
  return {
    ...result,
    text: convertTranscriptText(result.text, original, converted, convert),
    segments,
    ...(wordSegments ? { wordSegments } : {}),
  };
}
