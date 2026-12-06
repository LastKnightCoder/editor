import type { EntityRef } from "@/entity/ref";
import type { IArticle, ICreateArticle } from "./article";
import type { InsightMark, InsightStatus } from "./content-insights";
import type { KnowledgeMark } from "./knowledge-insights";
import type { GatherGroup } from "./compose";
import type { TodoItem } from "./todo";

export interface InsightComposition {
  ref: { kind: "article"; id: number };
  contentId: number;
  seedId: string;
  groups: GatherGroup[];
  seedPending: boolean;
  pending: boolean;
}

export interface InsightActionData {
  todoId?: number;
  output?: { ref: EntityRef; contentId: number };
  composition?: InsightComposition;
  draftCardId?: number;
  draftStatus?: InsightStatus;
}

export interface InsightIdentity {
  source: "knowledge" | "content";
  id: number;
  key: string;
}

export interface InsightNoteInput {
  contentId: number;
  title?: string;
  type?: string;
}

export function knowledgeMarkKey(
  mark: Pick<KnowledgeMark, "kind" | "ends" | "text" | "under">
): string {
  const contents = mark.ends.map(end => end.contentId).sort((a, b) => a - b);
  return `${mark.kind}\u0000${mark.under ?? ""}\u0000${contents.length ? contents.join(",") : (mark.text ?? "").trim()}`;
}

export const contentMarkKey = (mark: InsightMark) =>
  `${mark.kind}\u0000${mark.target?.contentId ?? ""}\u0000${mark.kind === "gap" ? mark.text.trim() : mark.anchor}`;

export interface InsightActionInputs {
  defer: {
    identity: InsightIdentity;
    title: string;
    description?: string;
    notes?: InsightNoteInput[];
  };
  undoDefer: { identity: InsightIdentity; todoId: number; previousStatus: InsightStatus };
  compose: {
    nodeId: number;
    key: string;
    article: ICreateArticle;
    intent: string;
    groupName: string;
    fromCardId?: number;
  };
  composition: { contentId: number };
  seedApplied: { contentId: number; seedId: string };
  complete: { contentId: number };
}
export interface InsightActionResults {
  defer: { item: TodoItem; created: boolean; previousStatus: InsightStatus };
  undoDefer: boolean;
  compose: IArticle;
  composition: InsightComposition | null;
  seedApplied: boolean;
  complete: boolean;
}
export type InsightActionRequest = {
  [K in keyof InsightActionInputs]: { kind: K; input: InsightActionInputs[K] };
}[keyof InsightActionInputs];
