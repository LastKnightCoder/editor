import { describe, expect, it } from "vitest";
import {
  classifyAttachmentFile,
  describeAttachmentSource,
  extractAttachmentExtension,
  formatAttachmentFileSize,
  normalizeAttachmentFileSize,
} from "../file-attachment";

describe("file-attachment 元信息解析", () => {
  it("忽略无后缀、点开头隐藏文件与异常后缀，正常提取大小写后缀", () => {
    expect(extractAttachmentExtension("README")).toBe("");
    expect(extractAttachmentExtension(".gitignore")).toBe("");
    expect(extractAttachmentExtension("file.")).toBe("");
    expect(extractAttachmentExtension("报告.pdf")).toBe("PDF");
    expect(extractAttachmentExtension("archive.tar.gz")).toBe("GZ");
    expect(extractAttachmentExtension("bad.veryLongExtensionName")).toBe("");
  });

  it("未知类型与无后缀文件退回中性展示", () => {
    expect(classifyAttachmentFile("未知.xyz")).toEqual({
      extension: "XYZ",
      category: "file",
      tagSlot: null,
    });
    expect(classifyAttachmentFile("README")).toEqual({
      extension: "",
      category: "file",
      tagSlot: null,
    });
  });

  it("库内资源隐藏内部哈希文件名，远程只保留域名，本机路径折叠用户目录", () => {
    expect(describeAttachmentSource("~/.editor/resources/8f4c9a12d7e04b63.pdf", false)).toEqual({
      kind: "library",
      detail: null,
    });
    expect(
      describeAttachmentSource("https://cdn.example.com/bucket/a.zip?token=secret", false)
    ).toEqual({
      kind: "remote",
      detail: "cdn.example.com",
    });
    expect(describeAttachmentSource("/Users/alice/Documents/Projects/Q4/report.pdf", true)).toEqual(
      {
        kind: "local",
        detail: "~/…/Projects/Q4",
      }
    );
    expect(describeAttachmentSource("/Users/alice/Desktop/notes.docx", true)).toEqual({
      kind: "local",
      detail: "~/Desktop",
    });
    expect(describeAttachmentSource("", false)).toEqual({
      kind: "unknown",
      detail: null,
    });
  });

  it.each([
    "C:\\Users\\alice\\Desktop\\报告.pdf",
    "c:/users/alice/Desktop/报告.pdf",
    "file:///C:/Users/alice/Desktop/%E6%8A%A5%E5%91%8A.pdf",
    "file://localhost/Users/alice/Desktop/a.pdf",
    "ltoh:///C%3A/Users/alice/Desktop/a%20b.pdf",
  ])("本地路径的编码与协议变体不暴露主目录用户名：%s", path => {
    expect(describeAttachmentSource(path, false)).toEqual({ kind: "local", detail: "~/Desktop" });
  });

  it("网络共享路径归入本地文件，非法文件 URL 不暴露原文", () => {
    expect(describeAttachmentSource("\\\\server\\share\\a.pdf", false).kind).toBe("local");
    expect(describeAttachmentSource("file:///C:/Users/alice/%zz/a.pdf", true).detail).toBeNull();
  });

  it("文件大小只接受非负安全整数，保留真实零字节", () => {
    for (const invalid of [
      undefined,
      null,
      "12",
      NaN,
      Infinity,
      -1,
      0.1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(normalizeAttachmentFileSize(invalid)).toBeUndefined();
    }
    for (const invalid of [NaN, Infinity, -1, 0.1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(formatAttachmentFileSize(invalid)).toBeNull();
    }
    expect(normalizeAttachmentFileSize(0)).toBe(0);
    expect(normalizeAttachmentFileSize(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("体积格式化保留零字节，未知或非法数值自然省略", () => {
    expect(formatAttachmentFileSize(undefined)).toBeNull();
    expect(formatAttachmentFileSize(0)).toBe("0 B");
    expect(formatAttachmentFileSize(-12)).toBeNull();
    expect(formatAttachmentFileSize(512)).toBe("512 B");
    expect(formatAttachmentFileSize(1536)).toBe("1.5 KB");
    expect(formatAttachmentFileSize(Math.round(2.4 * 1024 * 1024))).toBe("2.4 MB");
    expect(formatAttachmentFileSize(1.25 * 1024 * 1024 * 1024)).toBe("1.25 GB");
  });
});
