import { mapContractDocumentResources, type ContentNode } from "@tau/collaboration";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";

/** 候选先冻结，异步文件读取不借用随后变化的正文或契约。 */
export async function prepareLibraryContentResources(
  content: readonly unknown[],
  contracts: ContentContractDictionary,
  access: { prepare(reference: string, field: string): Promise<string>; check(): void }
) {
  const captured = structuredClone({ content, contracts });
  access.check();
  const value = await mapContractDocumentResources(
    {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: captured.content as ContentNode[],
    },
    captured.contracts,
    async (reference, field) => {
      access.check();
      const mapped = await access.prepare(reference, field);
      access.check();
      return mapped;
    }
  );
  access.check();
  return { content: value.content, contracts: captured.contracts };
}
