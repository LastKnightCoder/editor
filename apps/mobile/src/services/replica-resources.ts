import { invoke } from "@tauri-apps/api/core";
import { Buffer } from "@tau/database-replication/bytes";
import {
  bytesHash,
  libraryObjectRoot,
  type ReplicaObjectProvider,
  type ReplicationStatus,
} from "@tau/database-replication/transport";
import { readResourceManifest, resourceReferenceId } from "@tau/db-schema/replication";
import type { ChunkManifest } from "@tau/db-schema/sync-protocol";
import type { MobileCaptureScope, ReplicaInvoke } from "./replica-capture";
import { trackLibraryRequest } from "./ipc-requests";

type ResourceProgress = NonNullable<ReplicationStatus["resources"]>;
interface ResourceEndpoint {
  rows(sql: string): Promise<Record<string, unknown>[]>;
}
const chunkHash = async (bytes: Uint8Array) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer)).toString("hex");

/** 清单随事实复制，分片逐个校验；完整原件确认后才记录本机可用。 */
export class MobileReplicaResources {
  private after = "";
  private completed = new Set<string>();
  private failures = new Map<string, string>();
  private published = new Set<string>();
  private readonly scope: MobileCaptureScope;
  private readonly root: string;
  constructor(
    scope: MobileCaptureScope,
    private readonly endpoint: ResourceEndpoint,
    private readonly provider: ReplicaObjectProvider,
    private readonly check: () => void,
    private readonly transport: ReplicaInvoke = invoke
  ) {
    this.scope = structuredClone(scope);
    this.root = `${libraryObjectRoot(scope.configuration.sourceId, scope.configuration.epoch)}resources/chunks/`;
    if (
      !["resource_blobs", "resource_local_files"].every(table =>
        scope.configuration.tables.includes(table)
      )
    )
      throw new Error("REPLICA_RESOURCES_INVALID: 资源捕获范围不完整");
  }
  private async request<T>(
    action: "resolve" | "readChunk" | "installChunk",
    id: string,
    part?: number,
    bytes?: Uint8Array
  ): Promise<T> {
    this.check();
    resourceReferenceId(`tau-resource:${id}`);
    const result = await trackLibraryRequest(
      this.transport<T>("library_resource", {
        payload: {
          scope: {
            expectedDatabaseName: this.scope.database,
            expectedGeneration: this.scope.configuration.generation,
            expectedSourceId: this.scope.configuration.sourceId,
          },
          action,
          reference: `tau-resource:${id}`,
          ...(part === undefined ? {} : { chunk: part }),
          ...(bytes ? { bytes: Buffer.from(bytes).toString("base64") } : {}),
        },
      }),
      "library_resource"
    );
    this.check();
    return result;
  }
  private rememberPublished(hash: string) {
    this.published.delete(hash);
    this.published.add(hash);
    if (this.published.size > 4096) {
      const first = this.published.values().next().value;
      if (first) this.published.delete(first);
    }
  }
  private async transfer(id: string, manifest: ChunkManifest): Promise<boolean> {
    const ready = await this.request<unknown>("resolve", id);
    if (ready !== null && typeof ready !== "string")
      throw new Error("RESOURCE_INVALID: 原生资源就绪回执无效");
    for (let index = 0; index < manifest.chunks.length; index++) {
      this.check();
      const part = manifest.chunks[index];
      if (!part) throw new Error("RESOURCE_INVALID: 分片位置缺失");
      if (typeof ready === "string" && this.published.has(part.sha256)) continue;
      const encoded = await this.request<unknown>("readChunk", id, index);
      let bytes: Uint8Array | undefined;
      if (encoded !== null) {
        if (typeof encoded !== "string" || encoded.length > Math.ceil(part.size / 3) * 4)
          throw new Error("RESOURCE_INVALID: 原生分片回执超过预算");
        bytes = Buffer.from(encoded, "base64");
        if (bytes.length !== part.size || (await chunkHash(bytes)) !== part.sha256)
          throw new Error("RESOURCE_INVALID: 原生分片回执校验失败");
        this.check();
        if (!this.published.has(part.sha256)) {
          await this.provider.putImmutable(`${this.root}${part.sha256}.bin`, bytes);
          this.check();
          this.rememberPublished(part.sha256);
        }
      } else {
        bytes = await this.provider.get(`${this.root}${part.sha256}.bin`);
        this.check();
        if (!bytes) return false;
        if (bytes.length !== part.size || (await chunkHash(bytes)) !== part.sha256)
          throw new Error("RESOURCE_INVALID: 远端分片校验失败，原清单保留");
        this.check();
        const installed = await this.request<unknown>("installChunk", id, index, bytes);
        if (installed !== true) throw new Error("RESOURCE_INVALID: 原生分片未确认安装");
        this.rememberPublished(part.sha256);
      }
    }
    const assembled =
      typeof ready === "string" ? ready : await this.request<unknown>("resolve", id);
    if (assembled !== null && typeof assembled !== "string")
      throw new Error("RESOURCE_INVALID: 原生文件装配回执无效");
    return typeof assembled === "string";
  }
  async sync(limit = 4): Promise<ResourceProgress> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32)
      throw new Error("RESOURCE_INVALID: 资源同步分页超过预算");
    this.check();
    const read = () =>
      this.endpoint.rows(
        `SELECT id FROM resource_blobs WHERE id>'${this.after}' ORDER BY id LIMIT ${limit}`
      );
    let rows = await read();
    this.check();
    if (!rows.length && this.after) {
      this.after = "";
      rows = await read();
      this.check();
    }
    for (const row of rows) {
      if (typeof row.id !== "string") throw new Error("RESOURCE_INVALID: 资源分页身份无效");
      const id = resourceReferenceId(`tau-resource:${row.id}`);
      try {
        const raw = (
          await this.endpoint.rows(`SELECT manifest FROM resource_blobs WHERE id='${id}'`)
        )[0]?.manifest;
        this.check();
        if (typeof raw !== "string") throw new Error("RESOURCE_INVALID: 资源清单不是文本");
        const manifest = readResourceManifest(JSON.parse(raw), bytesHash);
        if (manifest.rootHash !== id) throw new Error("RESOURCE_INVALID: 资源身份与清单不同");
        if (await this.transfer(id, manifest)) this.completed.add(id);
        else this.completed.delete(id);
        this.failures.delete(id);
      } catch (error) {
        this.check();
        this.completed.delete(id);
        this.failures.set(id, error instanceof Error ? error.message : String(error));
      }
      this.after = id;
    }
    const total = (await this.endpoint.rows("SELECT count(*) AS total FROM resource_blobs"))[0]
      ?.total;
    this.check();
    const count = Number(total);
    if (
      (typeof total !== "number" && typeof total !== "bigint") ||
      !Number.isSafeInteger(count) ||
      count < 0
    )
      throw new Error("RESOURCE_INVALID: 资源数量回执无效");
    return {
      examined: rows.length,
      pending: Math.max(0, count - this.completed.size),
      failed: [...this.failures].map(([id, error]) => ({ id, error })),
    };
  }
}
