import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isEditableTarget } from "@tau/ui";
import { isMac } from "@/platform";
import type { ShortcutsLocale } from "./i18n";
import {
  comboFromKeyboardEvent,
  entryMatchesCombo,
  scopeEntries,
  type ShortcutEntry,
  type ShortcutScopeDef,
} from "./registry";

export interface ShortcutLookupHit {
  scope: ShortcutScopeDef;
  entry: ShortcutEntry;
}

export function entryMatchesSearch(
  entry: ShortcutEntry,
  query: string,
  t: ShortcutsLocale["t"],
  extraText = ""
): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  const haystack = [
    t(entry.actionKey),
    entry.hintKey ? t(entry.hintKey) : "",
    entry.noteKey ? t(entry.noteKey) : "",
    entry.keys,
    entry.alt ?? "",
    extraText,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(trimmed);
}

const LOOKUP_CLEAR_MS = 3500;

/**
 * 监听实体键盘按下任意快捷键，用于实时高亮并滚动到对应条目。
 * 在搜索框内打字时只响应带修饰键的组合，避免干扰中文/英文输入。
 */
export function useKeyPressLookup({
  active,
  scopes,
  containerRef,
  onMatch,
}: {
  active: boolean;
  scopes: readonly ShortcutScopeDef[];
  containerRef: React.RefObject<HTMLElement | null>;
  onMatch?: (combo: string, hits: ShortcutLookupHit[]) => void;
}) {
  const [pressedCombo, setPressedCombo] = useState<string | null>(null);
  const onMatchRef = useRef(onMatch);
  onMatchRef.current = onMatch;

  const clearPressed = useCallback(() => setPressedCombo(null), []);

  useEffect(() => {
    if (!active) {
      setPressedCombo(null);
      return;
    }

    const onKeydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.key === "Escape") return;
      const combo = comboFromKeyboardEvent(event, isMac);
      if (!combo) return;

      // 忽略快捷键速查自身的开关热键，以及常见的系统/设置/命令面板切换热键
      if (
        combo === "Mod+Shift+/" ||
        combo === "Mod+," ||
        combo === "Mod+K" ||
        combo === "Mod+P" ||
        combo === "Mod+F"
      ) {
        return;
      }

      if (isEditableTarget(event.target) && !/^(Mod|Alt)\+/.test(combo)) return;

      const hits: ShortcutLookupHit[] = [];
      for (const scope of scopes) {
        for (const entry of scopeEntries(scope)) {
          if (entryMatchesCombo(entry, combo)) {
            hits.push({ scope, entry });
          }
        }
      }
      if (hits.length === 0) return;

      event.preventDefault();
      setPressedCombo(combo);
      onMatchRef.current?.(combo, hits);

      requestAnimationFrame(() => {
        const hitEl = containerRef.current?.querySelector<HTMLElement>(
          '[data-shortcut-hit="true"]'
        );
        hitEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    };

    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [active, scopes, containerRef]);

  useEffect(() => {
    if (!pressedCombo) return;
    const timer = window.setTimeout(() => setPressedCombo(null), LOOKUP_CLEAR_MS);
    return () => window.clearTimeout(timer);
  }, [pressedCombo]);

  const hits = useMemo<ShortcutLookupHit[]>(() => {
    if (!pressedCombo) return [];
    const out: ShortcutLookupHit[] = [];
    for (const scope of scopes) {
      for (const entry of scopeEntries(scope)) {
        if (entryMatchesCombo(entry, pressedCombo)) {
          out.push({ scope, entry });
        }
      }
    }
    return out;
  }, [pressedCombo, scopes]);

  return { pressedCombo, clearPressed, hits };
}
