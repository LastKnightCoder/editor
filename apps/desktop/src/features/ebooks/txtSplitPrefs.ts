import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { TxtSplitPreset } from "@tau/epub-engine";

interface TxtSplitPrefsState {
  customPresets: TxtSplitPreset[];
  skipSingleTxtDialog: boolean;
  addCustomPreset: (preset: TxtSplitPreset) => void;
  removeCustomPreset: (id: string) => void;
  setSkipSingleTxtDialog: (skip: boolean) => void;
}

export const useTxtSplitPrefs = create<TxtSplitPrefsState>()(
  persist(
    set => ({
      customPresets: [],
      skipSingleTxtDialog: false,
      addCustomPreset: preset =>
        set(state => ({
          customPresets: [
            ...state.customPresets.filter(item => item.id !== preset.id).slice(-11),
            preset,
          ],
        })),
      removeCustomPreset: id =>
        set(state => ({
          customPresets: state.customPresets.filter(item => item.id !== id),
        })),
      setSkipSingleTxtDialog: skipSingleTxtDialog => set({ skipSingleTxtDialog }),
    }),
    {
      name: "tau-ebook-txt-split-prefs-v1",
      partialize: state => ({
        customPresets: state.customPresets,
        skipSingleTxtDialog: state.skipSingleTxtDialog,
      }),
    }
  )
);
