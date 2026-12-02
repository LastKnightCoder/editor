import * as Y from "yjs";
import {
  base64ToBytes,
  bytesToBase64,
  contentProjectionsEqual,
  createInitialNodeDocument,
  readDocumentIdentity,
  readNodeDocument,
  validateNodeDocument,
  type ContentNode,
} from "@tau/collaboration";
import type { ContentDetailResponse } from "../types";
import type { ContentWriteContext } from "./content-write-context";
import {
  observedContentStateHash,
  type ContentDocumentStateResponse,
} from "./content-document-state";
import * as tauri from "./tauri";
import { serializeContentWrite } from "./contentWriteCoordinator";
import { matchingInputDrafts, nodeRetentions } from "../features/collaboration/core/retention";
import { mapNodeResources } from "@tau/db-schema/content-resources";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";

export function localContentCacheId(source: ContentDetailResponse, context: ContentWriteContext) {
  if (!source.librarySourceId || !source.documentId) throw new Error("正文来源身份尚未建立");
  return `local:${source.librarySourceId}:${source.documentId}${context.generation ? `:${context.generation}` : ""}`;
}

export function projectLocalContent(doc: Y.Doc, paths: ReadonlyMap<string, string>): ContentNode[] {
  const contracts = doc.getMap("node-tree:contracts").toJSON() as ContentContractDictionary;
  const map = (nodes: ContentNode[]): ContentNode[] =>
    nodes.map(node =>
      Array.isArray(node.children)
        ? {
            ...mapNodeResources(
              node,
              contracts[String(node.tauContract)]?.resources,
              value => paths.get(value) ?? value
            ),
            children: map(node.children),
          }
        : node
    );
  return map(readNodeDocument(doc).content);
}

export async function loadLocalContent(options: {
  source: ContentDetailResponse;
  context: ContentWriteContext;
  cacheId: string;
  cacheMode?: "read-only";
  check(): void;
  load(): Promise<ContentDetailResponse>;
  project(doc: Y.Doc, paths: ReadonlyMap<string, string>): ContentNode[];
}) {
  return serializeContentWrite(options.context, options.source.documentId ?? "", async () => {
    options.check();
    let source = structuredClone(options.source);
    let base: ContentDocumentStateResponse | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        base = await tauri.readContentState(source, options.context);
        if (
          observedContentStateHash(base) !== (source.stateHash ?? undefined) ||
          (base?.intents?.at(-1)?.id ?? base?.initial?.id) !== (source.stateIntent ?? undefined)
        )
          throw new Error("CONTENT_STATE_CONFLICT: 正文读取期间已变化");
        break;
      } catch (error) {
        if (attempt || !String(error).includes("CONTENT_STATE_CONFLICT")) throw error;
        source = await options.load();
      }
    }
    options.check();
    if (
      source.contentId !== options.source.contentId ||
      source.documentId !== options.source.documentId ||
      source.librarySourceId !== options.source.librarySourceId ||
      source.createTime !== options.source.createTime
    )
      throw new Error("CONTENT_SOURCE_CONFLICT: 正文来源已变化，原数据已保留");
    let canonical: Y.Doc | undefined;
    if (base) {
      canonical = new Y.Doc({ gc: false });
      try {
        const bytes = Uint8Array.from(base64ToBytes(base.state));
        const hash = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          value => value.toString(16).padStart(2, "0")
        ).join("");
        if (hash !== base.hash) throw new Error("正文检查点摘要不一致，原数据已保留");
        Y.applyUpdate(canonical, bytes);
        await validateNodeDocument(canonical, undefined, undefined, { allowLocalResources: true });
      } catch (error) {
        canonical.destroy();
        throw error;
      }
    }
    let doc: Y.Doc | undefined;
    try {
      let cached = await tauri.collabReadCache(
        options.cacheId,
        options.cacheMode === "read-only" ? { preserveCorrupt: true } : undefined
      );
      options.check();
      if (cached) {
        try {
          const metadata = cached.metadata,
            binding = metadata.source;
          if (
            !binding ||
            binding.librarySourceId !== source.librarySourceId ||
            binding.contentDocumentId !== source.documentId ||
            binding.contentId !== source.contentId ||
            binding.contentCreatedAt !== source.createTime
          )
            throw new Error("本机缓存来源与正文不一致");
          if (
            options.cacheMode === "read-only" &&
            (metadata.mode !== "local" ||
              metadata.id !== options.cacheId ||
              binding.databaseName !== options.context.database ||
              (binding.generation != null && binding.generation !== options.context.generation))
          )
            throw new Error("CONTENT_SOURCE_CONFLICT: 本机缓存作用域与当前资料库不一致");
          doc = new Y.Doc({ gc: false });
          Y.applyUpdate(doc, base64ToBytes(cached.state));
          for (const update of cached.updates) Y.applyUpdate(doc, base64ToBytes(update));
          const identity = readDocumentIdentity(doc);
          await validateNodeDocument(
            doc,
            {
              documentId: identity.documentId,
              baselineId: metadata.baselineId,
              epoch: metadata.epoch,
            },
            undefined,
            { allowLocalResources: true }
          );
          if (canonical) {
            const actual = readDocumentIdentity(canonical);
            if (
              identity.documentId !== actual.documentId ||
              identity.baselineId !== actual.baselineId ||
              identity.epoch !== actual.epoch
            )
              throw new Error(
                base?.initial
                  ? "CONTENT_STATE_CONFLICT: 正文的旧缓存与后台修改尚未对齐，原缓存和未保存输入已保留"
                  : "主库已有另一份共同基线，旧日志另行保全"
              );
          } else if (
            binding.projectionRevision !== source.revision &&
            !contentProjectionsEqual(
              options.project(doc, new Map(Object.entries(metadata.resourcePaths ?? {}))),
              source.content
            )
          )
            throw new Error("主库快照已变化，旧日志另行保全");
        } catch (error) {
          doc?.destroy();
          doc = undefined;
          options.check();
          if (base?.initial || options.cacheMode === "read-only") throw error;
          await tauri.collabDiscardCache(
            options.cacheId,
            error instanceof Error ? error.message : "本机缓存不可读"
          );
          cached = null;
        }
      }
      if (!doc) {
        if (canonical) {
          doc = canonical;
          canonical = undefined;
        } else {
          if (
            !source.documentId ||
            !source.contracts ||
            !source.librarySourceId ||
            !source.revision
          )
            throw new Error("正文来源与契约尚未建立");
          doc = await createInitialNodeDocument(
            {
              sourceId: source.librarySourceId,
              documentId: source.documentId,
              revision: source.revision,
            },
            {
              title: source.documentTitle ?? "",
              bannerBg: "",
              bannerPosition: "center",
              content: source.content as ContentNode[],
            },
            source.contracts,
            { allowLocalResources: true }
          );
        }
      }
      const identity = readDocumentIdentity(doc);
      const metadata: tauri.CachedContentSession = cached
        ? structuredClone(cached.metadata)
        : {
            id: options.cacheId,
            mode: "local",
            title: doc.getText("title").toString(),
            ownerId: "local",
            role: "owner",
            status: "active",
            members: [],
            updatedAt: Date.now(),
            serverUrl: "",
            connection: "connected",
            pending: false,
            leaving: false,
            baselineId: identity.baselineId,
            epoch: identity.epoch,
            source: {
              databaseName: options.context.database,
              librarySourceId: source.librarySourceId ?? undefined,
              contentDocumentId: source.documentId ?? undefined,
              contentId: source.contentId,
              contentCreatedAt: source.createTime,
              projectionRevision: base?.projectionRevision ?? source.revision ?? undefined,
            },
          };
      if (!metadata.source) throw new Error("本机缓存来源缺失");
      metadata.source.generation = options.context.generation;
      if (
        !base &&
        contentProjectionsEqual(
          options.project(doc, new Map(Object.entries(metadata.resourcePaths ?? {}))),
          source.content
        )
      )
        metadata.source.projectionRevision = source.revision ?? undefined;
      options.check();
      if (!cached && options.cacheMode !== "read-only")
        await tauri.collabWriteCache(
          {
            documentId: options.cacheId,
            ...nodeRetentions(doc),
            metadata,
            state: bytesToBase64(Y.encodeStateAsUpdate(doc)),
            expectedRevision: undefined,
            confirmedDrafts: matchingInputDrafts(doc, []),
          },
          true
        );
      options.check();
      return { doc, metadata, cached, base, source };
    } catch (error) {
      doc?.destroy();
      throw error;
    } finally {
      canonical?.destroy();
    }
  });
}
