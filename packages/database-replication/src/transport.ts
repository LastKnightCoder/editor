import { Buffer } from "./bytes";
import { createHash } from "./crypto";
import { canonicalJson } from "@tau/db-schema/replication";
import type { ReplicaCheckpointSource, ReplicationProfile } from "@tau/db-schema/replication";
import { publishReplicaCheckpoint } from "./checkpoint-transfer";
import type { ReplicaCommitted, ReplicaConfiguration } from "./store";
import type { ReplicaFramePage } from "./frame-pages";
import type { PublicationFlushResult } from "./publication-queue";
import type { ReplicaBacklog } from "./backlog";

export interface ReplicaObjectChanges {
  readonly names: readonly string[];
  readonly cursor: string;
  readonly hasMore: boolean;
}
export class ReplicaProviderCursorExpired extends Error {}

export interface ReplicaObjectProvider {
  get(name: string): Promise<Uint8Array | undefined>;
  putImmutable(name: string, bytes: Uint8Array): Promise<void>;
  list(prefix: string, after?: string): Promise<{ names: readonly string[]; next?: string }>;
  changes?(prefix: string, cursor?: string): Promise<ReplicaObjectChanges>;
  watch?(prefix: string, changed: () => void): () => void;
}
export interface ReplicaEndpoint {
  readonly configuration: ReplicaConfiguration;
  readonly profile: ReplicationProfile;
  checkpointSource(): ReplicaCheckpointSource | Promise<ReplicaCheckpointSource>;
  frames(): readonly Uint8Array[] | Promise<readonly Uint8Array[]>;
  framesPage?(after?: string): Promise<ReplicaFramePage>;
  flushPublications?(): PublicationFlushResult | Promise<PublicationFlushResult>;
  knownEncodings(hashes: readonly string[]): readonly string[] | Promise<readonly string[]>;
  receive(bytes: Uint8Array): Promise<"known" | "incompatible" | "invalid">;
  reconcile(): void | Promise<void>;
  backlog(): ReplicaBacklog | Promise<ReplicaBacklog>;
  onCommitted(listener: (change: ReplicaCommitted) => void): () => void;
}
export type ReplicationStatus = {
  readonly phase: "stopped" | "idle" | "syncing" | "waiting" | "error";
  readonly error?: string;
  readonly backlog?: ReplicaBacklog;
  readonly resources?: {
    readonly examined: number;
    readonly pending: number;
    readonly failed: readonly { id: string; error: string }[];
  };
};
export const bytesHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function libraryObjectRoot(source: string, epoch: string): string {
  return `tau-replica-v1/${bytesHash(Buffer.from(canonicalJson([source, epoch])))}/`;
}

export class AutomaticReplicaSync {
  readonly libraryRoot: string;
  readonly dataRoot: string;
  #status: ReplicationStatus = { phase: "stopped" };
  #running = false;
  #checkpointUploaded = false;
  #waitingForPreparation = false;
  #backlog: ReplicaBacklog | undefined;
  #frameCursor: string | undefined;
  #providerCursor: string | undefined;
  #published = new Set<string>();
  #dirty = false;
  #task: Promise<void> | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #stopWatch: (() => void) | undefined;
  #stopLocal: (() => void) | undefined;
  #listeners = new Set<(status: ReplicationStatus) => void>();
  #resources: ReplicationStatus["resources"];
  constructor(
    readonly endpoint: ReplicaEndpoint,
    readonly provider: ReplicaObjectProvider,
    readonly schemaRevision = 1,
    readonly pollMilliseconds = 1000,
    private readonly syncResources?: (
      check: () => void
    ) => Promise<NonNullable<ReplicationStatus["resources"]>>
  ) {
    if (!Number.isSafeInteger(schemaRevision) || schemaRevision < 1)
      throw new Error("复制 schema 代次无效");
    this.libraryRoot = libraryObjectRoot(
      endpoint.configuration.source,
      endpoint.configuration.epoch
    );
    this.dataRoot = `${this.libraryRoot}data/${schemaRevision}/${endpoint.profile.hash}/`;
  }
  get status(): ReplicationStatus {
    return this.#status;
  }
  onStatus(listener: (status: ReplicationStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  private statusChanged(status: ReplicationStatus): void {
    this.#status = status;
    for (const listener of this.#listeners)
      try {
        listener(status);
      } catch (error) {
        console.error("同步状态订阅失败", error instanceof Error ? error.message : String(error));
      }
  }
  private rememberPublished(name: string): void {
    this.#published.delete(name);
    this.#published.add(name);
    if (this.#published.size > 4096) {
      const oldest = this.#published.values().next().value;
      if (oldest) this.#published.delete(oldest);
    }
  }
  private schedule(): void {
    void this.flush().catch(error =>
      this.statusChanged({
        phase: "error",
        error: error instanceof Error ? error.message : String(error),
        backlog: this.#backlog,
        resources: this.#resources,
      })
    );
  }
  async start(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    this.#stopLocal = this.endpoint.onCommitted(change => {
      if (change.origin === "local") this.schedule();
    });
    this.#stopWatch = this.provider.watch?.(this.libraryRoot, () => {
      this.schedule();
    });
    this.#timer = setInterval(() => {
      if (!this.#task) this.schedule();
    }, this.pollMilliseconds);
    this.#timer.unref?.();
    await this.flush();
  }
  private async names(prefix: string): Promise<string[]> {
    const names: string[] = [];
    const cursors = new Set<string>();
    let after: string | undefined;
    do {
      const page = await this.provider.list(prefix, after);
      if (page.next && (cursors.has(page.next) || !page.names.length))
        throw new Error("同步对象分页没有前进");
      if (page.next) cursors.add(page.next);
      names.push(...page.names);
      after = page.next;
    } while (after);
    if (new Set(names).size !== names.length) throw new Error("同步对象分页重复");
    return names;
  }
  async flush(): Promise<void> {
    if (!this.#running) return;
    this.#dirty = true;
    if (!this.#task)
      this.#task = this.pump().finally(() => {
        this.#task = undefined;
      });
    await this.#task;
    if (this.#status.phase === "error") throw new Error(this.#status.error);
  }
  private async pump(): Promise<void> {
    try {
      while (this.#running && this.#dirty) {
        this.#dirty = false;
        this.statusChanged({ phase: "syncing" });
        await this.once();
      }
      if (this.#running)
        this.statusChanged({
          phase:
            this.#waitingForPreparation || this.#backlog?.waiting || this.#resources?.pending
              ? "waiting"
              : "idle",
          backlog: this.#backlog,
          resources: this.#resources,
        });
    } catch (error) {
      this.#dirty = false;
      if (this.#running)
        this.statusChanged({
          phase: "error",
          error: error instanceof Error ? error.message : String(error),
          backlog: this.#backlog,
          resources: this.#resources,
        });
    }
  }
  private async once(): Promise<void> {
    const preparation = await this.endpoint.flushPublications?.();
    this.#waitingForPreparation = Boolean(preparation?.pending);
    const descriptors = await this.names(`${this.libraryRoot}schema/`);
    for (const name of descriptors) {
      const suffix = name.slice(`${this.libraryRoot}schema/`.length).split("/");
      const revision = Number(suffix[0]),
        hash = suffix[1]?.replace(/\.json$/, "");
      if (!Number.isSafeInteger(revision) || !hash) throw new Error("同步 schema 描述无效");
      if (revision > this.schemaRevision) throw new Error("其他设备使用更新的数据库，请先升级软件");
      if (revision === this.schemaRevision && hash !== this.endpoint.profile.hash)
        throw new Error("数据库结构指纹不同，原修改已保留，请升级到兼容软件");
    }
    const descriptor = Buffer.from(
      canonicalJson({
        protocol: 1,
        schemaRevision: this.schemaRevision,
        profile: this.endpoint.profile.hash,
      })
    );
    await this.provider.putImmutable(
      `${this.libraryRoot}schema/${this.schemaRevision}/${this.endpoint.profile.hash}.json`,
      descriptor
    );
    if (!this.#checkpointUploaded) {
      await publishReplicaCheckpoint(
        this.provider,
        this.dataRoot,
        await this.endpoint.checkpointSource()
      );
      this.#checkpointUploaded = true;
    }
    const eventsRoot = `${this.dataRoot}events/`;
    let page: ReplicaFramePage;
    do {
      page = this.endpoint.framesPage
        ? await this.endpoint.framesPage(this.#frameCursor)
        : { frames: await this.endpoint.frames(), cursor: "fallback", hasMore: false };
      if (page.hasMore && (!page.frames.length || page.cursor === this.#frameCursor))
        throw new Error("复制发件分页没有前进");
      for (let offset = 0; offset < page.frames.length; offset += 4) {
        const results = await Promise.allSettled(
          page.frames.slice(offset, offset + 4).map(async frame => {
            const name = `${eventsRoot}${bytesHash(frame)}.bin`;
            if (!this.#published.has(name)) {
              await this.provider.putImmutable(name, frame);
              this.rememberPublished(name);
            }
          })
        );
        const failed = results.find(result => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
      }
      this.#frameCursor = page.cursor;
    } while (page.hasMore && this.#running);
    if (this.provider.changes) {
      let more = true;
      const cursors = new Set<string>(this.#providerCursor ? [this.#providerCursor] : []);
      while (more && this.#running) {
        let changes: ReplicaObjectChanges;
        try {
          changes = await this.provider.changes(eventsRoot, this.#providerCursor);
        } catch (error) {
          if (!(error instanceof ReplicaProviderCursorExpired) || !this.#providerCursor)
            throw error;
          this.#providerCursor = undefined;
          this.#frameCursor = undefined;
          this.#published.clear();
          this.#checkpointUploaded = false;
          this.#dirty = true;
          cursors.clear();
          changes = await this.provider.changes(eventsRoot);
        }
        if (changes.hasMore && (!changes.names.length || cursors.has(changes.cursor)))
          throw new Error("同步变更游标没有前进");
        await this.receiveNames(eventsRoot, changes.names);
        this.#providerCursor = changes.cursor;
        cursors.add(changes.cursor);
        more = changes.hasMore;
      }
    } else await this.receiveNames(eventsRoot, await this.names(eventsRoot));
    await this.endpoint.reconcile();
    if (this.#running && this.syncResources) {
      this.#resources = await this.syncResources(() => {
        if (!this.#running) throw new DOMException("资料库资源同步已停止", "AbortError");
      });
    }
    this.#backlog = await this.endpoint.backlog();
    if (this.#backlog.invalid || this.#backlog.incompatible)
      throw new Error("同步输入已保留但不能应用，请检查损坏数据或升级到兼容软件");
    if (this.#backlog.conflict)
      throw new Error("部分同步修改存在冲突，原输入已保留，独立数据继续同步");
    if (preparation?.failed.length)
      throw new Error(`部分数据等待准备，原修改已保留: ${preparation.failed[0]?.error}`);
    if (this.#resources?.failed.length)
      throw new Error(`部分附件等待重试: ${this.#resources.failed[0]?.error}`);
  }
  private async receiveNames(eventsRoot: string, names: readonly string[]): Promise<void> {
    const records = names.map(name => {
      if (!name.startsWith(eventsRoot)) throw new Error("同步对象越出资料库范围");
      const suffix = name.slice(eventsRoot.length);
      if (!/^[a-f0-9]{64}\.bin$/.test(suffix)) throw new Error("同步对象身份无效");
      return { name, hash: suffix.slice(0, -4) };
    });
    const known = new Set(
      await this.endpoint.knownEncodings(
        records.filter(record => !this.#published.has(record.name)).map(record => record.hash)
      )
    );
    const missing = records.filter(({ name, hash }) => {
      if (this.#published.has(name) || known.has(hash)) {
        this.rememberPublished(name);
        return false;
      }
      return true;
    });
    for (let offset = 0; offset < missing.length; offset += 4) {
      const batch = missing.slice(offset, offset + 4);
      const results = await Promise.allSettled(
        batch.map(async ({ name, hash }) => {
          const frame = await this.provider.get(name);
          if (!frame) throw new Error("已列出的同步对象不可读取");
          if (bytesHash(frame) !== hash) throw new Error("同步对象校验失败");
          return frame;
        })
      );
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") throw result.reason;
        await this.endpoint.receive(result.value);
        const name = batch[index]?.name;
        if (!name) throw new Error("同步接收分页丢失对象身份");
        this.rememberPublished(name);
      }
    }
  }
  async stop(): Promise<void> {
    this.#running = false;
    this.#dirty = false;
    if (this.#timer) clearInterval(this.#timer);
    this.#stopLocal?.();
    this.#stopWatch?.();
    await this.#task;
    this.statusChanged({ phase: "stopped" });
  }
}
