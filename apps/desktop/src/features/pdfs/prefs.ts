/**
 * PDF 列表本机偏好：排布、排序、导入时是否上传到云端（来源 / 状态筛选与搜索不跨会话保留）。
 * draftTags：侧栏新建、还没有文件用上的标签（按库分开）；标签只存在于文件上，空标签靠它先挂进树里。
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { PdfLayout, PdfSort } from "./model";

interface PdfPrefs {
  layout: PdfLayout;
  sort: PdfSort;
  uploadOnImport: boolean;
  draftTags: Record<string, string[]>;
  setLayout: (layout: PdfLayout) => void;
  setSort: (sort: PdfSort) => void;
  setUploadOnImport: (upload: boolean) => void;
  setDraftTags: (database: string, update: (tags: string[]) => string[]) => void;
}

export const usePdfPrefs = create<PdfPrefs>()(
  persist(
    set => ({
      layout: "cover",
      sort: "opened",
      uploadOnImport: false,
      draftTags: {},
      setLayout: layout => set({ layout }),
      setSort: sort => set({ sort }),
      setUploadOnImport: uploadOnImport => set({ uploadOnImport }),
      setDraftTags: (database, update) =>
        set(state => ({
          draftTags: { ...state.draftTags, [database]: update(state.draftTags[database] ?? []) },
        })),
    }),
    {
      name: "tau-pdf-prefs",
      partialize: ({ layout, sort, uploadOnImport, draftTags }) => ({
        layout,
        sort,
        uploadOnImport,
        draftTags,
      }),
    }
  )
);
