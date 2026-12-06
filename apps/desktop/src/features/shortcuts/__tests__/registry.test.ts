import { describe, expect, it } from "vitest";
import {
  comboFromKeyboardEvent,
  entryMatchesCombo,
  isShortcutsOverlayTrigger,
  keyPatternMatches,
  scopeEntries,
  scopeForPageKey,
  visibleShortcutScopes,
} from "../registry";

describe("comboFromKeyboardEvent", () => {
  it("按平台把主修饰键规范化为 Mod，忽略孤立修饰键", () => {
    expect(
      comboFromKeyboardEvent(
        {
          key: "Meta",
          code: "MetaLeft",
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
        true
      )
    ).toBeNull();
    expect(
      comboFromKeyboardEvent(
        { key: "b", code: "KeyB", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        true
      )
    ).toBe("Mod+B");
    expect(
      comboFromKeyboardEvent(
        { key: "b", code: "KeyB", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        false
      )
    ).toBe("Mod+B");
  });

  it("Shift+数字按物理键位解析，不把 Shift+1 误识别为感叹号", () => {
    expect(
      comboFromKeyboardEvent(
        { key: "!", code: "Digit1", metaKey: false, ctrlKey: false, altKey: false, shiftKey: true },
        true
      )
    ).toBe("Shift+1");
    expect(
      comboFromKeyboardEvent(
        { key: "?", code: "Slash", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        true
      )
    ).toBe("Mod+Shift+/");
  });
});

describe("keyPatternMatches", () => {
  it("支持数字区间与字母区间匹配，排除非按键触发描述", () => {
    expect(keyPatternMatches("1-4", "3")).toBe(true);
    expect(keyPatternMatches("1-4", "5")).toBe(false);
    expect(keyPatternMatches("Alt+1-5", "Alt+4")).toBe(true);
    expect(keyPatternMatches("Alt+1-5", "Alt+0")).toBe(false);
    expect(keyPatternMatches("A-F", "D")).toBe(true);
    expect(keyPatternMatches("A-F", "G")).toBe(false);
    expect(keyPatternMatches("AnyLetter", "A")).toBe(false);
    expect(keyPatternMatches("# / - / >", "#")).toBe(false);
  });
});

describe("isShortcutsOverlayTrigger", () => {
  it("Mod+Shift+/ 在编辑态也能触发，单键 ? 在编辑态或已消费事件时让位", () => {
    const modQuestion = {
      key: "?",
      code: "Slash",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      isComposing: false,
      defaultPrevented: false,
    };
    const bareQuestion = {
      key: "?",
      code: "Slash",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      isComposing: false,
      defaultPrevented: false,
    };
    expect(isShortcutsOverlayTrigger(modQuestion, true, true)).toBe(true);
    expect(isShortcutsOverlayTrigger(bareQuestion, true, false)).toBe(true);
    expect(isShortcutsOverlayTrigger(bareQuestion, true, true)).toBe(false);
    expect(
      isShortcutsOverlayTrigger({ ...bareQuestion, defaultPrevented: true }, true, false)
    ).toBe(false);
  });
});

describe("visibleShortcutScopes & scopeForPageKey", () => {
  it("关闭对应功能后过滤该分组与条目，并把页面 key 映射到对应场景", () => {
    const scopes = visibleShortcutScopes(key => key !== "whiteboard" && key !== "chat");
    expect(scopes.some(scope => scope.id === "whiteboard")).toBe(false);
    const global = scopes.find(scope => scope.id === "global");
    if (!global) throw new Error("global scope missing");
    expect(scopeEntries(global).some(entry => entry.id === "global.assist")).toBe(false);

    expect(scopeForPageKey("article-detail")).toBe("editor");
    expect(scopeForPageKey("pdf-detail")).toBe("pdf");
    expect(scopeForPageKey("review")).toBe("flashcards");
    expect(scopeForPageKey("home")).toBeNull();
  });
  it("改绑后的组合用于实际条目和按键反查，不修改默认元数据", () => {
    const configured = visibleShortcutScopes(() => true, "Mod+Alt+Y");
    const item = configured.flatMap(scopeEntries).find(entry => entry.id === "global.quickTodo");
    if (!item) throw new Error("快速待办条目缺失");
    expect(entryMatchesCombo(item, "Mod+Alt+Y")).toBe(true);
    const defaultItem = visibleShortcutScopes(() => true)
      .flatMap(scopeEntries)
      .find(entry => entry.id === item.id);
    if (!defaultItem) throw new Error("默认条目缺失");
    expect(item).not.toBe(defaultItem);
    expect(defaultItem.keys).not.toBe(item.keys);
  });
});
