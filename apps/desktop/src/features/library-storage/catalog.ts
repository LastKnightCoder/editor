import { produce } from "immer";
import { create } from "zustand";
import type { LibraryLocation, LibraryCatalogSnapshot } from "@/commands/contracts/library-storage";
import useSettingStore from "@/stores/useSettingStore";

export const LIBRARY_CATALOG_QUERY = ["library-storage", "catalog"] as const;
export const LIBRARY_MOVES_QUERY = ["library-storage", "moves"] as const;

export function activateLibrary(location: LibraryLocation, catalog: LibraryCatalogSnapshot): void {
  useSettingStore.setState(state => ({
    setting: produce(state.setting, draft => {
      const versions = new Map(draft.database.databases.map(item => [item.name, item.version]));
      draft.database.databases = catalog.libraries.map(item => ({
        name: item.name,
        version: versions.get(item.name) ?? 1,
      }));
      draft.database.active = location.name;
    }),
  }));
}

/** 更改位置与迁移结果弹窗只挂一份，设置页和结果提示都从这里打开。 */
export const useLibraryMoveDialogs = create<{
  view: "move" | "result" | null;
  open(view: "move" | "result"): void;
  close(): void;
}>(set => ({
  view: null,
  open: view => set({ view }),
  close: () => set({ view: null }),
}));
