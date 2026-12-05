import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ReleaseNote } from "@/commands/updater";
import { compareVersions } from "./notes";

interface ReleaseNotesState {
  open: boolean;
  notes: ReleaseNote[];
  /** 应答区提供「立即更新」主动作（发现新版本通知打开时）；升级后公告与关于页入口不带 */
  updateAction: boolean;
  /** 用户看过的最高公告版本（本机持久化）：升级前已看过的公告，升级后不再提示 */
  seenVersion: string | null;
  /** notes 从新到旧排列 */
  show: (notes: ReleaseNote[], options?: { updateAction?: boolean }) => void;
  close: () => void;
}

/** 公告弹层的全局开合状态：通知按钮与关于页都经此打开，弹层由 AutoUpdateChecker 挂载 */
export const useReleaseNotesStore = create<ReleaseNotesState>()(
  persist(
    set => ({
      open: false,
      notes: [],
      updateAction: false,
      seenVersion: null,
      show: (notes, options) =>
        set(state => {
          const newest = notes[0]?.version;
          const seenVersion =
            newest && (!state.seenVersion || compareVersions(newest, state.seenVersion) > 0)
              ? newest
              : state.seenVersion;
          return { open: true, notes, updateAction: Boolean(options?.updateAction), seenVersion };
        }),
      close: () => set({ open: false, updateAction: false }),
    }),
    {
      name: "tau-release-notes",
      partialize: ({ seenVersion }) => ({ seenVersion }),
    }
  )
);

/** 去掉用户已看过的公告 */
export function unseenNotes(notes: ReleaseNote[]): ReleaseNote[] {
  const { seenVersion } = useReleaseNotesStore.getState();
  return seenVersion ? notes.filter(item => compareVersions(item.version, seenVersion) > 0) : notes;
}
