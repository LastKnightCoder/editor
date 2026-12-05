import type { VLProjectUpgradeStatus, VLUpgradePhase } from "@/types/vibe-learning";

export type UpgradeMode = "missing" | "cards-only" | "all";

export function computeUpgradeCounts(status: VLProjectUpgradeStatus | null) {
  const all = status?.resources ?? [];
  const ready = all.filter(r => r.ready);
  const legacyIndex = ready.filter(r => !r.indexUpToDate);
  const missingCards = ready.filter(r => !r.hasCard);
  const needAny = ready.filter(r => !r.indexUpToDate || !r.hasCard);
  const unready = all.filter(r => !r.ready);
  return { all, ready, legacyIndex, missingCards, needAny, unready };
}

export const isUpgradePhaseActive = (phase: VLUpgradePhase) =>
  phase === "queued" || phase === "indexing" || phase === "card";

export function getUpgradeGapSignature(status: VLProjectUpgradeStatus | null) {
  return computeUpgradeCounts(status)
    .needAny.map(
      resource =>
        `${resource.resourceId}:${resource.indexUpToDate ? 1 : 0}:${resource.hasCard ? 1 : 0}`
    )
    .sort()
    .join(",");
}
