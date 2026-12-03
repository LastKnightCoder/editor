import { createI18nRuntime, createLocaleStore, defineI18n, resolveLocale } from "@tau/i18n";
import { useI18n } from "@tau/i18n/react";
import type { NotifyEntry, NotifyUi, NotifyUiChannels, PomodoroLiveUi } from "./native";
import { mobileI18n } from "../../services/i18n";
import zhCN from "./locales/notification.zh-CN.json";
import zhTW from "./locales/notification.zh-TW.json";
import enUS from "./locales/notification.en-US.json";
const messages = defineI18n({
  fallbackLocale: "zh-CN",
  resources: { "zh-CN": zhCN, "zh-TW": zhTW, "en-US": enUS },
});
export const notificationTranslator = mobileI18n.get(messages);
export function useNotificationI18n() {
  return useI18n(messages, mobileI18n);
}
const locales = Object.keys(messages.resources);
const translators = Object.fromEntries(
  locales.map(locale => [
    locale,
    createI18nRuntime({ localeSource: createLocaleStore(locale) }).get(messages),
  ])
);
export function notificationSnapshot(locale: string) {
  return translators[resolveLocale(locale, locales, messages.fallbackLocale)];
}
export type NotifyPermissionIssue = { kind: "read" | "request" | "settings"; cause: unknown };
export function notifyPermissionIssueText(issue: NotifyPermissionIssue): string {
  if (issue.cause instanceof Error && issue.cause.message) return issue.cause.message;
  if (typeof issue.cause === "string" && issue.cause) return issue.cause;
  return notificationTranslator.t(`permission.${issue.kind}`);
}

export function notificationEntryUi(
  entry: Pick<NotifyEntry, "kind" | "detail">,
  locale: string,
  snoozeMinutes: number
): NotifyUi {
  const resolved = resolveLocale(locale, locales, messages.fallbackLocale);
  const { t } = notificationSnapshot(resolved);
  return {
    locale: resolved,
    snoozeMinutes,
    kindLabel: t(`kind.${entry.kind}`),
    completeLabel: t("complete"),
    ackLabel: t("native.ack"),
    snoozeLabel: t("snooze.action", { count: snoozeMinutes }),
    snoozedBody: entry.detail
      ? t("native.snoozedDetail", { detail: entry.detail })
      : t("native.snoozed"),
  };
}

export function notificationChannelUi(locale: string): NotifyUiChannels {
  const { t } = notificationSnapshot(locale);
  return {
    todo: {
      name: t("native.channel.todo.name"),
      description: t("native.channel.todo.description"),
    },
    event: {
      name: t("native.channel.event.name"),
      description: t("native.channel.event.description"),
    },
    pomodoro: {
      name: t("native.channel.pomodoro.name"),
      description: t("native.channel.pomodoro.description"),
    },
  };
}

export function pomodoroLiveUi(locale: string): PomodoroLiveUi {
  const resolved = resolveLocale(locale, locales, messages.fallbackLocale);
  const raw = messages.resources[resolved as keyof typeof messages.resources] ?? zhCN;
  return {
    locale: resolved,
    channelName: raw["native.channel.pomodoroLive.name"],
    channelDescription: raw["native.channel.pomodoroLive.description"],
    focusLabel: raw["pomodoroLive.focus"],
    breakLabel: raw["pomodoroLive.break"],
    longBreakLabel: raw["pomodoroLive.longBreak"],
    pausedLabel: raw["pomodoroLive.paused"],
    waitingBreakLabel: raw["pomodoroLive.waitingBreak"],
    waitingLongBreakLabel: raw["pomodoroLive.waitingLongBreak"],
    waitingFocusTemplate: raw["pomodoroLive.waitingFocus"],
    pauseAction: raw["pomodoroLive.pause"],
    resumeAction: raw["pomodoroLive.resume"],
    skipBreakAction: raw["pomodoroLive.skipBreak"],
    advanceAction: raw["pomodoroLive.advance"],
    stopAction: raw["pomodoroLive.stop"],
    kindLabel: raw["kind.pomodoro"],
    singleDoneTitle: raw["pomodoro.title"],
    singleDoneBodyTemplate: raw["pomodoro.body"],
    breakNextTemplate: raw["pomodoro.breakNext"],
    longBreakNextTemplate: raw["pomodoro.longBreakNext"],
    focusNextTemplate: raw["pomodoro.focusNext"],
    cycleDoneTemplate: raw["pomodoro.cycleDone"],
    tapToContinue: raw["pomodoro.tapToContinue"],
  };
}
