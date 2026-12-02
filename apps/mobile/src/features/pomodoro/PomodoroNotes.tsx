import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import * as tauri from "../../services/tauri";
import { activeDatabase, databaseReplacementState } from "../../services/database-runtime";
import { getPomodoroLocale, pomoText, usePomodoroI18n } from "./i18n";

export function PomodoroNotes({
  sessionId,
  onOpenEvent,
}: {
  sessionId: number;
  onOpenEvent: (eventId: number) => void;
}) {
  const database = activeDatabase();
  const generation = databaseReplacementState(database).version;
  return (
    <NotesForSession
      key={`${database}:${generation}:${sessionId}`}
      sessionId={sessionId}
      database={database}
      generation={generation}
      onOpenEvent={onOpenEvent}
    />
  );
}

function NotesForSession({
  sessionId,
  database,
  generation,
  onOpenEvent,
}: {
  sessionId: number;
  database: string;
  generation: number;
  onOpenEvent: (eventId: number) => void;
}) {
  usePomodoroI18n();
  const [pages, setPages] = useState([0]);
  const after = pages.at(-1) ?? 0;
  const query = useQuery({
    queryKey: ["pomodoro", "notes", database, generation, sessionId, after],
    queryFn: () => tauri.pomodoroListNotes({ sessionId, after }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  return (
    <div className="space-y-3">
      <p className="text-ink-2 text-sm leading-relaxed">{pomoText("notes.hint")}</p>
      {query.isError && (
        <div role="alert" className="text-danger text-sm">
          <p>{pomoText("notes.error")}</p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="text-accent mt-2 min-h-10 font-semibold"
          >
            {pomoText("notes.retry")}
          </button>
        </div>
      )}
      {query.isPending && (
        <p role="status" className="text-ink-2 text-sm">
          {pomoText("notes.loading")}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && (
        <p className="text-ink-2 py-3 text-sm">{pomoText("notes.empty")}</p>
      )}
      {query.data?.items.map(note => (
        <button
          key={note.eventId}
          type="button"
          onClick={() => onOpenEvent(note.eventId)}
          className="hover:bg-hover focus-visible:outline-accent flex min-h-12 w-full items-center gap-3 rounded-xl py-3 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="text-ink-1 block truncate text-sm font-semibold">{note.title}</span>
            <span className="text-ink-2 mt-1 block text-xs">
              {new Intl.DateTimeFormat(getPomodoroLocale(), {
                year: "numeric",
                month: "short",
                day: "numeric",
              }).format(note.startDate)}
              {note.hidden ? ` · ${pomoText("notes.hidden")}` : ""}
            </span>
          </span>
          <ChevronRight size={17} className="text-ink-2 shrink-0" aria-hidden />
        </button>
      ))}
      {(pages.length > 1 || query.data?.nextAfter != null) && (
        <div className="flex justify-between gap-3">
          <button
            type="button"
            disabled={pages.length === 1 || query.isFetching}
            onClick={() => setPages(previous => previous.slice(0, -1))}
            className="text-accent min-h-11 text-sm font-semibold disabled:opacity-40"
          >
            {pomoText("notes.previous")}
          </button>
          <button
            type="button"
            disabled={query.data?.nextAfter == null || query.isFetching}
            onClick={() => {
              const next = query.data?.nextAfter;
              if (next != null) setPages(previous => [...previous, next]);
            }}
            className="text-accent min-h-11 text-sm font-semibold disabled:opacity-40"
          >
            {pomoText("notes.next")}
          </button>
        </div>
      )}
    </div>
  );
}
