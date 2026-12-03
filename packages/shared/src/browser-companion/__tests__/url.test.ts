import { describe, expect, it } from "vitest";
import { inspectWebPageUrl, normalizeWebPageUrl } from "../url";

describe("normalizeWebPageUrl / inspectWebPageUrl", () => {
  it("剥离常见全局追踪参数与 #hash", () => {
    const info = inspectWebPageUrl(
      "https://inkandswitch.com/local-first/?utm_source=twitter&utm_medium=social&fbclid=IwAR3abc#seven-ideals"
    );
    expect(info).toEqual({
      canonical: "https://inkandswitch.com/local-first/",
      stripped: [
        { key: "utm_source", value: "twitter" },
        { key: "utm_medium", value: "social" },
        { key: "fbclid", value: "IwAR3abc" },
      ],
      hashRemoved: true,
    });
  });

  it("微信公众号保留 __biz/mid/idx/sn 并剥离分享追踪参数", () => {
    const result = normalizeWebPageUrl(
      "https://mp.weixin.qq.com/s?__biz=MzA3&mid=2650&idx=1&sn=abcd&chksm=8712&scene=21&from=timeline&isappinstalled=0#rd"
    );
    expect(result).toBe("https://mp.weixin.qq.com/s?__biz=MzA3&idx=1&mid=2650&sn=abcd");
  });

  it("B 站保留分 P 参数并剥离分享与来源参数", () => {
    const result = normalizeWebPageUrl(
      "https://www.bilibili.com/video/BV1xx411c7mD?p=3&spm_id_from=333.1007&vd_source=9a8b&share_source=copy_web&buvid=xyz"
    );
    expect(result).toBe("https://www.bilibili.com/video/BV1xx411c7mD?p=3");
  });

  it("YouTube 仅在对应域名剥离 si，非 YouTube 域名不误伤短名参数", () => {
    expect(normalizeWebPageUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=X9kLm2&t=42s")).toBe(
      "https://www.youtube.com/watch?t=42s&v=dQw4w9WgXcQ"
    );
    expect(normalizeWebPageUrl("https://example.com/app?si=keep&s=keep&from=keep")).toBe(
      "https://example.com/app?from=keep&s=keep&si=keep"
    );
  });

  it("保护小红书鉴权参数与常规业务参数，并按字典序稳定排序", () => {
    const xhs =
      "https://www.xiaohongshu.com/explore/66f8c9a1?xsec_token=AB9xYz&xsec_source=pc_feed";
    expect(normalizeWebPageUrl(xhs)).toBe(
      "https://www.xiaohongshu.com/explore/66f8c9a1?xsec_source=pc_feed&xsec_token=AB9xYz"
    );

    const a = normalizeWebPageUrl("https://docs.example.com/search?page=2&q=tau&utm_campaign=c1");
    const b = normalizeWebPageUrl("https://docs.example.com/search?q=tau&page=2");
    expect(a).toBe(b);
    expect(a).toBe("https://docs.example.com/search?page=2&q=tau");
  });

  it("保持幂等且不改写非根路径尾斜杠、www 与协议", () => {
    const samples = [
      "http://www.example.com/Post/Path?id=1&utm_source=a",
      "https://example.com/Post/Path/?id=1&gclid=xyz",
      "https://x.com/user/status/12345?s=20&t=abc",
    ];
    for (const sample of samples) {
      const once = normalizeWebPageUrl(sample);
      expect(once).not.toBeNull();
      expect(normalizeWebPageUrl(once as string)).toBe(once);
    }
    expect(normalizeWebPageUrl("http://www.example.com/Post/Path?id=1&utm_source=a")).toBe(
      "http://www.example.com/Post/Path?id=1"
    );
    expect(normalizeWebPageUrl("https://example.com/Post/Path/?id=1&gclid=xyz")).toBe(
      "https://example.com/Post/Path/?id=1"
    );
  });

  it("拒绝非 http(s)、非法与超长 URL", () => {
    expect(normalizeWebPageUrl("")).toBeNull();
    expect(normalizeWebPageUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeWebPageUrl("chrome-extension://abc/library.html")).toBeNull();
    expect(normalizeWebPageUrl("not a url")).toBeNull();
    expect(normalizeWebPageUrl(`https://example.com/${"a".repeat(4001)}`)).toBeNull();
  });
});
