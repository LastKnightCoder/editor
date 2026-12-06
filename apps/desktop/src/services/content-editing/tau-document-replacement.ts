import {
  validateContentContracts,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import {
  encodeTauMarkdown,
  hasTauMarkdownSyntax,
  isTauBlockMarkdown,
  isTauMarkdown,
  tauMarkdownEquals,
} from "@tau/markdown";
import { desktopMarkdown } from "@/utils/markdown";
import { EditEngineError } from "./edit-engine";
import { assertNoMarkdownInEditedTauText, isBlankTauDocument } from "./tau-raw-text-guard";
import { decodeTauEditSource } from "./tau-scoped-plan";

export async function prepareTauDocumentReplacement(originalSource: string, source: string) {
  const original = decodeTauEditSource(originalSource, false);
  if (!source.trim())
    return encodeTauMarkdown([], { metadata: original.metadata, processor: desktopMarkdown });
  const { contracts: stored = {}, ...originalMetadata } = original.metadata;
  const previous = await validateContentContracts(stored);
  if (!isTauMarkdown(source)) {
    if (!isBlankTauDocument(original.content))
      throw new EditEngineError(
        "FORMAT_REQUIRED",
        "全文回写必须使用读取到的 Tau Markdown 协议（保留 <!-- tau-markdown:1 --> 版本头；大段普通 Markdown 可放入 ```tau-md 围栏），不能降级为普通 Markdown"
      );
    const blockMarkdown = isTauBlockMarkdown(source);
    if (!blockMarkdown && hasTauMarkdownSyntax(source))
      throw new EditEngineError(
        "INVALID_NATIVE_MARKDOWN",
        "普通 Markdown 中包含损坏或混用的 Tau 语法，请修正协议头、:::tau 属性头及围栏，或只提交普通 Markdown"
      );
    const content = blockMarkdown
      ? decodeTauEditSource(source, true).content
      : desktopMarkdown.importFromMarkdown(source);
    if (blockMarkdown) assertNoMarkdownInEditedTauText(originalSource, source);
    return encodeTauMarkdown(content, {
      metadata: { ...originalMetadata, contracts: previous },
      processor: desktopMarkdown,
    });
  }
  const parsed = decodeTauEditSource(source, false);
  assertNoMarkdownInEditedTauText(originalSource, source);
  const { contracts: supplied = {}, ...suppliedMetadata } = parsed.metadata;
  if (!supplied || typeof supplied !== "object" || Array.isArray(supplied))
    throw new EditEngineError("INVALID_NATIVE_MARKDOWN", "文档契约字典必须为 JSON 对象");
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
