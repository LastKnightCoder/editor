import { describe, expect, it } from "vitest";
import {
  buildTimestampUrl,
  detectVideoPlatform,
  formatTimestamp,
  inferPdfFileName,
  isPdfUrl,
  parseTimestampFromUrl,
} from "../shared/media";

describe("media helpers", () => {
  it("识别在线 PDF 链接与学术 PDF 路由", () => {
    expect(isPdfUrl("https://example.com/papers/guide.pdf")).toBe(true);
    expect(isPdfUrl("https://arxiv.org/pdf/1706.03762")).toBe(true);
    expect(isPdfUrl("https://openreview.net/pdf?id=abc123")).toBe(true);
    expect(isPdfUrl("https://arxiv.org/abs/1706.03762")).toBe(false);
    expect(isPdfUrl("chrome://extensions")).toBe(false);
  });

  it("推断干净的 PDF 文件名", () => {
    expect(
      inferPdfFileName("https://arxiv.org/pdf/1706.03762", "Attention Is All You Need - arXiv")
    ).toBe("Attention Is All You Need.pdf");
    expect(inferPdfFileName("https://arxiv.org/pdf/1706.03762")).toBe("1706.03762.pdf");
    expect(inferPdfFileName("https://openreview.net/pdf?id=xyz987")).toBe("xyz987.pdf");
  });

  it("识别 B 站、YouTube 与直链视频页", () => {
    expect(detectVideoPlatform("https://www.bilibili.com/video/BV1xx411c7mD?p=3")).toBe("bilibili");
    expect(detectVideoPlatform("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("youtube");
    expect(detectVideoPlatform("https://youtu.be/dQw4w9WgXcQ")).toBe("youtube");
    expect(detectVideoPlatform("https://cdn.example.com/talk.mp4")).toBe("direct");
    expect(detectVideoPlatform("https://www.bilibili.com/")).toBeNull();
  });

  it("格式化时间戳并构造/解析同页回跳链接", () => {
    expect(formatTimestamp(754)).toBe("12:34");
    expect(formatTimestamp(3665)).toBe("1:01:05");

    const biliUrl = "https://www.bilibili.com/video/BV1xx411c7mD?p=3&spm_id_from=333";
    const biliTs = buildTimestampUrl(biliUrl, 754);
    expect(biliTs).toBe("https://www.bilibili.com/video/BV1xx411c7mD?p=3&t=754");
    expect(parseTimestampFromUrl(biliTs, biliUrl)).toBe(754);
    expect(
      parseTimestampFromUrl(biliTs, "https://www.bilibili.com/video/BV1xx411c7mD?p=2")
    ).toBeNull();

    const ytUrl = "https://www.youtube.com/watch?v=abc123&si=track";
    const ytTs = buildTimestampUrl(ytUrl, 90);
    expect(ytTs).toBe("https://www.youtube.com/watch?v=abc123&t=90s");
    expect(parseTimestampFromUrl(ytTs, ytUrl)).toBe(90);

    const genericUrl = "https://course.example.com/lesson/1";
    const genericTs = buildTimestampUrl(genericUrl, 45);
    expect(genericTs).toBe("https://course.example.com/lesson/1#t=45");
    expect(parseTimestampFromUrl(genericTs, genericUrl)).toBe(45);
  });
});

it("时间戳只在相同业务页面回跳，忽略跟踪参数及播放器时间", () => {
  const lesson = "https://course.example/lesson?id=1";
  expect(
    parseTimestampFromUrl(buildTimestampUrl("https://course.example/lesson?id=2", 30), lesson)
  ).toBeNull();
  expect(parseTimestampFromUrl(buildTimestampUrl(lesson, 30), lesson + "&utm_source=share")).toBe(
    30
  );
  const bili = "https://www.bilibili.com/video/BV1xx411c7mD";
  expect(parseTimestampFromUrl(buildTimestampUrl(bili, 12), bili + "?p=1&t=5")).toBe(12);
});

it("通用页面的业务时间同名参数不能被吞掉，非网页协议不能生成时间链接", () => {
  expect(
    parseTimestampFromUrl(
      "https://course.example/lesson?t=2#t=30",
      "https://course.example/lesson?t=1"
    )
  ).toBeNull();
  expect(
    parseTimestampFromUrl("https://course.example/lesson?t=1", "https://course.example/lesson?t=1")
  ).toBeNull();
  expect(buildTimestampUrl("javascript:alert(1)", 30)).toBe("");
});
