/**
 * 新设备关联：先认领当前资料库来源的空间，已有空间但本机无授权时发起配对，
 * 显示 6 位配对码并轮询，已授权设备核对同意后本机记录空间。
 */
import { useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogBody, Loading } from "@tau/ui";
import type { PublicSharePairingView } from "@/types/public-share";
import { usePublicShareI18n } from "../i18n";
import { useInvalidatePublicShare, usePublicShareCommands } from "../queries";
import { formatShareTime } from "../format";

type State =
  | { kind: "starting" }
  | { kind: "waiting"; pairing: PublicSharePairingView }
  | { kind: "ended"; reason: "rejected" | "expired" }
  | { kind: "error"; message: string };

const POLL_MS = 3000;

export function PairingDialog({
  open,
  onOpenChange,
  onLinked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLinked: () => void;
}) {
  const { t, locale } = usePublicShareI18n();
  const { commands } = usePublicShareCommands();
  const invalidate = useInvalidatePublicShare();
  const [state, setState] = useState<State>({ kind: "starting" });
  const linkedRef = useRef(onLinked);
  linkedRef.current = onLinked;

  const start = async () => {
    setState({ kind: "starting" });
    try {
      const linked = await commands.linkPublicShareSpace();
      if (linked.status === "linked") {
        void invalidate();
        linkedRef.current();
        return;
      }
      setState({ kind: "waiting", pairing: await commands.startPublicSharePairing() });
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    }
  };

  useEffect(() => {
    if (open) void start();
    // 每次打开重新发起
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || state.kind !== "waiting") return;
    const { pairingId } = state.pairing;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const status = await commands.getPublicSharePairingStatus(pairingId);
        if (stopped) return;
        if (status.state === "approved") {
          stopped = true;
          void invalidate();
          linkedRef.current();
        } else if (status.state === "rejected" || status.state === "expired")
          setState({ kind: "ended", reason: status.state });
      } catch {
        // 网络抖动时下一轮再查
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [commands, invalidate, open, state]);

  const cancel = () => {
    if (state.kind === "waiting") void commands.cancelPublicSharePairing().catch(() => undefined);
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) cancel();
      }}
      title={t("pairing.title")}
      size="sm"
      width={420}
      footer={
        <>
          <Button variant="ghost" onClick={cancel}>
            {t("action.cancel")}
          </Button>
          {(state.kind === "ended" || state.kind === "error") && (
            <Button variant="primary" onClick={() => void start()}>
              {t("action.retry")}
            </Button>
          )}
        </>
      }
    >
      <DialogBody>
        <p className="text-tau-body text-ink-2">{t("pairing.lead")}</p>
        {state.kind === "starting" && (
          <div className="py-6">
            <Loading minHeight={0} />
          </div>
        )}
        {state.kind === "waiting" && (
          <div className="py-3 text-center">
            <div className="text-ink-1 font-mono text-[28px] tracking-[0.3em]" aria-live="polite">
              {state.pairing.code.slice(0, 3)} {state.pairing.code.slice(3)}
            </div>
            <p className="text-tau-meta text-ink-3 mt-1">
              {t("pairing.waiting", { time: formatShareTime(state.pairing.expiresAt, locale) })}
            </p>
          </div>
        )}
        {state.kind === "ended" && (
          <p className="text-tau-meta text-warn mt-3" role="alert">
            {t(state.reason === "rejected" ? "pairing.rejected" : "pairing.expired")}
          </p>
        )}
        {state.kind === "error" && (
          <p className="text-tau-meta text-danger mt-3" role="alert">
            {state.message}
          </p>
        )}
      </DialogBody>
    </Dialog>
  );
}
