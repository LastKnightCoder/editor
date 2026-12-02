/** 本机数据库的位置、创建与清单管理；移出列表保留磁盘中的资料。 */

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Database, Ellipsis, FolderOpen, FolderSearch, Info, ListX, Plus } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogBody,
  IconButton,
  Menu,
  ROW_DIVIDER,
  toast,
} from "@tau/ui";
import useSettingStore from "@/stores/useSettingStore";
import { useSettingsStore } from "@/app/settingsStore";
import {
  detachLibrary,
  openLibraryDirectory,
  readLibraryCatalog,
  readLibraryMoves,
} from "@/commands/library-storage";
import { selectFile, showInFolder } from "@/commands/file";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { CreateLibraryForm } from "@/features/library-storage/CreateLibraryForm";
import {
  activateLibrary,
  LIBRARY_CATALOG_QUERY,
  LIBRARY_MOVES_QUERY,
  useLibraryMoveDialogs,
} from "@/features/library-storage/catalog";
import { useLibraryStorageI18n } from "@/features/library-storage/i18n";
import { isDialogCancel, libraryFailure } from "@/features/library-storage/errors";
import {
  lastMoveOf,
  libraryDisplayName,
  locationPath,
  moveOutcome,
  retainedFilesOf,
} from "@/features/library-storage/move-state";
import { Banner, PathText } from "@/features/library-storage/parts";
import { SettingsGroup } from "../components/SettingsGroup";

export function LocalDatabasePanel() {
  const { t } = useLibraryStorageI18n();
  const queryClient = useQueryClient();
  const active = useSettingStore(s => s.setting.database.active);
  const openDialog = useLibraryMoveDialogs(s => s.open);
  const [createOpen, setCreateOpen] = useState(false);
  const [detachTarget, setDetachTarget] = useState<LibraryLocation | null>(null);
  const [keptOpen, setKeptOpen] = useState(false);

  const { data: catalog } = useQuery({
    queryKey: LIBRARY_CATALOG_QUERY,
    queryFn: readLibraryCatalog,
    retry: false,
    staleTime: Infinity,
  });
  const moves = useQuery({
    queryKey: LIBRARY_MOVES_QUERY,
    queryFn: readLibraryMoves,
    retry: false,
    refetchInterval: 1500,
  });
  const current = catalog?.libraries.find(item => item.name === active);
  const others = catalog?.libraries.filter(item => item.name !== active) ?? [];
  const lastMove = lastMoveOf(moves.data, active);
  const outcome = lastMove ? moveOutcome(lastMove) : null;
  const retained = outcome === "done" ? retainedFilesOf(moves.data, active) : [];

  const refreshCatalog = async () => {
    const refreshed = await readLibraryCatalog();
    queryClient.setQueryData(LIBRARY_CATALOG_QUERY, refreshed);
    return refreshed;
  };
  const switchTo = (location: LibraryLocation) => {
    if (catalog) activateLibrary(location, catalog);
  };
  const openExisting = async () => {
    try {
      const chosen = await selectFile({ properties: ["openDirectory"] });
      if (!chosen?.[0]) return;
      const location = await openLibraryDirectory(chosen[0]);
      activateLibrary(location, await refreshCatalog());
    } catch (error) {
      if (!isDialogCancel(error))
        toast.error(t("open.wrong") + " " + libraryFailure(error).message);
    }
  };
  const detach = async () => {
    const target = detachTarget;
    if (!target || target.name === active) return;
    try {
      await detachLibrary(target.name, target.locationId);
      activateLibrary(current ?? target, await refreshCatalog());
      setDetachTarget(null);
      toast.success(t("detach.done"));
    } catch (error) {
      toast.error(t("detach.failed", { reason: libraryFailure(error).message }));
    }
  };
  const openModelSettings = () => useSettingsStore.getState().setSection("voice");

  const banner =
    outcome === "notSwitched" ? (
      <Banner
        tone="danger"
        className="mb-4"
        actions={
          <>
            <Button size="sm" onClick={() => openDialog("result")}>
              {t("database.viewReason")}
            </Button>
            <Button size="sm" variant="primary" onClick={() => openDialog("move")}>
              {t("database.retryShort")}
            </Button>
          </>
        }
      >
        <b>{t("database.failBefore")}</b>
        <br />
        {t("database.failBeforeBody", { path: lastMove?.sourceRoot ?? "" })}
      </Banner>
    ) : outcome === "switched" ? (
      <Banner
        tone="warn"
        className="mb-4"
        actions={
          <Button size="sm" variant="primary" onClick={() => openDialog("result")}>
            {t("database.finish")}
          </Button>
        }
      >
        <b>{t("database.failAfter")}</b>
        <br />
        {t("database.failAfterBody")}
      </Banner>
    ) : null;

  return (
    <>
      {banner}
      <SettingsGroup title={t("database.heading")}>
        {current ? (
          <div className="@container px-3 pt-3.5 pb-3">
            <div className="grid grid-cols-[32px_minmax(0,1fr)] items-start gap-x-3 gap-y-1 @[560px]:grid-cols-[32px_minmax(0,1fr)_auto]">
              <span className="rounded-tau-sm bg-accent-soft text-accent-text grid size-8 place-items-center">
                <Database size={15} strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <div className="text-tau-body-lg text-ink-1 flex flex-wrap items-center gap-2 font-semibold">
                  {libraryDisplayName(current.name)}
                  <Pill accent>{t("database.using")}</Pill>
                  <Pill>{t("database.localOnly")}</Pill>
                </div>
                <div className="mt-0.5 leading-[1.55]" title={locationPath(current)}>
                  <PathText path={locationPath(current)} />
                </div>
              </div>
              <div className="col-start-2 row-start-3 mt-1.5 flex items-center gap-1.5 @[560px]:col-start-3 @[560px]:row-start-1 @[560px]:mt-0">
                <Button
                  variant="ghost"
                  icon={FolderOpen}
                  onClick={() => void showInFolder(locationPath(current))}
                >
                  {t("action.openFolder")}
                </Button>
                {outcome === "switched" ? (
                  <Button onClick={() => openDialog("result")}>{t("database.finish")}</Button>
                ) : (
                  <Button onClick={() => openDialog("move")}>
                    {outcome === "notSwitched" ? t("database.retryShort") : t("move.change")}
                  </Button>
                )}
              </div>
              <dl className="text-tau-sm text-ink-2 col-start-2 mt-1 grid gap-0.5 @[560px]:col-span-2">
                <Fact label={t("database.contains")}>{t("database.containsValue")}</Fact>
                <Fact label={t("database.models")}>
                  {t("database.modelsValue")} ·{" "}
                  <button
                    type="button"
                    className="text-accent-text whitespace-nowrap hover:underline"
                    onClick={openModelSettings}
                  >
                    {t("database.modelsLink")}
                  </button>
                </Fact>
                <Fact label={t("database.outside")}>{t("database.outsideValue")}</Fact>
              </dl>
              {retained.length > 0 && (
                <div className="text-tau-sm text-ink-2 col-start-2 mt-1.5 flex items-start gap-2 @[560px]:col-span-2">
                  <Info size={14} strokeWidth={1.75} className="text-ink-3 mt-[3px] flex-none" />
                  <div className="min-w-0">
                    {t("database.retained", {
                      count: retained.length,
                      name: libraryDisplayName(current.name),
                    })}{" "}
                    <button
                      type="button"
                      aria-expanded={keptOpen}
                      className="text-accent-text whitespace-nowrap hover:underline"
                      onClick={() => setKeptOpen(value => !value)}
                    >
                      {keptOpen ? t("database.retainedHide") : t("database.retainedShow")}
                    </button>
                    {keptOpen && (
                      <ul className="mt-1.5 grid gap-0.5">
                        {retained.map(path => (
                          <li key={path}>
                            <PathText path={path} className="text-[12px]" />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-ink-2 px-3 py-4">{active}</div>
        )}
      </SettingsGroup>

      <SettingsGroup
        title={t("database.list")}
        action={
          <>
            <Button
              size="sm"
              variant="ghost"
              icon={FolderSearch}
              onClick={() => void openExisting()}
            >
              {t("action.openShort")}
            </Button>
            <Button size="sm" icon={Plus} onClick={() => setCreateOpen(true)}>
              {t("action.new")}
            </Button>
          </>
        }
      >
        {current && <LibraryRow location={current} current />}
        {others.map(location => (
          <LibraryRow
            key={location.name}
            location={location}
            onSwitch={() => switchTo(location)}
            onDetach={() => setDetachTarget(location)}
          />
        ))}
      </SettingsGroup>
      <p className="text-tau-meta text-ink-2 -mt-4 mb-7 flex items-start gap-2 px-1">
        <Info size={14} strokeWidth={1.75} className="text-ink-3 mt-[2px] flex-none" />
        <span className="min-w-0">{t("database.foot")}</span>
      </p>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title={t("create.dialogTitle")}
        subtitle={t("create.dialogSubtitle")}
        width={560}
      >
        <DialogBody>
          {catalog && (
            <CreateLibraryForm
              inDialog
              defaultParent={catalog.defaultParent}
              names={catalog.libraries.map(item => item.name)}
              onCancel={() => setCreateOpen(false)}
              onCreated={async location => {
                activateLibrary(location, await refreshCatalog());
                setCreateOpen(false);
              }}
            />
          )}
        </DialogBody>
      </Dialog>

      <ConfirmDialog
        open={detachTarget !== null}
        onOpenChange={open => {
          if (!open) setDetachTarget(null);
        }}
        title={t("detach.title", {
          name: detachTarget ? libraryDisplayName(detachTarget.name) : "",
        })}
        description={
          <>
            <p className="mb-2.5">{t("detach.description")}</p>
            {detachTarget && <PathText path={locationPath(detachTarget)} />}
          </>
        }
        impact={t("detach.subtitle")}
        confirmText={t("detach.action")}
        onConfirm={detach}
      />
    </>
  );
}

function LibraryRow({
  location,
  current = false,
  onSwitch,
  onDetach,
}: {
  location: LibraryLocation;
  current?: boolean;
  onSwitch?: () => void;
  onDetach?: () => void;
}) {
  const { t } = useLibraryStorageI18n();
  const name = libraryDisplayName(location.name);
  const path = locationPath(location);
  return (
    <div className={clsx("rounded-tau-sm flex items-center gap-3 px-3 py-2.5", ROW_DIVIDER)}>
      <span
        className={clsx(
          "rounded-tau-sm grid size-8 shrink-0 place-items-center",
          current ? "bg-accent-soft text-accent-text" : "bg-hover text-ink-2"
        )}
      >
        <Database size={15} strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-tau-body text-ink-1 flex items-center gap-2 font-semibold">
          <span className="truncate">{name}</span>
          {current && <Pill accent>{t("database.using")}</Pill>}
          {location.layout === "legacy" && <Pill>{t("database.legacy")}</Pill>}
        </div>
        <div className="text-tau-meta text-ink-3 font-tau-mono truncate" title={path}>
          {path}
        </div>
      </div>
      {!current && (
        <div className="flex flex-none items-center gap-1">
          <Button size="sm" onClick={onSwitch}>
            {t("action.switch")}
          </Button>
          <Menu
            align="end"
            trigger={
              <IconButton aria-label={t("action.more", { name })}>
                <Ellipsis size={16} strokeWidth={1.75} />
              </IconButton>
            }
          >
            <Menu.Item
              icon={<FolderOpen size={16} strokeWidth={1.75} />}
              onSelect={() => void showInFolder(path)}
            >
              {t("action.showInFolder")}
            </Menu.Item>
            <Menu.Separator />
            <Menu.Item icon={<ListX size={16} strokeWidth={1.75} />} onSelect={onDetach}>
              {t("detach.menu")}
            </Menu.Item>
          </Menu>
        </div>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="text-ink-3 flex-none">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Pill({ accent = false, children }: { accent?: boolean; children: ReactNode }) {
  return (
    <span
      className={clsx(
        "text-tau-micro rounded-full px-2 font-normal",
        accent ? "bg-accent-soft text-accent-text" : "bg-hover text-ink-2"
      )}
    >
      {children}
    </span>
  );
}
