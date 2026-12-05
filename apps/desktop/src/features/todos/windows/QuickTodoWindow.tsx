import { useEffect, useRef, useState } from "react";
import { Inbox } from "lucide-react";
import { Button, Loading, Select, ToastHost, toast, type SelectOption } from "@tau/ui";
import { invoke } from "@/electron";
import useSettingStore from "@/stores/useSettingStore";
import { ensureDatabaseReady } from "@/app/databaseReady";
import { useThemeRuntime } from "@/app/useThemeRuntime";
import { todosTranslator, useTodosI18n } from "../i18n";
import { useNow, useTodoMutations, useTodoSnapshot } from "../queries";
import { QuickAddBar } from "../components/QuickAddBar";
import { GroupDot } from "../components/TodoBits";
import type { QuickAddResult } from "../quickAdd";
import "@/app/base.css";

const t = todosTranslator.t;

export default function QuickTodoWindow() {
  useThemeRuntime();
  useTodosI18n();
  const inited = useSettingStore(state => state.inited);
  const databaseName = useSettingStore(state => state.setting.database.active);
  const [connectedDatabase, setConnectedDatabase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!inited || !databaseName) return;
    let alive = true;
    setConnectedDatabase(null);
    setError(null);
    void ensureDatabaseReady(message => {
      if (alive) setError(message);
    }).then(connected => {
      if (!alive) return;
      if (connected) setConnectedDatabase(databaseName);
      else setError(previous => previous ?? t("quick.connectionFailed"));
    });
    return () => {
      alive = false;
    };
  }, [inited, databaseName, attempt]);
  if (connectedDatabase !== databaseName || !connectedDatabase) {
    return (
      <div className="app bg-surface text-ink-1 flex h-screen items-center justify-center gap-3 p-4">
        {error ? (
          <>
            <span className="text-sm">{error}</span>
            <Button size="sm" onClick={() => setAttempt(value => value + 1)}>
              {t("quick.retry")}
            </Button>
          </>
        ) : (
          <Loading label={t("quick.preparing")} />
        )}
      </div>
    );
  }
  return <QuickTodoForm key={connectedDatabase} databaseName={connectedDatabase} />;
}

function QuickTodoForm({ databaseName }: { databaseName: string }) {
  useTodosI18n();
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const now = useNow();
  const { snapshot } = useTodoSnapshot();
  const snapshotLoaded = snapshot != null;
  const mutations = useTodoMutations();
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (hideTimer.current !== null) clearTimeout(hideTimer.current);
    },
    []
  );
  useEffect(() => {
    inputRef.current?.focus();
  }, [snapshotLoaded]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void invoke("quick-todo:hide");
      }
    };
    const onFocus = () => inputRef.current?.focus();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const groups = snapshot?.groups ?? [];
  const defaultGroup = groups.find(g => g.systemType === "inbox") ?? groups[0] ?? null;
  const fallbackGroupId =
    groups.find(group => String(group.id) === selectedGroupId)?.id ?? defaultGroup?.id ?? null;

  const groupOptions: SelectOption<string>[] = groups.map(g => {
    const labelText = g.systemType === "inbox" ? t("nav.inbox") : g.title;
    return {
      value: String(g.id),
      searchText: labelText,
      label: (
        <span className="inline-flex items-center gap-1.5">
          {g.systemType === "inbox" ? (
            <Inbox className="text-accent-text size-3" strokeWidth={1.85} />
          ) : (
            <GroupDot color={g.color} className="size-[7px] rounded-[2.5px]" />
          )}
          <span className="truncate">{labelText}</span>
        </span>
      ),
    };
  });

  const handleSubmit = async (parsed: QuickAddResult, groupId: number) => {
    if (useSettingStore.getState().setting.database.active !== databaseName) return;
    await mutations.createFromQuickAdd(parsed, groupId);
    if (useSettingStore.getState().setting.database.active !== databaseName) return;
    toast.success(t("toast.added", { title: parsed.title }));
    hideTimer.current = setTimeout(() => {
      if (useSettingStore.getState().setting.database.active === databaseName)
        void invoke("quick-todo:hide");
    }, 380);
  };

  return (
    <div className="app bg-surface text-ink-1 font-tau text-tau-body flex h-screen flex-col justify-between overflow-hidden px-4 pt-3 pb-3 antialiased">
      <div className="flex items-center justify-between gap-2 pb-2 [-webkit-app-region:drag]">
        <span className="text-ink-3 text-[12px] font-medium">{t("nav.todos")}</span>
        <span className="border-line-1 bg-page text-ink-3 rounded-[5px] border px-1.5 py-0.5 font-mono text-[10.5px]">
          Esc
        </span>
      </div>

      <div className="min-h-0 flex-1">
        {groups.length > 0 && (
          <QuickAddBar
            groups={groups}
            fallbackGroupId={fallbackGroupId}
            now={now}
            onSubmit={handleSubmit}
            inputRef={inputRef}
          />
        )}
      </div>

      <div className="border-line-2 flex items-center justify-between gap-2 border-t pt-2">
        <div className="flex items-center gap-2">
          <span className="text-ink-3 text-[11.5px]">{t("doc.group")}</span>
          <Select
            size="sm"
            options={groupOptions}
            value={fallbackGroupId != null ? String(fallbackGroupId) : null}
            onValueChange={v => setSelectedGroupId(v)}
            className="w-[156px]"
          />
        </div>
        <span className="text-ink-3 font-mono text-[11px]">↵</span>
      </div>

      <ToastHost />
    </div>
  );
}
