import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Database, FolderSearch, RotateCcw } from "lucide-react";
import { Button } from "@tau/ui";
import { readLibraryCatalog, relocateLibraryDirectory } from "@/commands/library-storage";
import { pathExists, selectFile } from "@/commands/file";
import type { LibraryCatalogSnapshot, LibraryLocation } from "@/commands/contracts/library-storage";
import useSettingStore from "@/stores/useSettingStore";
import { LIBRARY_CATALOG_QUERY, activateLibrary } from "./catalog";
import { useLibraryStorageI18n } from "./i18n";
import { isDialogCancel, libraryFailure, type LibraryFailure } from "./errors";
import { joinDirectory, libraryDisplayName, locationPath, parentDirectory } from "./move-state";
import { Banner, GateFrame, GateHeading, RawError, Route } from "./parts";
import { CreateLibraryForm } from "./CreateLibraryForm";

const MISSING_QUERY = ["library-storage", "missing"] as const;

/**
 * 数据库连接失败时先看文件还在不在：找不到就显示「位置不可用」页，其他失败沿用调用方的通用失败页。
 * 上级文件夹还在时多半是用户删掉了库，新建放在最前；上级也不在时多半是磁盘没接，重试放在最前。
 */
export function LibraryUnavailable({
  onRetry,
  onEnterAnyway,
  enterAnywayDisabled,
  children,
}: {
  onRetry(): void;
  onEnterAnyway(): void;
  enterAnywayDisabled: boolean;
  children: ReactNode;
}) {
  const active = useSettingStore(state => state.setting.database.active);
  const catalog = useQuery({
    queryKey: LIBRARY_CATALOG_QUERY,
    queryFn: readLibraryCatalog,
    retry: false,
    staleTime: Infinity,
  });
  const location = catalog.data?.libraries.find(item => item.name === active);
  const probe = useQuery({
    queryKey: [...MISSING_QUERY, location?.locationId],
    queryFn: async () => {
      if (!location || (await pathExists(joinDirectory(location.root, location.name)))) return null;
      const driveOffline =
        location.layout === "directory" && !(await pathExists(parentDirectory(location.root)));
      return { driveOffline };
    },
    enabled: Boolean(location),
    retry: false,
    gcTime: 0,
  });
  if (!location || !catalog.data || !probe.data) return children;
  return (
    <UnavailablePage
      location={location}
      catalog={catalog.data}
      driveOffline={probe.data.driveOffline}
      onRetry={onRetry}
      onEnterAnyway={onEnterAnyway}
      enterAnywayDisabled={enterAnywayDisabled}
    />
  );
}

/** 盘符或 /Volumes 下的卷名，认不出时退回上级文件夹。 */
function volumeOf(path: string): string {
  const windows = /^[a-z]:/i.exec(path);
  if (windows) return windows[0].toUpperCase();
  const mac = /^\/Volumes\/([^/]+)/.exec(path);
  return mac ? mac[1] : parentDirectory(path);
}

function UnavailablePage({
  location,
  catalog,
  driveOffline,
  onRetry,
  onEnterAnyway,
  enterAnywayDisabled,
}: {
  location: LibraryLocation;
  catalog: LibraryCatalogSnapshot;
  driveOffline: boolean;
  onRetry(): void;
  onEnterAnyway(): void;
  enterAnywayDisabled: boolean;
}) {
  const { t } = useLibraryStorageI18n();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [folded, setFolded] = useState(true);
  const [failure, setFailure] = useState<LibraryFailure | null>(null);
  const name = libraryDisplayName(location.name);
  const legacy = location.layout === "legacy";
  const where = locationPath(location);
  const others = catalog.libraries.filter(item => item.name !== location.name);

  const retry = () => {
    void queryClient.invalidateQueries({ queryKey: MISSING_QUERY });
    onRetry();
  };
  const relocate = async () => {
    setFailure(null);
    try {
      const chosen = await selectFile({ properties: ["openDirectory"] });
      if (!chosen?.[0]) return;
      setBusy(true);
      await relocateLibraryDirectory(location.name, location.locationId, chosen[0]);
      queryClient.setQueryData(LIBRARY_CATALOG_QUERY, await readLibraryCatalog());
      retry();
    } catch (error) {
      if (!isDialogCancel(error)) {
        setFailure(libraryFailure(error));
        if (!driveOffline) setFolded(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const createForm = (
    <CreateLibraryForm
      defaultName={name}
      defaultParent={
        driveOffline || legacy ? catalog.defaultParent : parentDirectory(location.root)
      }
      names={others.map(item => item.name)}
      replaces={{ name: location.name, locationId: location.locationId }}
      footnote={
        legacy
          ? t("offline.replaceNote", { name })
          : `${t("offline.replaceNote", { name })}${t("offline.replaceRestore")}`
      }
      onCreated={async opened => {
        const refreshed = await readLibraryCatalog();
        queryClient.setQueryData(LIBRARY_CATALOG_QUERY, refreshed);
        activateLibrary(opened, refreshed);
        // 同名重建时当前库名不变，壳层不会重新挂载，需要主动重连。
        if (opened.name === location.name) retry();
      }}
    />
  );
  const lastSeen = (
    <Route
      rows={[
        {
          label: t("offline.last"),
          path: where,
          trailing: (
            <span className="text-tau-micro bg-warn-soft text-warn rounded-full px-2 py-0.5">
              {t("offline.unreachable")}
            </span>
          ),
        },
      ]}
    />
  );
  const failureBanner = failure && (
    <Banner tone="danger" className="mt-3">
      {failure.code === "identity-mismatch" ? (
        <>
          <b>{t("offline.mismatch", { name })}</b>
          {t("offline.mismatchBody")}
        </>
      ) : (
        t("open.wrong")
      )}
      <RawError>{failure.message}</RawError>
    </Banner>
  );
  const switchRow = others.length > 0 && (
    <div className="text-tau-meta text-ink-2 mt-3.5 flex flex-wrap items-center gap-1.5">
      <span>{t("offline.others")}</span>
      {others.map(item => (
        <Button
          key={item.name}
          size="sm"
          icon={Database}
          disabled={busy}
          onClick={() => activateLibrary(item, catalog)}
        >
          {libraryDisplayName(item.name)}
        </Button>
      ))}
    </div>
  );
  const relocateLabel = driveOffline ? t("offline.driveRelocate") : t("offline.relocateAction");

  return (
    <GateFrame>
      {driveOffline ? (
        <>
          <GateHeading
            title={t("offline.driveTitle", { name })}
            lead={t("offline.driveLead", { drive: volumeOf(where) })}
          />
          {lastSeen}
          {failureBanner}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              icon={FolderSearch}
              loading={busy}
              onClick={() => void relocate()}
            >
              {relocateLabel}
            </Button>
            <span className="flex-1" />
            <Button variant="primary" icon={RotateCcw} disabled={busy} onClick={retry}>
              {t("offline.driveRetry")}
            </Button>
          </div>
          {switchRow}
          <Fold
            title={t("offline.notNeeded")}
            hint={t("offline.notNeededHint")}
            open={!folded}
            onToggle={() => setFolded(value => !value)}
          >
            {createForm}
          </Fold>
        </>
      ) : (
        <>
          <GateHeading
            title={t("offline.title", { name })}
            lead={t(legacy ? "offline.leadLegacy" : "offline.lead")}
          />
          <div className="rounded-tau-md bg-surface shadow-card px-4.5 pt-4 pb-3.5">
            {createForm}
          </div>
          {switchRow}
          <Fold
            title={t("offline.stillThere")}
            hint={t(legacy ? "offline.stillThereHintLegacy" : "offline.stillThereHint")}
            open={!folded}
            onToggle={() => setFolded(value => !value)}
          >
            {lastSeen}
            {failureBanner}
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Button icon={RotateCcw} disabled={busy} onClick={retry}>
                {t("offline.retryAction")}
              </Button>
              {!legacy && (
                <Button icon={FolderSearch} loading={busy} onClick={() => void relocate()}>
                  {relocateLabel}
                </Button>
              )}
            </div>
            {legacy && <p className="text-tau-meta text-ink-3 mt-2">{t("offline.legacyNote")}</p>}
          </Fold>
        </>
      )}
      <p className="mt-5">
        <button
          type="button"
          disabled={enterAnywayDisabled}
          className="text-tau-meta text-ink-3 underline disabled:opacity-50"
          onClick={onEnterAnyway}
        >
          {t("offline.enterAnyway")}
        </button>
      </p>
    </GateFrame>
  );
}

/** 次要的处理方式收在页尾，点标题展开。 */
function Fold({
  title,
  hint,
  open,
  onToggle,
  children,
}: {
  title: string;
  hint: string;
  open: boolean;
  onToggle(): void;
  children: ReactNode;
}) {
  return (
    <section className="mt-7">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="text-tau-body text-ink-2 hover:text-ink-1 flex items-center gap-1.5 font-semibold"
      >
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          className={clsx("transition-transform", open && "rotate-90")}
        />
        {title}
      </button>
      <p className="text-tau-meta text-ink-3 mt-0.5 pl-5">{hint}</p>
      {open && <div className="mt-3">{children}</div>}
    </section>
  );
}
