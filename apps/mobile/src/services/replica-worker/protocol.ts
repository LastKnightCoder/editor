import type { CapturedSourceOptions } from "@tau/database-replication/captured-source";
import type {
  ReplicaCommitted,
  ReplicaConfiguration,
  ReplicaStoreOptions,
} from "@tau/database-replication/store";
import type { ReplicaBacklog } from "@tau/database-replication/backlog";
import type { ReplicaFramePage } from "@tau/database-replication/frame-pages";
import type { PublicationFlushResult } from "@tau/database-replication/publication-queue";
import type { LogicalRow, ReplicaCheckpoint, ReplicationProfile } from "@tau/db-schema/replication";
import type { MobileCaptureScope } from "../replica-capture";
import type { createMobileReplicaEndpoint } from "../replica-endpoint";

export type WorkerReplicaOptions = Pick<
  CapturedSourceOptions,
  "policies" | "maxBatches" | "maxBytes"
> &
  Pick<ReplicaStoreOptions, "eventWindow"> & {
    readonly projections?: readonly ("calendar-records" | "content" | "flashcards")[];
  };
export type WorkerReplicaDiagnostics = Awaited<
  ReturnType<typeof createMobileReplicaEndpoint>
>["diagnostics"];
export interface WorkerReplicaCalls {
  open: {
    input: { scope: MobileCaptureScope; options: WorkerReplicaOptions };
    output: { configuration: ReplicaConfiguration; profile: ReplicationProfile };
  };
  receive: { input: Uint8Array; output: "known" | "incompatible" | "invalid" };
  reconcile: { input: undefined; output: void };
  frames: { input: undefined; output: readonly Uint8Array[] };
  framesPage: { input: string | undefined; output: ReplicaFramePage };
  knownEncodings: { input: readonly string[]; output: readonly string[] };
  backlog: { input: undefined; output: ReplicaBacklog };
  flushPublications: { input: undefined; output: PublicationFlushResult };
  refreshProjections: { input: undefined; output: void };
  checkpointOpen: {
    input: undefined;
    output: { stream: number; header: ReplicaCheckpoint; rowCount: number };
  };
  checkpointNext: { input: number; output: IteratorResult<readonly LogicalRow[], undefined> };
  checkpointClose: { input: number; output: void };
  diagnostics: { input: undefined; output: WorkerReplicaDiagnostics };
  rows: { input: string; output: Record<string, unknown>[] };
}
export type WorkerReplicaCall = {
  [K in keyof WorkerReplicaCalls]: {
    type: "call";
    id: number;
    method: K;
    input: WorkerReplicaCalls[K]["input"];
  };
}[keyof WorkerReplicaCalls];
export type WorkerNativeReply = { type: "nativeReply"; id: number } & (
  | { ok: true; value: unknown }
  | { ok: false; error: string }
);
export type WorkerReplicaReply =
  | ({ type: "reply"; id: number } & ({ ok: true; value: unknown } | { ok: false; error: string }))
  | { type: "native"; id: number; command: string; args: { payload: unknown } }
  | { type: "committed"; change: ReplicaCommitted };
