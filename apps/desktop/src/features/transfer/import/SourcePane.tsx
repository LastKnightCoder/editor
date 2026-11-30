/**
 * 选来源：拖放区 + 两个本地选择按钮；在线服务两行入口；可折叠的格式清单（来自导入器注册表）。
 */

import { useEffect, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import { ChevronRight, FileText, FolderOpen, Import } from "lucide-react";
import { Button, cn, toast } from "@tau/ui";
import { selectFile } from "@/commands";
import { getImporters, subscribeImporters } from "@/services/content-importers";
import type { OnlineImportProvider } from "../../../../shared/content-import-online";
import { readDropSource } from "./dropSource";
import { useImportText } from "./useImportText";

const ONLINE: Array<{ provider: OnlineImportProvider; name: string; mark: string }> = [
  { provider: "airtable", name: "Airtable", mark: "A" },
  { provider: "notion", name: "Notion", mark: "N" },
];

const isOnlineImporter = (id: string) => ONLINE.some(item => id === `tau:${item.provider}-api`);

export function useLocalImporters() {
  const importers = useSyncExternalStore(subscribeImporters, getImporters);
  return importers.filter(importer => !isOnlineImporter(importer.id));
}

export function importerName(id: string, name: string, generic: string) {
  return id === "tau:generic" ? generic : name;
}

export function SourcePane({
  onPick,
  onConnect,
  error,
}: {
  onPick: (input: string | readonly string[]) => void;
  onConnect: (provider: OnlineImportProvider) => void;
  error?: string;
}) {
  const { t } = useImportText();
  const importers = useLocalImporters();
  const [hot, setHot] = useState(false);
  const mounted = useRef(true);
  const choosing = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++choosing.current;
    };
  }, []);

  const pick = async (kind: "folder" | "files") => {
    const id = ++choosing.current;
    const extensions = [...new Set(importers.flatMap(importer => importer.extensions))];
    const paths = await selectFile(
      kind === "folder"
        ? { properties: ["openDirectory"] }
        : {
            properties: ["openFile", "multiSelections"],
            filters: [{ name: "Import", extensions: [...extensions, "zip", "textpack"] }],
          }
    ).catch(() => null);
    if (!mounted.current || id !== choosing.current || !paths?.length) return;
    onPick(kind === "files" && paths.length > 1 ? paths : paths[0]);
  };

  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setHot(false);
    const id = ++choosing.current;
    const result = await readDropSource([...event.dataTransfer.files]).catch(error => {
      if (mounted.current && id === choosing.current) {
        console.warn("[transfer] 读取拖入来源失败", error);
        toast.error(t("scan.failedHint"));
      }
      return null;
    });
    if (!mounted.current || id !== choosing.current || !result) return;
    if (result.kind === "ok") onPick(result.input);
    else if (result.kind === "mixed") toast.info(t("source.dropMixed"));
    else toast.info(t("drop.unsupported"));
  };

  return (
    <div className="flex min-h-0 flex-col gap-[18px] overflow-y-auto px-[22px] pt-1.5 pb-2">
      <div
        onDragOver={event => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setHot(true);
        }}
        onDragLeave={() => setHot(false)}
        onDrop={event => void onDrop(event)}
        className={cn(
          "rounded-tau-md flex flex-col items-center gap-3 border-[1.5px] border-dashed px-6 py-[22px] text-center",
          "ease-tau-out transition-[background,border-color] duration-150",
          hot ? "border-accent bg-accent-soft" : "border-line-1 bg-hover"
        )}
      >
        <Import className="text-ink-2 size-[26px]" strokeWidth={1.5} />
        <div>
          <div className="text-ink-1 text-[15px] font-semibold">
            {t(hot ? "source.dropHot" : "source.dropTitle")}
          </div>
          <div className="text-ink-3 text-tau-meta">{t("source.dropHint")}</div>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button icon={FolderOpen} onClick={() => void pick("folder")}>
            {t("source.folder")}
          </Button>
          <Button icon={FileText} onClick={() => void pick("files")}>
            {t("source.files")}
          </Button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="bg-danger-soft text-ink-1 text-tau-meta rounded-[10px] px-3 py-2"
        >
          {error}
        </p>
      )}

      <section aria-labelledby="import-online-title">
        <h3 id="import-online-title" className="text-ink-2 text-tau-body mb-1.5 font-semibold">
          {t("source.online")}
        </h3>
        <div className="flex flex-col">
          {ONLINE.map(item => (
            <button
              key={item.provider}
              type="button"
              onClick={() => {
                ++choosing.current;
                onConnect(item.provider);
              }}
              className="hover:bg-hover flex w-full items-center gap-3 rounded-[9px] px-2.5 py-2 text-left outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
            >
              <span
                aria-hidden
                className="bg-surface-hover text-ink-2 grid size-7 shrink-0 place-items-center rounded-[7px] text-[13px] font-bold"
              >
                {item.mark}
              </span>
              <span className="min-w-0 flex-1">
                <span className="text-ink-1 block font-semibold">{item.name}</span>
                <span className="text-ink-3 text-tau-meta block">
                  {t(item.provider === "airtable" ? "source.airtableHint" : "source.notionHint")}
                </span>
              </span>
              <ChevronRight className="text-ink-3 size-4" strokeWidth={1.75} />
            </button>
          ))}
        </div>
      </section>

      <details className="group">
        <summary className="text-ink-2 text-tau-body flex cursor-pointer items-baseline gap-2 font-semibold outline-none focus-visible:shadow-[var(--tau-focus-ring)]">
          {t("source.formats")}
          <span className="text-ink-3 text-tau-meta font-normal">{t("source.formatsHint")}</span>
        </summary>
        {importers.length ? (
          <ul className="text-ink-2 text-tau-meta mt-1.5 columns-3 gap-6 px-2.5">
            {importers.map(importer => (
              <li key={importer.id} className="break-inside-avoid py-0.5">
                {importerName(importer.id, importer.name, t("format.generic"))}
                {importer.owner !== "tau" && (
                  <span className="text-ink-3 ml-1">· {t("source.plugin")}</span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-3 text-tau-meta mt-1.5 px-2.5">{t("source.noImporter")}</p>
        )}
        <p className="text-ink-3 text-tau-meta mt-1.5 px-2.5">{t("source.pluginHint")}</p>
      </details>
    </div>
  );
}
