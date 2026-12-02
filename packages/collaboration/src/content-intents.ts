import * as Y from "yjs";
import { readDocumentIdentity } from "./document-version";
import { replaceText } from "./shared-values";

export interface ContentDocumentIntent {
  id: string;
  baseHash: string;
  kind: string;
  payload: string;
}

export interface ContentIntentReplay {
  id: string;
  hash: string;
  checkpoint: boolean;
  state: Uint8Array;
}

/** 只在隔离的原检查点上转换；相同耐久意图必须产生相同结构身份。 */
export function applyContentTitleIntents(
  doc: Y.Doc,
  baseHash: string,
  intents: readonly ContentDocumentIntent[]
): void {
  readDocumentIdentity(doc);
  const seen = new Set<string>();
  const edits = intents.map(intent => {
    if (
      !/^[a-f0-9]{32}$/.test(intent.id) ||
      seen.has(intent.id) ||
      intent.baseHash !== baseHash ||
      intent.kind !== "title"
    )
      throw new Error("正文待处理意图的身份、基线或类型不一致，原数据已保留");
    seen.add(intent.id);
    const value: unknown = JSON.parse(intent.payload);
    if (
      !value ||
      typeof value !== "object" ||
      !("before" in value) ||
      typeof value.before !== "string" ||
      !("after" in value) ||
      typeof value.after !== "string" ||
      value.after.length > 500
    )
      throw new Error("正文标题意图无效，原数据已保留");
    const clientId = Number.parseInt(intent.id.slice(0, 13), 16);
    return { clientId, title: value.after };
  });
  const clients = new Set(doc.store.clients.keys());
  for (const edit of edits) {
    if (clients.has(edit.clientId)) throw new Error("正文意图结构身份冲突，原数据已保留");
    clients.add(edit.clientId);
  }
  const clientId = doc.clientID;
  try {
    for (const edit of edits) {
      doc.clientID = edit.clientId;
      doc.transact(() => replaceText(doc.getText("title"), edit.title), "content-title-intent");
    }
  } finally {
    doc.clientID = clientId;
  }
}
