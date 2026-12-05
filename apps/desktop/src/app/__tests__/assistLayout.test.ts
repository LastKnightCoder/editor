import { describe, expect, it } from "vitest";
import { resolveAssistLayout, resolveAssistWidth } from "../assistLayout";

const base = { sidebarWidth: 218, sidebarCollapsed: false, assistWidth: 400 };

describe("resolveAssistLayout", () => {
  it("宽窗口并排，侧栏不动", () => {
    expect(resolveAssistLayout({ ...base, windowWidth: 1440 })).toEqual({
      mode: "beside",
      collapseSidebar: false,
      mainWidth: 800,
    });
  });

  it("正文不足 720 时收起侧栏换空间", () => {
    const layout = resolveAssistLayout({ ...base, windowWidth: 1280 });
    expect(layout.mode).toBe("beside");
    expect(layout.collapseSidebar).toBe(true);
    expect(layout.mainWidth).toBe(1280 - 58 - 4 - 400 - 18);
  });

  it("侧栏已收起时不重复要求收起", () => {
    const layout = resolveAssistLayout({
      ...base,
      sidebarCollapsed: true,
      windowWidth: 1280,
    });
    expect(layout).toMatchObject({ mode: "beside", collapseSidebar: false });
  });

  it("收起侧栏仍不足 560 时改为覆盖浮层，侧栏保持原状", () => {
    const layout = resolveAssistLayout({
      ...base,
      assistWidth: 560,
      windowWidth: 1080,
    });
    expect(layout).toEqual({
      mode: "overlay",
      collapseSidebar: false,
      mainWidth: 1080 - 218 - 4,
    });
  });

  it("宽分屏视图（如白板 50%）在常见桌面宽度下保持并排且与常规栏宽隔离", () => {
    const wide = resolveAssistWidth({
      windowWidth: 1280,
      assistWidth: 400,
      wideAssistWidth: null,
      defaultWidthRatio: 0.5,
      maxWidthRatio: 0.6,
    });
    expect(wide).toEqual({
      width: 640,
      minWidth: 360,
      maxWidth: 768,
      isWide: true,
    });

    const layout = resolveAssistLayout({
      ...base,
      windowWidth: 1280,
      assistWidth: wide.width,
      isWide: true,
    });
    expect(layout.mode).toBe("beside");
    expect(layout.collapseSidebar).toBe(true);
    expect(layout.mainWidth).toBe(1280 - 58 - 4 - 640 - 18);

    // 切回常规视图时恢复原 assistWidth，不被宽分屏污染
    const normal = resolveAssistWidth({
      windowWidth: 1280,
      assistWidth: 400,
      wideAssistWidth: 700,
    });
    expect(normal).toEqual({
      width: 400,
      minWidth: 360,
      maxWidth: 560,
      isWide: false,
    });
  });
});
