import * as Y from "yjs";
import { bytesToBase64, readDocumentIdentity, validateNodeDocument } from "@tau/collaboration";

/** 原生日志确认后才采用历史候选；失败保留原正文，丢确认可原包重试。 */
export async function commitLocalHistoryUpdate(
  doc: Y.Doc,
  update: Uint8Array,
  access: {
    check(): void;
    write(update: string, checkpoint: string | undefined, candidate: Y.Doc): Promise<unknown>;
    origin: unknown;
  }
) {
  access.check();
  const candidate = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(candidate, update);
    await validateNodeDocument(candidate, readDocumentIdentity(doc), doc, {
      allowLocalResources: true,
    });
    access.check();
    const raw = bytesToBase64(update);
    try {
      await access.write(raw, undefined, candidate);
    } catch (error) {
      if (!String(error).includes("HISTORY_CHECKPOINT_REQUIRED")) throw error;
      access.check();
      await access.write(raw, bytesToBase64(Y.encodeStateAsUpdate(candidate)), candidate);
    }
    access.check();
    Y.applyUpdate(doc, update, access.origin);
  } finally {
    candidate.destroy();
  }
}
