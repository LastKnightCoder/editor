import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderSearch, RotateCcw } from "lucide-react";
import { Button, Loading, ToastHost, toast } from "@tau/ui";
import {
  openLibraryDirectory,
  readLibraryCatalog,
  readLibraryMoves,
} from "@/commands/library-storage";
import { selectFile } from "@/commands/file";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import useSettingStore from "@/stores/useSettingStore";
import { CreateLibraryForm } from "./CreateLibraryForm";
import { LibraryMoveDialogs } from "./LibraryMoveDialogs";
import { useLibraryStorageI18n } from "./i18n";
import {
  activateLibrary,
  LIBRARY_CATALOG_QUERY,
  LIBRARY_MOVES_QUERY,
  useLibraryMoveDialogs,
} from "./catalog";
import { isDialogCancel, libraryFailure } from "./errors";
import { lastMoveOf, libraryDisplayName, moveOutcome, retainedFilesOf } from "./move-state";
import { Banner, GateFrame, GateHeading, OptionRow, Options, RawError } from "./parts";

export function LibraryGate({ children }: { children: ReactNode }) {
  const { t } = useLibraryStorageI18n();
  const queryClient = useQueryClient();
  const ready = useSettingStore(state => state.inited);
  const active = useSettingStore(state => state.setting.database.active);
  const query = useQuery({
    queryKey: LIBRARY_CATALOG_QUERY,
    queryFn: readLibraryCatalog,
    enabled: ready,
    retry: false,
    staleTime: Infinity,
  });
  const selected = query.data?.libraries.find(item => item.name === active);
  useMoveReceipt(selected);
  useEffect(() => {
    if (!query.data?.libraries.length) return;
    const names = useSettingStore.getState().setting.database.databases.map(item => item.name);
    const expected = query.data.libraries.map(item => item.name);
    if (!selected || JSON.stringify(names) !== JSON.stringify(expected))
      activateLibrary(selected ?? query.data.libraries[0], query.data);
  }, [query.data, selected]);

  const created = async (location: LibraryLocation) => {
    const catalog = await readLibraryCatalog();
    queryClient.setQueryData(LIBRARY_CATALOG_QUERY, catalog);
    activateLibrary(location, catalog);
  };
  if (selected)
    return (
      <>
        {children}
        <LibraryMoveDialogs />
      </>
    );
  return (
    <GateFrame footer={<ToastHost />}>
      {!ready || query.isPending ? (
        <Loading minHeight={160} />
      ) : query.isError ? (
        <CatalogUnreadable
          reason={libraryFailure(query.error).message}
          onRetry={() => void query.refetch()}
          onOpened={created}
        />
      ) : query.data && !query.data.libraries.length ? (
        <>
          <GateHeading title={t("create.title")} lead={t("create.description")} />
          <CreateLibraryForm defaultParent={query.data.defaultParent} onCreated={created} />
        </>
      ) : (
        <Loading minHeight={160} />
      )}
    </GateFrame>
  );
}

/** 读不出登记时不当作新用户：只给重试和打开已有数据库，不出现建库表单。 */
function CatalogUnreadable({
  reason,
  onRetry,
  onOpened,
}: {
  reason: string;
  onRetry(): void;
  onOpened(location: LibraryLocation): Promise<void>;
}) {
  const { t } = useLibraryStorageI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = async () => {
    try {
      const chosen = await selectFile({ properties: ["openDirectory"] });
      if (!chosen?.[0]) return;
      setBusy(true);
      setError("");
      await onOpened(await openLibraryDirectory(chosen[0]));
    } catch (failure) {
      if (!isDialogCancel(failure)) setError(libraryFailure(failure).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <GateHeading title={t("catalog.failed")} lead={t("catalog.explanation")} />
      <p role="alert">
        <RawError>{reason}</RawError>
      </p>
      <div className="mt-4">
        <Options>
          <OptionRow
            icon={RotateCcw}
            title={t("action.retry")}
            description={t("catalog.retry")}
            action={
              <Button variant="primary" disabled={busy} onClick={onRetry}>
                {t("action.retry")}
              </Button>
            }
          />
          <OptionRow
            icon={FolderSearch}
            title={t("action.open").replace(/…$/, "")}
            description={t("catalog.open")}
            action={
              <Button loading={busy} onClick={() => void open()}>
                {t("catalog.openAction")}
              </Button>
            }
          />
        </Options>
      </div>
      {error && (
        <Banner tone="danger" className="mt-3">
          {t("open.wrong")}
          <RawError>{error}</RawError>
        </Banner>
      )}
    </>
  );
}

/** 迁移结束后的第一次进入：底部提示结果，点「查看」打开结果弹窗。每次迁移只提示一次。 */
function useMoveReceipt(selected: LibraryLocation | undefined) {
  const { t } = useLibraryStorageI18n();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!selected) return;
    void readLibraryMoves()
      .then(state => {
        queryClient.setQueryData(LIBRARY_MOVES_QUERY, state);
        const last = lastMoveOf(state, selected.name);
        if (!last) return;
        const outcome = moveOutcome(last);
        if (outcome === "running") return;
        const key = `library-move:${last.request.id}:${last.status}`;
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, "shown");
        const name = libraryDisplayName(selected.name);
        const action = {
          label: t("action.view"),
          onClick: () => useLibraryMoveDialogs.getState().open("result"),
        };
        const retained = retainedFilesOf(state, selected.name).length;
        if (outcome === "done")
          toast.success(
            retained
              ? t("toast.doneRetained", { name, count: retained })
              : t("toast.done", { name }),
            { action }
          );
        else if (outcome === "switched") toast.warning(t("toast.after"), { action, duration: 0 });
        else toast.error(t("toast.before"), { action, duration: 0 });
      })
      .catch(error => console.warn("读取迁移回执失败", error));
  }, [selected, t, queryClient]);
}
