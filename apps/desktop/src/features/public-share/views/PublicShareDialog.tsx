/**
 * 发布与更新面板：本地检查 → 用户决定（本地扩展、不支持的文件）→ 服务端准备（预占）→
 * 上传 → 提交。成功只在收到服务端回执后显示；失败与停止保留原有版本；提交结果未知时
 * 按原操作查询。关闭面板时释放尚未使用的预占。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check,
  CircleAlert,
  CircleCheck,
  CloudOff,
  ExternalLink,
  FileWarning,
  Globe,
  HardDrive,
  ImageOff,
  Link as LinkIcon,
  List,
  Puzzle,
  ShieldAlert,
  Upload,
  KeyRound,
} from "lucide-react";
import { Button, Checkbox, ConfirmDialog, Dialog, DialogBody, Spinner, toast } from "@tau/ui";
import { off, on } from "@/electron";
import { openExternal } from "@/commands/extra";
import { openFeedbackWindow } from "@/commands/feedback";
import { useSettingsStore } from "@/app/settingsStore";
import type {
  PublicShareCheck,
  PublicShareError,
  PublicShareProgress,
  PublicSharePublishResult,
  PublicShareReview,
  PublicShareTarget,
  ShareExistingView,
  ShareReceipt,
} from "@/types/public-share";
import { formatShareBytes, formatShareTime } from "../format";
import { usePublicShareI18n, type PublicShareT } from "../i18n";
import { useCancelPublicShare, useInvalidatePublicShare, usePublicShareCommands } from "../queries";
import { PairingDialog } from "./PairingDialog";
import { Box, Chip, Notice, Row, Rows, ShareIcon, UrlRow, UsageMeter } from "./parts";

type Ready = Extract<PublicShareCheck, { status: "ready" }>;

type Step =
  | { kind: "loading" }
  | { kind: "load-error"; error: string }
  | { kind: "decide" }
  | { kind: "checking" }
  | { kind: "checked"; check: PublicShareCheck }
  | { kind: "publishing"; check: Ready; progress: PublicShareProgress | null; stopping: boolean }
  | { kind: "published"; receipt: ShareReceipt }
  | { kind: "failed"; error: PublicShareError; existing: ShareExistingView | null }
  | { kind: "stopped" }
  | { kind: "unknown"; operationId: string; querying: boolean };

export interface PublicShareDialogProps {
  target: PublicShareTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  beforeReview?: () => Promise<unknown>;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function needsDecision(review: PublicShareReview) {
  return review.unsupported.length > 0 || review.plugins.some(plugin => plugin.source === "custom");
}

export function PublicShareDialog({
  target,
  open,
  onOpenChange,
  beforeReview,
}: PublicShareDialogProps) {
  const { t, locale } = usePublicShareI18n();
  const { commands } = usePublicShareCommands();
  const invalidate = useInvalidatePublicShare();
  const [step, setStep] = useState<Step>({ kind: "loading" });
  const [review, setReview] = useState<PublicShareReview | null>(null);
  const [uploadPlugins, setUploadPlugins] = useState<Set<string>>(new Set());
  const [forceCustom, setForceCustom] = useState<Set<string>>(new Set());
  const [unresolved, setUnresolved] = useState<Map<string, string>>(new Map());
  const [acceptOmissions, setAcceptOmissions] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [pairing, setPairing] = useState(false);
  const cancelShare = useCancelPublicShare();
  const checkRef = useRef<string | null>(null);
  const attemptRef = useRef(0);
  const bytes = (value: number) => formatShareBytes(value, locale);

  const runCheck = useCallback(
    async (
      current: PublicShareReview,
      decisions: { upload: Set<string>; force: Set<string>; accept: boolean }
    ) => {
      const attempt = attemptRef.current;
      setStep({ kind: "checking" });
      try {
        const check = await commands.checkPublicShare(current.reviewId, {
          uploadPlugins: [...decisions.upload],
          forceCustom: [...decisions.force],
          acceptOmissions: decisions.accept,
        });
        if (attempt !== attemptRef.current) {
          if (check.status === "ready")
            void commands.discardPublicShareCheck(check.checkId).catch(() => undefined);
          return;
        }
        if (check.status === "ready") checkRef.current = check.checkId;
        if (check.status === "plugins-unresolved") {
          const next = new Set([...decisions.force, ...check.plugins.map(plugin => plugin.id)]);
          setForceCustom(next);
          setUnresolved(new Map(check.plugins.map(plugin => [plugin.id, plugin.reason])));
          setUploadPlugins(
            previous => new Set([...previous, ...check.plugins.map(plugin => plugin.id)])
          );
          setStep({ kind: "decide" });
          return;
        }
        setStep({ kind: "checked", check });
      } catch (error) {
        if (attempt !== attemptRef.current) return;
        setStep({
          kind: "checked",
          check: { status: "error", error: { code: "LOCAL", message: errorText(error) } },
        });
      }
    },
    [commands]
  );

  const start = useCallback(async () => {
    if (!target) return;
    const attempt = ++attemptRef.current;
    setStep({ kind: "loading" });
    setReview(null);
    setForceCustom(new Set());
    setUnresolved(new Map());
    setAcceptOmissions(false);
    checkRef.current = null;
    try {
      await beforeReview?.();
      if (attempt !== attemptRef.current) return;
      const loaded = await commands.reviewPublicShare(target);
      if (attempt !== attemptRef.current) return;
      const upload = new Set(
        loaded.plugins.filter(plugin => plugin.source === "custom").map(plugin => plugin.id)
      );
      setReview(loaded);
      setUploadPlugins(upload);
      if (needsDecision(loaded)) setStep({ kind: "decide" });
      else void runCheck(loaded, { upload, force: new Set(), accept: false });
    } catch (error) {
      if (attempt !== attemptRef.current) return;
      setStep({ kind: "load-error", error: errorText(error) });
    }
  }, [beforeReview, commands, runCheck, target]);

  const discardReview = useCallback(() => {
    attemptRef.current++;
    const checkId = checkRef.current;
    checkRef.current = null;
    if (checkId) void commands.discardPublicShareCheck(checkId).catch(() => undefined);
  }, [commands]);

  useEffect(() => {
    if (!open) return;
    void start();
    return discardReview;
    // 只在打开或换文档时重新检查
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target?.kind, target?.id]);

  // 关闭时释放尚未使用的预占（发布中不能关闭）。
  const close = useCallback(() => {
    discardReview();
    onOpenChange(false);
  }, [discardReview, onOpenChange]);

  const decisions = () => ({ upload: uploadPlugins, force: forceCustom, accept: acceptOmissions });

  const publish = async (check: Ready) => {
    checkRef.current = null;
    setStep({ kind: "publishing", check, progress: null, stopping: false });
    const listener = (_event: unknown, progress: PublicShareProgress) => {
      if (progress.checkId !== check.checkId) return;
      setStep(current => (current.kind === "publishing" ? { ...current, progress } : current));
    };
    on("public-share:progress", listener);
    let result: PublicSharePublishResult;
    try {
      result = await commands.publishPublicShare(check.checkId);
    } catch (error) {
      result = { status: "failed", error: { code: "LOCAL", message: errorText(error) } };
    } finally {
      off("public-share:progress", listener);
    }
    if (result.status === "published") {
      setStep({ kind: "published", receipt: result.receipt });
      void invalidate();
    } else if (result.status === "failed")
      setStep({ kind: "failed", error: result.error, existing: check.existing });
    else if (result.status === "stopped") setStep({ kind: "stopped" });
    else setStep({ kind: "unknown", operationId: result.operationId, querying: false });
  };

  const stop = (check: Ready) => {
    setStep(current => (current.kind === "publishing" ? { ...current, stopping: true } : current));
    void commands.stopPublicShare(check.checkId).catch(() => undefined);
  };

  const queryResult = useCallback(
    async (operationId: string) => {
      setStep({ kind: "unknown", operationId, querying: true });
      try {
        const result = await commands.queryPublicShareOperation(operationId);
        if (result.status === "published") {
          setStep({ kind: "published", receipt: result.receipt });
          void invalidate();
        } else if (result.status === "failed")
          setStep({
            kind: "failed",
            error: result.error ?? { code: "LOCAL", message: t(`operation.${result.state}`) },
            existing: review?.existing ?? null,
          });
        else {
          setStep({ kind: "unknown", operationId, querying: false });
          if (result.status === "offline") toast.show("warning", t("unknown.stillOffline"));
          else toast.show("info", t("unknown.stillPending"));
        }
      } catch (error) {
        setStep({ kind: "unknown", operationId, querying: false });
        toast.show("error", errorText(error));
      }
    },
    [commands, invalidate, review?.existing, t]
  );

  // 结果未确认：恢复联网后自动查询一次。
  useEffect(() => {
    if (step.kind !== "unknown" || step.querying) return;
    const operationId = step.operationId;
    const online = () => void queryResult(operationId);
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [queryResult, step]);

  const existing =
    step.kind === "checked" && "existing" in step.check
      ? (step.check.existing ?? review?.existing ?? null)
      : (review?.existing ?? null);
  const locked = step.kind === "publishing" || step.kind === "checking";

  const header = useMemo(() => {
    if (step.kind === "published")
      return {
        title: t("dialog.published"),
        icon: <ShareIcon icon={CircleCheck} className="text-ok" />,
      };
    if (step.kind === "failed")
      return {
        title: t("dialog.failed"),
        icon: <ShareIcon icon={CircleAlert} className="text-danger" />,
      };
    if (step.kind === "unknown")
      return {
        title: t("dialog.unknown"),
        icon: <ShareIcon icon={CloudOff} className="text-warn" />,
      };
    if (step.kind === "publishing")
      return {
        title: t("dialog.publishing"),
        icon: <ShareIcon icon={Globe} className="text-accent" />,
      };
    return {
      title: t(existing ? "action.update" : "dialog.title"),
      icon: <ShareIcon icon={Globe} className="text-accent" />,
    };
  }, [existing, step.kind, t]);

  let body: ReactNode = null;
  let footer: ReactNode = null;
  const closeButton = (
    <Button variant="ghost" onClick={close}>
      {t("action.close")}
    </Button>
  );
  const cancelShareButton = existing && (
    <Button variant="ghost" className="text-danger mr-auto" onClick={() => setConfirmCancel(true)}>
      {t("action.cancelShare")}
    </Button>
  );

  if (step.kind === "loading" || step.kind === "checking") {
    body = (
      <div className="text-tau-meta text-ink-3 flex items-center gap-2 py-8">
        <Spinner />
        <span>{t(step.kind === "loading" ? "review.loading" : "check.loading")}</span>
      </div>
    );
    footer = closeButton;
  } else if (step.kind === "load-error") {
    body = (
      <Notice tone="danger" icon={CircleAlert} title={t("review.loadFailed")}>
        {step.error}
      </Notice>
    );
    footer = (
      <>
        {closeButton}
        <Button variant="primary" onClick={() => void start()}>
          {t("action.retry")}
        </Button>
      </>
    );
  } else if (step.kind === "decide" && review) {
    const blocked = review.unsupported.length > 0 && !acceptOmissions;
    body = (
      <DecideBody
        review={review}
        t={t}
        bytes={bytes}
        uploadPlugins={uploadPlugins}
        forceCustom={forceCustom}
        unresolved={unresolved}
        acceptOmissions={acceptOmissions}
        onUpload={(id, upload) =>
          setUploadPlugins(previous => {
            const next = new Set(previous);
            if (upload) next.add(id);
            else next.delete(id);
            return next;
          })
        }
        onAccept={setAcceptOmissions}
      />
    );
    footer = (
      <>
        {blocked && (
          <span className="text-tau-meta text-ink-3 mr-auto">{t("decide.needAccept")}</span>
        )}
        <Button variant="ghost" onClick={close}>
          {t("action.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={blocked}
          onClick={() => void runCheck(review, decisions())}
        >
          {t("action.continue")}
        </Button>
      </>
    );
  } else if (step.kind === "checked" && review) {
    const check = step.check;
    if (check.status === "ready") {
      body = <ReadyBody review={review} check={check} t={t} bytes={bytes} locale={locale} />;
      footer = (
        <>
          {cancelShareButton}
          {!existing && (
            <span className="text-tau-meta text-ink-3 mr-auto">{t("ready.anyone")}</span>
          )}
          {needsDecision(review) && (
            <Button
              variant="ghost"
              onClick={() => {
                void commands.discardPublicShareCheck(check.checkId).catch(() => undefined);
                checkRef.current = null;
                setStep({ kind: "decide" });
              }}
            >
              {t("action.back")}
            </Button>
          )}
          {!needsDecision(review) && closeButton}
          <Button variant="primary" onClick={() => void publish(check)}>
            {existing ? t("action.update") : t("action.publish")}
          </Button>
        </>
      );
    } else if (check.status === "quota") {
      const { requiredBytes, availableBytes, usage } = check.details;
      body = (
        <div className="space-y-3">
          <Notice tone="danger" icon={HardDrive} title={t("quota.title")}>
            {t("quota.detail", {
              required: bytes(requiredBytes),
              available: bytes(availableBytes),
            })}
          </Notice>
          <UsageMeter usage={usage} />
          {usage.reclaimingBytes > 0 && (
            <p className="text-tau-meta text-ink-3">{t("quota.reclaimHint")}</p>
          )}
          <p className="text-tau-meta text-ink-2">{t("quota.howTo")}</p>
          <Rows>
            <Row icon={LinkIcon} name={t("quota.useOwnHost")} />
            <Row
              icon={List}
              name={t("quota.cancelOthers")}
              action={
                <Button size="sm" variant="ghost" onClick={() => openManage(close)}>
                  {t("action.manage")}
                </Button>
              }
            />
          </Rows>
        </div>
      );
      footer = (
        <>
          {closeButton}
          <Button onClick={() => void runCheck(review, decisions())}>{t("action.recheck")}</Button>
        </>
      );
    } else if (check.status === "disabled" || check.status === "banned") {
      body = (
        <div className="space-y-3">
          {existing && <ExistingHeader existing={existing} t={t} locale={locale} />}
          <Notice
            tone="danger"
            icon={ShieldAlert}
            title={t(check.status === "banned" ? "banned.title" : "disabled.title")}
          >
            {check.status === "banned"
              ? t("banned.detail")
              : t("disabled.detail", {
                  reason: existing?.moderation.reason || t("disabled.noReason"),
                  date: existing?.moderation.at
                    ? formatShareTime(existing.moderation.at, locale)
                    : "",
                })}
          </Notice>
          <p className="text-tau-meta text-ink-3">{t("disabled.appeal")}</p>
        </div>
      );
      footer = (
        <>
          {cancelShareButton}
          <Button onClick={() => void openFeedbackWindow()}>{t("action.appeal")}</Button>
          <Button variant="primary" disabled>
            {t("action.update")}
          </Button>
        </>
      );
    } else if (check.status === "needs-pairing") {
      body = (
        <Notice tone="warn" icon={KeyRound} title={t("pairing.needTitle")}>
          {t("pairing.needDetail", { library: review.libraryName })}
        </Notice>
      );
      footer = (
        <>
          {closeButton}
          <Button variant="primary" onClick={() => setPairing(true)}>
            {t("action.linkDevice")}
          </Button>
        </>
      );
    } else if (check.status === "busy") {
      body = (
        <Notice tone="warn" icon={CloudOff} title={t("busy.title")}>
          {t("busy.detail", { time: formatShareTime(check.expiresAt, locale) })}
        </Notice>
      );
      footer = (
        <>
          {closeButton}
          <Button
            variant="primary"
            onClick={async () => {
              try {
                await commands.stopStalePublicShare(check.publishId);
                void runCheck(review, decisions());
              } catch (error) {
                toast.show("error", errorText(error));
              }
            }}
          >
            {t("action.stopStale")}
          </Button>
        </>
      );
    } else {
      body =
        check.status === "conflict" ? (
          <Notice tone="warn" icon={CircleAlert} title={t("conflict.title")}>
            {t("conflict.detail")}
          </Notice>
        ) : (
          <Notice tone="danger" icon={CircleAlert} title={t("check.failed")}>
            {check.status === "error" ? check.error.message : null}
          </Notice>
        );
      footer = (
        <>
          {closeButton}
          <Button variant="primary" onClick={() => void runCheck(review, decisions())}>
            {t("action.recheck")}
          </Button>
        </>
      );
    }
  } else if (step.kind === "publishing") {
    body = <ProgressBody step={step} t={t} bytes={bytes} />;
    footer = (
      <Button
        disabled={step.stopping || step.progress?.phase === "verify"}
        onClick={() => stop(step.check)}
      >
        {step.stopping ? t("progress.stopping") : t("action.stop")}
      </Button>
    );
  } else if (step.kind === "published") {
    body = (
      <div className="space-y-3">
        <UrlRow url={step.receipt.url} />
        <dl className="text-tau-meta grid grid-cols-[72px_1fr] gap-x-3 gap-y-1.5">
          <dt className="text-ink-3">{t("published.content")}</dt>
          <dd className="text-ink-1">
            {t("published.version", { time: formatShareTime(step.receipt.publishedAt, locale) })}
          </dd>
          <dt className="text-ink-3">{t("usage.title")}</dt>
          <dd className="text-ink-1 tabular-nums">
            {t("usage.ratio", {
              used: bytes(step.receipt.usage.usedBytes),
              quota: bytes(step.receipt.usage.quotaBytes),
            })}
          </dd>
        </dl>
        <p className="text-tau-meta text-ink-3">{t("published.hint")}</p>
      </div>
    );
    const url = step.receipt.url;
    footer = (
      <>
        <Button variant="ghost" className="mr-auto" onClick={() => openManage(close)}>
          {t("action.manageAll")}
        </Button>
        <Button icon={ExternalLink} onClick={() => void openExternal(url)}>
          {t("action.openInBrowser")}
        </Button>
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          {t("action.done")}
        </Button>
      </>
    );
  } else if (step.kind === "failed" || step.kind === "stopped") {
    const previous = step.kind === "failed" ? step.existing : (review?.existing ?? null);
    body = (
      <Notice tone={step.kind === "failed" ? "danger" : "info"} icon={CircleAlert}>
        {step.kind === "failed" ? step.error.message : t("stopped.detail")}{" "}
        {previous
          ? t("failed.keptPrevious", { time: formatShareTime(previous.publishedAt, locale) })
          : t("failed.nothingPublished")}
      </Notice>
    );
    footer = (
      <>
        {closeButton}
        <Button
          variant="primary"
          onClick={() => (review ? void runCheck(review, decisions()) : void start())}
        >
          {t("action.retry")}
        </Button>
      </>
    );
  } else if (step.kind === "unknown") {
    const operationId = step.operationId;
    body = <p className="text-tau-body text-ink-2">{t("unknown.detail")}</p>;
    footer = (
      <>
        <span className="text-tau-meta text-ink-3 mr-auto">{t("unknown.auto")}</span>
        {closeButton}
        <Button
          variant="primary"
          loading={step.querying}
          onClick={() => void queryResult(operationId)}
        >
          {t("action.queryResult")}
        </Button>
      </>
    );
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={next => {
          if (!next) close();
        }}
        title={header.title}
        icon={header.icon}
        context={review?.title}
        locked={locked}
        width={520}
        footer={footer}
      >
        <DialogBody>{body}</DialogBody>
      </Dialog>
      {existing && (
        <ConfirmDialog
          open={confirmCancel}
          onOpenChange={setConfirmCancel}
          danger
          title={t("cancel.title", { title: review?.title ?? "" })}
          description={
            <CancelImpact
              t={t}
              url={existing.url}
              exclusiveBytes={existing.exclusiveBytes}
              bytes={bytes}
            />
          }
          confirmText={t("action.cancelShare")}
          cancelText={t("action.keep")}
          onConfirm={async () => {
            try {
              await cancelShare.mutateAsync({
                viewSourceId: "",
                shareId: existing.shareId,
                revision: existing.revision,
              });
              toast.show("success", t("toast.cancelled"));
              onOpenChange(false);
            } catch (error) {
              toast.show("error", errorText(error));
            }
          }}
        />
      )}
      <PairingDialog
        open={pairing}
        onOpenChange={setPairing}
        onLinked={() => {
          setPairing(false);
          if (review) void runCheck(review, decisions());
        }}
      />
    </>
  );
}

function openManage(close: () => void) {
  close();
  useSettingsStore.getState().openSettings("publicShare");
}

export function CancelImpact({
  t,
  url,
  exclusiveBytes,
  bytes,
}: {
  t: PublicShareT;
  url: string;
  exclusiveBytes: number;
  bytes: (value: number) => string;
}) {
  return (
    <ul className="text-tau-meta text-ink-2 list-disc space-y-1 pl-4">
      <li>{t("cancel.linkGone", { url: url.replace(/^https?:\/\//, "") })}</li>
      <li>{t("cancel.exclusive", { size: bytes(exclusiveBytes) })}</li>
      <li>{t("cancel.sharedKept")}</li>
      <li>{t("cancel.original")}</li>
    </ul>
  );
}

function ExistingHeader({
  existing,
  t,
  locale,
}: {
  existing: ShareExistingView;
  t: PublicShareT;
  locale: string;
}) {
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        {existing.moderation.state === "disabled" ? (
          <Chip tone="danger">{t("state.disabled")}</Chip>
        ) : (
          <Chip tone="ok">{t("state.public")}</Chip>
        )}
      </div>
      <UrlRow url={existing.url} />
      <dl className="text-tau-meta grid grid-cols-[72px_1fr] gap-x-3 gap-y-1.5">
        <dt className="text-ink-3">{t("existing.published")}</dt>
        <dd className="text-ink-1">
          {t("existing.version", {
            time: formatShareTime(existing.publishedAt, locale),
            device: existing.publishedByDevice.name,
          })}
        </dd>
      </dl>
    </div>
  );
}

const UNSUPPORTED_ICON = {
  image: ImageOff,
  video: FileWarning,
  audio: FileWarning,
  file: FileWarning,
} as const;

function DecideBody({
  review,
  t,
  bytes,
  uploadPlugins,
  forceCustom,
  unresolved,
  acceptOmissions,
  onUpload,
  onAccept,
}: {
  review: PublicShareReview;
  t: PublicShareT;
  bytes: (value: number) => string;
  uploadPlugins: Set<string>;
  forceCustom: Set<string>;
  unresolved: Map<string, string>;
  acceptOmissions: boolean;
  onUpload: (id: string, upload: boolean) => void;
  onAccept: (accept: boolean) => void;
}) {
  const customs = review.plugins.filter(
    plugin => plugin.source === "custom" || forceCustom.has(plugin.id)
  );
  return (
    <div className="space-y-3">
      {customs.map(plugin => {
        const upload = uploadPlugins.has(plugin.id);
        return (
          <Box
            key={plugin.id}
            title={
              <>
                <ShareIcon icon={Puzzle} className="text-warn" />
                {t("decide.pluginTitle", { name: plugin.name, version: plugin.version })}
              </>
            }
            aside={plugin.size ? bytes(plugin.size) : undefined}
          >
            <div className="text-tau-meta text-ink-2 space-y-2 px-3 pb-3">
              <p>
                {unresolved.has(plugin.id)
                  ? t("decide.pluginUnresolved", { reason: unresolved.get(plugin.id) ?? "" })
                  : t("decide.pluginCustom")}{" "}
                {t("decide.pluginNodes", { count: plugin.nodeCount })}
              </p>
              <div role="radiogroup" aria-label={plugin.name} className="space-y-1.5">
                <DecisionOption
                  selected={upload}
                  onSelect={() => onUpload(plugin.id, true)}
                  title={t("decide.upload", { size: bytes(plugin.size) })}
                  detail={t("decide.uploadDetail")}
                />
                <DecisionOption
                  selected={!upload}
                  onSelect={() => onUpload(plugin.id, false)}
                  title={t("decide.skip")}
                  detail={t("decide.skipDetail", { count: plugin.nodeCount })}
                />
              </div>
            </div>
          </Box>
        );
      })}
      {review.unsupported.length > 0 && (
        <Box
          title={
            <>
              <ShareIcon icon={FileWarning} className="text-warn" />
              {t("decide.filesTitle")}
              <span className="text-ink-3 font-normal tabular-nums">
                {review.unsupported.length}
              </span>
            </>
          }
        >
          <Rows>
            {review.unsupported.map(file => (
              <Row
                key={`${file.kind}:${file.label}:${file.reason}`}
                bad
                icon={UNSUPPORTED_ICON[file.kind]}
                name={file.label}
                chip={<Chip>{t(`unsupported.${file.reason}`)}</Chip>}
                size={file.size ? bytes(file.size) : "—"}
              />
            ))}
          </Rows>
          <p className="text-tau-meta text-ink-3 px-3 pb-2.5">{t("decide.filesHint")}</p>
        </Box>
      )}
      {review.unsupported.length > 0 && (
        <Checkbox
          checked={acceptOmissions}
          onChange={event => onAccept(event.currentTarget.checked)}
          label={t("decide.accept", { count: review.unsupported.length })}
        />
      )}
    </div>
  );
}

function DecisionOption({
  selected,
  onSelect,
  title,
  detail,
}: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  detail: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={
        "rounded-tau-md flex w-full items-start gap-2.5 border px-3 py-2 text-left transition-colors " +
        (selected ? "border-accent" : "border-line-1 hover:bg-hover")
      }
    >
      <span
        aria-hidden
        className={
          "mt-[3px] grid size-[14px] shrink-0 place-items-center rounded-full border " +
          (selected ? "border-accent" : "border-line-1")
        }
      >
        {selected && <span className="bg-accent size-[6px] rounded-full" />}
      </span>
      <span className="min-w-0">
        <span className="text-ink-1 block font-medium">{title}</span>
        <span className="text-ink-3 block">{detail}</span>
      </span>
    </button>
  );
}

function ReadyBody({
  review,
  check,
  t,
  bytes,
  locale,
}: {
  review: PublicShareReview;
  check: Ready;
  t: PublicShareT;
  bytes: (value: number) => string;
  locale: string;
}) {
  const upload = check.resources.filter(resource => resource.state === "upload");
  const stored = check.resources.filter(resource => resource.state === "stored");
  const images = check.resources.filter(resource => resource.mediaType !== "text/css");
  const resourceBytes = upload.reduce((sum, resource) => sum + resource.size, 0);
  const plugins = check.plugins.filter(plugin => plugin.included);
  const previous = review.previousResources ? new Set(review.previousResources) : null;
  const added = previous ? images.filter(resource => !previous.has(resource.sha256)) : [];
  const currentShas = new Set(check.resources.map(resource => resource.sha256));
  const removed = previous ? [...previous].filter(sha => !currentShas.has(sha)).length : 0;
  const imagesChanged = previous !== null && (added.length > 0 || removed > 0);
  const imageChanges = {
    added: added.length,
    size: bytes(added.reduce((sum, resource) => sum + resource.size, 0)),
    removed,
  };
  const changes = check.contentChanged
    ? imagesChanged
      ? t("existing.changesContentAndImages", imageChanges)
      : t("existing.changesContent")
    : imagesChanged
      ? t("existing.changes", imageChanges)
      : check.contentChanged === false
        ? t("existing.unchanged")
        : null;
  return (
    <div className="space-y-3">
      {check.existing ? (
        <>
          <ExistingHeader existing={check.existing} t={t} locale={locale} />
          {changes && <p className="text-tau-meta text-ink-2">{changes}</p>}
        </>
      ) : (
        <p className="text-tau-body text-ink-2">{t("ready.lead", { title: review.title })}</p>
      )}
      {(images.length > 0 || review.external.count > 0) && (
        <Box
          title={
            <>
              {t("ready.images")}
              <span className="text-ink-3 font-normal tabular-nums">
                {images.length + review.external.count}
              </span>
            </>
          }
          aside={
            resourceBytes > 0 ? t("ready.newBytes", { size: bytes(resourceBytes) }) : undefined
          }
        >
          <Rows>
            {upload
              .filter(resource => resource.mediaType !== "text/css")
              .map(resource => (
                <Row
                  key={resource.sha256}
                  icon={Upload}
                  name={resource.label}
                  chip={<Chip>{t("resource.upload")}</Chip>}
                  size={bytes(resource.size)}
                />
              ))}
            {stored.filter(resource => resource.mediaType !== "text/css").length > 0 && (
              <Row
                icon={Check}
                name={t("resource.storedGroup", {
                  name: stored[0].label,
                  count: stored.filter(resource => resource.mediaType !== "text/css").length,
                })}
                chip={<Chip tone="mute">{t("resource.stored")}</Chip>}
                size="—"
              />
            )}
            {review.external.count > 0 && (
              <Row
                icon={LinkIcon}
                name={t("resource.externalGroup", {
                  count: review.external.count,
                  hosts: review.external.hosts.slice(0, 2).join(", "),
                })}
                chip={<Chip tone="mute">{t("resource.external")}</Chip>}
                size="—"
              />
            )}
          </Rows>
        </Box>
      )}
      {plugins.length > 0 && (
        <Box
          title={
            <>
              {t("ready.plugins")}
              <span className="text-ink-3 font-normal tabular-nums">{plugins.length}</span>
            </>
          }
        >
          <Rows>
            {plugins.map(plugin => (
              <Row
                key={plugin.id}
                icon={Puzzle}
                name={`${plugin.name} ${plugin.version}`}
                chip={
                  <Chip tone="mute">
                    {t(plugin.source === "center" ? "plugin.center" : "plugin.custom")}
                  </Chip>
                }
                size={plugin.source === "center" ? t("plugin.free") : bytes(plugin.size)}
              />
            ))}
          </Rows>
        </Box>
      )}
      {review.missingTypes.length > 0 && (
        <p className="text-tau-meta text-ink-3">
          {t("ready.missingTypes", { types: review.missingTypes.join(", ") })}
        </p>
      )}
      <UsageMeter
        usage={check.usage}
        adding={check.newBytes}
        currentReservedBytes={check.reservedBytes}
        extra={<span>{t("usage.snapshot", { size: bytes(check.snapshotBytes) })}</span>}
      />
      {check.existing && removed > 0 && (
        <p className="text-tau-meta text-ink-3">{t("existing.removedHint")}</p>
      )}
    </div>
  );
}

const PHASES = ["prepare", "upload", "verify", "commit"] as const;

function ProgressBody({
  step,
  t,
  bytes,
}: {
  step: Extract<Step, { kind: "publishing" }>;
  t: PublicShareT;
  bytes: (value: number) => string;
}) {
  const progress = step.progress;
  const current = PHASES.indexOf(progress?.phase ?? "upload");
  // 提交请求同时完成服务端校验与切换，收到回执前两步都处于进行中。
  const active = (index: number) => index === current || (current === 2 && index === 3);
  const ratio =
    progress && progress.totalBytes > 0
      ? progress.uploadedBytes / progress.totalBytes
      : current > 1
        ? 1
        : 0;
  return (
    <div>
      <ol className="space-y-2.5">
        {PHASES.map((phase, index) => {
          const done = index < current && !active(index);
          return (
            <li
              key={phase}
              className="text-tau-body flex items-center gap-2.5"
              aria-current={active(index) ? "step" : undefined}
            >
              <span
                className={
                  "grid size-[18px] shrink-0 place-items-center rounded-full border " +
                  (done ? "border-ok text-ok" : active(index) ? "border-accent" : "border-line-1")
                }
              >
                {done ? (
                  <ShareIcon icon={Check} className="size-[11px]" />
                ) : (
                  active(index) && <span className="bg-accent size-[6px] rounded-full" />
                )}
              </span>
              <span className={done || active(index) ? "text-ink-1" : "text-ink-3"}>
                {t(`progress.${phase}`)}
              </span>
              {phase === "upload" && progress && progress.totalCount > 0 && (
                <span className="text-tau-meta text-ink-3 ml-auto tabular-nums">
                  {t("progress.uploadCount", {
                    done: progress.uploadedCount,
                    total: progress.totalCount,
                    uploaded: bytes(progress.uploadedBytes),
                    size: bytes(progress.totalBytes),
                  })}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <div
        className="bg-track mt-4 h-1.5 overflow-hidden rounded-full"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={progress?.totalBytes ?? 0}
        aria-valuenow={progress?.uploadedBytes ?? 0}
      >
        <i
          className="bg-accent block h-full transition-[width]"
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
      </div>
      <p className="text-tau-meta text-ink-3 mt-3">{t("progress.stopHint")}</p>
    </div>
  );
}
