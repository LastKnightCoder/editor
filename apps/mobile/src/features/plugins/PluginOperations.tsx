import { pluginControlsTranslator, usePluginControlsI18n } from "./controls.i18n";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MobileDataAdapter } from "../../app/plugins/data";
import { cn } from "@tau/ui";
import { toast } from "../../components/toast";
const t = pluginControlsTranslator.t;

export function PluginOperations({
  data,
  pluginId,
  database,
}: {
  data: MobileDataAdapter;
  pluginId: string;
  database: string;
}) {
  usePluginControlsI18n();
  const client = useQueryClient();
  const key = ["plugin-operations", database, pluginId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => data.operations(pluginId),
    refetchOnWindowFocus: true,
  });

  if (!query.error && query.data?.length === 0) {
    return (
      <section className="border-line-2 flex items-center justify-between gap-3 border-t pt-4 text-[13px]">
        <h3 className="text-ink-1 font-bold">{t("operations.recentSevenDays")}</h3>
        <span className="text-ink-3 text-[12.5px]">{t("operations.empty")}</span>
      </section>
    );
  }

  return (
    <section className="border-line-2 flex flex-col gap-2 border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-ink-1 text-[13px] font-bold">{t("operations.recentSevenDays")}</h3>
      </div>
      {query.error && (
        <p role="alert" className="text-danger text-[12.5px]">
          {String(query.error)}
        </p>
      )}
      {query.data && query.data.length > 0 && (
        <div className="divide-line-2 flex flex-col divide-y">
          {query.data.map(operation => {
            const done = !!operation.restoredAt;
            const disabled = done || operation.pending;
            return (
              <div key={operation.id} className="flex items-center justify-between gap-3 py-2.5">
                <span className="text-ink-1 min-w-0 truncate text-[13px] font-medium">
                  {operation.title || t("common.noTitleContent")}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    void data
                      .restore(pluginId, operation.id)
                      .then(() => client.invalidateQueries({ queryKey: key }))
                      .catch(error => toast.error(String(error)))
                  }
                  className={cn(
                    "shrink-0 rounded-[9px] px-3 py-1.5 text-[12px] font-semibold transition-opacity active:opacity-80",
                    disabled ? "text-ink-3" : "bg-accent-soft text-accent-text"
                  )}
                >
                  {operation.pending
                    ? t("common.pending")
                    : done
                      ? t("operations.restored")
                      : t("common.restore")}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
