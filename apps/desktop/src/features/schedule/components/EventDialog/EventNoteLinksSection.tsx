import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText, Link2, Plus, Unlink } from "lucide-react";
import { Button, IconButton, toast } from "@tau/ui";
import { EntityPicker } from "@/components/EntityPicker";
import {
  attachCalendarEventNote,
  detachCalendarEventNote,
  listCalendarEventNotes,
} from "@/commands/calendar";
import { createArticle } from "@/commands/article";
import { locateEntity } from "@/commands/entity";
import { DEFAULT_ARTICLE_CONTENT } from "@/constants";
import { usePage } from "@/page/PageProvider";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useDatabaseConnected from "@/hooks/useDatabaseConnected";
import useSettingStore from "@/stores/useSettingStore";
import { databaseQueryKey, getDatabaseConnection } from "@/services/command-context";
import type { CalendarEventNoteLink, EntityCandidate, EntityKind } from "@/types";
import { scheduleText, useScheduleI18n } from "../../i18n";

const LINK_KIND: Record<string, EntityKind | undefined> = {
  card: "card",
  article: "article",
  "project-item": "project_item",
  project_item: "project_item",
  diary: "diary-moment",
  "diary-moment": "diary-moment",
};

const noteCommands = {
  attachCalendarEventNote,
  detachCalendarEventNote,
  listCalendarEventNotes,
  createArticle,
  locateEntity,
};

export function EventNoteLinksSection({
  eventId,
  eventTitle,
  readonly,
}: {
  eventId: number;
  eventTitle: string;
  readonly?: boolean;
}) {
  useScheduleI18n();
  const { navigator } = usePage();
  const queryClient = useQueryClient();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const database = useSettingStore(state => state.setting.database.active);
  const connected = useDatabaseConnected();
  const { commands, connectionId } = useDatabaseCommands(noteCommands, database);
  const scope = useMemo(
    () => ({ database, connectionId, eventId }),
    [database, connectionId, eventId]
  );
  const currentScope = useRef(scope);
  currentScope.current = scope;
  useEffect(() => {
    pending.current = false;
    setSaving(false);
  }, [scope]);
  const isCurrent = () =>
    alive.current &&
    currentScope.current === scope &&
    useSettingStore.getState().setting.database.active === database &&
    (!connectionId || getDatabaseConnection(database)?.connectionId === connectionId);

  const queryKey = databaseQueryKey(
    ["schedule", database.replace(/\.db$/, ""), "notes", eventId] as const,
    connectionId
  );
  const { data: links = [] } = useQuery({
    queryKey,
    queryFn: () => commands.listCalendarEventNotes(eventId),
    enabled: connected && eventId > 0,
    staleTime: 15_000,
  });

  if (eventId <= 0) return null;

  const invalidate = () => void queryClient.invalidateQueries({ queryKey });
  const save = async (apply: () => Promise<void>) => {
    if (!connected || readonly || pending.current || !isCurrent()) return;
    pending.current = true;
    setSaving(true);
    try {
      await apply();
    } catch {
      if (isCurrent()) toast.error(scheduleText("feedback.saveFailed"));
    } finally {
      if (isCurrent()) {
        pending.current = false;
        setSaving(false);
      }
    }
  };

  const openLink = async (link: CalendarEventNoteLink) => {
    const target = await commands
      .locateEntity({
        contentId: link.contentId,
        kind: LINK_KIND[link.type ?? ""],
      })
      .catch(() => null);
    if (!isCurrent()) return;
    if (target?.kind === "article") navigator.push("article-detail", { id: target.id });
    else if (target?.kind === "project_item" && target.projectId != null)
      navigator.push("project-detail", { id: target.projectId, itemId: target.id });
    else if (target?.kind === "diary-moment")
      navigator.push("diary", { date: target.date, moment: String(target.id) });
    else if (target?.kind === "card") navigator.push("cards", { cardId: target.id });
    else toast.info(scheduleText("notes.missing"));
  };

  const attachPicked = async (picked: EntityCandidate[]) => {
    let added = 0;
    for (const c of picked) {
      if (c.contentId == null) continue;
      await commands.attachCalendarEventNote({
        eventId,
        contentId: c.contentId,
        title: c.title,
        type: c.kind,
      });
      added += 1;
    }
    invalidate();
    if (added > 0 && isCurrent()) toast.success(scheduleText("notes.attached", { count: added }));
  };

  const createMeetingNote = async () => {
    const title = eventTitle.trim() || scheduleText("notes.defaultTitle");
    const article = await commands.createArticle({
      title: title.length > 40 ? `${title.slice(0, 40)}…` : title,
      content: DEFAULT_ARTICLE_CONTENT,
      bannerBg: "",
      bannerPosition: "center",
      isTop: false,
      author: "",
      links: [],
      tags: [],
      isDelete: false,
      count: 0,
    });
    await commands.attachCalendarEventNote({
      eventId,
      contentId: article.contentId,
      title: article.title,
      type: "article",
    });
    invalidate();
    if (isCurrent()) navigator.push("article-detail", { id: article.id });
  };

  return (
    <div className="flex flex-col gap-2">
      {links.length === 0 ? (
        <span className="text-ink-3 text-[12px]">{scheduleText("notes.linkedEmpty")}</span>
      ) : (
        <div className="flex flex-col gap-1.5">
          {links.map(link => (
            <div
              key={link.id}
              onClick={() => void openLink(link)}
              className="bg-surface border-line-1 hover:border-ink-3 group flex cursor-pointer items-center gap-2.5 rounded-[10px] border px-2.5 py-2 transition-colors"
            >
              <span className="text-ink-2 grid size-6 shrink-0 place-items-center rounded-[7px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]">
                <FileText className="size-[13px]" strokeWidth={1.75} />
              </span>
              <span className="text-ink-1 min-w-0 flex-1 truncate text-[12.5px] font-medium">
                {link.title || `#${link.contentId}`}
              </span>
              <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                <IconButton
                  className="size-[22px] rounded-[6px]"
                  onClick={e => {
                    e.stopPropagation();
                    void openLink(link);
                  }}
                >
                  <ExternalLink className="size-[12px]" strokeWidth={1.75} />
                </IconButton>
                {!readonly && (
                  <IconButton
                    title={scheduleText("notes.detach")}
                    className="size-[22px] rounded-[6px]"
                    disabled={saving || !connected}
                    onClick={e => {
                      e.stopPropagation();
                      void save(async () => {
                        await commands.detachCalendarEventNote(link.id);
                        invalidate();
                      });
                    }}
                  >
                    <Unlink className="size-[12px]" strokeWidth={1.75} />
                  </IconButton>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {!readonly && (
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            icon={Link2}
            disabled={saving || !connected}
            onClick={() => setPickerOpen(true)}
          >
            {scheduleText("notes.linkExisting")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={Plus}
            disabled={saving || !connected}
            onClick={() => void save(createMeetingNote)}
          >
            {scheduleText("notes.createArticle")}
          </Button>
        </div>
      )}
      <EntityPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        kinds={["card", "article", "project_item", "diary-moment"]}
        title={scheduleText("notes.linkedTitle")}
        onConfirm={picked => save(() => attachPicked(picked))}
      />
    </div>
  );
}
