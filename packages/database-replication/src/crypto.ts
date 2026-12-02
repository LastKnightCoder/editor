import { sha256 } from "@noble/hashes/sha2.js";
import { Buffer, encodeUtf8 } from "./bytes";

export const randomUUID = () => globalThis.crypto.randomUUID();
export function createHash(algorithm: "sha256") {
  if (algorithm !== "sha256") throw new Error("复制摘要算法不受支持");
  const hash = sha256.create();
  return {
    update(value: string | Uint8Array) {
      hash.update(Uint8Array.from(typeof value === "string" ? encodeUtf8(value) : value));
      return this;
    },
    digest(encoding: "hex"): string {
      if (encoding !== "hex") throw new Error("复制摘要编码不受支持");
      return Buffer.from(hash.digest()).toString("hex");
    },
  };
}
