import { createHistoryResourceAdmission } from "@tau/collaboration/replication";
import { createHash } from "node:crypto";
import { decodeHistoryPayload } from "../history-payload";

export const {
  historyResourceRowValidation,
  expectedHistoryResourceValue,
  historyResourcePayloadHash,
} = createHistoryResourceAdmission(
  bytes => createHash("sha256").update(bytes).digest("hex"),
  decodeHistoryPayload
);
