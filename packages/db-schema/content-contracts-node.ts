import { createHash } from "node:crypto";
import {
  validateContentContractsWithDigest,
  type ContentContractDictionary,
} from "./content-contracts";

/** 主库同步事务使用同一规范化规则，不在事务内等待 WebCrypto。 */
export function validateContentContractsSync(value: unknown): ContentContractDictionary {
  return validateContentContractsWithDigest(value, canonical =>
    createHash("sha256").update(canonical).digest("hex")
  );
}
