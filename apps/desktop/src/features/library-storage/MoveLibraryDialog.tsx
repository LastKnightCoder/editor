import { useState } from "react";
import { Copy, FolderOpen, Hourglass, Save, ShieldCheck } from "lucide-react";
import { Button, Dialog, DialogBody, Spinner } from "@tau/ui";
import type { LibraryLocation, LibraryMoveState } from "@/commands/contracts/library-storage";
import { selectFile, showInFolder } from "@/commands/file";
import { useLibraryStorageI18n } from "./i18n";
import { isDialogCancel, libraryFailure, type LibraryFailure } from "./errors";
import {
  joinDirectory,
  libraryDisplayName,
  locationPath,
  moveOutcome,
  overlapsDirectory,
  parentDirectory,
} from "./move-state";
import { retryLibraryMove, scheduleLibraryMove } from "./move-request";
import { Banner, Block, Facts, Route } from "./parts";

type Problem = "conflict" | "nested" | "busy" | "other";

const problemOf = (failure: LibraryFailure, source: string, target: string): Problem => {
  if (failure.code === "conflict") return "conflict";
  if (failure.code === "busy") return "busy";
  if (failure.code === "invalid-path" && overlapsDirectory(source, target)) return "nested";
  return "other";
};

export function MoveLibraryDialog({
  location,
  previous,
  open,
  onOpenChange,
}: {
  location: LibraryLocation;
  previous?: LibraryMoveState;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const { t } = useLibraryStorageI18n();
  const name = libraryDisplayName(location.name);
  const retrying = previous && moveOutcome(previous) === "notSwitched" ? previous : undefined;
  const [target, setTarget] = useState(retrying?.request.target ?? "");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<LibraryFailure | null>(null);
  const nested = Boolean(target) && overlapsDirectory(location.root, target);
  const problem: Problem | null = nested
    ? "nested"
    : failure
      ? problemOf(failure, location.root, target)
      : null;

  const choose = async () => {
    try {
      const selected = await selectFile({ properties: ["openDirectory", "createDirectory"] });
      if (selected?.[0]) {
        setTarget(joinDirectory(selected[0], name));
        setFailure(null);
      }
    } catch (error) {
      if (!isDialogCancel(error)) setFailure(libraryFailure(error));
    }
  };
  const start = async () => {
    setBusy(true);
    setFailure(null);
    try {
      if (retrying && retrying.request.target === target) await retryLibraryMove(retrying);
      else await scheduleLibraryMove(location, target);
    } catch (error) {
      setFailure(libraryFailure(error));
      setBusy(false);
    }
  };

  const chooseOther = (
    <Button size="sm" onClick={() => void choose()}>
      {t("move.otherLocation")}
    </Button>
  );
  const problemBanner =
    problem === "conflict" ? (
      <Banner
        tone="danger"
        actions={
          <>
            {chooseOther}
            <Button
              size="sm"
              variant="ghost"
              icon={FolderOpen}
              onClick={() => void showInFolder(target)}
            >
              {t("action.showInFolder")}
            </Button>
          </>
        }
      >
        <b>{t("move.conflict", { path: target })}</b>
        {t("move.conflictBody")}
      </Banner>
    ) : problem === "nested" ? (
      <Banner tone="danger" actions={chooseOther}>
        <b>{t("move.nested")}</b>
        {t("move.nestedBody")}
      </Banner>
    ) : problem === "busy" ? (
      <Banner tone="warn" icon={Hourglass}>
        <b>{t("move.busy")}</b>
        {t("move.busyBody")}
      </Banner>
    ) : problem === "other" && failure ? (
      <Banner tone="danger">{t("move.failed", { reason: failure.message })}</Banner>
    ) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={value => {
        if (!busy) onOpenChange(value);
      }}
      locked={busy}
      title={t("move.title", { name })}
      subtitle={t("move.subtitle")}
      width={600}
      footer={
        <>
          <span className="text-tau-meta text-ink-3 mr-auto flex min-w-0 items-center gap-2">
            {busy && <Spinner className="size-[13px]" />}
            {busy ? t("move.saving") : t("move.footHint")}
          </span>
          <Button disabled={busy} onClick={() => onOpenChange(false)}>
            {t("action.cancel")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            loadingText={t("move.starting")}
            disabled={!target || problem === "conflict" || problem === "nested"}
            onClick={() => void start()}
          >
            {t("move.start")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <Block>
          <Route
            rows={[
              { label: t("move.now"), path: locationPath(location) },
              {
                label: t("move.to"),
                accent: true,
                path: target || undefined,
                placeholder: t("move.pick"),
                note: target
                  ? t("move.targetHint", { parent: parentDirectory(target), name })
                  : undefined,
                trailing: (
                  <Button size="sm" icon={FolderOpen} disabled={busy} onClick={() => void choose()}>
                    {target ? t("location.change") : t("move.choose")}
                  </Button>
                ),
              },
            ]}
          />
        </Block>
        {problemBanner && <Block>{problemBanner}</Block>}
        <Block heading={t("move.afterHeading")}>
          <Facts
            items={[
              { icon: Save, title: t("move.afterSave"), text: t("move.afterSaveBody") },
              { icon: Copy, title: t("move.afterCopy"), text: t("move.afterCopyBody") },
              { icon: ShieldCheck, title: t("move.afterSafe"), text: t("move.afterSafeBody") },
            ]}
          />
        </Block>
        <Block heading={t("move.withHeading")}>
          <Facts
            items={[
              { text: t("move.withData") },
              { text: t("move.withModels") },
              { muted: true, text: t("move.withCustom") },
            ]}
          />
        </Block>
        {location.layout === "legacy" && (
          <Block heading={t("move.spaceHeading")}>
            <p className="text-tau-sm text-ink-2">{t("move.spaceBody", { name })}</p>
          </Block>
        )}
      </DialogBody>
    </Dialog>
  );
}
