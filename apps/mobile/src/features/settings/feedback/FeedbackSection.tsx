// 反馈页：顶栏轻 Tab 切换「写反馈」与「我的反馈」，表单合并写作与截图纸卡并吸底提交。
// 失败保留草稿原样重试（同一 clientRequestId 服务端幂等）；成功后清空草稿。

import {
  feedbackTranslator,
  useFeedbackI18n,
  feedbackText,
  feedbackIssueText,
  type FeedbackMessageKey,
} from "./i18n";
import type { FeedbackIssue } from "./errors";
import { useRef, useState } from "react";
import {
  Bug,
  ChevronLeft,
  ImagePlus,
  Lightbulb,
  Lock,
  MessageCircle,
  MonitorSmartphone,
  ScrollText,
  type LucideIcon,
} from "lucide-react";
import { getTheme } from "@tau/themes";
import { useThemeStore } from "@tau/themes/react";
import { cn } from "@tau/ui";
import { PageHeader, PageHeaderButton } from "../../../components/PageHeader";
import { useEdgeFade } from "../../../hooks/useScrollState";
import { useMobileI18n } from "../../../services/i18n-react";
import { GroupCard, GroupRow, SwitchButton } from "../components/ui";
import { useSettingsShellI18n } from "../shell.i18n";
import { ActionButton } from "../storage/fields";
import { useAppVersion } from "../about/useAppVersion";
import { APPEARANCE_LABELS } from "../components/OverviewSection";
import { toast } from "../../../components/toast";
import {
  APP_FEEDBACK_LIMITS,
  type AppFeedbackKind,
  submitFeedback,
} from "../../../services/appFeedback";
import { useNavigator } from "../../../router";
import { osVersionFromUserAgent } from "./environment";
import { FeedbackInboxList } from "./FeedbackInbox";
import { ScreenshotTile } from "./ScreenshotTile";
import { useFeedbackUnread } from "./inboxStore";
import { useFeedbackDraft } from "./useFeedbackDraft";

const KINDS: { kind: AppFeedbackKind; label: FeedbackMessageKey; icon: LucideIcon }[] = [
  { kind: "bug", label: "kind.bug", icon: Bug },
  { kind: "idea", label: "kind.idea", icon: Lightbulb },
  { kind: "other", label: "kind.other", icon: MessageCircle },
];

const TABS: { key: "compose" | "mine"; label: FeedbackMessageKey }[] = [
  { key: "compose", label: "tab.compose" },
  { key: "mine", label: "tab.mine" },
];

export function FeedbackSection() {
  const { locale } = useFeedbackI18n();
  const { t: mobileT } = useMobileI18n();
  const { t: shellT } = useSettingsShellI18n();
  const router = useNavigator();
  const scrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(scrollRef, { bottom: false });
  const [tab, setTab] = useState<"compose" | "mine">("compose");
  const unread = useFeedbackUnread();
  const draft = useFeedbackDraft();
  const appVersion = useAppVersion();
  const themeName = useThemeStore(state => getTheme(state.theme)?.name ?? "");
  const appearance = useThemeStore(state => state.appearance);
  const [sending, setSending] = useState(false);
  const [issue, setError] = useState<FeedbackIssue | null>(null);
  const error = issue ? feedbackIssueText(issue) : null;
  const fileInput = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (!draft.ready || sending) return;
    setSending(true);
    setError(null);
    try {
      const input = draft.toInput({
        osVersion: osVersionFromUserAgent(window.navigator.userAgent),
        theme: APPEARANCE_LABELS[appearance]
          ? `${themeName} · ${APPEARANCE_LABELS[appearance]}`
          : themeName,
        locale: window.navigator.language,
      });
      const result = await submitFeedback(input);
      if (result.ok) {
        toast.success(feedbackTranslator.t("done.title"));
        draft.resetSubmitted(input.clientRequestId, input.imageIds);
      } else {
        setError({ kind: "response", response: result });
      }
    } catch (issue) {
      setError({ kind: "cause", cause: issue, fallback: "error.send" });
    } finally {
      setSending(false);
    }
  };

  const { fields } = draft;
  const isCompose = tab === "compose";
  const full = draft.images.length >= APP_FEEDBACK_LIMITS.images;
  const messageCount = fields.message.trim().length;
  const environmentSummary = [
    appVersion ? `v${appVersion}` : "",
    osVersionFromUserAgent(window.navigator.userAgent),
    themeName,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
      <PageHeader>
        <PageHeaderButton
          icon={<ChevronLeft size={22} strokeWidth={2.4} />}
          aria-label={mobileT("common.back")}
          onClick={() => void router.goBack("ui")}
        />
        <h1 className="sr-only">{shellT("module.feedback")}</h1>
        <div
          role="tablist"
          aria-label={feedbackTranslator.t("tab.switcher")}
          className="absolute left-1/2 flex max-w-[calc(100%-112px)] -translate-x-1/2 items-center gap-5"
        >
          {TABS.map(item => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.key)}
                className={cn(
                  "relative inline-flex shrink-0 items-center gap-1.5 py-2 text-[15.5px] transition-colors",
                  active ? "text-ink-1 font-extrabold" : "text-ink-3 font-medium"
                )}
              >
                <span>{feedbackTranslator.t(item.label)}</span>
                {item.key === "mine" && unread > 0 && (
                  <span
                    aria-label={feedbackText("inbox.unreadCount", { count: unread })}
                    className="bg-accent text-ink-inverse grid h-[16px] min-w-[16px] place-items-center rounded-full px-[5px] text-[10.5px] leading-none font-semibold tabular-nums"
                  >
                    {unread.toLocaleString(locale)}
                  </span>
                )}
                {active && (
                  <span
                    aria-hidden="true"
                    className="bg-accent absolute bottom-0.5 left-1/2 h-[3px] w-[18px] -translate-x-1/2 rounded-full"
                  />
                )}
              </button>
            );
          })}
        </div>
      </PageHeader>

      <div
        ref={scrollRef}
        data-page-footer={isCompose ? true : undefined}
        className="edge-fade-scroll mobile-page-scroll min-h-0 flex-1 overflow-y-auto px-4"
      >
        <div className="page-enter">
          {!isCompose ? (
            <FeedbackInboxList
              onOpen={feedbackId => router.push("feedbackThread", { feedbackId })}
              onCompose={() => setTab("compose")}
            />
          ) : (
            <div className="space-y-4 pt-1 pb-2">
              <div className="flex items-center gap-2">
                {KINDS.map(item => {
                  const active = fields.kind === item.kind;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.kind}
                      type="button"
                      aria-pressed={active}
                      onClick={() => draft.update({ kind: item.kind })}
                      className={cn(
                        "flex h-[38px] flex-1 items-center justify-center gap-1.5 rounded-[12px] px-2 text-[13px] transition-colors active:scale-[0.98]",
                        active
                          ? "bg-accent-soft text-accent-text ring-accent/35 font-semibold ring-1 ring-inset"
                          : "bg-surface text-ink-2 shadow-card font-medium"
                      )}
                    >
                      <Icon size={14.5} strokeWidth={active ? 2.1 : 1.85} aria-hidden="true" />
                      <span className="truncate">{feedbackTranslator.t(item.label)}</span>
                    </button>
                  );
                })}
              </div>

              <div className="bg-surface shadow-card focus-within:ring-accent/25 overflow-hidden rounded-[18px] transition-shadow focus-within:ring-2">
                <div className="px-4 pt-3.5 pb-2">
                  <textarea
                    aria-label={feedbackTranslator.t("message.label")}
                    maxLength={APP_FEEDBACK_LIMITS.message}
                    placeholder={
                      fields.kind === "idea"
                        ? feedbackTranslator.t("message.ideaPlaceholder")
                        : feedbackTranslator.t("message.problemPlaceholder")
                    }
                    value={fields.message}
                    onChange={event => draft.update({ message: event.target.value })}
                    className="input-text text-ink-1 placeholder:text-ink-3 min-h-[126px] w-full resize-none bg-transparent leading-[1.65] caret-[var(--tau-accent)] focus:outline-none"
                  />
                </div>

                <div className="border-line-2 border-t border-dashed px-3.5 pt-2.5 pb-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-ink-3 text-[12px] font-medium">
                      {feedbackTranslator.t("images.title")}
                      <span className="tabular-nums">
                        {feedbackText("images.optionalCount", {
                          count: draft.images.length,
                          max: APP_FEEDBACK_LIMITS.images,
                        })}
                      </span>
                    </p>
                    {messageCount > 0 && (
                      <span className="text-ink-3 text-[11px] tabular-nums">
                        {fields.message.length.toLocaleString(locale)} /{" "}
                        {APP_FEEDBACK_LIMITS.message.toLocaleString(locale)}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {draft.images.map(image => (
                      <ScreenshotTile key={image.id} image={image} onRemove={draft.removeImage} />
                    ))}
                    {!full && (
                      <button
                        type="button"
                        disabled={draft.processing > 0}
                        onClick={() => fileInput.current?.click()}
                        className={cn(
                          "bg-page border-track text-ink-2 flex h-[64px] items-center justify-center rounded-xl border border-dashed transition-opacity active:opacity-75 disabled:opacity-40",
                          draft.images.length === 0 ? "gap-2 px-3.5" : "w-[64px] flex-col gap-1"
                        )}
                      >
                        <ImagePlus size={16} strokeWidth={1.9} aria-hidden="true" />
                        <span className="text-[12px] font-medium">
                          {draft.processing > 0
                            ? feedbackTranslator.t("image.processing")
                            : draft.images.length === 0
                              ? feedbackTranslator.t("image.addAction")
                              : feedbackTranslator.t("image.add")}
                        </span>
                      </button>
                    )}
                  </div>
                  {draft.imageError && (
                    <p className="text-warn mt-2 text-[12px]">
                      {feedbackIssueText(draft.imageError)}
                    </p>
                  )}
                  <input
                    ref={fileInput}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    hidden
                    onChange={async event => {
                      const files = [...(event.target.files ?? [])];
                      event.target.value = "";
                      for (const file of files) await draft.addImage(file);
                    }}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-ink-3 px-1.5 text-[12px] font-medium">
                  {feedbackTranslator.t("diagnostics.title")}
                </p>
                <GroupCard>
                  <GroupRow
                    onClick={() => draft.update({ includeContext: !fields.includeContext })}
                  >
                    <span className="bg-tag-1-soft text-tag-1 grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl">
                      <MonitorSmartphone size={17} strokeWidth={1.9} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-ink-1 block text-[14.5px] font-medium">
                        {feedbackTranslator.t("environment.include")}
                      </span>
                      <span className="text-ink-3 block truncate text-[11.5px]">
                        {fields.includeContext && environmentSummary
                          ? environmentSummary
                          : feedbackTranslator.t("environment.excluded")}
                      </span>
                    </span>
                    <span onClick={event => event.stopPropagation()}>
                      <SwitchButton
                        checked={fields.includeContext}
                        onChange={() => draft.update({ includeContext: !fields.includeContext })}
                      />
                    </span>
                  </GroupRow>
                  <GroupRow onClick={() => draft.update({ includeLogs: !fields.includeLogs })}>
                    <span className="bg-tag-3-soft text-tag-3 grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl">
                      <ScrollText size={17} strokeWidth={1.9} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-ink-1 block text-[14.5px] font-medium">
                        {feedbackTranslator.t("logs.include")}
                      </span>
                      <span className="text-ink-3 block truncate text-[11.5px]">
                        {feedbackTranslator.t("logs.mobileHint")}
                      </span>
                    </span>
                    <span onClick={event => event.stopPropagation()}>
                      <SwitchButton
                        checked={fields.includeLogs}
                        onChange={() => draft.update({ includeLogs: !fields.includeLogs })}
                      />
                    </span>
                  </GroupRow>
                </GroupCard>

                {fields.includeLogs && (
                  <p className="text-warn px-2 text-[11.5px] leading-relaxed">
                    {feedbackTranslator.t("logs.privacy")}
                  </p>
                )}

                <p className="text-ink-3 flex items-center gap-1.5 px-2 pt-0.5 text-[11.5px] leading-relaxed">
                  <Lock size={12} strokeWidth={2} className="shrink-0" aria-hidden="true" />
                  <span>{feedbackTranslator.t("privacy.mobile")}</span>
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {isCompose && (
        <div
          className="bg-page flex flex-col gap-2 px-4 pt-2.5"
          style={{ paddingBottom: "calc(var(--mobile-screen-safe-bottom) + 12px)" }}
        >
          {error && (
            <p role="alert" className="text-danger px-1 text-[12.5px]">
              {error}
            </p>
          )}
          <div className="flex">
            <ActionButton
              label={
                sending
                  ? feedbackTranslator.t("action.sending")
                  : feedbackTranslator.t("window.title")
              }
              emphasis
              busy={sending}
              disabled={!draft.ready}
              onClick={() => void submit()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
