import { afterEach, describe, expect, it } from "vitest";
import {
  clearShimoBinding,
  normalizeShimoUrl,
  readShimoBinding,
  readShimoMode,
  saveShimoBinding,
  saveShimoMode,
} from "../shimoBinding";

afterEach(() => localStorage.clear());

describe("Shimo note bindings", () => {
  it("只接受规范化后的 HTTP(S) 地址", () => {
    expect(normalizeShimoUrl("  https://shimo.im/docs/abc  ")).toBe("https://shimo.im/docs/abc");
    expect(normalizeShimoUrl("http://localhost:8080/docs/abc")).toBe(
      "http://localhost:8080/docs/abc"
    );
    expect(normalizeShimoUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeShimoUrl("file:///tmp/doc.md")).toBeNull();
    expect(normalizeShimoUrl("/docs/abc")).toBeNull();
    expect(normalizeShimoUrl(`https://${"user"}:${"secret"}@shimo.im/docs/abc`)).toBeNull();
    expect(normalizeShimoUrl("not a url")).toBeNull();
  });

  it("按数据库和笔记条目隔离绑定", () => {
    saveShimoBinding("library-a", 31, "https://shimo.im/docs/a");
    expect(readShimoBinding("library-a", 31)).toBe("https://shimo.im/docs/a");
    expect(readShimoBinding("library-b", 31)).toBeNull();
    expect(readShimoBinding("library-a", 32)).toBeNull();
    clearShimoBinding("library-a", 31);
    expect(readShimoBinding("library-a", 31)).toBeNull();
  });

  it("模式按数据库和笔记条目隔离，旧绑定默认使用石墨模式", () => {
    saveShimoBinding("library-a", 31, "https://shimo.im/docs/a");
    expect(readShimoMode("library-a", 31)).toBe("external");

    saveShimoMode("library-a", 31, "native");
    expect(readShimoMode("library-a", 31)).toBe("native");
    expect(readShimoBinding("library-a", 31)).toBe("https://shimo.im/docs/a");
    expect(readShimoMode("library-b", 31)).toBe("external");
    expect(readShimoMode("library-a", 32)).toBe("external");

    saveShimoMode("library-a", 31, "external");
    expect(readShimoMode("library-a", 31)).toBe("external");
  });

  it("无效模式回退为石墨模式，解绑同时清除模式", () => {
    saveShimoBinding("library-a", 31, "https://shimo.im/docs/a");
    localStorage.setItem("tau:video-note:shimo-mode:v1:library-a:31", "invalid");
    expect(readShimoMode("library-a", 31)).toBe("external");

    saveShimoMode("library-a", 31, "native");
    clearShimoBinding("library-a", 31);
    expect(readShimoBinding("library-a", 31)).toBeNull();
    expect(readShimoMode("library-a", 31)).toBe("external");
  });

  it("损坏或含凭据的存储值回退为未绑定", () => {
    localStorage.setItem("tau:video-note:shimo:v1:library-a:31", "file:///tmp/doc");
    expect(readShimoBinding("library-a", 31)).toBeNull();
    localStorage.setItem(
      "tau:video-note:shimo:v1:library-a:31",
      `https://${"user"}:${"secret"}@shimo.im/docs/a`
    );
    expect(readShimoBinding("library-a", 31)).toBeNull();
  });
});
