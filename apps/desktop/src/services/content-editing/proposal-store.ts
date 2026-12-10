import { create } from "zustand";
import { persist } from "zustand/middleware";
import { now } from "./review-session-helpers";
import { migrateContentEditCaches } from "@/commands/cache";
import { reviewIndexStorage } from "./review-index-storage";
import type {
  ContentEditCheckpointRecord,
  ContentEditProposalIndex,
  ContentEditProposalRecord,
  ContentEditProposalDetails,
} from "./types";

interface ContentEditReviewState {
  proposals: Record<string, ContentEditProposalIndex>;
  checkpoints: Record<string, ContentEditCheckpointRecord>;
  garbage: Array<{ filePath: string; databaseName?: string }>;
  upsertProposal: (proposal: ContentEditProposalIndex) => void;
  updateProposal: (
    proposalId: string,
    updater: (current: ContentEditProposalIndex) => ContentEditProposalIndex
  ) => void;
  supersedePendingProposals: (params: {
    conversationKey: string;
    contentId: number;
    excludeProposalId: string;
  }) => void;
  upsertCheckpoint: (checkpoint: ContentEditCheckpointRecord) => void;
  updateCheckpoint: (
    checkpointId: string,
    updater: (current: ContentEditCheckpointRecord) => ContentEditCheckpointRecord
  ) => void;
  removeHistory: (proposalIds: string[], checkpointIds: string[]) => void;
  clearGarbage: (files: ContentEditReviewState["garbage"]) => void;
}

const STORAGE_KEY = "content-edit-review-session";
type ReviewIndex = Pick<ContentEditReviewState, "proposals" | "checkpoints" | "garbage">;
let hydrationError: unknown;
let hydration: Promise<void> | undefined;

const proposalIndex = (
  proposal: ContentEditProposalRecord | ContentEditProposalIndex
): ContentEditProposalIndex => {
  const index: ContentEditProposalIndex & Partial<ContentEditProposalDetails> = { ...proposal };
  delete index.beforeMarkdown;
  delete index.patches;
  delete index.feedbackHistory;
  return index;
};

export const useContentEditReviewStore = create<ContentEditReviewState>()(
  persist(
    (set, get) => ({
      proposals: {},
      checkpoints: {},
      garbage: [],
      upsertProposal: proposal => {
        set(state => ({
          proposals: {
            ...state.proposals,
            [proposal.proposalId]: proposal,
          },
        }));
      },
      updateProposal: (proposalId, updater) => {
        const current = get().proposals[proposalId];
        if (!current) return;
        const next = updater(current);
        set(state => ({
          proposals: {
            ...state.proposals,
            [proposalId]: next,
          },
        }));
      },
      supersedePendingProposals: ({ conversationKey, contentId, excludeProposalId }) => {
        const proposals = get().proposals;
        const nextProposals = { ...proposals };
        let changed = false;
        Object.values(proposals).forEach(proposal => {
          if (
            proposal.proposalId !== excludeProposalId &&
            proposal.conversationKey === conversationKey &&
            proposal.contentId === contentId &&
            proposal.status === "pending_review"
          ) {
            nextProposals[proposal.proposalId] = {
              ...proposal,
              status: "superseded",
              updatedAt: now(),
            };
            changed = true;
          }
        });
        if (!changed) return;
        set(() => ({
          proposals: nextProposals,
        }));
      },
      upsertCheckpoint: checkpoint => {
        set(state => ({
          checkpoints: {
            ...state.checkpoints,
            [checkpoint.checkpointId]: checkpoint,
          },
        }));
      },
      updateCheckpoint: (checkpointId, updater) => {
        const current = get().checkpoints[checkpointId];
        if (!current) return;
        const next = updater(current);
        set(state => ({
          checkpoints: {
            ...state.checkpoints,
            [checkpointId]: next,
          },
        }));
      },
      removeHistory: (proposalIds, checkpointIds) => {
        if (!proposalIds.length && !checkpointIds.length) return;
        set(state => ({
          garbage: [
            ...state.garbage,
            ...proposalIds.flatMap(id =>
              state.proposals[id]
                ? [
                    {
                      filePath: state.proposals[id].proposalFilePath,
                      databaseName: state.proposals[id].databaseName,
                    },
                  ]
                : []
            ),
            ...checkpointIds.flatMap(id =>
              state.checkpoints[id]?.filePath
                ? [
                    {
                      filePath: state.checkpoints[id].filePath,
                      databaseName: state.checkpoints[id].databaseName,
                    },
                  ]
                : []
            ),
          ],
          proposals: Object.fromEntries(
            Object.entries(state.proposals).filter(([id]) => !proposalIds.includes(id))
          ),
          checkpoints: Object.fromEntries(
            Object.entries(state.checkpoints).filter(([id]) => !checkpointIds.includes(id))
          ),
        }));
      },
      clearGarbage: files => {
        if (!files.length) return;
        set(state => ({
          garbage: state.garbage.filter(
            file =>
              !files.some(
                removed =>
                  removed.filePath === file.filePath && removed.databaseName === file.databaseName
              )
          ),
        }));
      },
    }),
    {
      name: STORAGE_KEY,
      version: 2,
      skipHydration: true,
      storage: reviewIndexStorage<ReviewIndex>(),
      partialize: state => ({
        proposals: Object.fromEntries(
          Object.entries(state.proposals).map(([id, proposal]) => [id, proposalIndex(proposal)])
        ),
        checkpoints: state.checkpoints,
        garbage: state.garbage,
      }),
      migrate: persisted => {
        const state = persisted as {
          proposals?: Record<string, ContentEditProposalRecord>;
          checkpoints?: ReviewIndex["checkpoints"];
        };
        const proposals = Object.values(state.proposals ?? {});
        return {
          proposals: Object.fromEntries(
            proposals.map(proposal => [proposal.proposalId, proposalIndex(proposal)])
          ),
          checkpoints: state.checkpoints ?? {},
          garbage: [],
        };
      },
      onRehydrateStorage: () => (_state, error) => {
        hydrationError = error;
        if (error) console.warn("[content-edit-cache] 旧提案迁移失败，保留原索引", error);
      },
    }
  )
);

export const getContentEditProposal = (proposalId: string) =>
  useContentEditReviewStore.getState().proposals[proposalId];

export const getContentEditCheckpoint = (checkpointId: string) =>
  useContentEditReviewStore.getState().checkpoints[checkpointId];

export async function ensureContentEditReviewReady() {
  if (!useContentEditReviewStore.persist.hasHydrated()) {
    hydration ??= (async () => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const persisted = JSON.parse(raw) as {
            version: number;
            state: { proposals?: Record<string, ContentEditProposalRecord> };
          };
          if (persisted.version > 2) throw new Error("提案索引版本高于当前客户端");
          if (persisted.version !== 2) {
            const proposals = Object.values(persisted.state.proposals ?? {});
            if (proposals.length)
              await migrateContentEditCaches(
                proposals.map(proposal => ({
                  databaseName: proposal.databaseName,
                  proposalFilePath: proposal.proposalFilePath,
                  beforeMarkdown: proposal.beforeMarkdown,
                  patches: proposal.patches ?? [],
                  feedbackHistory: proposal.feedbackHistory ?? [],
                }))
              );
          }
        }
        await useContentEditReviewStore.persist.rehydrate();
      } catch (error) {
        hydrationError = error;
        console.warn("[content-edit-cache] 旧提案迁移失败，保留原索引", error);
      }
    })().finally(() => {
      hydration = undefined;
    });
    await hydration;
  }
  if (hydrationError)
    throw new Error("历史提案缓存暂时无法读取，请重试", { cause: hydrationError });
}
