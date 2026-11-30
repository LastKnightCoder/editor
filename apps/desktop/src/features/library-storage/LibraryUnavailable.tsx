import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Database, FolderSearch, Plug } from "lucide-react";
import { Button, Menu } from "@tau/ui";
import { readLibraryCatalog, relocateLibraryDirectory } from "@/commands/library-storage";
import { pathExists, selectFile } from "@/commands/file";
import type { LibraryCatalogSnapshot, LibraryLocation } from "@/commands/contracts/library-storage";
import useSettingStore from "@/stores/useSettingStore";
import { LIBRARY_CATALOG_QUERY, activateLibrary } from "./catalog";
import { useLibraryStorageI18n } from "./i18n";
import { isDialogCancel, libraryFailure, type LibraryFailure } from "./errors";
import { joinDirectory, libraryDisplayName, locationPath } from "./move-state";
import { Banner, GateFrame, GateHeading, OptionRow, Options, RawError, Route } from "./parts";

/**
 * 数据库连接失败时先看文件还在不在：找不到就显示「位置不可用」页，
 * 给出重试、重新定位和改用其他数据库；其他失败沿用调用方的通用失败页。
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
  const missing = useQuery({
    queryKey: ["library-storage", "missing", location?.locationId],
    queryFn: async () =>
      location ? !(await pathExists(joinDirectory(location.root, location.name))) : false,
    enabled: Boolean(location),
    retry: false,
    gcTime: 0,
  });
  if (!location || !catalog.data || !missing.data) return children;
  return (
    <UnavailablePage
      location={location}
      catalog={catalog.data}
      onRetry={onRetry}
      onEnterAnyway={onEnterAnyway}
      enterAnywayDisabled={enterAnywayDisabled}
    />
  );
}

function UnavailablePage({
  location,
  catalog,
  onRetry,
  onEnterAnyway,
  enterAnywayDisabled,
}: {
  location: LibraryLocation;
  catalog: LibraryCatalogSnapshot;
  onRetry(): void;
  onEnterAnyway(): void;
  enterAnywayDisabled: boolean;
}) {
  const { t } = useLibraryStorageI18n();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<LibraryFailure | null>(null);
  const name = libraryDisplayName(location.name);
  const legacy = location.layout === "legacy";
  const where = locationPath(location);
  const drive = /^[a-z]:/i.test(where) ? where.slice(0, 2) : where;

  const retry = () => {
    void queryClient.invalidateQueries({ queryKey: ["library-storage", "missing"] });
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
      if (!isDialogCancel(error)) setFailure(libraryFailure(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <GateFrame>
      <GateHeading
        title={t(legacy ? "offline.titleLegacy" : "offline.title", { name })}
        lead={t("offline.lead")}
      />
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
      {failure && (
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
      )}
      <h2 className="text-tau-meta text-ink-2 mt-5 mb-1.5 font-semibold">{t("offline.options")}</h2>
      <Options>
        <OptionRow
          icon={Plug}
          title={t("offline.retry")}
          description={t("offline.retryBody", { drive })}
          action={
            <Button variant="primary" disabled={busy} onClick={retry}>
              {t("action.retry")}
            </Button>
          }
        />
        {!legacy && (
          <OptionRow
            icon={FolderSearch}
            title={t("offline.relocate")}
            description={t("offline.relocateBody", { name })}
            action={
              <Button loading={busy} onClick={() => void relocate()}>
                {t("offline.relocateAction")}
              </Button>
            }
          />
        )}
        {catalog.libraries.length > 1 && (
          <OptionRow
            icon={Database}
            title={t("offline.other")}
            description={t("offline.otherBody", { name })}
            action={<SwitchLibraryMenu catalog={catalog} disabled={busy} />}
          />
        )}
      </Options>
      {legacy && <p className="text-tau-meta text-ink-3 mt-3">{t("offline.legacyNote")}</p>}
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

/** 改用本机的其他数据库；当前库保留在列表里，恢复后可以切回来。 */
function SwitchLibraryMenu({
  catalog,
  disabled = false,
}: {
  catalog: LibraryCatalogSnapshot;
  disabled?: boolean;
}) {
  const { t } = useLibraryStorageI18n();
  const active = useSettingStore(state => state.setting.database.active);
  const others = catalog.libraries.filter(item => item.name !== active);
  if (!others.length) return null;
  return (
    <Menu
      align="end"
      trigger={
        <Button disabled={disabled}>
          {t("offline.otherAction")}
          <ChevronDown size={14} strokeWidth={1.75} />
        </Button>
      }
    >
      {others.map(item => (
        <Menu.Item
          key={item.name}
          icon={<Database size={16} strokeWidth={1.75} />}
          onSelect={() => activateLibrary(item, catalog)}
        >
          {libraryDisplayName(item.name)}
        </Menu.Item>
      ))}
    </Menu>
  );
}
