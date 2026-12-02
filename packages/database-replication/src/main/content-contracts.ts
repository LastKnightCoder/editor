import { validateContentContractsWithDigest } from "@tau/db-schema/content-contracts";
import { createHash } from "../crypto";

export const validateContentContractsSync = (value: unknown) =>
  validateContentContractsWithDigest(value, canonical =>
    createHash("sha256").update(canonical).digest("hex")
  );
