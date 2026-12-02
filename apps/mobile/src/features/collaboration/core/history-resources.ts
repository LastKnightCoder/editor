import type { DocumentHistoryPreview } from "@tau/collaboration";
import { isSafeResource, mapContractDocumentResources } from "@tau/collaboration";
import { canonicalJson, RESOURCE_REFERENCE_PREFIX } from "@tau/db-schema/replication";
import {
  calculateHistoryResourceCandidate,
  type ScopedHistoryResourceCommit,
  type LocalHistoryResourceVersion,
} from "../../../services/content-history-resources";

export async function verifyHistoryVersionResources(
  version: LocalHistoryResourceVersion,
  check: () => void
): Promise<ScopedHistoryResourceCommit> {
  const computed = await calculateHistoryResourceCandidate(version.resourceCandidate, check);
  if (
    computed.versionId !==
    JSON.stringify([version.resourceScope.expectedDocumentId, version.versionKey])
  )
    throw new Error("CONTENT_HISTORY_CONFLICT: 资源依据与历史版本不一致");
  if (
    version.resourceInventory &&
    canonicalJson(version.resourceInventory) !== canonicalJson(computed.value)
  )
    throw new Error("CONTENT_HISTORY_CONFLICT: 历史资源清单与回放不一致");
  return { ...computed, scope: version.resourceScope };
}

export async function localizeHistoryPreview(
  preview: DocumentHistoryPreview,
  target: ScopedHistoryResourceCommit,
  previous: ScopedHistoryResourceCommit | undefined,
  resolve: (reference: string, proof: ScopedHistoryResourceCommit) => Promise<string>,
  check: () => void
) {
  let pending = 0;
  preview.value = await mapContractDocumentResources(
    preview.value,
    preview.contracts,
    async (reference, field) => {
      check();
      if (reference.startsWith(RESOURCE_REFERENCE_PREFIX)) {
        try {
          await resolve(reference, target);
          check();
        } catch (error) {
          check();
          if (!String(error).includes("RESOURCE_PENDING")) throw error;
          pending++;
        }
        return reference;
      }
      return !reference.startsWith("tau-collab") && isSafeResource(reference, field)
        ? reference
        : "";
    }
  );
  check();
  preview.unavailableResourceCount = target.value.unresolved.length;
  preview.pendingResourceCount = pending;
  if (target.value.unresolved.length) {
    preview.canRestore = false;
    preview.canUndo = false;
  }
  if (previous?.value.unresolved.length) preview.canUndo = false;
  return preview;
}
