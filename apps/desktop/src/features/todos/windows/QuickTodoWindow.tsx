import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Inbox } from "lucide-react";
import { Button, Loading, Select, Switch, ToastHost, toast, type SelectOption } from "@tau/ui";
import { invoke } from "@/electron";
import useSettingStore from "@/stores/useSettingStore";
import { ensureDatabaseReady } from "@/app/databaseReady";
import { useThemeRuntime } from "@/app/useThemeRuntime";
import { countTags } from "@/utils/tags";
import { todosTranslator, useTodosI18n } from "../i18n";
import { liveEntries, tagsOf } from "../model";
import { useNow, useTodoMutations, useTodoSnapshot } from "../queries";
import { QuickAddBar } from "../components/QuickAddBar";
import { GroupDot } from "../components/TodoBits";
import type { QuickAddResult } from "../quickAdd";
import "@/app/base.css";

const t = todosTranslator.t;
const COMPACT_HEIGHT = 184;
const EXPANDED_HEIGHT = 340;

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
  const [continuous, setContinuous] = useState(false);
  const [sessionCount, setSessionCount] = useState(0);
  const [barExpanded, setBarExpanded] = useState(false);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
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
    const height = barExpanded || groupMenuOpen ? EXPANDED_HEIGHT : COMPACT_HEIGHT;
    void invoke("quick-todo:resize", height);
  }, [barExpanded, groupMenuOpen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        setSessionCount(0);
        void invoke("quick-todo:hide");
      }
    };
    const onFocus = () => inputRef.current?.focus();
    const onBlur = () => setSessionCount(0);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const groups = snapshot?.groups ?? [];
  const defaultGroup = groups.find(g => g.systemType === "inbox") ?? groups[0] ?? null;
  const fallbackGroupId =
    groups.find(group => String(group.id) === selectedGroupId)?.id ?? defaultGroup?.id ?? null;

  const tagSuggestions = useMemo(() => {
    if (!snapshot) return [];
    return countTags(
      liveEntries(snapshot).map(entry => ({ tags: tagsOf(entry), usedAt: entry.updateTime }))
    );
  }, [snapshot]);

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

  const handleSubmit = useCallback(
    async (parsed: QuickAddResult, groupId: number, options?: { keepOpen?: boolean }) => {
      if (useSettingStore.getState().setting.database.active !== databaseName) return;
      await mutations.createFromQuickAdd(parsed, groupId);
      if (useSettingStore.getState().setting.database.active !== databaseName) return;
      const keepOpen = continuous || Boolean(options?.keepOpen);
      toast.success(t("toast.added", { title: parsed.title }));
      if (keepOpen) {
        setSessionCount(count => count + 1);
        requestAnimationFrame(() => inputRef.current?.focus());
        return;
      }
      setSessionCount(0);
      hideTimer.current = setTimeout(() => {
        if (useSettingStore.getState().setting.database.active === databaseName)
          void invoke("quick-todo:hide");
      }, 380);
    },
    [continuous, databaseName, mutations]
  );

  return (
    <div className="app bg-surface text-ink-1 font-tau text-tau-body flex h-screen flex-col justify-between overflow-hidden px-4 pt-3 pb-3 antialiased">
      <div className="flex items-center justify-between gap-2 pb-2 [-webkit-app-region:drag]">
        <div className="flex items-center gap-2">
          <span className="text-ink-3 text-[12px] font-medium">{t("nav.todos")}</span>
          {sessionCount > 0 && (
            <span className="bg-ok-soft text-ok rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums">
              {t("quick.sessionCount", { count: sessionCount })}
            </span>
          )}
        </div>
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
            tagSuggestions={tagSuggestions}
            onSubmit={handleSubmit}
            onExpandedChange={setBarExpanded}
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
            onOpenChange={setGroupMenuOpen}
            className="w-[144px]"
          />
        </div>
        <div className="flex items-center gap-3">
          <Switch
            size="sm"
            label={t("quick.continuous")}
            checked={continuous}
            onCheckedChange={setContinuous}
          />
          <span className="text-ink-3 font-mono text-[11px]">
            {continuous ? t("quick.submitKeep") : t("quick.submitHide")}
          </span>
        </div>
      </div>

      <ToastHost />
    </div>
  );
}
