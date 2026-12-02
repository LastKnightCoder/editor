import { lazy, Suspense, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { Button } from "@tau/ui";
import { listPomodoroNotes } from "@/commands/pomodoro";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { useDatabaseQuery } from "@/hooks/useDatabaseQuery";
import useSettingStore from "@/stores/useSettingStore";
import { databaseQueryKey } from "@/services/command-context";
import { getPomodoroLocale, pomoText, usePomodoroI18n } from "../i18n";

const ContentEditor = lazy(() => import("@/components/ContentEditor"));
const commands = { listPomodoroNotes };

export function SessionNotes({ sessionId }: { sessionId: number }) {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const { connectionId } = useDatabaseCommands(commands, databaseName);
  return (
    <NotesForSession
      key={`${databaseName}:${connectionId}:${sessionId}`}
      sessionId={sessionId}
      databaseName={databaseName}
      connectionId={connectionId}
    />
  );
}

function NotesForSession({
  sessionId,
  databaseName,
  connectionId,
}: {
  sessionId: number;
  databaseName: string;
  connectionId?: string;
}) {
  usePomodoroI18n();
  const [pages, setPages] = useState([0]);
  const [selected, setSelected] = useState<number | null>(null);
  const after = pages.at(-1) ?? 0;
  const query = useDatabaseQuery(
    commands,
    { databaseName, connectionId },
    {
      queryKey: databaseQueryKey(
        ["pomodoro", "notes", databaseName, sessionId, after],
        connectionId
      ),
      queryFn: bound => bound.listPomodoroNotes({ sessionId, after }),
      placeholderData: keepPreviousData,
      staleTime: 0,
    }
  );
  return (
    <div className="text-tau-meta space-y-3 px-3 py-2">
      <p className="text-ink-2">{pomoText("notes.hint")}</p>
      {query.isError && (
        <div role="alert" className="text-danger flex items-center gap-2">
          <span>{pomoText("notes.error")}</span>
          <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
            {pomoText("notes.retry")}
          </Button>
        </div>
      )}
      {query.isPending && <p role="status">{pomoText("notes.loading")}</p>}
      {query.isSuccess && query.data.items.length === 0 && (
        <p className="text-ink-2">{pomoText("notes.empty")}</p>
      )}
      {query.data?.items.map(note => (
        <section key={note.eventId}>
          <button
            type="button"
            aria-expanded={selected === note.eventId}
            onClick={() => setSelected(selected === note.eventId ? null : note.eventId)}
            className="hover:bg-hover flex w-full items-start gap-2 rounded-[8px] px-2 py-2 text-left outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
          >
            <span className="min-w-0 flex-1">
              <span className="text-ink-1 block truncate font-medium">{note.title}</span>
              <span className="text-ink-2">
                {new Intl.DateTimeFormat(getPomodoroLocale(), {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                }).format(note.startDate)}
              </span>
            </span>
            {note.hidden && <span className="text-ink-2 shrink-0">{pomoText("notes.hidden")}</span>}
          </button>
          {selected === note.eventId && (
            <Suspense fallback={<p role="status">{pomoText("notes.loading")}</p>}>
              <div className="text-tau-body px-2 py-3">
                <ContentEditor contentId={note.contentId} readonly />
              </div>
            </Suspense>
          )}
        </section>
      ))}
      {(pages.length > 1 ||
        (query.data?.nextAfter !== null && query.data?.nextAfter !== undefined)) && (
        <div className="flex justify-between gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={pages.length === 1 || query.isFetching}
            onClick={() => {
              setSelected(null);
              setPages(previous => previous.slice(0, -1));
            }}
          >
            {pomoText("notes.previous")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={query.data?.nextAfter == null || query.isFetching}
            onClick={() => {
              const next = query.data?.nextAfter;
              if (next != null) {
                setSelected(null);
                setPages(previous => [...previous, next]);
              }
            }}
          >
            {pomoText("notes.next")}
          </Button>
        </div>
      )}
    </div>
  );
}
