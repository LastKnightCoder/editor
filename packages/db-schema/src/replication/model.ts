import type { FieldValue, RowReference, SqlValue, ValueReference } from "./value";
import type { JsonReferenceDefinition } from "./profile";

export interface Stamp {
  readonly clock: string;
  readonly actor: string;
  readonly sequence: string;
}
export interface WriteMutation {
  readonly kind: "create" | "update" | "restore";
  readonly row: RowReference;
  readonly fields: Readonly<Record<string, FieldValue>>;
  readonly previous?: RowReference;
  readonly deletedBy?: string;
}
export interface DeleteMutation {
  readonly kind: "delete";
  readonly row: RowReference;
}
export type Mutation = WriteMutation | DeleteMutation;
export interface ReplicaEvent extends Stamp {
  readonly protocol: 1;
  readonly source: string;
  readonly epoch: string;
  readonly profile: string;
  readonly id: string;
  readonly dependencies: readonly string[];
  readonly mutations: readonly Mutation[];
}
export interface ReplicaPublicationGroup {
  readonly id: string;
  readonly events: readonly string[];
}
export interface VersionedField {
  readonly value: FieldValue;
  readonly stamp: Stamp;
  readonly event: string;
  readonly sources?: readonly string[];
}
export interface ReplicaValueCodec {
  readonly rowValidation?: {
    readonly reads: readonly string[];
    /** 仅适用于结果完全取决于 row 与 read 的同步纯校验。 */
    readonly cacheable?: true;
    validate(row: ReplicaSqlRow, read: ReplicaSqlRead): void;
  };
  fromSql(
    values: readonly SqlValue[],
    previous: FieldValue | undefined,
    context: {
      readonly actor: string;
      readonly event: string;
      readonly clock?: string;
      readonly sequence?: string;
    }
  ): FieldValue;
  toSql(value: FieldValue): readonly SqlValue[];
  merge(left: FieldValue, right: FieldValue): FieldValue;
  normalizeSql?(values: readonly SqlValue[]): readonly SqlValue[];
  references?(value: FieldValue): readonly ValueReference[];
  sqlReferences?(values: readonly SqlValue[]): readonly {
    readonly column: number;
    readonly definitions: readonly JsonReferenceDefinition[];
  }[];
}
export type ReplicaSqlRow = Readonly<Record<string, SqlValue>>;
export type ReplicaSqlRead = (table: string, key: readonly SqlValue[]) => ReplicaSqlRow | undefined;
export type ReplicaCodecs = Readonly<Record<string, ReplicaValueCodec>>;
export interface LogicalRow {
  readonly ref: RowReference;
  readonly deleted: boolean;
  readonly lifecycle: Stamp;
  readonly lifecycleEvent: string;
  readonly fields: Readonly<Record<string, VersionedField>>;
}
export interface ReplicaCheckpoint {
  readonly protocol: 1;
  readonly source: string;
  readonly epoch: string;
  readonly profile: string;
  readonly id: string;
  readonly rows: readonly LogicalRow[];
}
export interface ReplicaCheckpointSource {
  readonly header: ReplicaCheckpoint;
  readonly rowCount: number;
  readonly pages: AsyncIterable<readonly LogicalRow[]>;
}
export interface ValidationIssue {
  readonly code: string;
  readonly detail?: string;
}
export interface EventOutcome {
  readonly event: string;
  readonly status: "applied" | "conflict" | "waiting";
  readonly reason?: string;
  readonly dependencies?: readonly string[];
  readonly conflictId?: string;
}
export interface MergePlan {
  readonly rows: readonly LogicalRow[];
  readonly outcomes: readonly EventOutcome[];
}

export const replicaEventId = (actor: string, sequence: string) => `${actor}#${sequence}`;
