import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ImportNewDatabaseDialog, type ImportFile, type ImportedDatabase } from "@tau/database";
import { toast } from "@tau/ui";
import { createDatabaseItem } from "@/commands/database-item";
import { pickTableFile, readDroppedTableFile } from "@/commands/data-table-io";
import type { DatabaseItem } from "@/types";
import { useDatabasesI18n } from "./i18n";

/**
 * 从文件新建数据库：选择或拖入 CSV / Excel，确认每列类型后建库并打开。
 * children 接收打开选择框的函数，用于挂在「新建数据库」菜单上；拖放落点包住整个列表。
 */
export function ImportDatabaseFromFile({
  onCreated,
  children,
}: {
  onCreated(created: DatabaseItem): void;
  children(pick: () => void): ReactNode;
}) {
  const { t } = useDatabasesI18n();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<ImportFile | null>(null);
  const [dragging, setDragging] = useState(false);

  const read = (task: Promise<ImportFile | null>, unsupported?: boolean) =>
    task
      .then(result => {
        if (result) setFile(result);
        else if (unsupported) toast.error(t("view.import.unsupported"));
      })
      .catch(error => {
        console.error("读取导入文件失败:", error);
        toast.error(error instanceof Error ? error.message : t("view.import.readFailed"));
      });

  const create = async (database: ImportedDatabase) => {
    try {
      const created = await createDatabaseItem({
        title: database.title,
        initialData: { columns: database.columns, rows: database.rows },
      });
      void queryClient.invalidateQueries({ queryKey: ["databases"] });
      setFile(null);
      onCreated(created);
    } catch (error) {
      console.error("从文件新建数据库失败:", error);
      toast.error(t("view.import.createFailed"));
    }
  };

  return (
    <div
      className="relative flex h-full min-h-0 w-full flex-col"
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={event => {
        const [dropped] = Array.from(event.dataTransfer.files);
        if (!dropped) return;
        event.preventDefault();
        setDragging(false);
        void read(readDroppedTableFile(dropped), true);
      }}
    >
      {children(() => void read(pickTableFile()))}
      {dragging && (
        <div className="border-accent bg-surface/95 pointer-events-none absolute inset-4 z-40 grid place-items-center rounded-xl border-[1.5px] border-dashed">
          <div className="text-center">
            <div className="text-ink-1 font-medium">{t("view.import.dropTitle")}</div>
            <div className="text-ink-3 text-tau-meta mt-1">{t("view.import.dropHint")}</div>
          </div>
        </div>
      )}
      {file && (
        <ImportNewDatabaseDialog file={file} onCancel={() => setFile(null)} onCreate={create} />
      )}
    </div>
  );
}
