import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { create } from "zustand";
import { Button, Dialog, DialogBody, Switch, toast } from "@tau/ui";
import { useThemeStore } from "@tau/themes/react";
import {
  REQUIRED_SCOPES,
  type ClipOpenParams,
  type CompanionScope,
} from "@tau/shared/browser-companion";
import { off, on, send } from "@/electron";
import {
  acknowledgeCompanionHandoff,
  decidePairPrompt,
  getPendingCompanionHandoffs,
  getPendingPairPrompts,
} from "@/commands/browser-companion";
import { showAndFocusWindow } from "@/commands/window";
import { openContent } from "@/services/open-content";
import { openPage } from "@/services/page-navigation";
import { installBrowserBridgeRenderer } from "@/services/browserBridgeRenderer";
import type { PairPrompt } from "@/types/browser-companion";
import { companionScopeMeta, clientLabel } from "./labels";
import { useBrowserCompanionI18n } from "./i18n";
import { useDesktopLocale } from "@/app/i18n/react";
import {
  getWindowDatabaseConnection,
  subscribeDatabaseConnections,
} from "@/services/command-context";
import { browserCompanionTranslator } from "./i18n";

const usePairPrompts = create<{ prompts: PairPrompt[] }>()(() => ({ prompts: [] }));

const addPrompt = (prompt: PairPrompt) =>
  usePairPrompts.setState(state =>
    state.prompts.some(item => item.requestId === prompt.requestId)
      ? state
      : { prompts: [...state.prompts, prompt] }
  );

const removePrompt = (requestId: string) =>
  usePairPrompts.setState(state => ({
    prompts: state.prompts.filter(item => item.requestId !== requestId),
  }));

/**
 * 浏览器伴读在主窗口里的宿主（壳层挂载）：
 * - 扩展首次连接的授权弹窗，一次显示队首请求；关闭与 Esc 等同拒绝；
 * - 把当前主题族与明暗上报主进程，扩展跟随；
 * - 扩展里点「在 Tau 中打开 / 查看」时打开对应卡片或网页对话页。
 */
export function BrowserCompanionHost() {
  useEffect(() => {
    installBrowserBridgeRenderer();
    const onPrompt = (_event: unknown, prompt: PairPrompt) => addPrompt(prompt);
    const onClosed = (_event: unknown, requestId: string) => removePrompt(requestId);
    const onOpenCard = (_event: unknown, cardId: number) => {
      void showAndFocusWindow().then(() => openContent("card", cardId));
    };
    on("browser-companion:pair-prompt", onPrompt);
    on("browser-companion:pair-closed", onClosed);
    const onOpenChat = (_event: unknown, target: { url: string; session: string }) => {
      void showAndFocusWindow().then(() => openPage("browser-chat", target));
    };
    const onOpenClip = (_event: unknown, target: ClipOpenParams) => {
      void showAndFocusWindow().then(() => {
        if (target.target === "project") {
          if (target.containerId) {
            openPage("project-detail", { id: target.containerId, itemId: target.entityId });
          } else {
            void openContent("project-item", target.entityId);
          }
          return;
        }
        if (target.target === "article") {
          void openContent("article", target.entityId);
          return;
        }
        if (target.target === "card") {
          void openContent("card", target.entityId);
          return;
        }
        if (target.target === "notebook") {
          openPage("vibe-learning-detail", { id: target.containerId ?? target.entityId });
        }
      });
    };
    let disposed = false;
    let draining = false;
    let requested = false;
    const drainHandoffs = async () => {
      requested = true;
      if (draining) return;
      draining = true;
      try {
        while (requested && !disposed) {
          requested = false;
          const pending = await getPendingCompanionHandoffs();
          for (const { id, target } of pending) {
            if (disposed) return;
            if (target.kind !== "plugins" && !getWindowDatabaseConnection()) return;
            await showAndFocusWindow();
            if (disposed) return;
            if (
              target.kind !== "plugins" &&
              target.connectionId !== getWindowDatabaseConnection()?.connectionId
            ) {
              toast.error(browserCompanionTranslator.t("handoff.libraryChanged"));
            } else if (target.kind === "pdf") {
              openPage("pdf-detail", { pdfId: target.pdfId });
            } else if (target.kind === "video") {
              openPage("project-detail", { id: target.projectId, itemId: target.itemId });
            } else if (target.kind === "notebook") {
              openPage("vibe-learning-detail", { id: target.notebookId });
            } else {
              openPage("plugins", { tab: target.tab });
            }
            await acknowledgeCompanionHandoff(id);
          }
        }
      } catch (error) {
        console.error("[browser-companion] 打开交接目标失败", error);
        toast.error(
          error instanceof Error
            ? error.message
            : browserCompanionTranslator.t("handoff.openFailed")
        );
      } finally {
        draining = false;
      }
    };
    const onHandoffPending = () => void drainHandoffs();
    const stopConnections = subscribeDatabaseConnections(onHandoffPending);
    on("browser-companion:open-card", onOpenCard);
    on("browser-companion:open-chat", onOpenChat);
    on("browser-companion:open-clip", onOpenClip);
    on("browser-companion:handoff-pending", onHandoffPending);
    onHandoffPending();
    // 窗口重载期间到达的请求从主进程补拉
    void getPendingPairPrompts()
      .then(prompts => prompts.forEach(addPrompt))
      .catch(() => {});
    return () => {
      disposed = true;
      stopConnections();
      off("browser-companion:pair-prompt", onPrompt);
      off("browser-companion:pair-closed", onClosed);
      off("browser-companion:open-card", onOpenCard);
      off("browser-companion:open-chat", onOpenChat);
      off("browser-companion:open-clip", onOpenClip);
      off("browser-companion:handoff-pending", onHandoffPending);
    };
  }, []);

  const locale = useDesktopLocale();
  const theme = useThemeStore(state => state.theme);
  const mode = useThemeStore(state => state.mode);
  useEffect(() => {
    send("browser-companion:appearance", { theme, mode, locale });
  }, [theme, mode, locale]);

  const prompt = usePairPrompts(state => state.prompts[0]);
  return <PairingDialog key={prompt?.requestId} prompt={prompt} />;
}

function PairingDialog({ prompt }: { prompt: PairPrompt | undefined }) {
  const { t } = useBrowserCompanionI18n();
  const [tools, setTools] = useState(true);
  const decide = (allow: boolean) => {
    if (!prompt) return;
    removePrompt(prompt.requestId);
    const scopes: CompanionScope[] = [...REQUIRED_SCOPES, ...(tools ? (["tools"] as const) : [])];
    void decidePairPrompt(prompt.requestId, allow, scopes);
  };
  return (
    <Dialog
      open={Boolean(prompt)}
      onOpenChange={open => {
        if (!open) decide(false);
      }}
      title={prompt ? t("pair.title", { browser: prompt.info.browser }) : t("pair.emptyTitle")}
      icon={<Globe size={16} strokeWidth={1.75} />}
      subtitle={t("pair.subtitle")}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={() => decide(false)}>
            {t("pair.deny")}
          </Button>
          <Button variant="primary" onClick={() => decide(true)}>
            {t("pair.allow")}
          </Button>
        </>
      }
    >
      {prompt && (
        <DialogBody className="text-tau-body text-ink-2">
          <dl className="text-tau-meta mb-4 grid grid-cols-[64px_1fr] gap-x-3 gap-y-1.5">
            <dt className="text-ink-3">{t("pair.browser")}</dt>
            <dd className="text-ink-1">{clientLabel(prompt.info)}</dd>
            <dt className="text-ink-3">{t("pair.extension")}</dt>
            <dd className="text-ink-1 min-w-0">
              {t("pair.extensionVersion", { version: prompt.info.version })}
              <span className="text-tau-tiny text-ink-3 ml-1.5 font-mono break-all">
                {prompt.origin}
              </span>
            </dd>
          </dl>
          <div className="border-line-1 rounded-tau-md mb-4 flex items-center gap-3.5 border px-3.5 py-3">
            <div className="flex gap-1.5" aria-label={t("pair.code", { code: prompt.code })}>
              {prompt.code.split("").map((digit, index) => (
                <span
                  key={index}
                  className="border-line-1 text-tau-title-lg text-ink-1 grid h-11 w-9 place-items-center rounded-[10px] border font-mono font-semibold"
                >
                  {digit}
                </span>
              ))}
            </div>
            <p className="text-tau-meta">{t("pair.verify")}</p>
          </div>
          <p className="text-tau-meta text-ink-3 mb-1">{t("pair.permissions")}</p>
          <ul className="flex flex-col">
            {REQUIRED_SCOPES.map(scope => (
              <li key={scope} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-ink-1 font-medium">{companionScopeMeta(scope, t).label}</div>
                  <div className="text-tau-meta text-ink-3">
                    {companionScopeMeta(scope, t).detail}
                  </div>
                </div>
                <span className="text-tau-sm text-ink-3">{t("pair.required")}</span>
              </li>
            ))}
            <li className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-ink-1 font-medium">{companionScopeMeta("tools", t).label}</div>
                <div className="text-tau-meta text-ink-3">
                  {companionScopeMeta("tools", t).detail}
                </div>
              </div>
              <Switch
                aria-label={companionScopeMeta("tools", t).label}
                checked={tools}
                onCheckedChange={setTools}
              />
            </li>
          </ul>
          <p className="text-tau-meta text-ink-3 mt-3">{t("pair.persist")}</p>
        </DialogBody>
      )}
    </Dialog>
  );
}
