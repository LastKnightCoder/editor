import { createHash } from "node:crypto";
import { gzip, gunzip, gunzipSync } from "node:zlib";
import { promisify } from "node:util";

const compress = promisify(gzip);
const decompress = promisify(gunzip);
export const MAX_HISTORY_PAYLOAD_BYTES = 8 * 1024 * 1024;
const HEADER_BYTES = 36;

function invalid(): Error {
  return new Error("HISTORY_PAYLOAD_INVALID: 历史载荷损坏、编码不支持或超过大小上限");
}

export function decodeHistoryPayload(codec: string, payload: Uint8Array): Buffer {
  if (!Buffer.isBuffer(payload) && !(payload instanceof Uint8Array)) throw invalid();
  const bytes = Buffer.from(payload);
  if (!bytes.length || bytes.length > MAX_HISTORY_PAYLOAD_BYTES) throw invalid();
  if (codec === "raw") return bytes;
  if (codec !== "gzip-v1" || bytes.length < HEADER_BYTES + 18) throw invalid();
  const length = bytes.readUInt32LE(0);
  if (!length || length > MAX_HISTORY_PAYLOAD_BYTES) throw invalid();
  try {
    const raw = gunzipSync(bytes.subarray(HEADER_BYTES), { maxOutputLength: length });
    if (
      raw.length !== length ||
      !createHash("sha256").update(raw).digest().equals(bytes.subarray(4, HEADER_BYTES))
    )
      throw invalid();
    return raw;
  } catch {
    throw invalid();
  }
}

export async function compressHistoryPayload(input: Uint8Array): Promise<Buffer | null> {
  if (!Buffer.isBuffer(input) && !(input instanceof Uint8Array)) throw invalid();
  const raw = Buffer.from(input);
  if (!raw.length || raw.length > MAX_HISTORY_PAYLOAD_BYTES) throw invalid();
  const compressed = await compress(raw);
  if (compressed.length + HEADER_BYTES >= raw.length) return null;
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt32LE(raw.length, 0);
  createHash("sha256").update(raw).digest().copy(header, 4);
  const payload = Buffer.concat([header, compressed]);
  const verified = await decompress(compressed, { maxOutputLength: raw.length });
  if (!verified.equals(raw)) throw invalid();
  return payload;
}
