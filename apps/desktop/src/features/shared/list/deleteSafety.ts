import type { getContentDeleteSafety } from "@/commands/content";
import type { getPublicShareContentStatus } from "@/commands/public-share";
import type { PublicShareTarget } from "@/types/public-share";
import { listTranslator } from "./i18n";

interface SafetyCommands {
  getContentDeleteSafety: typeof getContentDeleteSafety;
  getPublicShareContentStatus: typeof getPublicShareContentStatus;
}

export async function loadDeleteSafety(
  commands: SafetyCommands,
  targets: readonly (PublicShareTarget & { contentId: number })[]
) {
  const contentIds = [...new Set(targets.map(item => item.contentId).filter(id => id > 0))];
  const [safety, shares] = await Promise.all([
    commands.getContentDeleteSafety(contentIds),
    Promise.all(targets.map(({ kind, id }) => commands.getPublicShareContentStatus({ kind, id }))),
  ]);
  const published = shares.filter(status => status.share !== null).length;
  return {
    blockingReason:
      safety.collaborativeContentIds.length > 0
        ? listTranslator.t("batch.collaborationBlocked", {
            count: safety.collaborativeContentIds.length,
          })
        : undefined,
    safePoints:
      published > 0 ? [listTranslator.t("batch.publishedKept", { count: published })] : [],
  };
}

export async function assertDeleteSafety(
  commands: Pick<SafetyCommands, "getContentDeleteSafety">,
  contentIds: readonly number[]
) {
  const safety = await commands.getContentDeleteSafety([
    ...new Set(contentIds.filter(id => id > 0)),
  ]);
  if (safety.collaborativeContentIds.length > 0) {
    throw new Error(
      listTranslator.t("batch.collaborationBlocked", {
        count: safety.collaborativeContentIds.length,
      })
    );
  }
}
