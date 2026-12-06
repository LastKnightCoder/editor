/**
 * 洞见「写成卡片」（KL-069）：同一思路、缺一环、问了没写、还缺（WRITE_CARD_KINDS）新建一张空卡片，
 * 和标记涉及的几处连起来——卡片端建正文显式连接，文章 / 项目文档 / 日记端记谱系 distilled_from
 * （那篇 → 新卡）；问了没写、还缺不涉及笔记，只建卡片。正文留空，由用户自己写。有真实正文后才记为已处理。
 *
 * 写到一半放弃（离开时正文仍为空）就撤回：删掉卡片（其正文的显式连接随引用归零一并释放）、
 * 谱系与卡片，标记回到未处理。
 */

import type Database from "better-sqlite3";
import { DEFAULT_CARD_CONTENT } from "@/constants/card";
import type { ICard } from "@/types";
import { WRITE_CARD_KINDS } from "@/types/knowledge-insights";
import { isBlankCardContent } from "@/utils/card";
import CardTable from "./tables/card";
import EntityLineageTable from "./tables/entity-lineage";
import { knowledgeMarkKey } from "@/types/insight-actions";
import { updateInsightAction, completeInsightOutput } from "./insight-actions";
import KnowledgeAiInsightsTable, { linkCardsMutually } from "./tables/knowledge-ai-insights";

export interface PatternCardResult {
  card: ICard;
  /** 是否建立了新的显式连接（卡片端）；谱系不在此列 */
  linked: boolean;
}

export function createPatternCard(
  db: Database.Database,
  nodeId: number,
  markId: string
): PatternCardResult {
  return db.transaction(() => {
    const mark = KnowledgeAiInsightsTable.get(db, nodeId)?.result.marks.find(
      item => item.id === markId
    );
    if (
      !mark ||
      !WRITE_CARD_KINDS.has(mark.kind) ||
      (mark.status !== "open" && mark.status !== "deferred")
    ) {
      throw new Error("这一处已经处理过或已重新生成");
    }
    if (mark.draftCardId) {
      const existing = CardTable.getCardById(db, mark.draftCardId);
      if (existing) {
        completeInsightOutput(db, existing.contentId);
        return { card: existing, linked: false };
      }
    }
    const created = CardTable.createCard(db, {
      content: DEFAULT_CARD_CONTENT,
      count: 0,
      tags: [],
      isTop: false,
    });
    const target = { kind: "card", id: created.id } as const;
    let linked = false;
    for (const end of mark.ends) {
      if (end.ref.kind === "card") {
        if (linkCardsMutually(db, created.id, end.ref.id)) linked = true;
      } else {
        EntityLineageTable.record(db, { src: end.ref, dst: target, relation: "distilled_from" });
      }
    }
    updateInsightAction(
      db,
      { source: "knowledge", id: nodeId, key: knowledgeMarkKey(mark) },
      { draftCardId: created.id, draftStatus: mark.status }
    );
    return { card: CardTable.getCardById(db, created.id) as ICard, linked };
  })();
}

/** 撤回还空着的卡片；已经写了内容或卡片不存在时不动，返回 null */
export function discardPatternCard(
  db: Database.Database,
  nodeId: number,
  _markId: string,
  cardId: number
): PatternCardResult | null {
  return db.transaction(() => {
    const card = CardTable.getCardById(db, cardId) as ICard | null;
    if (!card || !isBlankCardContent(card.content)) return null;
    // 卡片正文的显式连接随 deleteCard 的引用归零一并释放，无需手工清理
    EntityLineageTable.removeToDst(db, { kind: "card", id: cardId }, "distilled_from");
    CardTable.deleteCard(db, cardId);
    const mark = KnowledgeAiInsightsTable.get(db, nodeId)?.result.marks.find(
      mark => mark.draftCardId === cardId
    );
    if (mark)
      updateInsightAction(
        db,
        { source: "knowledge", id: nodeId, key: knowledgeMarkKey(mark) },
        { draftCardId: undefined, draftStatus: undefined },
        mark.draftStatus ?? "open"
      );
    return { card, linked: false };
  })();
}
