import { describe, expect, it } from "vitest";
import {
  MAX_SUBTITLE_FILE_BYTES,
  SubtitleParseError,
  decodeSubtitleBytes,
  isSubtitleFileName,
  parseSubtitleBytes,
  parseSubtitleText,
} from "../subtitle-parser";

describe("subtitle-parser", () => {
  it("解析标准 SRT 字幕并清理 HTML/样式标签与空行", () => {
    const srt = [
      "1",
      "00:00:01,250 --> 00:00:04,500",
      "<i>你好 &amp; 欢迎</i>",
      "{\\an8}第二行内容",
      "",
      "2",
      "00:01:02.100 --> 00:01:05.900",
      "Raft 共识算法",
      "",
    ].join("\r\n");

    const parsed = parseSubtitleText(srt, "lecture.srt");
    expect(parsed.format).toBe("srt");
    expect(parsed.segments).toEqual([
      { start: 1250, end: 4500, text: "你好 & 欢迎\n第二行内容" },
      { start: 62100, end: 65900, text: "Raft 共识算法" },
    ]);
    expect(parsed.text).toBe("你好 & 欢迎\n第二行内容 Raft 共识算法");
  });

  it("解析 WebVTT 并跳过头部、NOTE/STYLE 块与 cue settings", () => {
    const vtt = [
      "WEBVTT - Lecture 03",
      "",
      "NOTE 这是注释",
      "不应被当成字幕",
      "",
      "STYLE",
      "::cue { color: white; }",
      "",
      "intro",
      "00:02.500 --> 00:06.000 align:start position:10%",
      "<v Speaker>第一句<c.highlight>重点</c></v>",
      "",
      "01:02:03.400 --> 01:02:03.400",
      "结束时间等于开始时间时自动补最小持续时间",
    ].join("\n");

    const parsed = parseSubtitleText(vtt, "talk.vtt");
    expect(parsed.format).toBe("vtt");
    expect(parsed.segments).toEqual([
      { start: 2500, end: 6000, text: "第一句重点" },
      { start: 3723400, end: 3723900, text: "结束时间等于开始时间时自动补最小持续时间" },
    ]);
  });

  it("解析 ASS/SSA 按 Format 列顺序取值、剥离特效标签并忽略绘图命令", () => {
    const ass = [
      "[Script Info]",
      "Title: Demo",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, Text",
      "Comment: 0,0:00:00.00,0:00:02.00,Default,,注释不导入",
      "Dialogue: 0,0:00:03.50,0:00:08.25,Default,,{\\pos(100,200)}第一句,含逗号\\N第二行\\h空格",
      "Dialogue: 0,0:00:09.00,0:00:11.00,Default,,{\\p1}m 0 0 l 100 100",
    ].join("\n");

    const parsed = parseSubtitleText(ass, "course.ass");
    expect(parsed.format).toBe("ass");
    expect(parsed.segments).toEqual([
      { start: 3500, end: 8250, text: "第一句,含逗号\n第二行 空格" },
    ]);
  });

  it("解析 LRC 多时间戳行、offset 偏移并按时间排序推导结束时间", () => {
    const lrc = [
      "[ti:测试歌曲]",
      "[offset:500]",
      "[00:01.00] [00:10.00]副歌一句",
      "[00:05.50]主歌一句",
    ].join("\n");

    const parsed = parseSubtitleText(lrc, "audio.lrc");
    expect(parsed.format).toBe("lrc");
    expect(parsed.segments).toEqual([
      { start: 500, end: 5000, text: "副歌一句" },
      { start: 5000, end: 9500, text: "主歌一句" },
      { start: 9500, end: 13000, text: "副歌一句" },
    ]);
  });

  it("自动识别 UTF-8 BOM、UTF-16LE BOM 与 GB18030 编码字节", () => {
    // UTF-8 BOM
    const utf8Text = "1\n00:00:00,000 --> 00:00:02,000\n中文字幕";
    const utf8Payload = new TextEncoder().encode(utf8Text);
    const utf8Bom = new Uint8Array(3 + utf8Payload.length);
    utf8Bom.set([0xef, 0xbb, 0xbf], 0);
    utf8Bom.set(utf8Payload, 3);
    expect(parseSubtitleBytes(utf8Bom, "bom.srt").segments[0].text).toBe("中文字幕");

    // UTF-16LE BOM
    const utf16Bytes = new Uint8Array(2 + utf8Text.length * 2);
    utf16Bytes[0] = 0xff;
    utf16Bytes[1] = 0xfe;
    for (let i = 0; i < utf8Text.length; i++) {
      const code = utf8Text.charCodeAt(i);
      utf16Bytes[2 + i * 2] = code & 0xff;
      utf16Bytes[2 + i * 2 + 1] = code >> 8;
    }
    expect(parseSubtitleBytes(utf16Bytes, "u16.srt").segments[0].text).toBe("中文字幕");

    // GBK/GB18030: "你好" = C4 E3 BA C3
    const gbkBytes = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]);
    expect(decodeSubtitleBytes(gbkBytes)).toBe("你好");
  });

  it.each([
    ["empty", () => parseSubtitleText("   \n ", "empty.srt")],
    ["invalid", () => parseSubtitleText("只是一段普通笔记没有时间轴", "broken.srt")],
    ["unsupported", () => parseSubtitleText("binary-or-unknown-content", "notes.pdf")],
    ["tooLarge", () => parseSubtitleBytes(new Uint8Array(MAX_SUBTITLE_FILE_BYTES + 1), "huge.srt")],
  ] as const)("拒绝无效文件并返回 %s 错误码", (code, parse) => {
    expect(parse).toThrow(SubtitleParseError);
    expect(parse).toThrow(expect.objectContaining({ code }));
  });

  it("按扩展名识别文件选择器支持的字幕文件", () => {
    expect(isSubtitleFileName("Demo.SRT")).toBe(true);
    expect(isSubtitleFileName("Demo.vtt")).toBe(true);
    expect(isSubtitleFileName("Demo.ssa")).toBe(true);
    expect(isSubtitleFileName("Demo.mp4")).toBe(false);
  });

  it("SRT 的空白分隔行不吞掉后续 cue，乱序字幕仍按时间排列", () => {
    const parsed = parseSubtitleText(
      [
        "2",
        "0:00:03,000 --> 0:00:04,000",
        "后一句",
        " \t ",
        "1",
        "00:00:01,000 --> 00:00:02,000",
        "前一句",
      ].join("\n"),
      "space.srt"
    );
    expect(parsed.segments).toEqual([
      { start: 1000, end: 2000, text: "前一句" },
      { start: 3000, end: 4000, text: "后一句" },
    ]);
  });

  it("只清理字幕标记并保留集合、比较表达式与未闭合标记", () => {
    const text = "<b>The set {1, 2, 3}</b>: a < b and c > d {\\an8}{{{<<<";
    const parsed = parseSubtitleText(`1\n00:00:01,000 --> 00:00:02,000\n${text}`, "math.srt");
    expect(parsed.segments[0].text).toBe("The set {1, 2, 3}: a < b and c > d {{{<<<");
  });

  it("WebVTT 保留以保留字开头的 cue ID", () => {
    const parsed = parseSubtitleText(
      [
        "WEBVTT",
        "",
        "NOTE-1",
        "00:01.000 --> 00:02.000",
        "第一句",
        "",
        "STYLE-1",
        "00:03.000 --> 00:04.000",
        "第二句",
        "",
        "note",
        "00:05.000 --> 00:06.000",
        "第三句",
      ].join("\n"),
      "ids.vtt"
    );
    expect(parsed.segments.map(segment => segment.text)).toEqual(["第一句", "第二句", "第三句"]);
  });

  it("ASS 自定义列顺序和绘图混排保留恢复文字模式后的内容", () => {
    const parsed = parseSubtitleText(
      [
        "[Events]",
        "Format: End, Start, Text",
        "Dialogue: 0:00:04.00,0:00:01.00,开头{\\p1}m 0 0 l 10 10{\\p0}结尾,含逗号\\N第二行",
      ].join("\n"),
      "mixed.ssa"
    );
    expect(parsed.segments).toEqual([{ start: 1000, end: 4000, text: "开头结尾,含逗号\n第二行" }]);
  });

  it("LRC 负 offset 延后字幕，元数据位于文件末尾时仍应用于整份文件", () => {
    const parsed = parseSubtitleText(
      "[00:01.00]第一句\n[00:02.00]第二句\n[offset:-500]",
      "negative.lrc"
    );
    expect(parsed.segments).toEqual([
      { start: 1500, end: 2500, text: "第一句" },
      { start: 2500, end: 6000, text: "第二句" },
    ]);
    expect(parseSubtitleText("[offset:2000]\n[00:01.00]开始", "zero.lrc").segments[0].start).toBe(
      0
    );
  });

  it("LRC 长视频分钟数和空文字清屏边界都参与结束时间计算", () => {
    const parsed = parseSubtitleText(
      ["[99:59.00]前一句", "[100:00.00]", "[100:01.50]后一句"].join("\n"),
      "long.lrc"
    );
    expect(parsed.segments).toEqual([
      { start: 5999000, end: 6000000, text: "前一句" },
      { start: 6001500, end: 6005000, text: "后一句" },
    ]);
  });

  it("UTF-16BE BOM 字幕按大端码元解码", () => {
    const text = "1\n00:00:01,000 --> 00:00:02,000\n你好";
    const bytes = new Uint8Array(2 + text.length * 2);
    bytes.set([0xfe, 0xff]);
    for (let i = 0; i < text.length; i++) {
      bytes[2 + i * 2] = text.charCodeAt(i) >> 8;
      bytes[3 + i * 2] = text.charCodeAt(i) & 0xff;
    }
    expect(parseSubtitleBytes(bytes, "big-endian.srt").segments[0].text).toBe("你好");
  });
});
