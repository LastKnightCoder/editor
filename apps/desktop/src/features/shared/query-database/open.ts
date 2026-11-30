import { parseTaskKey } from "@tau/shared/task-assistant";
import { readQueryDetailTarget } from "@tau/shared/query-database";
import { readQueryDetail } from "@/commands/query-database";
import type { QueryDetail } from "@/commands/contracts/query-detail";
import { openEntity } from "@/services/open-content";
import { openPage } from "@/services/page-navigation";

export async function openQueryOriginal(original: NonNullable<QueryDetail["original"]>) {
  if (original.kind === "diary") return openPage("diary", { date: original.date });
  if (original.kind === "database") return openPage("database-detail", { id: original.id });
  return openEntity({
    kind: original.kind === "document" ? "project-item" : original.kind,
    id: original.id,
  });
}

export async function openQueryEntity(value: {
  kind?: unknown;
  id?: unknown;
  createdAt?: unknown;
}) {
  if (
    typeof value.kind !== "string" ||
    (typeof value.id !== "string" && typeof value.id !== "number")
  )
    return;
  const id = Number(value.id);
  if (value.kind === "diary" || value.kind === "diary-moment") {
    const target = readQueryDetailTarget({
      kind: "entity",
      ref: { ...value, id: String(value.id) },
    });
    if (target) {
      const detail = await readQueryDetail(target);
      if (detail.original) return openQueryOriginal(detail.original);
    }
  }
  if (value.kind === "card" || value.kind === "article")
    return openEntity({ kind: value.kind, id });
  if (value.kind === "document") return openEntity({ kind: "project-item", id });
  if (value.kind === "project") return openPage("project-detail", { id });
  if (value.kind === "whiteboard") return openPage("whiteboard-detail", { id });
  if (value.kind === "event" && id > 0) return openPage("schedule", { eventId: id });
  if (value.kind === "todo") {
    const target = parseTaskKey(String(value.id));
    if (target?.taskRef.kind === "todo")
      return openPage("todos", { selectedId: target.taskRef.todoId });
  }
  throw Object.assign(new Error("当前来源不支持直接打开"), {
    code: "QUERY_SOURCE_OPEN_UNSUPPORTED",
  });
}
