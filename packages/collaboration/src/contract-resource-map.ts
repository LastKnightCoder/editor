import type { SharedContent } from "./protocol";
import {
  NODE_CONTRACT_PROPERTY,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import {
  contentResourceSlots,
  contentResourceValues,
  mapNodeResources,
} from "@tau/db-schema/content-resources";
export async function mapContractDocumentResources(
  value: SharedContent,
  contracts: ContentContractDictionary,
  map: (reference: string, field: string) => Promise<string>
): Promise<SharedContent> {
  const mapped = new Map<string, Promise<string>>();
  const transform = (reference: string, field = "") => {
    const key = JSON.stringify([reference, field]);
    let result = mapped.get(key);
    if (!result) {
      result = map(reference, field);
      mapped.set(key, result);
    }
    return result;
  };
  const visit = async (
    node: SharedContent["content"][number]
  ): Promise<SharedContent["content"][number]> => {
    if (!Array.isArray(node.children)) return node;
    const id = node[NODE_CONTRACT_PROPERTY];
    const contract = typeof id === "string" ? contracts[id] : undefined;
    if (!contract || contract.domain !== "editor-node" || contract.type !== node.type)
      throw new Error("资源投影缺少匹配的节点契约");
    const replacements = new Map<string, string>();
    for (const slot of contentResourceSlots(node, contract.resources))
      for (const reference of contentResourceValues(slot))
        replacements.set(reference, await transform(reference));
    return {
      ...mapNodeResources(node, contract.resources, reference => replacements.get(reference)),
      children: await Promise.all(node.children.map(visit)),
    };
  };
  return {
    ...value,
    bannerBg: value.bannerBg ? await transform(value.bannerBg, "bannerBg") : value.bannerBg,
    content: await Promise.all(value.content.map(visit)),
  };
}
