/**
 * 快捷键速查浮层开闭态（壳层浮层）。
 *
 * 归属 app 层，供命令面板、设置页与快捷键浮层共同消费，避免 features 域之间互引 store。
 */

import { create } from "zustand";

interface ShortcutsUiStore {
  open: boolean;
  openShortcuts: () => void;
  closeShortcuts: () => void;
  toggleShortcuts: () => void;
}

export const useShortcutsStore = create<ShortcutsUiStore>()(set => ({
  open: false,
  openShortcuts: () => set({ open: true }),
  closeShortcuts: () => set({ open: false }),
  toggleShortcuts: () => set(s => ({ open: !s.open })),
}));
