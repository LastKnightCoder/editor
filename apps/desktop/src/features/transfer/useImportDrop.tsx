import { useImportI18n } from "./i18n-import";
/**
 * 页面拖入导入：把文件夹、ZIP 或笔记文件拖到卡片 / 文章 / 项目页的纸面上，直接打开导入窗口并锁定去向。
 * 返回挂在纸面容器上的拖拽处理器与遮罩（容器需 relative）；不支持的文件只提示，不打开窗口。
 */

import { useRef, useState, type DragEvent } from "react";
import { Import } from "lucide-react";
import { toast } from "@tau/ui";
import { useTransferStore } from "@/app/transferStore";
import type { ImportTarget } from "@tau/content-import";
import { readDropSource } from "./import/dropSource";

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");

export function useImportDrop(target: ImportTarget) {
  const { t } = useImportI18n();
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const destination = t(
    target === "project" ? "dest.newProject" : target === "article" ? "dest.article" : "dest.card"
  );

  const openFrom = async (files: File[]) => {
    const result = await readDropSource(files);
    if (!result) return;
    if (result.kind === "ok")
      useTransferStore.getState().openImportWizard({ target, sourcePath: result.input });
    else if (result.kind === "mixed") toast.info(t("source.dropMixed"));
    else
      toast.info(t("drop.unsupported"), {
        action: {
          label: t("drop.showFormats"),
          onClick: () => useTransferStore.getState().openImportWizard({ target }),
        },
      });
  };

  const dropProps = {
    onDragEnter: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth.current += 1;
      setDragging(true);
    },
    onDragOver: (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    },
    onDragLeave: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth.current = 0;
      setDragging(false);
      void openFrom([...event.dataTransfer.files]);
    },
  };

  const overlay = dragging ? (
    <div className="border-accent bg-accent-soft/90 text-accent-text rounded-tau-lg pointer-events-none absolute inset-2.5 z-10 grid place-items-center border-2 border-dashed text-center">
      <div className="flex flex-col items-center gap-1.5">
        <Import className="size-7" strokeWidth={1.5} />
        <span className="text-[15px] font-semibold">{t("drop.release", { destination })}</span>
        <span className="text-tau-meta text-ink-2">{t("drop.hint")}</span>
      </div>
    </div>
  ) : null;

  return { dropProps, overlay };
}
