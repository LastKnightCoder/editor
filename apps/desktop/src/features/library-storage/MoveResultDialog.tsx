import { useState, type ReactNode } from "react";
import clsx from "clsx";
import {
  Check,
  CircleAlert,
  FolderOpen,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { Button, Dialog, DialogBody, toast } from "@tau/ui";
import type { LibraryMoveState } from "@/commands/contracts/library-storage";
import { showInFolder } from "@/commands/file";
import { useLibraryStorageI18n } from "./i18n";
import { libraryFailure } from "./errors";
import { libraryDisplayName, moveOutcome } from "./move-state";
import { retryLibraryMove } from "./move-request";
import { Banner, Block, Facts, PathText, RawError, Route } from "./parts";

const REASONS = new Set(["no-space", "source-changed", "unavailable", "conflict"]);

export function MoveResultDialog({
  operation,
  retained,
  open,
  onOpenChange,
  onMoveElsewhere,
}: {
  operation: LibraryMoveState;
  retained: string[];
  open: boolean;
  onOpenChange(open: boolean): void;
  onMoveElsewhere(): void;
}) {
  const { t } = useLibraryStorageI18n();
  const [busy, setBusy] = useState(false);
  const outcome = moveOutcome(operation);
  const name = libraryDisplayName(operation.request.name);
  const done = outcome === "done";
  const before = outcome === "notSwitched";
  const reason = REASONS.has(operation.errorCode ?? "") ? operation.errorCode : "io";

  const retry = async () => {
    setBusy(true);
    try {
      await retryLibraryMove(operation);
    } catch (error) {
      toast.error(t("move.failed", { reason: libraryFailure(error).message }));
      setBusy(false);
    }
  };

  const head = done ? (
    <Head tone="ok" title={t("result.doneHead", { name })}>
      {t("result.doneBody")}
    </Head>
  ) : before ? (
    <Head tone="danger" title={t(`result.reason.${reason}` as "result.reason.io")}>
      {t(`result.reason.${reason}Body` as "result.reason.ioBody")}
      {operation.error && <RawError>{operation.error}</RawError>}
    </Head>
  ) : (
    <Head tone="warn" title={t("result.afterHead")}>
      {t("result.afterBody")}
      {operation.error && <RawError>{operation.error}</RawError>}
    </Head>
  );
  const using = (
    <span className="text-tau-micro bg-accent-soft text-accent-text rounded-full px-2 py-0.5">
      {t("database.using")}
    </span>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={value => {
        if (!busy) onOpenChange(value);
      }}
      locked={busy}
      title={
        done ? t("result.doneTitle") : before ? t("result.beforeTitle") : t("result.afterTitle")
      }
      subtitle={name}
      width={600}
      footer={
        done ? (
          <>
            <Button icon={FolderOpen} onClick={() => void showInFolder(operation.request.target)}>
              {t("result.openNew")}
            </Button>
            <Button variant="primary" onClick={() => onOpenChange(false)}>
              {t("action.done")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
              {t("action.later")}
            </Button>
            {before && (
              <Button disabled={busy} onClick={onMoveElsewhere}>
                {t("result.moveElsewhere")}
              </Button>
            )}
            <Button variant="primary" icon={RotateCcw} loading={busy} onClick={() => void retry()}>
              {before ? t("result.retry") : t("result.finish")}
            </Button>
          </>
        )
      }
    >
      <DialogBody>
        {head}
        {!done && (
          <Block>
            {before ? (
              <Banner tone="info" icon={ShieldCheck}>
                <b>{t("result.keptBefore")}</b>
                {t("result.keptBeforeBody", { path: operation.sourceRoot })}
              </Banner>
            ) : (
              <Banner tone="warn">
                <b>{t("result.keptAfter")}</b>
                {t("result.keptAfterBody")}
              </Banner>
            )}
          </Block>
        )}
        <Block>
          <Route
            rows={[
              {
                label: t("result.from"),
                path: operation.sourceRoot,
                trailing: before ? using : undefined,
              },
              {
                label: t("result.to"),
                accent: true,
                path: operation.request.target,
                trailing: before ? undefined : using,
              },
            ]}
          />
        </Block>
        {done && retained.length > 0 && (
          <Block heading={t("result.retainedHeading")}>
            <p className="text-tau-sm text-ink-2 mb-2">{t("result.retainedBody", { name })}</p>
            <ul className="rounded-tau-md bg-surface shadow-card grid gap-1 px-3.5 py-2.5">
              {retained.map(path => (
                <li key={path}>
                  <PathText path={path} className="text-[12px]" />
                </li>
              ))}
            </ul>
          </Block>
        )}
        {!done && (
          <Block>
            <Facts
              items={[
                { muted: true, text: before ? t("result.retryBefore") : t("result.retryAfter") },
              ]}
            />
          </Block>
        )}
      </DialogBody>
    </Dialog>
  );
}

function Head({
  tone,
  title,
  children,
}: {
  tone: "ok" | "warn" | "danger";
  title: string;
  children: ReactNode;
}) {
  const Icon = tone === "ok" ? Check : tone === "warn" ? TriangleAlert : CircleAlert;
  return (
    <div className="mb-4 flex items-start gap-3">
      <span
        className={clsx(
          "grid size-8 flex-none place-items-center rounded-full",
          tone === "ok" && "bg-ok-soft text-ok",
          tone === "warn" && "bg-warn-soft text-warn",
          tone === "danger" && "bg-danger-soft text-danger"
        )}
      >
        <Icon size={16} strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <p className="text-tau-body-lg text-ink-1 font-semibold">{title}</p>
        <div className="text-tau-sm text-ink-2 mt-0.5">{children}</div>
      </div>
    </div>
  );
}
