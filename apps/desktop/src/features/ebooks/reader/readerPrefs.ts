import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { EbookMarkupStyle, EbookTypographyPrefs } from "@tau/epub-engine";

export const DEFAULT_EBOOK_TYPOGRAPHY: EbookTypographyPrefs = {
  flow: "paginated",
  spread: false,
  pageTheme: "paper",
  fontFamily: "default",
  fontSize: 17,
  lineHeight: 1.75,
  paragraphSpacing: 0.75,
  columnWidth: "medium",
  justify: true,
};
import { EHighlightColor } from "@/types";

export type EbookLeftTab = "toc" | "annotations" | "bookmarks" | "related";

interface EbookReaderPrefsState {
  leftOpen: boolean;
  leftTab: EbookLeftTab;
  marginOpen: boolean;
  continuousHighlight: boolean;
  lastColor: EHighlightColor;
  lastStyle: EbookMarkupStyle;
  typography: EbookTypographyPrefs;
  toggleLeft: () => void;
  setLeftOpen: (open: boolean) => void;
  setLeftTab: (tab: EbookLeftTab) => void;
  toggleMargin: () => void;
  setMarginOpen: (open: boolean) => void;
  setContinuousHighlight: (enabled: boolean) => void;
  toggleContinuousHighlight: () => void;
  setLastColor: (color: EHighlightColor) => void;
  setLastStyle: (style: EbookMarkupStyle) => void;
  patchTypography: (patch: Partial<EbookTypographyPrefs>) => void;
  resetTypography: () => void;
}

export const useEbookReaderPrefs = create<EbookReaderPrefsState>()(
  persist(
    set => ({
      leftOpen: false,
      leftTab: "toc",
      marginOpen: false,
      continuousHighlight: false,
      lastColor: EHighlightColor.Yellow,
      lastStyle: "highlight",
      typography: { ...DEFAULT_EBOOK_TYPOGRAPHY },
      toggleLeft: () => set(s => ({ leftOpen: !s.leftOpen })),
      setLeftOpen: leftOpen => set({ leftOpen }),
      setLeftTab: leftTab => set({ leftTab }),
      toggleMargin: () => set(s => ({ marginOpen: !s.marginOpen })),
      setMarginOpen: marginOpen => set({ marginOpen }),
      setContinuousHighlight: continuousHighlight => set({ continuousHighlight }),
      toggleContinuousHighlight: () => set(s => ({ continuousHighlight: !s.continuousHighlight })),
      setLastColor: lastColor => set({ lastColor }),
      setLastStyle: lastStyle => set({ lastStyle }),
      patchTypography: patch => set(s => ({ typography: { ...s.typography, ...patch } })),
      resetTypography: () => set({ typography: { ...DEFAULT_EBOOK_TYPOGRAPHY } }),
    }),
    {
      name: "tau-ebook-reader-prefs-v1",
      partialize: state => ({
        leftOpen: state.leftOpen,
        leftTab: state.leftTab,
        marginOpen: state.marginOpen,
        lastColor: state.lastColor,
        lastStyle: state.lastStyle,
        typography: state.typography,
      }),
    }
  )
);
