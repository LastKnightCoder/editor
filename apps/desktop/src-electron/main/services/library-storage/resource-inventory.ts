import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import * as Y from "yjs";
import {
  collectDocumentResources,
  collectWhiteboardDocumentResources,
  DocumentHistoryStore,
  NODE_DOCUMENT_MAX_BYTES,
} from "@tau/collaboration";
import archiveReadSql from "@tau/db-schema/src/history-archive/read.sql?raw";
import { decodeHistoryPayload } from "../../modules/history-payload";
import { isOnlineVideoType, onlineVideoRef } from "@/types/online-video";
import { isOnlineVideoSourceType } from "@/types/vibe-learning";
import { canonicalContractJson } from "@tau/db-schema/content-contracts";
import type { VideoRef } from "@tau/plugins";

const quoted = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** 扫描只读材料；资源声明之外的 JSON 字段也保留，避免插件和旧格式附件漏迁。 */
export class LibraryResourceReferences {
  readonly values = new Set<string>();
  readonly onlineVideos = new Map<string, { providerId: string; ref: VideoRef }>();

  onlineVideo(raw: string, providerId?: string): void {
    const meta: unknown = JSON.parse(raw);
    if (!object(meta)) throw new Error("在线视频来源元数据无法确认");
    const provider = providerId ?? meta.type;
    if (!isOnlineVideoType(provider)) return;
    const target = { providerId: provider, ref: onlineVideoRef(meta) };
    this.onlineVideos.set(canonicalContractJson(target), target);
  }

  add(value: unknown): void {
    const pending: unknown[] = [value];
    while (pending.length) {
      const item = pending.pop();
      if (typeof item === "string") {
        const text = item.trim();
        if (/^[\[{]/.test(text)) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            /* 普通正文不要求是 JSON。 */
          }
          if (parsed !== undefined) {
            pending.push(parsed);
            continue;
          }
        }
        const http = /^https?:\/\//i.test(text);
        if (
          http
            ? !/\s/.test(text) && URL.canParse(text)
            : /^(?:~[\\/]|~\.editor[\\/]|[a-z]:[\\/]|\\\\|\/|file:|ltoh:|tau-collab-(?:asset|local):)/i.test(
                text
              )
        )
          this.values.add(text);
        // Markdown 与 HTML 内嵌地址不能依赖整段字符串正好等于一个地址。
        for (const match of text.matchAll(
          /(?:\]\(\s*<([^>\r\n]+)>|\]\(\s*([^\s)]+)|(?:src|href)\s*=\s*["']([^"']+)["'])/gi
        ))
          this.values.add(match[1] ?? match[2] ?? match[3]);
      } else if (Array.isArray(item)) {
        for (const value of item) pending.push(value);
      } else if (item && typeof item === "object" && !(item instanceof Uint8Array))
        for (const [key, value] of Object.entries(item)) {
          // 文件索引指纹包含大小和修改时间，不是可读取的资源地址。
          if (key === "fingerprint" && typeof value === "string" && /:\d+:-?\d+$/.test(value))
            continue;
          pending.push(value);
        }
    }
  }

  document(doc: Y.Doc, kind?: "whiteboard"): void {
    if (doc.store.pendingStructs || doc.store.pendingDs)
      throw new Error("资源扫描遇到缺少先行增量的文档，未提交迁移");
    this.add(
      kind === "whiteboard" || doc.share.has("whiteboard:meta")
        ? collectWhiteboardDocumentResources(doc)
        : collectDocumentResources(doc)
    );
  }

  state(bytes: Uint8Array, expectedHash?: string | null, kind?: "whiteboard"): void {
    if (expectedHash && hash(bytes) !== expectedHash)
      throw new Error("资源扫描遇到文档摘要不匹配，未提交迁移");
    const doc = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(doc, bytes);
      this.document(doc, kind);
    } finally {
      doc.destroy();
    }
  }

  encodedState(value: unknown, kind?: "whiteboard", expectedHash?: unknown): void {
    if (value === "" || value === undefined) return;
    if (
      typeof value !== "string" ||
      value.length > Math.ceil((NODE_DOCUMENT_MAX_BYTES * 4) / 3) ||
      !/^[A-Za-z\d+/]*={0,2}$/.test(value)
    )
      throw new Error("迁移候选的文档编码无效");
    const bytes = Buffer.from(value, "base64");
    if (!bytes.length || bytes.toString("base64").replace(/=+$/, "") !== value.replace(/=+$/, ""))
      throw new Error("迁移候选的文档编码不完整");
    this.state(bytes, typeof expectedHash === "string" ? expectedHash : undefined, kind);
  }
}

function storedRemoteBytes(value: unknown): Buffer {
  if (
    !object(value) ||
    Object.keys(value).length !== 1 ||
    typeof value.$bytes !== "string" ||
    value.$bytes.length > Math.ceil((NODE_DOCUMENT_MAX_BYTES * 4) / 3) ||
    !/^[A-Za-z\d+/]*={0,2}$/.test(value.$bytes)
  )
    throw new Error("白板远端分支载荷编码无效");
  const bytes = Buffer.from(value.$bytes, "base64");
  if (
    !bytes.length ||
    bytes.toString("base64").replace(/=+$/, "") !== value.$bytes.replace(/=+$/, "")
  )
    throw new Error("白板远端分支载荷不完整");
  return bytes;
}

function scanRemoteBranch(value: unknown, references: LibraryResourceReferences): void {
  if (!object(value) || !Array.isArray(value.pending) || !Array.isArray(value.rejected))
    throw new Error("白板远端分支结构无法确认");
  const replay = (baseline: unknown, operations: unknown) => {
    if (
      !object(baseline) ||
      !object(baseline.protocol) ||
      typeof baseline.protocol.revision !== "string" ||
      !Array.isArray(operations)
    )
      throw new Error("白板远端分支缺少基线");
    const bytes = storedRemoteBytes(baseline.state);
    if (hash(bytes) !== baseline.protocol.revision) throw new Error("白板远端基线摘要不匹配");
    const doc = new Y.Doc({ gc: false });
    try {
      Y.applyUpdate(doc, bytes);
      references.document(doc, "whiteboard");
      for (const operation of operations) {
        if (
          !object(operation) ||
          !object(operation.request) ||
          typeof operation.request.updateHash !== "string"
        )
          throw new Error("白板远端待提交操作无法确认");
        const update = storedRemoteBytes(operation.update);
        if (hash(update) !== operation.request.updateHash)
          throw new Error("白板远端待提交操作摘要不匹配");
        Y.applyUpdate(doc, update);
        references.document(doc, "whiteboard");
      }
    } finally {
      doc.destroy();
    }
  };
  replay(value.confirmed, value.pending);
  for (const rejected of value.rejected) {
    if (!object(rejected)) throw new Error("白板远端拒绝分支无法确认");
    replay(rejected.baseline, rejected.operations);
    references.state(storedRemoteBytes(rejected.state), undefined, "whiteboard");
  }
}

/** 在主库、已经按归属提取的状态库或私有快照中调用，绝不打开原 WAL 连接。 */
export function scanSqliteResourceReferences(
  db: Database.Database,
  references: LibraryResourceReferences
): void {
  const tables = new Set(
    (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map(row => row.name)
  );
  for (const table of tables) {
    for (const row of db.prepare(`SELECT * FROM ${quoted(table)}`).iterate() as Iterable<
      Record<string, unknown>
    >)
      references.add(row);
  }
  if (tables.has("video_notes"))
    for (const row of db.prepare("SELECT meta_info FROM video_notes").iterate() as Iterable<{
      meta_info: string;
    }>)
      references.onlineVideo(row.meta_info);
  if (tables.has("vibe_learning_resources"))
    for (const row of db
      .prepare(
        "SELECT source_type,source_meta_info FROM vibe_learning_resources WHERE source_meta_info IS NOT NULL AND source_type IS NOT NULL"
      )
      .iterate() as Iterable<{ source_type: string; source_meta_info: string }>)
      if (isOnlineVideoSourceType(row.source_type))
        references.onlineVideo(row.source_meta_info, row.source_type);

  if (tables.has("settings")) {
    for (const row of db
      .prepare(
        "SELECT key,value FROM settings WHERE key LIKE 'demoting:%' OR key LIKE 'whiteboard-unshare:%'"
      )
      .iterate() as Iterable<{ key: string; value: string }>) {
      const value: unknown = JSON.parse(row.value);
      if (!object(value)) throw new Error("未完成共享操作的候选无法读取");
      if (row.key.startsWith("demoting:"))
        references.encodedState(value.state, undefined, value.hash);
      else references.encodedState(value.candidate, "whiteboard");
    }
  }
  if (tables.has("whiteboard_publications"))
    for (const row of db
      .prepare("SELECT value FROM whiteboard_publications")
      .iterate() as Iterable<{ value: string }>) {
      const value: unknown = JSON.parse(row.value);
      if (!object(value)) throw new Error("白板发布候选无法读取");
      references.encodedState(value.state, "whiteboard");
    }
  if (tables.has("migrations"))
    for (const row of db.prepare("SELECT record FROM migrations").iterate() as Iterable<{
      record: string;
    }>) {
      const value: unknown = JSON.parse(row.record);
      if (!object(value) || !object(value.plan) || value.plan.kind !== "whiteboard") continue;
      const prepared = value.plan.prepared,
        fingerprint = value.plan.fingerprint;
      if (!object(prepared) || !object(fingerprint)) throw new Error("白板安装候选无法读取");
      references.encodedState(prepared.candidate, "whiteboard", fingerprint.candidateHash);
    }

  for (const table of ["remote_branches", "remote_receipts"]) {
    if (!tables.has(table)) continue;
    for (const row of db.prepare(`SELECT value,hash FROM ${quoted(table)}`).iterate() as Iterable<{
      value: string;
      hash: string;
    }>) {
      if (hash(Buffer.from(row.value)) !== row.hash)
        throw new Error("白板远端材料摘要不匹配，未提交迁移");
      if (table === "remote_branches") scanRemoteBranch(JSON.parse(row.value), references);
    }
  }

  if (tables.has("whiteboard_documents"))
    for (const row of db.prepare("SELECT state FROM whiteboard_documents").iterate() as Iterable<{
      state: Buffer;
    }>)
      references.state(row.state, undefined, "whiteboard");
  if (tables.has("document_drafts"))
    for (const row of db.prepare("SELECT state,digest FROM document_drafts").iterate() as Iterable<{
      state: Buffer;
      digest: string;
    }>)
      references.state(row.state, row.digest);

  if (tables.has("sessions")) {
    const updates = tables.has("updates")
      ? db.prepare("SELECT state,hash FROM updates WHERE document_id=? ORDER BY id")
      : undefined;
    for (const row of db.prepare("SELECT id,state,state_hash FROM sessions").iterate() as Iterable<{
      id: string;
      state: Buffer;
      state_hash: string | null;
    }>) {
      const doc = new Y.Doc({ gc: false });
      try {
        if (row.state_hash && hash(row.state) !== row.state_hash)
          throw new Error("正文缓存摘要不匹配");
        Y.applyUpdate(doc, row.state);
        references.document(doc);
        if (updates)
          for (const update of updates.iterate(row.id) as Iterable<{
            state: Buffer;
            hash: string | null;
          }>) {
            if (update.hash && hash(update.state) !== update.hash)
              throw new Error("正文增量摘要不匹配");
            Y.applyUpdate(doc, update.state);
            references.document(doc);
          }
      } finally {
        doc.destroy();
      }
    }
  }
  if (tables.has("documents")) {
    const columns = db.prepare("PRAGMA table_info(documents)").all() as Array<{ name: string }>;
    if (columns.some(row => row.name === "projected_revision")) {
      const updates = db.prepare(
        "SELECT state,update_hash FROM updates WHERE document_id=? AND length(state)>0 ORDER BY revision"
      );
      for (const row of db
        .prepare("SELECT document_id,state,hash FROM documents")
        .iterate() as Iterable<{ document_id: string; state: Buffer; hash: string }>) {
        const doc = new Y.Doc({ gc: false });
        try {
          if (hash(row.state) !== row.hash) throw new Error("白板日志摘要不匹配");
          Y.applyUpdate(doc, row.state);
          references.document(doc, "whiteboard");
          for (const update of updates.iterate(row.document_id) as Iterable<{
            state: Buffer;
            update_hash: string;
          }>) {
            if (hash(update.state) !== update.update_hash) throw new Error("白板增量摘要不匹配");
            Y.applyUpdate(doc, update.state);
            references.document(doc, "whiteboard");
          }
        } finally {
          doc.destroy();
        }
      }
    }
  }
  if (tables.has("document_history_entries")) {
    const history = new DocumentHistoryStore({
      exec() {
        throw new Error("迁移资源扫描不能写入历史");
      },
      all: <Row>(sql: string, ...args: (string | number | Uint8Array)[]) =>
        db.prepare(sql).all(...args) as Row[],
    });
    for (const row of db
      .prepare(
        "SELECT document_id,sequence FROM document_history_entries ORDER BY document_id,sequence"
      )
      .iterate() as Iterable<{ document_id: string; sequence: number }>) {
      const doc = history.replay(row.document_id, row.sequence);
      try {
        references.document(doc);
      } finally {
        doc.destroy();
      }
    }
  }
  if (tables.has("library_history_backup")) {
    type SavedVersion = {
      previous_key: string | null;
      checkpoint: number;
      state: Buffer | null;
      payload_codec: string;
    };
    const read = db.prepare(
      "SELECT previous_key,checkpoint,state,payload_codec FROM library_history_backup WHERE cache_id=? AND version_key=?"
    );
    for (const row of db
      .prepare("SELECT cache_id,version_key FROM library_history_backup WHERE retired=0")
      .iterate() as Iterable<{ cache_id: string; version_key: string }>) {
      const parts: SavedVersion[] = [],
        seen = new Set<string>();
      let key: string | null = row.version_key;
      while (key !== null) {
        if (seen.has(key)) throw new Error("保全历史出现循环依赖，未提交迁移");
        seen.add(key);
        const part = read.get(row.cache_id, key) as SavedVersion | undefined;
        if (!part) throw new Error("保全历史缺少前置版本，未提交迁移");
        parts.push(part);
        if (part.checkpoint) break;
        key = part.previous_key;
      }
      if (!parts.at(-1)?.checkpoint) throw new Error("保全历史缺少起点，未提交迁移");
      const doc = new Y.Doc({ gc: false });
      try {
        for (const part of parts.reverse()) {
          if (!part.state) throw new Error("保全历史缺少载荷，未提交迁移");
          Y.applyUpdate(doc, decodeHistoryPayload(part.payload_codec, part.state));
        }
        references.document(doc);
      } finally {
        doc.destroy();
      }
    }
  }
  if (tables.has("content_history_versions")) {
    const read = db.prepare(archiveReadSql.replaceAll("?1", "@id").replaceAll("?2", "@sequence"));
    for (const row of db
      .prepare(
        "SELECT document_id,sequence FROM content_history_versions WHERE retired=0 ORDER BY document_id,sequence"
      )
      .iterate() as Iterable<{ document_id: string; sequence: number }>) {
      const parts = read.all({ id: row.document_id, sequence: row.sequence }) as Array<{
        state: Buffer | null;
        checkpoint: number;
        payload_codec: string;
      }>;
      if (!parts[0]?.checkpoint) throw new Error("归档历史缺少起点，未提交迁移");
      const doc = new Y.Doc({ gc: false });
      try {
        for (const part of parts) {
          if (!part.state) throw new Error("归档历史缺少载荷，未提交迁移");
          Y.applyUpdate(doc, decodeHistoryPayload(part.payload_codec, part.state));
        }
        references.document(doc);
      } finally {
        doc.destroy();
      }
    }
  }
}
