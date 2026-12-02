import {
  canonicalJson,
  type ReplicaCodecs,
  type ReplicationProfile,
} from "@tau/db-schema/replication";
import { createHash } from "./crypto";
import type { NativeScalar } from "./driver";
import type { ReplicaRowAddress } from "./codec-admissions";

type Rule = NonNullable<ReplicaCodecs[string]["rowValidation"]>;
export interface AdmissionRead {
  readonly address: ReplicaRowAddress;
  readonly signature: string;
}
interface Proof {
  readonly reads: readonly AdmissionRead[];
  readonly bytes: number;
}
const memoByProfile = new Map<string, CodecAdmissionMemo>();

/** 只记已成功纯校验的输入摘要与实际读取地址，不保留正文或二进制。 */
export class CodecAdmissionMemo {
  private readonly entries = new Map<string, Proof>();
  private readonly rules = new WeakMap<Rule["validate"], number>();
  private nextRule = 0;
  private bytes = 0;
  static for(profile: ReplicationProfile) {
    let memo = memoByProfile.get(profile.hash);
    if (!memo) {
      memo = new CodecAdmissionMemo();
    } else memoByProfile.delete(profile.hash);
    memoByProfile.set(profile.hash, memo);
    while (memoByProfile.size > 4) {
      const first = memoByProfile.keys().next().value;
      if (first === undefined) break;
      memoByProfile.delete(first);
    }
    return memo;
  }
  key(rule: Rule, address: ReplicaRowAddress, signature: string) {
    let id = this.rules.get(rule.validate);
    if (id === undefined) {
      id = ++this.nextRule;
      this.rules.set(rule.validate, id);
    }
    return canonicalJson([id, rule.reads, address.table, address.key, signature]);
  }
  get(key: string) {
    const known = this.entries.get(key);
    if (known) {
      this.entries.delete(key);
      this.entries.set(key, known);
    }
    return known;
  }
  set(key: string, reads: readonly AdmissionRead[]) {
    const bytes = (key.length + canonicalJson(reads).length) * 2 + 64;
    if (bytes > 4 * 1024 * 1024) return;
    const previous = this.entries.get(key);
    if (previous) {
      this.bytes -= previous.bytes;
      this.entries.delete(key);
    }
    this.entries.set(key, { reads, bytes });
    this.bytes += bytes;
    while (this.bytes > 4 * 1024 * 1024) {
      const first = this.entries.entries().next().value;
      if (!first) break;
      this.entries.delete(first[0]);
      this.bytes -= first[1].bytes;
    }
  }
}

export function admissionRowSignature(
  row: Readonly<Record<string, NativeScalar>> | undefined,
  columns: readonly string[]
): string {
  if (!row) return "absent";
  const hash = createHash("sha256");
  for (const column of columns) {
    const value = row[column] ?? null;
    if (value instanceof Uint8Array) {
      hash.update(canonicalJson([column, "blob", value.byteLength])).update(value);
    } else if (typeof value === "bigint")
      hash.update(canonicalJson([column, "integer", String(value)]));
    else if (typeof value === "number") {
      const bits = new Uint8Array(8);
      new DataView(bits.buffer).setFloat64(0, value, false);
      hash.update(canonicalJson([column, "real"])).update(bits);
    } else hash.update(canonicalJson([column, value === null ? "null" : "text", value]));
  }
  return hash.digest("hex");
}
