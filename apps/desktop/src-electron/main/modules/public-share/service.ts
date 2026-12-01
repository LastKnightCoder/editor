/**
 * 公开分享主进程服务：本机设备与空间绑定、单篇快照检查、发布（准备 → 上传 → 提交）、
 * 结果未确认时按原操作查询，以及分享管理、设备关联与空间合并。
 * 云端是分享列表的事实源，本机记录只是缓存；所有写入都按发起时的资料库来源记录。
 */
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type {
  PreparePublishRequest,
  PublishInProgressDetails,
  QuotaExceededDetails,
  ShareContentType,
  ShareReceipt,
  ShareSourceKind,
  ShareSummary,
} from "@tau/share-cloudflare/contracts";
import type {
  PublicShareCheck,
  PublicShareContentStatus,
  PublicShareDecisions,
  PublicShareError,
  PublicShareLinkResult,
  PublicShareOperationResult,
  PublicShareOverview,
  PublicSharePairingStatus,
  PublicShareProgress,
  PublicSharePublishResult,
  PublicShareReview,
  PublicShareRow,
  PublicShareTarget,
  ShareExistingView,
  SharePluginView,
  ShareResourceView,
} from "@/types/public-share";
import { ContentIdentityTable } from "../tables/content-identity";
import { PublicShareApi, ShareApiError, isNetworkError } from "./api";
import {
  buildShareSnapshot,
  type BuiltShareSnapshot,
  type ShareObject,
  type SharePluginCandidate,
  type ShareSnapshotInput,
} from "./snapshot";
import type { DeviceCredentials, PublicShareStore, ShareSourceRecord } from "./store";

/** 标题旁标记的比较缓存：同一篇在保存前（updatedAt 不变）不重复生成快照。 */
interface ContentDigestCache {
  key: string;
  digest: Promise<string>;
}

export interface ShareLibrary {
  db: Database.Database;
  name: string;
}

export interface ShareEntity {
  kind: ShareSourceKind;
  id: number;
  contentId: number;
  /** 管理列表与服务端检索用的非空识别名。 */
  title: string;
  /** 写入快照给公开阅读页展示的真实标题；卡片与无题原文为空字符串。 */
  snapshotTitle?: string;
  contentType: ShareContentType;
  content: unknown[];
  updatedAt: number;
}

const snapshotTitleOf = (entity: ShareEntity) =>
  entity.snapshotTitle ?? (entity.contentType === "card" ? "" : entity.title);

/** 快照所需的本机上下文：资源声明、插件包与来源、样式编译，由宿主装配。 */
export type ShareSnapshotContext = Omit<
  ShareSnapshotInput,
  "uploadPlugins" | "now" | "plugins" | "contentType" | "title"
> & {
  plugins: SharePluginCandidate[];
};

export interface PublicShareServiceDeps {
  store: PublicShareStore;
  api: PublicShareApi;
  deviceName: () => string;
  loadEntity: (db: Database.Database, target: PublicShareTarget) => ShareEntity | null;
  saveContent: (library: ShareLibrary, contentId: number) => Promise<void>;
  snapshotContext: (
    library: ShareLibrary,
    entity: ShareEntity,
    editorContext: unknown
  ) => Promise<ShareSnapshotContext>;
  /** 分享列表或状态变化（渲染端据此失效查询）。 */
  changed: (sourceId: string) => void;
  now?: () => number;
}

interface ReviewSession {
  sourceId: string;
  libraryName: string;
  reference: { sourceId: string; kind: ShareSourceKind; entityId: string };
  entity: ShareEntity;
  context: ShareSnapshotContext;
  createdAt: number;
}

interface CheckSession {
  reviewId: string;
  sourceId: string;
  spaceId: string;
  publishId: string;
  operationId: string;
  shareId: string | null;
  title: string;
  expiresAt: number;
  decisions: PublicShareDecisions;
  built: BuiltShareSnapshot;
  missing: ShareObject[];
  controller: AbortController | null;
}

const REVIEW_TTL_MS = 60 * 60_000;
const CACHE_STALE_MS = 10 * 60_000;

export function toShareError(error: unknown): PublicShareError {
  if (error instanceof ShareApiError)
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  return { code: "LOCAL", message: error instanceof Error ? error.message : String(error) };
}

const existingView = (share: ShareSummary): ShareExistingView => ({
  shareId: share.shareId,
  url: share.url,
  revision: share.revision,
  publishedAt: share.publishedAt,
  publishedByDevice: share.publishedByDevice,
  moderation: share.moderation,
  exclusiveBytes: share.exclusiveBytes,
});

const sameSource = (share: ShareSummary, reference: ReviewSession["reference"]) =>
  share.source.kind === reference.kind &&
  share.source.sourceId === reference.sourceId &&
  share.source.entityId === reference.entityId;

export class PublicShareService {
  private devicePending?: Promise<DeviceCredentials>;
  private readonly reviews = new Map<string, ReviewSession>();
  private readonly checks = new Map<string, CheckSession>();
  private readonly refreshing = new Map<string, Promise<unknown>>();
  private readonly digests = new Map<string, ContentDigestCache>();
  private readonly now: () => number;

  constructor(private readonly deps: PublicShareServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** 设备只注册一次；并发首次调用共用同一请求。 */
  device(): Promise<DeviceCredentials> {
    this.devicePending ??= (async () => {
      const saved = await this.deps.store.device();
      if (saved) return saved;
      const name = this.deps.deviceName().slice(0, 80) || "Tau";
      const registered = await this.deps.api.registerDevice(name);
      return this.deps.store.saveDevice({ ...registered, name }, this.now());
    })().catch(error => {
      this.devicePending = undefined;
      throw error;
    });
    return this.devicePending;
  }

  private identity(library: ShareLibrary) {
    const identity = ContentIdentityTable.library(library.db);
    if (!identity) throw new Error("资料库还没有来源身份，暂时不能公开分享");
    return identity.sourceId;
  }

  // ── 分享列表 ──

  /** 本机记录的空间已不存在：清除空间与缓存，下次发布重新认领。 */
  private forgetSpace(sourceId: string) {
    return this.deps.store.updateSource(sourceId, next => {
      next.spaceId = null;
      next.revoked = false;
      next.pairing = null;
      next.cache = null;
    });
  }

  /**
   * 拉取服务端列表并写入缓存；授权被撤销（GRANT_REVOKED）时标记 revoked，
   * 空间不存在（NOT_FOUND）时清除本机空间记录，错误均原样抛出。
   */
  private async fetchList(record: ShareSourceRecord) {
    const spaceId = record.spaceId!;
    const device = await this.device();
    try {
      const [space, list] = await Promise.all([
        this.deps.api.space(device, spaceId),
        this.deps.api.listShares(device, spaceId),
      ]);
      return await this.deps.store.updateSource(record.sourceId, next => {
        // 合并后旧空间 ID 仍可用，服务端返回规范空间。
        next.spaceId = space.spaceId;
        next.revoked = false;
        next.cache = {
          fetchedAt: this.now(),
          spaceState: space.state,
          usage: list.usage,
          shares: list.shares,
        };
      });
    } catch (error) {
      if (error instanceof ShareApiError && error.code === "GRANT_REVOKED")
        await this.deps.store.updateSource(record.sourceId, next => {
          next.revoked = true;
        });
      if (error instanceof ShareApiError && error.code === "NOT_FOUND")
        await this.forgetSpace(record.sourceId);
      throw error;
    }
  }

  private localRows(
    library: ShareLibrary,
    shares: ShareSummary[],
    deviceId: string | null
  ): PublicShareRow[] {
    return shares.map(share => {
      let local: PublicShareRow["local"] = null;
      try {
        const id = ContentIdentityTable.resolve(library.db, {
          sourceId: share.source.sourceId,
          kind: share.source.kind,
          entityId: share.source.entityId,
        });
        const entity =
          id === null ? null : this.deps.loadEntity(library.db, { kind: share.source.kind, id });
        if (entity)
          local = {
            kind: entity.kind,
            id: entity.id,
            title: entity.title,
            updatedAt: entity.updatedAt,
          };
      } catch {
        local = null;
      }
      return {
        ...share,
        local,
        publishedHere: deviceId !== null && share.publishedByDevice.deviceId === deviceId,
        modified: Boolean(
          local && share.authorState === "active" && local.updatedAt > share.publishedAt
        ),
      };
    });
  }

  private otherSources(records: ShareSourceRecord[], sourceId: string, libraryName: string) {
    return records
      .filter(
        record =>
          record.sourceId !== sourceId &&
          record.spaceId &&
          record.libraryNames.includes(libraryName)
      )
      .map(record => ({
        sourceId: record.sourceId,
        spaceId: record.spaceId!,
        libraryName,
        shareCount:
          record.cache?.shares.filter(share => share.authorState === "active").length ?? null,
        usedBytes: record.cache?.usage.usedBytes ?? null,
        fetchedAt: record.cache?.fetchedAt ?? null,
      }));
  }

  /**
   * 资料库的分享概览；viewSourceId 用于查看本机保留的其他来源（如覆盖前的库）。
   * 查询失败不返回空列表：离线时给缓存，其他错误单独成状态。
   */
  async overview(library: ShareLibrary, viewSourceId?: string): Promise<PublicShareOverview> {
    const currentSourceId = this.identity(library);
    const sourceId = viewSourceId ?? currentSourceId;
    let record =
      sourceId === currentSourceId
        ? await this.deps.store.touchSource(sourceId, library.name, this.now())
        : await this.deps.store.source(sourceId);
    if (!record) throw new Error("本机没有这个资料库来源的分享记录");
    let state: PublicShareOverview["state"] = "ready";
    let error: PublicShareError | null = null;
    const pairing = Boolean(record.pairing && record.pairing.expiresAt > this.now());
    try {
      // 以服务端查询为准：来源有无空间、本机是否已授权，不创建空间。
      const found = await this.deps.api.lookupSpace(await this.device(), sourceId);
      if (!found.spaceId) {
        if (record.spaceId || record.cache) record = await this.forgetSpace(sourceId);
        state = "unlinked";
      } else if (!found.granted) {
        state = pairing ? "pairing" : record.revoked ? "revoked" : "needs-pairing";
      } else {
        if (record.spaceId !== found.spaceId)
          record = await this.deps.store.updateSource(sourceId, next => {
            next.spaceId = found.spaceId;
            next.pairing = null;
          });
        record = await this.fetchList(record);
      }
    } catch (cause) {
      error = toShareError(cause);
      state = isNetworkError(cause)
        ? record.spaceId && record.cache
          ? "offline"
          : "error"
        : error.code === "GRANT_REVOKED"
          ? "revoked"
          : error.code === "NOT_FOUND"
            ? "unlinked"
            : "error";
      if (state === "unlinked") error = null;
      record = (await this.deps.store.source(sourceId)) ?? record;
    }
    const usable = state === "ready" || state === "offline";
    const deviceId = (await this.deps.store.device().catch(() => null))?.deviceId ?? null;
    const shares =
      usable && record.cache ? this.localRows(library, record.cache.shares, deviceId) : [];
    return {
      sourceId,
      libraryName: library.name,
      current: sourceId === currentSourceId,
      state,
      spaceId: record.spaceId,
      spaceState: usable ? (record.cache?.spaceState ?? null) : null,
      usage: usable ? (record.cache?.usage ?? null) : null,
      shares,
      fetchedAt: record.cache?.fetchedAt ?? null,
      pairing: state === "pairing" ? record.pairing : null,
      otherSources:
        sourceId === currentSourceId
          ? this.otherSources(await this.deps.store.sources(), sourceId, library.name)
          : [],
      unconfirmed: record.pending
        .filter(item => item.phase === "committing")
        .map(item => ({
          operationId: item.operationId,
          title: item.title,
          startedAt: item.startedAt,
        })),
      error,
    };
  }

  /**
   * 标题旁的标记：分享信息只读缓存，缓存过旧时后台刷新一次。
   * 本机发布过当前修订时按快照比较摘要判断有无修改，否则按修改时间。
   */
  async contentStatus(
    library: ShareLibrary,
    target: PublicShareTarget,
    editorContext: unknown
  ): Promise<PublicShareContentStatus> {
    const sourceId = this.identity(library);
    const record = await this.deps.store.source(sourceId);
    if (!record?.spaceId) return { share: null, modified: false };
    if (!record.cache || this.now() - record.cache.fetchedAt > CACHE_STALE_MS)
      this.refreshInBackground(record);
    if (!record.cache) return { share: null, modified: false };
    let reference: ReviewSession["reference"];
    try {
      reference = ContentIdentityTable.reference(
        library.db,
        target.kind,
        target.id
      ) as ReviewSession["reference"];
    } catch {
      return { share: null, modified: false };
    }
    const share = record.cache.shares.find(
      item => item.authorState === "active" && sameSource(item, reference)
    );
    if (!share) return { share: null, modified: false };
    const entity = this.deps.loadEntity(library.db, target);
    let modified = Boolean(entity && entity.updatedAt > share.publishedAt);
    const published = this.publishedFromHere(record, share);
    if (entity && published && editorContext) {
      try {
        const current = await this.currentDigest(
          library,
          entity,
          editorContext,
          sourceId,
          published
        );
        modified = current !== published.contentSha256;
      } catch {
        // 生成快照失败（如样式编译出错）时退回按修改时间判断
      }
    }
    return {
      share: {
        shareId: share.shareId,
        url: share.url,
        revision: share.revision,
        authorState: share.authorState,
        moderation: share.moderation,
        publishedAt: share.publishedAt,
      },
      modified,
    };
  }

  /** 本机发布的正是云端当前修订时返回其记录；其他设备更新过后本机摘要不再代表线上版本。 */
  private publishedFromHere(record: ShareSourceRecord, share: ShareSummary) {
    const published = record.published[share.shareId];
    if (!published?.contentSha256 || published.revision !== share.revision) return null;
    return {
      contentSha256: published.contentSha256,
      decisions: {
        uploadPlugins: published.uploadPlugins ?? [],
        forceCustom: published.forceCustom ?? [],
        acceptOmissions: true,
      },
    };
  }

  /** 按上次发布时的插件决定生成当前快照的比较摘要；内容未保存（updatedAt 不变）时复用。 */
  private currentDigest(
    library: ShareLibrary,
    entity: ShareEntity,
    editorContext: unknown,
    sourceId: string,
    published: { decisions: PublicShareDecisions }
  ) {
    const id = `${sourceId}:${entity.kind}:${entity.id}`;
    const key = JSON.stringify([
      entity.updatedAt,
      entity.title,
      snapshotTitleOf(entity),
      published.decisions.uploadPlugins,
      published.decisions.forceCustom,
    ]);
    const cached = this.digests.get(id);
    if (cached?.key === key) return cached.digest;
    const digest = (async () => {
      const context = await this.deps.snapshotContext(library, entity, editorContext);
      const built = await this.build(entity, context, published.decisions);
      return built.contentSha256;
    })();
    this.digests.set(id, { key, digest });
    digest.catch(() => {
      if (this.digests.get(id)?.digest === digest) this.digests.delete(id);
    });
    return digest;
  }

  private refreshInBackground(record: ShareSourceRecord) {
    if (this.refreshing.has(record.sourceId)) return;
    const task = this.fetchList(record)
      .then(() => this.deps.changed(record.sourceId))
      .catch(() => undefined)
      .finally(() => this.refreshing.delete(record.sourceId));
    this.refreshing.set(record.sourceId, task);
  }

  // ── 空间关联 ──

  /** 为当前资料库来源建立或认领空间；已有空间但本机无授权时要求配对。 */
  async link(library: ShareLibrary): Promise<PublicShareLinkResult> {
    const sourceId = this.identity(library);
    await this.deps.store.touchSource(sourceId, library.name, this.now());
    return this.claim(sourceId);
  }

  /** 返回已关联空间的本机记录；本机没有空间时先认领，需要配对时返回 null。 */
  private async ensureSpace(sourceId: string) {
    const record = await this.deps.store.source(sourceId);
    if (record?.spaceId) return record;
    const linked = await this.claim(sourceId);
    return linked.status === "needs-pairing" ? null : this.deps.store.source(sourceId);
  }

  private async claim(sourceId: string): Promise<PublicShareLinkResult> {
    const device = await this.device();
    try {
      const claimed = await this.deps.api.claimSpace(device, sourceId);
      await this.deps.store.updateSource(sourceId, record => {
        record.spaceId = claimed.spaceId;
        record.revoked = false;
        record.pairing = null;
      });
      this.deps.changed(sourceId);
      return { status: "linked", spaceId: claimed.spaceId, created: claimed.created };
    } catch (error) {
      if (error instanceof ShareApiError && error.code === "SPACE_REQUIRES_PAIRING")
        return { status: "needs-pairing" };
      throw error;
    }
  }

  async startPairing(library: ShareLibrary) {
    const sourceId = this.identity(library);
    const device = await this.device();
    const pairing = await this.deps.api.createPairing(device, sourceId);
    await this.deps.store.updateSource(sourceId, record => {
      record.pairing = {
        pairingId: pairing.pairingId,
        code: pairing.code,
        expiresAt: pairing.expiresAt,
      };
    });
    return { pairingId: pairing.pairingId, code: pairing.code, expiresAt: pairing.expiresAt };
  }

  /** 新设备轮询配对结果；同意后记录空间，拒绝或过期清除请求。 */
  async pairingStatus(library: ShareLibrary, pairingId: string): Promise<PublicSharePairingStatus> {
    const sourceId = this.identity(library);
    const device = await this.device();
    const status = await this.deps.api.pairingStatus(device, pairingId);
    if (status.state !== "pending")
      await this.deps.store.updateSource(sourceId, record => {
        if (record.pairing?.pairingId === pairingId) record.pairing = null;
        if (status.state === "approved" && status.spaceId) {
          record.spaceId = status.spaceId;
          record.revoked = false;
        }
      });
    if (status.state === "approved") this.deps.changed(sourceId);
    return { state: status.state, spaceId: status.spaceId ?? null };
  }

  async cancelPairing(library: ShareLibrary) {
    const sourceId = this.identity(library);
    await this.deps.store.updateSource(sourceId, record => {
      record.pairing = null;
    });
  }

  async pendingPairings(spaceId: string) {
    return this.deps.api.pendingPairings(await this.device(), spaceId);
  }

  async decidePairing(spaceId: string, pairingId: string, approve: boolean, code: string) {
    return this.deps.api.decidePairing(await this.device(), spaceId, pairingId, approve, code);
  }

  async devices(spaceId: string) {
    return this.deps.api.devices(await this.device(), spaceId);
  }

  async revokeDevice(spaceId: string, deviceId: string) {
    return this.deps.api.revokeDevice(await this.device(), spaceId, deviceId);
  }

  /** 把本机保留的其他来源空间并入当前资料库的空间；链接不变，记录随之指向目标空间。 */
  async merge(library: ShareLibrary, sourceSpaceId: string) {
    const sourceId = this.identity(library);
    const current = await this.deps.store.source(sourceId);
    if (!current?.spaceId) throw new Error("当前资料库还没有分享空间，无法合并");
    if (current.spaceId === sourceSpaceId) throw new Error("不能合并同一个空间");
    const device = await this.device();
    const result = await this.deps.api.mergeSpaces(
      device,
      randomUUID(),
      sourceSpaceId,
      current.spaceId
    );
    for (const record of await this.deps.store.sources())
      if (record.spaceId === sourceSpaceId || record.spaceId === current.spaceId)
        await this.deps.store.updateSource(record.sourceId, next => {
          next.spaceId = result.spaceId;
          next.cache = null;
        });
    this.deps.changed(sourceId);
    return result;
  }

  async cancelShare(
    library: ShareLibrary,
    viewSourceId: string,
    shareId: string,
    observedRevision: number
  ) {
    const currentSourceId = this.identity(library);
    const sourceId = viewSourceId || currentSourceId;
    const record = await this.deps.store.source(sourceId);
    if (!record?.spaceId) throw new Error("本机没有这个分享空间的授权");
    const result = await this.deps.api.cancelShare(
      await this.device(),
      record.spaceId,
      shareId,
      observedRevision
    );
    await this.deps.store.updateSource(sourceId, next => {
      if (next.cache) {
        next.cache.usage = result.usage;
        next.cache.shares = next.cache.shares.map(share =>
          share.shareId === shareId
            ? { ...share, authorState: "cancelled", reclaiming: true }
            : share
        );
      }
      delete next.published[shareId];
    });
    this.deps.changed(sourceId);
    return result;
  }

  // ── 发布 ──

  private sweep() {
    const now = this.now();
    for (const [id, review] of this.reviews)
      if (now - review.createdAt > REVIEW_TTL_MS) this.reviews.delete(id);
  }

  private build(
    entity: ShareEntity,
    context: ShareSnapshotContext,
    decisions: PublicShareDecisions
  ) {
    const forced = new Set(decisions.forceCustom);
    return buildShareSnapshot({
      ...context,
      contentType: entity.contentType,
      title: snapshotTitleOf(entity),
      plugins: context.plugins.map(candidate =>
        forced.has(candidate.plugin.artifact.manifest.id)
          ? { ...candidate, source: "custom" as const }
          : candidate
      ),
      uploadPlugins: new Set(decisions.uploadPlugins),
      now: this.now(),
    });
  }

  private resourceViews(
    built: BuiltShareSnapshot,
    missing?: ReadonlySet<string>
  ): ShareResourceView[] {
    return built.resources.map(resource => ({
      sha256: resource.sha256,
      label: resource.label,
      size: resource.size,
      mediaType: resource.mediaType,
      references: resource.references,
      state: missing ? (missing.has(resource.sha256) ? "upload" : "stored") : "unknown",
    }));
  }

  private pluginViews(
    built: BuiltShareSnapshot,
    unresolved: Map<string, string>
  ): SharePluginView[] {
    return built.plugins.map(plugin => ({
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      source: plugin.source,
      size: plugin.source === "custom" ? plugin.size : 0,
      nodeCount: plugin.nodeCount,
      included: plugin.included,
      ...(unresolved.has(plugin.id) ? { unresolvedReason: unresolved.get(plugin.id) } : {}),
    }));
  }

  private async existingShare(
    record: ShareSourceRecord | null,
    reference: ReviewSession["reference"]
  ) {
    return (
      record?.cache?.shares.find(
        share => share.authorState === "active" && sameSource(share, reference)
      ) ?? null
    );
  }

  /** 冻结本次要公开的内容并列出资源与插件；不访问网络。 */
  async review(
    library: ShareLibrary,
    target: PublicShareTarget,
    editorContext: unknown
  ): Promise<PublicShareReview> {
    this.sweep();
    const sourceId = this.identity(library);
    const before = this.deps.loadEntity(library.db, target);
    if (!before) throw new Error("找不到这篇文档，可能已被删除");
    const reference = ContentIdentityTable.reference(
      library.db,
      target.kind,
      target.id
    ) as ReviewSession["reference"];
    await this.deps.saveContent(library, before.contentId);
    const entity = this.deps.loadEntity(library.db, target);
    const latestReference = ContentIdentityTable.reference(library.db, target.kind, target.id);
    if (
      this.identity(library) !== sourceId ||
      !entity ||
      entity.contentId !== before.contentId ||
      latestReference?.entityId !== reference.entityId
    )
      throw new Error("文档在保存期间已变化，请重新打开分享");
    const context = await this.deps.snapshotContext(library, entity, editorContext);
    const reviewId = randomUUID();
    const session: ReviewSession = {
      sourceId,
      libraryName: library.name,
      reference,
      entity,
      context,
      createdAt: this.now(),
    };
    this.reviews.set(reviewId, session);
    const built = await this.build(session.entity, session.context, {
      uploadPlugins: [],
      forceCustom: [],
      acceptOmissions: false,
    });
    const record = await this.deps.store.touchSource(sourceId, library.name, this.now());
    const existing = await this.existingShare(record, reference);
    return {
      reviewId,
      title: entity.title,
      contentType: entity.contentType,
      libraryName: library.name,
      resources: this.resourceViews(built),
      external: built.external,
      unsupported: built.unsupported,
      plugins: this.pluginViews(built, new Map()),
      missingTypes: built.missingTypes,
      snapshotBytes: built.snapshotObject.size,
      styleBytes: built.styleBytes,
      existing: existing ? existingView(existing) : null,
      usage: record.cache?.usage ?? null,
      previousResources: existing ? (record.published[existing.shareId]?.resources ?? null) : null,
    };
  }

  /** 读取空间里这篇的最新分享（换设备后也能找到同一来源的链接）。 */
  private async refreshExisting(sourceId: string, reference: ReviewSession["reference"]) {
    const record = await this.deps.store.source(sourceId);
    if (!record?.spaceId) return null;
    const fresh = await this.fetchList(record).catch(() => record);
    return this.existingShare(fresh, reference);
  }

  /** 按用户决定生成最终快照并向服务端准备发布：检查授权、修订与额度并预占。 */
  async check(reviewId: string, decisions: PublicShareDecisions): Promise<PublicShareCheck> {
    const review = this.reviews.get(reviewId);
    if (!review)
      return {
        status: "error",
        error: { code: "LOCAL", message: "检查已过期，请重新打开发布面板" },
      };
    try {
      for (const [id, check] of this.checks)
        if (check.reviewId === reviewId) await this.discard(id);
      const built = await this.build(review.entity, review.context, decisions);
      if (built.unsupported.length && !decisions.acceptOmissions)
        return {
          status: "error",
          error: { code: "LOCAL", message: "需要先确认不包含无法发布的本地文件" },
        };
      if (!(await this.ensureSpace(review.sourceId))) return { status: "needs-pairing" };
      let existing = await this.refreshExisting(review.sourceId, review.reference);
      let record = await this.deps.store.source(review.sourceId);
      if (!record?.spaceId) {
        // 刷新列表时发现空间已不存在，本机记录已清除：重新认领一次。
        if (!(await this.ensureSpace(review.sourceId))) return { status: "needs-pairing" };
        existing = await this.refreshExisting(review.sourceId, review.reference);
        record = await this.deps.store.source(review.sourceId);
        if (!record?.spaceId)
          return {
            status: "error",
            error: { code: "LOCAL", message: "分享空间暂时不可用，请重新检查" },
          };
      }
      const spaceId = record.spaceId;
      if (record.cache?.spaceState === "banned") return { status: "banned" };
      if (existing?.moderation.state === "disabled")
        return { status: "disabled", existing: existingView(existing) };
      const operationId = randomUUID();
      const request: PreparePublishRequest = {
        operationId,
        shareId: existing?.shareId ?? null,
        baseRevision: existing?.revision ?? null,
        source: review.reference,
        contentType: review.entity.contentType,
        title: review.entity.title,
        snapshot: { sha256: built.snapshotObject.sha256, size: built.snapshotObject.size },
        resources: built.declarations.resources,
        plugins: built.declarations.plugins,
      };
      const device = await this.device();
      const prepared = await this.deps.api.prepare(device, spaceId, request);
      if (prepared.unresolvedPlugins.length) {
        // 快照锁定了无法按发行核验的中心插件，提交必然失败；释放预占，交给用户改为上传或不包含。
        await this.deps.api.stopPublish(device, prepared.publishId).catch(() => undefined);
        return { status: "plugins-unresolved", plugins: prepared.unresolvedPlugins };
      }
      const objects = new Map<string, ShareObject>();
      for (const object of [built.snapshotObject, ...built.resources, ...built.pluginObjects])
        objects.set(object.sha256, object);
      const missing = prepared.missing
        .map(sha => objects.get(sha))
        .filter((object): object is ShareObject => Boolean(object));
      if (missing.length !== prepared.missing.length) {
        await this.deps.api.stopPublish(device, prepared.publishId).catch(() => undefined);
        return {
          status: "error",
          error: { code: "BAD_RESPONSE", message: "服务端要求上传未声明的对象" },
        };
      }
      const checkId = randomUUID();
      this.checks.set(checkId, {
        reviewId,
        sourceId: review.sourceId,
        spaceId,
        publishId: prepared.publishId,
        operationId,
        shareId: existing?.shareId ?? null,
        title: review.entity.title,
        expiresAt: prepared.expiresAt,
        decisions,
        built,
        missing,
        controller: null,
      });
      await this.deps.store.updateSource(review.sourceId, next => {
        next.pending.push({
          operationId,
          publishId: prepared.publishId,
          spaceId,
          shareId: existing?.shareId ?? null,
          title: review.entity.title,
          startedAt: this.now(),
          phase: "prepared",
        });
      });
      const missingSet = new Set(prepared.missing);
      const published = existing ? this.publishedFromHere(record, existing) : null;
      return {
        status: "ready",
        checkId,
        operationId,
        expiresAt: prepared.expiresAt,
        newBytes: missing.reduce((sum, object) => sum + object.size, 0),
        reservedBytes: prepared.reservedBytes,
        snapshotBytes: built.snapshotObject.size,
        uploadCount: missing.length,
        resources: this.resourceViews(built, missingSet),
        plugins: this.pluginViews(built, new Map()),
        usage: prepared.usage,
        existing: existing ? existingView(existing) : null,
        contentChanged: published ? built.contentSha256 !== published.contentSha256 : null,
      };
    } catch (error) {
      return this.checkFailure(review, error);
    }
  }

  private async checkFailure(review: ReviewSession, error: unknown): Promise<PublicShareCheck> {
    if (!(error instanceof ShareApiError)) return { status: "error", error: toShareError(error) };
    switch (error.code) {
      case "QUOTA_EXCEEDED":
        return { status: "quota", details: error.details as QuotaExceededDetails };
      case "REVISION_CONFLICT": {
        const existing = await this.refreshExisting(review.sourceId, review.reference).catch(
          () => null
        );
        return { status: "conflict", existing: existing ? existingView(existing) : null };
      }
      case "PUBLISH_IN_PROGRESS": {
        const details = error.details as PublishInProgressDetails | undefined;
        if (details) return { status: "busy", ...details };
        break;
      }
      case "SPACE_REQUIRES_PAIRING":
        return { status: "needs-pairing" };
      case "SHARE_DISABLED": {
        const existing = await this.refreshExisting(review.sourceId, review.reference).catch(
          () => null
        );
        return { status: "disabled", existing: existing ? existingView(existing) : null };
      }
      case "SPACE_BANNED":
        return { status: "banned" };
      case "GRANT_REVOKED":
        await this.deps.store.updateSource(review.sourceId, record => {
          record.revoked = true;
        });
        return { status: "needs-pairing" };
    }
    return { status: "error", error: toShareError(error) };
  }

  /** 停止空间里遗留的进行中发布（如本机上次未完成的任务）。 */
  async stopStale(publishId: string) {
    const status = await this.deps.api.stopPublish(await this.device(), publishId);
    for (const record of await this.deps.store.sources())
      if (record.pending.some(item => item.publishId === publishId))
        await this.deps.store.updateSource(record.sourceId, next => {
          next.pending = next.pending.filter(item => item.publishId !== publishId);
        });
    return status;
  }

  /** 放弃检查结果并释放服务端预占。 */
  async discard(checkId: string) {
    const check = this.checks.get(checkId);
    if (!check || check.controller) return;
    this.checks.delete(checkId);
    await this.deps.api.stopPublish(await this.device(), check.publishId).catch(() => undefined);
    await this.removePending(check.sourceId, check.operationId);
  }

  private removePending(sourceId: string, operationId: string) {
    return this.deps.store.updateSource(sourceId, record => {
      record.pending = record.pending.filter(item => item.operationId !== operationId);
    });
  }

  private async applyReceipt(sourceId: string, receipt: ShareReceipt, check?: CheckSession) {
    await this.deps.store.updateSource(sourceId, record => {
      record.pending = record.pending.filter(item => item.operationId !== receipt.operationId);
      if (check)
        record.published[receipt.shareId] = {
          resources: check.built.resources.map(resource => resource.sha256),
          snapshotSha256: check.built.snapshotObject.sha256,
          contentSha256: check.built.contentSha256,
          revision: receipt.revision,
          uploadPlugins: check.decisions.uploadPlugins,
          forceCustom: check.decisions.forceCustom,
        };
      if (record.cache) record.cache.usage = receipt.usage;
    });
    const record = await this.deps.store.source(sourceId);
    if (record?.spaceId) await this.fetchList(record).catch(() => undefined);
    this.deps.changed(sourceId);
  }

  /** 上传缺少的对象并提交；上传进度按已完成对象的真实字节计。 */
  async publish(
    checkId: string,
    progress: (event: PublicShareProgress) => void
  ): Promise<PublicSharePublishResult> {
    const check = this.checks.get(checkId);
    if (!check)
      return { status: "failed", error: { code: "LOCAL", message: "检查结果已失效，请重新检查" } };
    if (check.controller)
      return { status: "failed", error: { code: "LOCAL", message: "这次发布已在进行中" } };
    if (check.expiresAt <= this.now()) {
      await this.discard(checkId);
      return {
        status: "failed",
        error: { code: "PUBLISH_EXPIRED", message: "检查结果已过期，请重新检查" },
      };
    }
    const controller = new AbortController();
    check.controller = controller;
    const device = await this.device();
    const totalBytes = check.missing.reduce((sum, object) => sum + object.size, 0);
    let uploadedBytes = 0;
    let uploadedCount = 0;
    const report = (phase: PublicShareProgress["phase"]) =>
      progress({
        checkId,
        phase,
        uploadedBytes,
        totalBytes,
        uploadedCount,
        totalCount: check.missing.length,
      });
    try {
      report("upload");
      for (const object of check.missing) {
        controller.signal.throwIfAborted();
        await this.deps.api.upload(device, check.publishId, object, controller.signal);
        uploadedBytes += object.size;
        uploadedCount++;
        report("upload");
      }
      controller.signal.throwIfAborted();
    } catch (error) {
      this.checks.delete(checkId);
      await this.deps.api.stopPublish(device, check.publishId).catch(() => undefined);
      await this.removePending(check.sourceId, check.operationId);
      if (controller.signal.aborted) return { status: "stopped" };
      return { status: "failed", error: toShareError(error) };
    }
    report("verify");
    await this.deps.store.updateSource(check.sourceId, record => {
      const item = record.pending.find(entry => entry.operationId === check.operationId);
      if (item) item.phase = "committing";
    });
    try {
      const receipt = await this.deps.api.commit(device, check.publishId);
      report("commit");
      this.checks.delete(checkId);
      await this.applyReceipt(check.sourceId, receipt, check);
      return { status: "published", receipt };
    } catch (error) {
      if (isNetworkError(error)) {
        // 提交已发出、回执未知：保留操作记录，联网后按同一操作 ID 查询，不重复发布。
        check.controller = null;
        return { status: "unknown", operationId: check.operationId };
      }
      this.checks.delete(checkId);
      await this.deps.api.stopPublish(device, check.publishId).catch(() => undefined);
      await this.removePending(check.sourceId, check.operationId);
      return { status: "failed", error: toShareError(error) };
    }
  }

  /** 用户停止：中断上传并释放预占；已发布的版本不受影响。 */
  async stop(checkId: string) {
    const check = this.checks.get(checkId);
    if (!check) return;
    if (check.controller) check.controller.abort();
    else await this.discard(checkId);
  }

  /** 按原操作 ID 确认未知结果；服务端仍在等待提交时用同一任务重试提交。 */
  async operation(library: ShareLibrary, operationId: string): Promise<PublicShareOperationResult> {
    const sourceId = this.identity(library);
    const records = await this.deps.store.sources();
    const owner =
      records.find(record => record.pending.some(item => item.operationId === operationId)) ??
      (await this.deps.store.source(sourceId));
    const pending = owner?.pending.find(item => item.operationId === operationId);
    const ownerId = owner?.sourceId ?? sourceId;
    const check = [...this.checks.entries()].find(([, item]) => item.operationId === operationId);
    const device = await this.device();
    try {
      let status = await this.deps.api.operation(device, operationId);
      if (status.state === "pending" && pending) {
        try {
          const receipt = await this.deps.api.commit(device, pending.publishId);
          status = { operationId, state: "committed", receipt };
        } catch (error) {
          if (isNetworkError(error)) return { status: "offline" };
          status = await this.deps.api.operation(device, operationId);
        }
      }
      if (status.state === "committed" && status.receipt) {
        if (check) this.checks.delete(check[0]);
        await this.applyReceipt(ownerId, status.receipt, check?.[1]);
        return { status: "published", receipt: status.receipt };
      }
      if (status.state === "pending") return { status: "pending", state: status.state };
      if (check) this.checks.delete(check[0]);
      await this.removePending(ownerId, operationId);
      return {
        status: "failed",
        state: status.state,
        error: status.error ? { code: status.error.code, message: status.error.message } : null,
      };
    } catch (error) {
      if (isNetworkError(error)) return { status: "offline" };
      throw error;
    }
  }
}
