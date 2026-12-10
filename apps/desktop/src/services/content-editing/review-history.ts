import { deleteCacheFile } from "@/commands/cache";
import { useContentEditReviewStore } from "./proposal-store";
import { useContentEditReviewSessionStore } from "./review-session-store";

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const HISTORY_SIZE = 100;
const retained = new Map<string, number>();

export function retainContentEditProposal(proposalId: string) {
  retained.set(proposalId, (retained.get(proposalId) ?? 0) + 1);
  return () => {
    const count = (retained.get(proposalId) ?? 1) - 1;
    if (count) retained.set(proposalId, count);
    else retained.delete(proposalId);
  };
}

/** 待审、部分处理和结果未确认的提案不参与历史淘汰。 */
export async function cleanupContentEditHistory(databaseName: string, timestamp = Date.now()) {
  if (!databaseName) return;
  const database = databaseName.replace(/\.db$/, "");
  const state = useContentEditReviewStore.getState();
  const sessions = useContentEditReviewSessionStore.getState();
  const waiting = new Set(
    Object.values(sessions.records)
      .filter(record => record.status === "pending" || record.status === "submitted")
      .map(record => record.proposalId)
  );
  const history = Object.values(state.proposals)
    .filter(
      proposal =>
        proposal.databaseName?.replace(/\.db$/, "") === database &&
        proposal.status !== "pending_review" &&
        !proposal.commitPending &&
        !proposal.pendingSuggestions &&
        !(proposal.suggestions && proposal.pendingSuggestions === undefined) &&
        !waiting.has(proposal.proposalId) &&
        !retained.has(proposal.proposalId)
    )
    .sort((left, right) => right.updatedAt - left.updatedAt);
  const expired = history.filter(
    (proposal, index) => index >= HISTORY_SIZE || proposal.updatedAt < timestamp - RETENTION_MS
  );
  const proposalIds = new Set(expired.map(proposal => proposal.proposalId));
  const checkpoints = Object.values(state.checkpoints).filter(checkpoint =>
    proposalIds.has(checkpoint.proposalId)
  );
  // 先撤掉索引，新的应用/撤销不能再取得正在淘汰的历史。
  state.removeHistory(
    [...proposalIds],
    checkpoints.map(checkpoint => checkpoint.checkpointId)
  );
  sessions.removeHistory(
    Object.values(sessions.records)
      .filter(
        record =>
          proposalIds.has(record.proposalId) ||
          ((record.status === "completed" || record.status === "cancelled") &&
            !state.proposals[record.proposalId] &&
            record.updatedAt < timestamp - RETENTION_MS)
      )
      .map(record => record.sessionId)
  );
  const removed = [];
  for (const entry of useContentEditReviewStore
    .getState()
    .garbage.filter(file => file.databaseName?.replace(/\.db$/, "") === database)) {
    try {
      await deleteCacheFile(entry.filePath, { databaseName: entry.databaseName });
      removed.push(entry);
    } catch (error) {
      console.warn("[content-edit-cache] 历史缓存清理失败", {
        filePath: entry.filePath,
        databaseName: entry.databaseName,
        error,
      });
    }
  }
  useContentEditReviewStore.getState().clearGarbage(removed);
}
