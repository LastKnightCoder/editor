import { useRef, useState } from "react";
import { Copy, FileDown, FileUp, FileSpreadsheet, MoreHorizontal } from "lucide-react";
import { Button, Checkbox, Menu, Popover, toast, cn } from "@tau/ui";
import { useDatabaseStore } from "../../hooks";
import { useDataTransferHost, type ExportFormat, type ImportFile } from "../../DataTransferHostContext";
import type PluginManager from "../../PluginManager";
import { useDatabaseI18n } from "../../i18n";
import { serializeCells } from "../../core/clipboard";
import { exportData, type ExportScope } from "./exportRows";

/** 写入系统剪贴板：制表符文本与 HTML 表格 */
async function writeClipboard(text: string, html: string) {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html], { type: "text/html" }),
      }),
    ]);
    return;
  }
  await navigator.clipboard.writeText(text);
}

/**
 * 工具栏最右的「⋯」：导入 CSV 或 Excel、导出、复制整个视图。
 * 导入与导出需要宿主提供文件能力，复制整个视图总是可用。
 */
const DataMenu = ({
  pluginManager,
  readonly,
  allowImport,
  onImport,
}: {
  pluginManager: PluginManager;
  readonly: boolean;
  allowImport: boolean;
  onImport(file: ImportFile): void;
}) => {
  const { t } = useDatabaseI18n();
  const host = useDataTransferHost();
  const store = useDatabaseStore();
  const viewName = useDatabaseStore(state => state.views.find(view => view.id === state.activeViewId)?.name);
  const rowCount = useDatabaseStore(state => state.projection.rows.length);
  const totalRows = useDatabaseStore(state => state.rows.length);
  const visibleColumns = useDatabaseStore(state => state.projection.columnIds.length);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [scope, setScope] = useState<ExportScope>("view");
  const [visibleOnly, setVisibleOnly] = useState(true);
  const [busy, setBusy] = useState(false);
  const canImport = Boolean(host?.pickFile) && !readonly && allowImport;
  const canExport = Boolean(host?.saveExport);
  const title = [host?.title, viewName].filter(Boolean).join(" · ") || t("export.defaultName");

  const copy = async (exportScope: ExportScope, onlyVisible: boolean) => {
    const data = exportData(store, pluginManager, exportScope, onlyVisible);
    const { text, html } = serializeCells([data.headers, ...data.rows]);
    try {
      await writeClipboard(text, html);
      toast.success(t("export.copied", { count: data.rows.length }));
    } catch (error) {
      console.error("复制表格失败:", error);
      toast.error(t("export.copyFailed"));
    }
  };

  const save = async () => {
    if (!host?.saveExport) return;
    setBusy(true);
    try {
      const data = exportData(store, pluginManager, scope, visibleOnly);
      await host.saveExport({ format, fileName: title, ...data });
      setExportOpen(false);
    } catch (error) {
      console.error("导出表格失败:", error);
      toast.error(t("export.failed"));
    } finally {
      setBusy(false);
    }
  };

  const pick = async () => {
    try {
      const file = await host?.pickFile?.();
      if (file) onImport(file);
    } catch (error) {
      console.error("读取导入文件失败:", error);
      toast.error(t("import.readFailed"));
    }
  };

  return (
    <>
      <Menu
        align="end"
        trigger={
          <button
            ref={buttonRef}
            type="button"
            aria-label={t("dataMenu.label")}
            className="text-ink-3 hover:bg-hover hover:text-ink-1 grid size-7 shrink-0 place-items-center rounded-[8px] transition-colors"
          >
            <MoreHorizontal className="size-[15px]" strokeWidth={1.75} />
          </button>
        }
      >
        {canImport && (
          <Menu.Item icon={<FileUp />} onSelect={() => void pick()}>
            {t("dataMenu.import")}
          </Menu.Item>
        )}
        {canExport && (
          <Menu.Item
            icon={<FileDown />}
            onSelect={() => requestAnimationFrame(() => setExportOpen(true))}
          >
            {t("dataMenu.export")}
          </Menu.Item>
        )}
        <Menu.Item icon={<Copy />} onSelect={() => void copy("view", true)}>
          {t("dataMenu.copyView")}
        </Menu.Item>
      </Menu>
      <Popover
        anchor={buttonRef.current}
        open={exportOpen}
        onOpenChange={setExportOpen}
        placement="bottom-end"
        arrow={false}
        className="w-[360px] p-3.5"
      >
        <h5 className="text-tau-body text-ink-1 mb-2.5 font-semibold">
          {t("export.title", { name: title })}
        </h5>
        <span className="text-ink-2 text-tau-meta font-medium">{t("export.format")}</span>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          {(["csv", "xlsx"] as const).map(item => (
            <button
              key={item}
              type="button"
              onClick={() => setFormat(item)}
              className={cn(
                "rounded-[10px] px-3 py-2 text-left ring-inset",
                format === item ? "ring-accent ring-[1.5px]" : "ring-line-1 ring-1"
              )}
            >
              <span className="text-ink-1 flex items-center gap-2 font-medium">
                <FileSpreadsheet className={cn("size-4", item === "csv" ? "text-tag-2" : "text-tag-1")} />
                {item === "csv" ? "CSV" : "Excel"}
              </span>
              <span className="text-ink-3 text-tau-meta">
                {t(item === "csv" ? "export.csvHint" : "export.xlsxHint")}
              </span>
            </button>
          ))}
        </div>
        <span className="text-ink-2 text-tau-meta mt-3 block font-medium">{t("export.scope")}</span>
        {(
          [
            ["view", t("export.scopeView"), rowCount],
            ["all", t("export.scopeAll"), totalRows],
          ] as const
        ).map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            onClick={() => setScope(id)}
            className="text-ink-1 flex h-8 w-full items-center gap-2 text-left"
          >
            <span
              className={cn(
                "size-[15px] shrink-0 rounded-full ring-inset",
                scope === id ? "ring-accent ring-[4.5px]" : "ring-line-1 ring-[1.5px]"
              )}
            />
            {label}
            <span className="text-ink-3 ml-auto font-mono text-[12px]">
              {t("export.rows", { count })}
            </span>
          </button>
        ))}
        <div className="mt-2">
          <Checkbox
            checked={visibleOnly}
            onChange={event => setVisibleOnly(event.target.checked)}
            label={t("export.visibleOnly", { count: visibleColumns })}
          />
        </div>
        <div className="mt-3.5 flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            className="flex-1"
            onClick={() => void copy(scope, visibleOnly)}
          >
            <Copy className="size-3.5" />
            {t("export.copy")}
          </Button>
          <Button variant="primary" size="sm" className="flex-1" disabled={busy} onClick={() => void save()}>
            {t("export.save")}
          </Button>
        </div>
      </Popover>
    </>
  );
};

export default DataMenu;
