import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";

/** 旧资料已使用的 gzip-v1：长度、SHA-256 与 gzip 字节，解码预算受原长度约束。 */
export function decodeLegacyHistoryPayload(codec: string, payload: Uint8Array): Buffer {
  const bytes = Buffer.from(payload),
    maximum = 8 * 1024 * 1024;
  const invalid = () =>
    new Error("HISTORY_PAYLOAD_INVALID: 历史载荷损坏、编码不支持或超过大小上限");
  if (!bytes.length || bytes.length > maximum) throw invalid();
  if (codec === "raw") return bytes;
  if (codec !== "gzip-v1" || bytes.length < 54) throw invalid();
  const length = bytes.readUInt32LE(0);
  if (!length || length > maximum) throw invalid();
  try {
    const state = gunzipSync(bytes.subarray(36), { maxOutputLength: length });
    if (
      state.length !== length ||
      !createHash("sha256").update(state).digest().equals(bytes.subarray(4, 36))
    )
      throw invalid();
    return state;
  } catch {
    throw invalid();
  }
}
