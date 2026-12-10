import { useWorkspaceI18n } from "./workspace.i18n";
import { useAskI18n } from "./askI18n";
import {
  CalendarDays,
  ChevronRight,
  KeyRound,
  ListChecks,
  NotebookPen,
  Sparkles,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  CONTENT_CHAT_SCOPE,
  listRecentChats,
  useChatStore,
} from "../../services/aiChat/chatController";
import { suggestionsFor, suggestionPrompt } from "./suggestions";

const DAY = 86_400_000;

/** 建议卡的图标与标签色，按位置轮换 */
const SUGGESTION_STYLES = [
  { Icon: CalendarDays, tone: "bg-tag-2-soft text-tag-2" },
  { Icon: ListChecks, tone: "bg-tag-1-soft text-tag-1" },
  { Icon: NotebookPen, tone: "bg-tag-3-soft text-tag-3" },
  { Icon: Sparkles, tone: "bg-tag-4-soft text-tag-4" },
];

function greetingKey(now = new Date()) {
  const hour = now.getHours();
  return hour < 5
    ? "empty.night"
    : hour < 12
      ? "empty.morning"
      : hour < 18
        ? "empty.afternoon"
        : "empty.evening";
}

function formatRecentTime(time: number, locale: string, now = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const date = new Date(time);
  if (time >= today) {
    return new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  }
  if (time >= today - 6 * DAY) {
    return new Intl.DateTimeFormat(locale, { weekday: "short" }).format(date);
  }
  return new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }).format(date);
}

export function ChatEmpty(props: {
  onPick(text: string): void;
  databaseName?: string;
  onOpenSession?(sessionId: string): void;
  onOpenHistory?(): void;
}) {
  const { t } = useWorkspaceI18n();
  const { t: suggestionText } = useAskI18n();

  return (
    <div className="px-1.5 pt-8 pb-4">
      <h2 className="text-ink-1 text-[24px] leading-[1.35] font-bold">
        {t("empty.greeting", { greeting: t(greetingKey()) })}
        <br />
        <span className="text-accent-text">{t("empty.title")}</span>
      </h2>
      <p className="text-ink-2 text-tau-meta mt-1.5 leading-relaxed">{t("empty.hint")}</p>
      <div className="mt-6 grid grid-cols-2 gap-2.5">
        {suggestionsFor().map((key, index) => {
          const { Icon, tone } = SUGGESTION_STYLES[index % SUGGESTION_STYLES.length];
          return (
            <button
              key={key}
              type="button"
              onClick={() => props.onPick(suggestionPrompt(key))}
              className="bg-surface shadow-card text-ink-1 text-tau-body flex min-h-[92px] flex-col items-start gap-2 rounded-[18px] p-3 text-left leading-snug transition-transform active:scale-[0.98]"
            >
              <span className={`grid h-7 w-7 place-items-center rounded-[9px] ${tone}`}>
                <Icon size={15} aria-hidden="true" />
              </span>
              {suggestionText(key)}
            </button>
          );
        })}
      </div>

      {props.databaseName && props.onOpenSession && props.onOpenHistory ? (
        <RecentChatsSection
          databaseName={props.databaseName}
          onOpenSession={props.onOpenSession}
          onOpenHistory={props.onOpenHistory}
        />
      ) : null}
    </div>
  );
}

function RecentChatsSection(props: {
  databaseName: string;
  onOpenSession(sessionId: string): void;
  onOpenHistory(): void;
}) {
  const { t, locale } = useWorkspaceI18n();
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const chats = useChatStore(state => state.chats);

  const recentQuery = useQuery({
    queryKey: ["aiChat", "recent", props.databaseName],
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      try {
        return await listRecentChats(props.databaseName);
      } catch (error) {
        console.warn("[ai-chat] 读取最近对话失败", { databaseName: props.databaseName }, error);
        throw error;
      }
    },
  });
  const recentItems = recentQuery.data ?? [];
  if (recentItems.length === 0) return null;

  return (
    <section className="mt-7">
      <div className="mb-2 flex items-center justify-between px-1">
        <h3 className="text-ink-3 text-tau-sm font-semibold">{t("empty.recent")}</h3>
        <button
          type="button"
          onClick={props.onOpenHistory}
          className="text-ink-2 active:text-ink-1 text-tau-sm inline-flex items-center gap-0.5 font-semibold"
        >
          {t("empty.allHistory")}
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="setting-group">
        {recentItems.map(item => {
          const liveState = chats[item.id];
          const urgent =
            (liveState?.approvals.length ?? 0) > 0 || (liveState?.questions.length ?? 0) > 0;
          const live = !!liveState?.runId || urgent;
          const fromNote =
            item.scope === CONTENT_CHAT_SCOPE && !!item.domainRef?.startsWith("content:");
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => props.onOpenSession(item.id)}
              className="bg-surface active:bg-press [&+&]:before:bg-line-1 relative flex w-full items-start gap-3 px-[14px] py-2.5 text-left [&+&]:before:absolute [&+&]:before:top-0 [&+&]:before:right-0 [&+&]:before:left-[14px] [&+&]:before:h-px"
            >
              <span className="min-w-0 flex-1">
                <span className="text-ink-1 text-tau-body flex items-center gap-1.5 font-medium">
                  {live && (
                    <span
                      aria-label={t("history.generating")}
                      className={`h-[7px] w-[7px] shrink-0 rounded-full ${
                        urgent ? "bg-danger" : "bg-accent pulse-soft"
                      }`}
                    />
                  )}
                  <span className="truncate">{item.title || t("chat.new")}</span>
                </span>
                <span className="text-ink-3 text-tau-sm block truncate">
                  {live
                    ? t("history.generatingText")
                    : fromNote
                      ? t("history.fromNote", {
                          count: item.messageCount,
                          number: number(item.messageCount),
                        })
                      : t("history.questions", {
                          count: item.messageCount,
                          number: number(item.messageCount),
                        })}
                </span>
              </span>
              <span className="text-ink-3 text-tau-sm shrink-0 pt-0.5 tabular-nums">
                {formatRecentTime(item.updateTime, locale)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** 未给「对话」分配模型：入口照常可进，这里引导去设置 */
export function ChatSetup(props: { hasProvider: boolean; onSetup(): void; footer?: ReactNode }) {
  const { t } = useWorkspaceI18n();
  return (
    <div className="px-1 pt-10">
      <span className="bg-accent-soft text-accent-text mx-auto grid h-[72px] w-[72px] place-items-center rounded-[24px]">
        <KeyRound size={30} aria-hidden="true" />
      </span>
      <h2 className="text-ink-1 mt-4 text-center text-[18px] font-extrabold">{t("setup.title")}</h2>
      <p className="text-ink-2 text-tau-meta mt-1.5 text-center leading-relaxed">
        {props.hasProvider ? t("setup.assigned") : t("setup.empty")}
      </p>
      <button
        type="button"
        onClick={props.onSetup}
        className="bg-accent text-ink-inverse text-tau-body shadow-lift mt-6 h-12 w-full rounded-[14px] font-semibold"
      >
        {props.hasProvider ? t("setup.select") : t("setup.add")}
      </button>
      {props.footer}
    </div>
  );
}
