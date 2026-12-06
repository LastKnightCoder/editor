import {
  validateContentContracts,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { encodeTauMarkdown, isTauMarkdown, tauMarkdownEquals } from "@tau/markdown";
import { desktopMarkdown } from "@/utils/markdown";
import { EditEngineError } from "./edit-engine";
import { decodeTauEditSource } from "./tau-scoped-plan";

export async function prepareTauDocumentReplacement(originalSource: string, source: string) {
  const original = decodeTauEditSource(originalSource, false);
  if (!source.trim())
    return encodeTauMarkdown([], { metadata: original.metadata, processor: desktopMarkdown });
  if (!isTauMarkdown(source))
    throw new EditEngineError(
      "FORMAT_REQUIRED",
      "全文回写必须使用读取到的 Tau Markdown 协议，不能降级为普通 Markdown"
    );
  const parsed = decodeTauEditSource(source, false);
  const { contracts: stored = {}, ...originalMetadata } = original.metadata;
  const { contracts: supplied = {}, ...suppliedMetadata } = parsed.metadata;
  if (!supplied || typeof supplied !== "object" || Array.isArray(supplied))
    throw new EditEngineError("INVALID_NATIVE_MARKDOWN", "文档契约字典必须为 JSON 对象");
  const previous = await validateContentContracts(stored);
  if (
    !tauMarkdownEquals({ ...originalMetadata, ...suppliedMetadata }, originalMetadata) ||
    Object.entries(supplied).some(
      ([id, contract]) => Object.hasOwn(previous, id) && !tauMarkdownEquals(contract, previous[id])
    )
  )
    throw new EditEngineError("IMMUTABLE_METADATA", "已有契约和文档元信息不能修改", {
      reason: "contract_or_metadata_modified",
    });
  let contracts: ContentContractDictionary;
  try {
    contracts = await validateContentContracts({
      ...previous,
      ...(await validateContentContracts(supplied)),
    });
  } catch (error) {
    throw new EditEngineError("INVALID_NATIVE_MARKDOWN", "文档契约字典无效，请核对契约定义和摘要", {
      failure: error instanceof Error ? error.name : "unknown",
    });
  }
  return encodeTauMarkdown(parsed.content, {
    metadata: { ...originalMetadata, contracts },
    processor: desktopMarkdown,
  });
}
