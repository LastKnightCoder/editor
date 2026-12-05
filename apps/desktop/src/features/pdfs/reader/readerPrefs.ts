/** PDF 阅读器本机偏好：左面板、划线默认色与样式、夜间页面、页边、对话栏开合与宽度（所有 PDF 共用） */

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { EHighlightColor } from "@/types";
import type { MarkupStyle } from "./annotationModel";

export type LeftTab = "toc" | "thumbs" | "anns" | "marks" | "links";
export type NewMarkupStyle = MarkupStyle;
export type SplitDirection = "vertical" | "horizontal";

export const CHAT_MIN_W = 320;
export const CHAT_MAX_W = 560;
export const CHAT_DEFAULT_W = 380;

interface ReaderPrefs {
  leftOpen: boolean;
  leftTab: LeftTab;
  lastColor: EHighlightColor;
  lastStyle: NewMarkupStyle;
  nightPage: boolean;
  /** 页面右侧展开页边（笔记常显、可在空白处写批注）；关着时笔记收成页内图钉 */
  marginOpen: boolean;
  /** 同文档分屏对照方向（默认上下分屏，避免论文双栏与右对话栏挤窄） */
  splitDirection: SplitDirection;
  chatOpen: boolean;
  chatWidth: number;
  setLeftOpen: (open: boolean) => void;
  toggleLeft: () => void;
  setLeftTab: (tab: LeftTab) => void;
  setLastColor: (color: EHighlightColor) => void;
  setLastStyle: (style: NewMarkupStyle) => void;
  toggleNightPage: () => void;
  toggleMargin: () => void;
  toggleSplitDirection: () => void;
  setChatOpen: (open: boolean) => void;
  setChatWidth: (width: number) => void;
}

export const useReaderPrefs = create<ReaderPrefs>()(
  persist(
    set => ({
      leftOpen: true,
      leftTab: "toc",
      lastColor: EHighlightColor.Yellow,
      lastStyle: "highlight",
      nightPage: false,
      marginOpen: true,
      splitDirection: "vertical",
      chatOpen: true,
      chatWidth: CHAT_DEFAULT_W,
      setLeftOpen: leftOpen => set({ leftOpen }),
      toggleLeft: () => set(s => ({ leftOpen: !s.leftOpen })),
      setLeftTab: leftTab => set({ leftTab, leftOpen: true }),
      setLastColor: lastColor => set({ lastColor }),
      setLastStyle: lastStyle => set({ lastStyle }),
      toggleNightPage: () => set(s => ({ nightPage: !s.nightPage })),
      toggleMargin: () => set(s => ({ marginOpen: !s.marginOpen })),
      toggleSplitDirection: () =>
        set(s => ({ splitDirection: s.splitDirection === "vertical" ? "horizontal" : "vertical" })),
      setChatOpen: chatOpen => set({ chatOpen }),
      setChatWidth: w =>
        set({ chatWidth: Math.min(CHAT_MAX_W, Math.max(CHAT_MIN_W, Math.round(w))) }),
    }),
    {
      name: "tau-pdf-reader-prefs",
      partialize: ({
        leftOpen,
        leftTab,
        lastColor,
        lastStyle,
        nightPage,
        marginOpen,
        splitDirection,
        chatOpen,
        chatWidth,
      }) => ({
        leftOpen,
        leftTab,
        lastColor,
        lastStyle,
        nightPage,
        marginOpen,
        splitDirection,
        chatOpen,
        chatWidth,
      }),
    }
  )
);
