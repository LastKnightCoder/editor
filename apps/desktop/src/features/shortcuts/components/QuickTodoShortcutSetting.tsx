import { useState } from "react";
import { Button } from "@tau/ui";
import { isMac, platform } from "@/platform";
import { DEFAULT_QUICK_TODO_SHORTCUT } from "@/commands/contracts/quick-todo-shortcut";
import { useQuickTodoShortcut } from "../queries";
import { comboFromKeyboardEvent } from "../registry";
import { useShortcutsI18n } from "../i18n";
import { ShortcutKeys } from "./ShortcutParts";

export function QuickTodoShortcutSetting() {
  const { t } = useShortcutsI18n();
  const { query, update } = useQuickTodoShortcut();
  const [draft, setDraft] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  if (platform.kind !== "electron") return null;
  const combo = draft ?? query.data?.combo ?? DEFAULT_QUICK_TODO_SHORTCUT;
  return (
    <div className="border-line-1 mb-6 rounded-xl border p-4">
      <p className="text-ink-1 text-tau-body font-medium">{t("action.global.quickTodo")}</p>
      <p className="text-ink-3 text-tau-sm mt-1">{t("settings.quickTodoHint")}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          disabled={query.isPending || update.isPending}
          onClick={() => setRecording(value => !value)}
          onKeyDown={event => {
            if (!recording || event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.stopPropagation();
              setRecording(false);
              return;
            }
            if (!(isMac ? event.metaKey : event.ctrlKey)) return;
            const key = /^Key([A-Z])$/.exec(event.code)?.[1] ?? event.key;
            if (!/^[A-Z0-9]$|^F(?:[1-9]|1[0-9]|2[0-4])$/.test(key)) return;
            event.preventDefault();
            event.stopPropagation();
            setDraft(
              comboFromKeyboardEvent(
                {
                  ...event,
                  key,
                  code: event.code,
                  metaKey: event.metaKey,
                  ctrlKey: event.ctrlKey,
                  altKey: event.altKey,
                  shiftKey: event.shiftKey,
                },
                isMac
              )
            );
            setRecording(false);
          }}
        >
          {recording ? t("settings.pressShortcut") : <ShortcutKeys combo={combo} />}
        </Button>
        <Button
          size="sm"
          disabled={!draft || update.isPending}
          onClick={() => update.mutate(combo, { onSuccess: () => setDraft(null) })}
        >
          {t("settings.saveShortcut")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={update.isPending}
          onClick={() => {
            setRecording(false);
            update.mutate(DEFAULT_QUICK_TODO_SHORTCUT, { onSuccess: () => setDraft(null) });
          }}
        >
          {t("settings.resetShortcut")}
        </Button>
      </div>
      {(query.isError || update.isError || query.data?.registered === false) && (
        <p role="alert" className="text-danger text-tau-sm mt-2">
          {t(query.isError ? "settings.shortcutLoadFailed" : "settings.shortcutUnavailable")}
        </p>
      )}
    </div>
  );
}
