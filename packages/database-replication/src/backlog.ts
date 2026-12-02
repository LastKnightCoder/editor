export interface ReplicaBacklog {
  readonly waiting: boolean;
  readonly conflict: boolean;
  readonly incompatible: boolean;
  readonly invalid: boolean;
}

export const replicaBacklogSql = `SELECT
  EXISTS(SELECT 1 FROM replica_applications WHERE status='waiting')
    OR EXISTS(SELECT 1 FROM replica_inbox WHERE status='received') AS waiting,
  EXISTS(SELECT 1 FROM replica_applications WHERE status='conflict') AS conflict,
  EXISTS(SELECT 1 FROM replica_inbox WHERE status='incompatible') AS incompatible,
  EXISTS(SELECT 1 FROM replica_inbox WHERE status='invalid') AS invalid`;

export function readReplicaBacklog(value: unknown): ReplicaBacklog {
  if (!value || typeof value !== "object") throw new Error("复制积压回执无效");
  const flag = (name: keyof ReplicaBacklog) => {
    const result: unknown = Reflect.get(value, name);
    if (result === 0 || result === 0n) return false;
    if (result === 1 || result === 1n) return true;
    throw new Error(`复制积压回执无效: ${name}`);
  };
  return {
    waiting: flag("waiting"),
    conflict: flag("conflict"),
    incompatible: flag("incompatible"),
    invalid: flag("invalid"),
  };
}
