import { describe, expect, it } from "vitest";
import {
  DEFAULT_LARGE_FILE_THRESHOLD_MB,
  classifyResourceCandidates,
  extractManagedResourceFileName,
  isLargeResourceFile,
  largeFileThresholdBytes,
  normalizeLargeFileThresholdMB,
} from "./sync-large-files";

const MIB = 1024 * 1024;

describe("sync-large-files", () => {
  it("缺省与非法阈值回退为默认 50 MB，0 表示不限", () => {
    expect(normalizeLargeFileThresholdMB(undefined)).toBe(DEFAULT_LARGE_FILE_THRESHOLD_MB);
    expect(normalizeLargeFileThresholdMB(-10)).toBe(DEFAULT_LARGE_FILE_THRESHOLD_MB);
    expect(normalizeLargeFileThresholdMB(Number.NaN)).toBe(DEFAULT_LARGE_FILE_THRESHOLD_MB);
    expect(normalizeLargeFileThresholdMB(0)).toBe(0);
    expect(largeFileThresholdBytes(0)).toBeNull();
    expect(largeFileThresholdBytes(50)).toBe(50 * MIB);
  });

  it("严格大于阈值才判定为大文件，等于阈值视为常规文件", () => {
    expect(isLargeResourceFile(50 * MIB, 50)).toBe(false);
    expect(isLargeResourceFile(50 * MIB + 1, 50)).toBe(true);
    expect(isLargeResourceFile(500 * MIB, 0)).toBe(false);
    expect(isLargeResourceFile(null, 50)).toBe(false);
  });

  it("按方向区分库级上传排除与本机下载排除，并正确放行已勾选大文件", () => {
    const result = classifyResourceCandidates({
      candidates: [
        { name: "small.png", direction: "upload", size: 2 * MIB },
        { name: "big-approved.pdf", direction: "download", size: 86 * MIB },
        { name: "big-undecided.mp4", direction: "upload", size: 420 * MIB },
        { name: "db-blacklisted.zip", direction: "upload", size: 120 * MIB },
        { name: "local-skip-dl.pdf", direction: "download", size: 90 * MIB },
        { name: "local-skip-dl-but-upload.pdf", direction: "upload", size: 10 * MIB },
      ],
      thresholdMB: 50,
      uploadBlacklist: new Set(["db-blacklisted.zip"]),
      localSkipDownloads: new Set(["local-skip-dl.pdf", "local-skip-dl-but-upload.pdf"]),
      approvedLargeFiles: new Set(["big-approved.pdf"]),
    });

    expect(result.normal.map(f => f.name)).toEqual(["small.png", "local-skip-dl-but-upload.pdf"]);
    expect(result.approvedLarge.map(f => f.name)).toEqual(["big-approved.pdf"]);
    expect(result.undecidedLarge.map(f => f.name)).toEqual(["big-undecided.mp4"]);
    expect(result.excluded.map(f => f.name)).toEqual(["db-blacklisted.zip", "local-skip-dl.pdf"]);
  });

  it("仅从受管 resources/ 引用提取单段文件名，拒绝公网链接与越界路径", () => {
    expect(extractManagedResourceFileName("~/.editor/resources/demo.mp4")).toBe("demo.mp4");
    expect(extractManagedResourceFileName("~.editor\\resources\\中文 报告.pdf")).toBe(
      "中文 报告.pdf"
    );
    expect(extractManagedResourceFileName("resources/audio.m4a")).toBe("audio.m4a");
    expect(
      extractManagedResourceFileName(
        "http://localhost:24678/libraries/loc1/resources/%E8%AE%BE%E8%AE%A1.pdf"
      )
    ).toBe("设计.pdf");
    expect(extractManagedResourceFileName("https://cdn.example.com/resources/a.png")).toBeNull();
    expect(extractManagedResourceFileName("~/.editor/resources/sub/a.png")).toBeNull();
    expect(extractManagedResourceFileName("~/.editor/resources/..")).toBeNull();
    expect(extractManagedResourceFileName("collab-resource:abc")).toBeNull();
  });
});
