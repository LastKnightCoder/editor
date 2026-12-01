/**
 * 公开分享的本机私有记录：设备凭据与「资料库来源 → 分享空间」绑定，放在 userData 下、
 * 主库之外，下载覆盖主库不会触及；来源变化时旧来源的文件原样保留。只在主进程读写。
 *
 * 目录：<root>/device.json（设备 ID、名称、safeStorage 加密的 secret）
 *       <root>/sources/<sourceId>.json（空间 ID、见过的库名、配对中请求、未确认操作、列表缓存）
 */
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ShareSummary, SpaceState, SpaceUsage } from "@tau/share-cloudflare/contracts";

/** 系统安全存储；不可用时拒绝保存凭据，不退回明文。 */
export interface SecretCipher {
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

export interface DeviceCredentials {
  deviceId: string;
  secret: string;
  name: string;
}

interface DeviceFile {
  version: 1;
  origin: string;
  deviceId: string;
  name: string;
  /** base64 的 safeStorage 密文 */
  secret: string;
  createdAt: number;
}

export interface PendingShareOperation {
  operationId: string;
  publishId: string;
  spaceId: string;
  shareId: string | null;
  title: string;
  startedAt: number;
  /** committing：提交请求已发出、回执未收到。 */
  phase: "prepared" | "committing";
}

export interface ShareListCache {
  fetchedAt: number;
  spaceState: SpaceState;
  usage: SpaceUsage;
  shares: ShareSummary[];
}

export interface PublishedFromHere {
  resources: string[];
  snapshotSha256: string;
  /** 去掉 createdAt 的比较摘要；旧记录没有。 */
  contentSha256?: string;
  /** 这次发布得到的修订号；与云端最新修订不同说明之后有其他设备更新过。 */
  revision?: number;
  /** 这次发布时的插件决定，按同样决定生成快照才能比较正文。 */
  uploadPlugins?: string[];
  forceCustom?: string[];
}

export interface ShareSourceRecord {
  version: 1;
  origin: string;
  sourceId: string;
  spaceId: string | null;
  /** 在本机见过这个来源的库名，用于在覆盖后的同名库里找回旧空间。 */
  libraryNames: string[];
  lastSeenAt: number;
  /** 本机发起、等待确认的关联请求。 */
  pairing: { pairingId: string; code: string; expiresAt: number } | null;
  /** 服务端曾拒绝本机访问该空间（授权被移除）。 */
  revoked: boolean;
  pending: PendingShareOperation[];
  /** 每篇分享在本机最近一次发布时的摘要，用于说明更新的变化；不存正文。 */
  published: Record<string, PublishedFromHere>;
  cache: ShareListCache | null;
}

const SOURCE_ID = /^[A-Za-z0-9_-]{1,100}$/;

export class PublicShareStore {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly root: string,
    private readonly origin: string,
    private readonly cipher: () => SecretCipher
  ) {}

  private get deviceFile() {
    return path.join(this.root, "device.json");
  }

  private sourceFile(sourceId: string) {
    if (!SOURCE_ID.test(sourceId)) throw new Error("资料库来源标识无效");
    return path.join(this.root, "sources", `${sourceId}.json`);
  }

  /** 同一文件的读改写串行，避免并发请求互相覆盖。 */
  private serial<T>(file: string, task: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(file) ?? Promise.resolve()).then(task, task);
    this.queues.set(
      file,
      next.catch(() => undefined)
    );
    return next;
  }

  private async write(file: string, value: unknown) {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, file);
  }

  private async read<T>(file: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(file, "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** 设备凭据；文件属于其他服务地址时视为不存在，但不覆盖它（换地址用不同的 root）。 */
  async device(): Promise<DeviceCredentials | null> {
    const saved = await this.read<DeviceFile>(this.deviceFile);
    if (!saved) return null;
    if (saved.version !== 1 || saved.origin !== this.origin || typeof saved.secret !== "string")
      throw new Error("公开分享的设备记录无效，请保留文件并检查");
    return {
      deviceId: saved.deviceId,
      name: saved.name,
      secret: this.cipher().decrypt(Buffer.from(saved.secret, "base64")),
    };
  }

  /** 首次注册后保存；已有记录时保留旧记录（服务端只发一次 secret，丢失即失去授权）。 */
  saveDevice(credentials: DeviceCredentials, now: number): Promise<DeviceCredentials> {
    return this.serial(this.deviceFile, async () => {
      const existing = await this.device();
      if (existing) return existing;
      const file: DeviceFile = {
        version: 1,
        origin: this.origin,
        deviceId: credentials.deviceId,
        name: credentials.name,
        secret: this.cipher().encrypt(credentials.secret).toString("base64"),
        createdAt: now,
      };
      await this.write(this.deviceFile, file);
      return credentials;
    });
  }

  async source(sourceId: string): Promise<ShareSourceRecord | null> {
    const record = await this.read<ShareSourceRecord>(this.sourceFile(sourceId));
    return record && record.version === 1 && record.origin === this.origin ? record : null;
  }

  /** 读改写一条来源记录；不存在时以空记录开始。不提供删除，远端缺项不等于本机解绑。 */
  updateSource(
    sourceId: string,
    change: (record: ShareSourceRecord) => ShareSourceRecord | void
  ): Promise<ShareSourceRecord> {
    const file = this.sourceFile(sourceId);
    return this.serial(file, async () => {
      const current = (await this.source(sourceId)) ?? {
        version: 1 as const,
        origin: this.origin,
        sourceId,
        spaceId: null,
        libraryNames: [],
        lastSeenAt: 0,
        pairing: null,
        revoked: false,
        pending: [],
        published: {},
        cache: null,
      };
      const draft = structuredClone(current);
      const next = change(draft) ?? draft;
      await this.write(file, next);
      return next;
    });
  }

  /** 记录当前资料库来源与库名；旧来源的记录不受影响。 */
  touchSource(sourceId: string, libraryName: string, now: number) {
    return this.updateSource(sourceId, record => {
      if (!record.libraryNames.includes(libraryName)) record.libraryNames.push(libraryName);
      record.lastSeenAt = now;
    });
  }

  async sources(): Promise<ShareSourceRecord[]> {
    let names: string[];
    try {
      names = await readdir(path.join(this.root, "sources"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const records: ShareSourceRecord[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const sourceId = name.slice(0, -5);
      if (!SOURCE_ID.test(sourceId)) continue;
      const record = await this.source(sourceId).catch(() => null);
      if (record) records.push(record);
    }
    return records;
  }
}
