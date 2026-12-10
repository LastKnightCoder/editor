/** 分组填空与双向卡的内容派生，不包含持久化或调度操作。 */
import { extractClozeGroupsFromNodes } from "./flashcard-cloze";

export interface FlashcardReversibleMeta {
  direction: "forward" | "reverse";
  syncOnEdit?: boolean;
}
export function extractSiblingGroupId(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>).siblingGroupId;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}
export function extractReversibleMeta(data: unknown): FlashcardReversibleMeta | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>).reversiblePair;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.direction !== "forward" && obj.direction !== "reverse") return null;
  return {
    direction: obj.direction,
    syncOnEdit: obj.syncOnEdit !== false,
  };
}
export function reverseFlashcardContent<T>(
  prompt: T[],
  data: { answer?: string; answerRich?: T[] },
  textToNodes: (text: string) => T[],
  plainText: (nodes: T[]) => string
): { prompt: T[]; answer: string; answerRich: T[] } {
  return {
    prompt:
      data.answerRich?.length && plainText(data.answerRich).trim()
        ? structuredClone(data.answerRich)
        : textToNodes(data.answer?.trim() ?? ""),
    answer: plainText(prompt).trim(),
    answerRich: structuredClone(prompt),
  };
}
export function expandFlashcardDraft<
  TNode,
  TDraft extends {
    type: string;
    prompt: TNode[];
    data: { answer?: string; answerRich?: TNode[] };
  },
>(
  draft: TDraft,
  options: {
    splitClozeGroups?: boolean;
    reversible?: boolean;
    textToNodes(text: string): TNode[];
    plainText(nodes: TNode[]): string;
  }
): TDraft[] {
  const groups =
    draft.type === "cloze" && options.splitClozeGroups !== false
      ? extractClozeGroupsFromNodes(draft.prompt)
      : [];
  if (groups.length > 1) {
    const siblingGroupId = crypto.randomUUID();
    return groups.map(clozeGroup => ({
      ...draft,
      data: { ...draft.data, siblingGroupId, clozeGroup },
    }));
  }
  if (draft.type === "qa" && options.reversible) {
    const siblingGroupId = crypto.randomUUID();
    const reverse = reverseFlashcardContent(
      draft.prompt,
      draft.data,
      options.textToNodes,
      options.plainText
    );
    if (!options.plainText(reverse.prompt).trim()) throw new Error("双向卡需要参考答案");
    return [
      {
        ...draft,
        data: {
          ...draft.data,
          siblingGroupId,
          reversiblePair: { direction: "forward", syncOnEdit: true },
        },
      },
      {
        ...draft,
        prompt: reverse.prompt,
        data: {
          ...draft.data,
          answer: reverse.answer,
          answerRich: reverse.answerRich,
          siblingGroupId,
          reversiblePair: { direction: "reverse", syncOnEdit: true },
        },
      },
    ];
  }
  return [draft];
}
