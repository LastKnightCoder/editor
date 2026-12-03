import { useEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { toast } from "@tau/ui";
import { getDatabaseItem } from "@/commands/database-item";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { openPage } from "@/services/page-navigation";
import useSettingStore from "@/stores/useSettingStore";
import { useDataTableToolI18n } from "./data-table.i18n";

const commands = { getDatabaseItem };

export default function DataTableOpenButton({
  databaseName,
  itemId,
  tableId,
  query = false,
}: {
  databaseName?: string;
  itemId: number;
  tableId?: number | null;
  query?: boolean;
}) {
  const { t } = useDataTableToolI18n();
  const [busy, setBusy] = useState(false);
  const lifetime = useRef({ active: false });
  useEffect(() => {
    const token = { active: true };
    lifetime.current = token;
    setBusy(false);
    return () => {
      token.active = false;
    };
  }, [databaseName, itemId, tableId]);

  const open = async () => {
    const token = lifetime.current;
    const active = () => useSettingStore.getState().setting.database.active.replace(/\.db$/, "");
    if (!databaseName || active() !== databaseName.replace(/\.db$/, "")) {
      toast.error(t("open.otherLibrary"));
      return;
    }
    const connectionId = getDatabaseConnection(databaseName)?.connectionId;
    const isCurrent = () =>
      token.active &&
      active() === databaseName.replace(/\.db$/, "") &&
      getDatabaseConnection(databaseName)?.connectionId === connectionId;
    setBusy(true);
    try {
      const bound = bindDatabaseCommands(commands, { databaseName, connectionId });
      const item = await bound.getDatabaseItem(itemId);
      if (!isCurrent()) return;
      if (!item || (tableId != null && item.dataTableId !== tableId)) {
        toast.error(t("open.unavailable"));
        return;
      }
      openPage("database-detail", { id: item.id });
    } catch {
      if (isCurrent()) toast.error(t("open.failed"));
    } finally {
      if (token.active) setBusy(false);
    }
  };

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void open()}
      className="bg-accent-soft/70 text-accent-text hover:bg-accent-soft ml-auto inline-flex h-6 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[11.5px] font-medium transition-colors disabled:cursor-wait"
    >
      <span>{t(query ? "query.open" : "table.open")}</span>
      <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
    </button>
  );
}
