import { describe, expect, it, vi } from "vitest";
import { createTxtBook, reanchorTxtBook, type FoliateViewElement } from "@tau/epub-engine";
import { initializeEbookLocation } from "../reader/readerLocation";

describe("TXT 重分章与 XML 边界", () => {
  it("生成的章节替换 XML 非法字符并保留特殊字符和 Unicode 正文", async () => {
    const text = "第1章 起步\n正文 & <tag> \u0000\u000b\u000c 😀";
    const book = createTxtBook(new TextEncoder().encode(text), "book.txt");
    try {
      const doc = await book.sections?.[0].createDocument?.();
      expect(doc?.querySelector("parsererror")).toBeNull();
      expect(doc?.body.textContent).toContain("正文 & <tag>");
      expect(doc?.body.textContent).toContain("😀");
      for (const code of [0, 11, 12])
        expect(doc?.body.textContent).not.toContain(String.fromCharCode(code));
    } finally {
      book.destroy?.();
    }
  });

  it("TXT 章节并发引用共享地址，最后一个引用释放或销毁时才回收", async () => {
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:txt-test");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const book = createTxtBook(new TextEncoder().encode("第1章 开端\n正文"), "book.txt");
    try {
      const section = book.sections[0];
      const [first, second] = await Promise.all([section.load(), section.load()]);
      expect(first).toBe(second);
      section.unload();
      expect(revoke).not.toHaveBeenCalled();
      section.unload();
      expect(revoke).toHaveBeenCalledWith(first);
      book.destroy?.();
      await expect(section.load()).rejects.toThrow("会话已关闭");
    } finally {
      book.destroy?.();
      create.mockRestore();
      revoke.mockRestore();
    }
  });

  it("引文在章节合并后迁移到新章节，并生成可解析的 CFI", async () => {
    const book = createTxtBook(
      new TextEncoder().encode("第1章 开端\n第一段正文\n第2章 中段\n唯一的跨章引文\n后文"),
      "book.txt",
      { chapterPattern: "" }
    );
    try {
      const result = await reanchorTxtBook(book, [{ id: "annotation", text: "唯一的跨章引文" }]);
      const location = result.get("annotation");
      if (!location) throw new Error("引文未恢复");
      expect(location.spineIndex).toBe(0);
      const { View } =
        await import("../../../../../../packages/epub-engine/vendor/foliate/view.js");
      const view = new View();
      view.book = book;
      const doc = await book.sections?.[0].createDocument?.();
      if (!doc) throw new Error("章节不存在");
      const resolved = view.resolveCFI(location.cfi);
      const range = resolved?.anchor(doc);
      if (!range) throw new Error("CFI 无法解析");
      expect(range.toString()).toBe("唯一的跨章引文");
    } finally {
      book.destroy?.();
    }
  });

  it("重复引文无法消歧时不沿用旧 CFI，前后文可以选择正确章节", async () => {
    const book = createTxtBook(
      new TextEncoder().encode(
        "第1章 开端\n甲的前文重复引文甲的后文\n第2章 中段\n乙的前文重复引文乙的后文"
      ),
      "book.txt"
    );
    try {
      const result = await reanchorTxtBook(book, [
        { id: "ambiguous", text: "重复引文" },
        { id: "context", text: "重复引文", context: { prefix: "乙的前文", suffix: "乙的后文" } },
        { id: "missing", text: "已经不存在的引文" },
      ]);
      expect(result.get("ambiguous")).toBeNull();
      expect(result.get("missing")).toBeNull();
      expect(result.get("context")?.spineIndex).toBe(1);
    } finally {
      book.destroy?.();
    }
  });

  it("越界 CFI 不交给静默返回的引擎，按进度恢复可读章节", async () => {
    const doc = new DOMParser().parseFromString("<p>正文</p>", "text/html");
    let contents: Array<{ index: number; doc: Document }> = [];
    const init = vi.fn(async () => {
      contents = [{ index: 0, doc }];
    });
    const goTo = vi.fn(async () => undefined);
    const view = {
      book: { sections: [{ linear: "yes" }] },
      resolveCFI: () => ({ index: 9 }),
      init,
      goTo,
      renderer: { getContents: () => contents },
    } as unknown as FoliateViewElement;
    await initializeEbookLocation(view, "epubcfi(/6/20)", 0.5);
    expect(init).toHaveBeenCalledWith({ showTextStart: true });
    expect(goTo).toHaveBeenCalledWith({ fraction: 0.5 });
    expect(contents[0].doc.body.textContent).toBe("正文");
  });
});
