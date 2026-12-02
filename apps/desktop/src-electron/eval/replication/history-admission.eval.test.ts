// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import type DatabaseType from "better-sqlite3";
import type { ReplicaResourceFiles } from "../../main/modules/database-replication/resource-files";
const host = vi.hoisted(() => ({
  directory: "",
  databases: new Map<string, DatabaseType.Database>(),
  resources: new Map<string, ReplicaResourceFiles>(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => host.directory },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => ({ id: 1 }) },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
}));
vi.mock("../../main/modules/database", () => ({
  default: {
    databases: host.databases,
    getDatabase: (name: string) => host.databases.get(name),
    replicaResourceContext: (name: string) => {
      const db = host.databases.get(name);
      if (!db) throw new Error("resource database missing");
      return { directory: dirname(db.name), home: dirname(host.directory), locationId: name };
    },
    replicaIncludes: (name: string, table: string) =>
      host.databases.has(name) &&
      ["resource_blobs", "content_document_states", "content_history_resources"].includes(table),
    importReplicaResource: (name: string, path: string, check: () => void) => {
      const files = host.resources.get(name);
      if (!files) throw new Error("missing resource service");
      return files.importFile(path, check);
    },
    resolveReplicaResource: (name: string, reference: string, check: () => void) => {
      const files = host.resources.get(name);
      if (!files) throw new Error("missing resource service");
      return files.resolve(reference, check);
    },
  },
}));
vi.mock("../../main/utils/PathUtil", () => ({ default: { getAppDir: () => host.directory } }));
vi.mock("../../main/modules/video-note-index-queue");
import { dirname, join, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  canonicalJson,
  type ReplicaEvent,
  type ReplicaCheckpoint,
  type ReplicaCodecs,
} from "@tau/db-schema/replication";
import { resourceInputFixture } from "./resource-input-fixture";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import { readNodeDocument } from "@tau/collaboration";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import { contentPublicationPolicy } from "../../main/modules/database-replication/content-publication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import Database from "better-sqlite3";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { NativeReplicaEndpoint } from "../../main/modules/database-replication/native-endpoint";
import { binding } from "./fixture";
import schema from "@tau/db-schema/schema/main.sql?raw";
import type { ReplicaObjectProvider } from "@tau/database-replication/transport";
import { mobileReplicaCodecs } from "../../../../mobile/src/services/replica-codecs";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  host.databases.clear();
  host.resources.clear();
  vi.restoreAllMocks();
});
const fixture = resourceInputFixture(host, cleanup),
  { peer, create, stored, write, prepareAndClose, localContent, namespace } = fixture;
const offline: ReplicaObjectProvider = {
  get: async () => undefined,
  putImmutable: async () => undefined,
  list: async () => ({ names: [] }),
};
const directory = (kind: string) => {
  const path = resolve(`../../output/replica-business/${kind}`, randomUUID());
  mkdirSync(path, { recursive: true });
  return path;
};
type Peer = Awaited<ReturnType<typeof peer>>;
async function body(side: Peer, name: string) {
  host.directory = side.directory;
  const file = join(side.directory, "resources", `${name}.bin`);
  writeFileSync(file, `原件${name}`);
  const owner = await create(side, file);
  await prepareAndClose(side, owner.contentId);
  writeFileSync(file, `改后原件${name}`);
  await write(side, owner.contentId, file, `[${name}]`);
  await prepareAndClose(side, owner.contentId);
  return owner;
}
function poisoned(frames: readonly Uint8Array[]): { frames: Uint8Array[]; event: string } {
  let corrupted = "";
  const modified = frames.map(bytes => {
    const frame = JSON.parse(Buffer.from(bytes).toString()) as
      | ReplicaEvent
      | { kind: string; event: ReplicaEvent };
    const event = "kind" in frame ? frame.event : frame;
    const mutations = event.mutations.map(mutation => {
      if (
        corrupted ||
        mutation.kind === "delete" ||
        mutation.row.table !== "content_history_resources"
      )
        return mutation;
      const field = mutation.fields.data;
      if (field?.kind !== "values" || field.values[0]?.kind !== "text")
        throw new Error("history data encoding missing");
      const value = JSON.parse(field.values[0].value);
      value.stateHash = "0".repeat(64);
      corrupted = event.id;
      return {
        ...mutation,
        fields: {
          ...mutation.fields,
          data: {
            ...field,
            values: field.values.map((sql, index) =>
              index === 0 ? { kind: "text" as const, value: canonicalJson(value) } : sql
            ),
          },
        },
      };
    });
    const changed = { ...event, mutations };
    return Buffer.from(canonicalJson("kind" in frame ? { ...frame, event: changed } : changed));
  });
  if (!corrupted) throw new Error("no inventory frame to corrupt");
  return { frames: modified, event: corrupted };
}
const archives = (side: Peer) =>
  side.db
    .prepare(
      "SELECT id,metadata,state,previous_id,target_id FROM content_history_versions ORDER BY id"
    )
    .all();

it("格式正确但绑定错误的历史清单在桌面和真实Rust安装前整组隔离，独立正文继续且重开不掩盖冲突", async () => {
  const path = directory("history-admission-corrupt"),
    left = await peer(path, "left", offline),
    checkpoint = left.store.checkpoint(),
    independent = await peer(path, "independent", offline, checkpoint);
  let right = await peer(path, "right", offline, checkpoint);
  const oracle = await peer(path, "oracle", offline, checkpoint, true),
    bad = await body(left, "坏组"),
    good = await body(independent, "独立组"),
    input = poisoned(left.store.frames());
  for (const side of [right, oracle]) {
    for (const bytes of [...input.frames].reverse()) await side.store.receive(bytes);
    for (const bytes of independent.store.frames()) await side.store.receive(bytes);
    side.store.reconcile();
    expect(side.store.outcomes().find(outcome => outcome.event === input.event)?.status).toBe(
      "conflict"
    );
    expect(JSON.stringify(stored(side, localContent(side, bad.document)).content)).not.toContain(
      "[坏组]"
    );
    expect(
      side.db
        .prepare(
          "SELECT 1 FROM content_history_resources r JOIN content_history_versions v ON v.id=r.version_id WHERE v.document_id=?"
        )
        .get(bad.document)
    ).toBeUndefined();
    expect(JSON.stringify(stored(side, localContent(side, good.document)).content)).toContain(
      "[独立组]"
    );
    for (const id of side.db
      .prepare("SELECT version_id FROM content_history_resources")
      .pluck()
      .all() as string[])
      new HistoryResourceSets(side.db).verify(id);
    expect(side.store.backlog().conflict).toBe(true);
    expect(side.db.pragma("foreign_key_check")).toEqual([]);
  }
  expect(canonicalJson(right.store.logicalRows())).toBe(canonicalJson(oracle.store.logicalRows()));
  const before = archives(right);
  await right.close();
  right = await peer(path, "right", offline);
  for (const bytes of input.frames) await right.store.receive(bytes);
  right.store.reconcile();
  expect(archives(right)).toEqual(before);
  expect(right.store.backlog().conflict).toBe(true);
  mkdirSync(join(path, "native"), { recursive: true });
  let native = await openRustReplicaPeer(join(path, "native"), schema),
    phone: NativeReplicaEndpoint | undefined;
  const open = (seed?: ReplicaCheckpoint) =>
    NativeReplicaEndpoint.open(
      native.connection,
      { nativeBinding: binding },
      { ...namespace, actor: "native" },
      noteValidationPolicies(readReplicationCatalog(left.db), true, true),
      seed,
      mobileReplicaCodecs,
      { projector: contentReplicaProjection, publicationPolicy: contentPublicationPolicy }
    );
  try {
    phone = await open(checkpoint);
    for (const bytes of [...input.frames, ...independent.store.frames()])
      await phone.receive(bytes);
    await phone.reconcile();
    expect((await phone.backlog()).conflict).toBe(true);
    expect(
      JSON.stringify(
        await phone.rows(
          `SELECT content FROM content_snapshots WHERE id=(SELECT content_id FROM content_documents WHERE document_id='${bad.document}')`
        )
      )
    ).not.toContain("[坏组]");
    expect(
      await phone.rows(
        "SELECT id,metadata,hex(state) AS state FROM content_history_versions ORDER BY id"
      )
    ).toEqual(
      right.db
        .prepare("SELECT id,metadata,hex(state) AS state FROM content_history_versions ORDER BY id")
        .all()
    );
    await phone.close();
    await native.close();
    native = await openRustReplicaPeer(join(path, "native"), schema);
    phone = await open();
    await phone.reconcile();
    expect((await phone.backlog()).conflict).toBe(true);
  } finally {
    await phone?.close();
    await native.close();
  }
  const report = {
    path,
    poisonedEvent: input.event,
    corruptGroupNeverInstalled: true,
    independentBodyApplied: true,
    duplicateAndReopen: true,
    nativePersistent: true,
    fullReplay: true,
    fullObjectiveComplete: false,
  };
  writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
  writeFileSync(
    "../../output/replica-business/history-admission-corrupt-latest.json",
    JSON.stringify(report, null, 2)
  );
}, 90000);

it("清单未变而原版本或祖先被改写时来源事务回滚，失败后正确重试仍能完整接纳", async () => {
  const path = directory("history-admission-ancestor"),
    side = await peer(path, "source", offline),
    owner = await body(side, "祖先");
  host.directory = side.directory;
  const file = join(side.directory, "resources", "祖先.bin");
  writeFileSync(file, "第三版原件");
  await write(side, owner.contentId, file, "[后代]");
  await prepareAndClose(side, owner.contentId);
  const before = archives(side),
    frames = side.store.frames(),
    versions = side.db
      .prepare("SELECT id FROM content_history_versions ORDER BY sequence")
      .pluck()
      .all() as string[];
  for (const id of versions) {
    expect(() =>
      side.db.prepare("UPDATE content_history_versions SET state=x'00' WHERE id=?").run(id)
    ).toThrow("历史");
    expect(archives(side)).toEqual(before);
    expect(side.store.frames()).toEqual(frames);
  }
  const id = versions[0];
  if (!id) throw new Error("ancestor missing");
  // 移除被直接改写行的清单仍不能绕过后代回放对祖先的读取。
  expect(() =>
    side.db.transaction(() => {
      side.db.prepare("DELETE FROM content_history_resources WHERE version_id=?").run(id);
      side.db.prepare("UPDATE content_history_versions SET state=x'00' WHERE id=?").run(id);
    })()
  ).toThrow();
  expect(archives(side)).toEqual(before);
  writeFileSync(file, "成功继续原件");
  await write(side, owner.contentId, file, "[回滚后继续]");
  await prepareAndClose(side, owner.contentId);
  for (const row of side.db.prepare("SELECT id,sequence FROM content_history_versions").all() as {
    id: string;
    sequence: number;
  }[]) {
    new HistoryResourceSets(side.db).verify(row.id);
    const doc = new LibraryHistory(side.db).replay(owner.document, row.sequence);
    try {
      readNodeDocument(doc);
    } finally {
      doc.destroy();
    }
  }
});

it("来源和两种检查点都拒绝不匹配清单，原历史字节保留且坏候选不留下准入缓存", async () => {
  const path = directory("history-admission-baseline"),
    left = await peer(path, "source", offline);
  await body(left, "检查点");
  const before = archives(left),
    weak: ReplicaCodecs = {
      ...desktopReplicaCodecs,
      "history-resources@1": {
        ...desktopReplicaCodecs["history-resources@1"],
        rowValidation: undefined,
      },
    };
  await left.close();
  const db = new Database(join(path, "source", "main.db"));
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, db),
    { ...namespace, actor: "source" },
    noteValidationPolicies(readReplicationCatalog(db), true, true),
    undefined,
    undefined,
    weak,
    { projector: contentReplicaProjection, publicationPolicy: contentPublicationPolicy }
  );
  store.write(raw =>
    raw
      .prepare(
        "UPDATE content_history_versions SET state=x'00' WHERE id=(SELECT version_id FROM content_history_resources LIMIT 1)"
      )
      .run()
  );
  const seed = { ...store.checkpoint(), rows: store.logicalRows() },
    source = store.checkpointSource(),
    rows = seed.rows;
  const paged = {
    header: { ...source.header, rows: [] },
    rowCount: rows.length,
    pages: (async function* () {
      for (let i = 0; i < rows.length; i += 3) yield rows.slice(i, i + 3);
    })(),
  };
  store.close();
  for (const [name, checkpoint] of [
    ["whole", seed],
    ["paged", paged],
  ] as const) {
    const target = new Database(join(path, `${name}.db`));
    ensureMainSchema(target);
    await expect(
      ReplicaStore.open(
        new ReplicaDriver({}, target),
        { ...namespace, actor: name },
        noteValidationPolicies(readReplicationCatalog(target), true, true),
        checkpoint,
        undefined,
        desktopReplicaCodecs,
        { projector: contentReplicaProjection, publicationPolicy: contentPublicationPolicy }
      )
    ).rejects.toThrow();
    expect(target.prepare("SELECT * FROM content_history_versions").all()).toEqual([]);
    expect(target.prepare("SELECT * FROM replica_state").all()).toEqual([]);
    target.close();
  }
  const raw = new Database(join(path, "source", "main.db"), { readonly: true });
  try {
    expect(raw.prepare("SELECT count(*) FROM content_history_versions").pluck().get()).toBe(
      before.length
    );
  } finally {
    raw.close();
  }
});

it("已接纳历史的迟到祖先改写只隔离坏事务，真实提交失败后可从原缺口重试", async () => {
  const path = directory("history-admission-late"),
    left = await peer(path, "source", offline),
    checkpoint = left.store.checkpoint(),
    other = await peer(path, "other", offline, checkpoint),
    right = await peer(path, "right", offline, checkpoint),
    oracle = await peer(path, "oracle", offline, checkpoint, true);
  const owner = await body(left, "迟到"),
    original = left.store.frames();
  for (const side of [right, oracle]) {
    for (const bytes of original) await side.store.receive(bytes);
    side.store.reconcile();
  }
  const before = archives(right),
    counts = right.store.outcomes().length;
  await left.close();
  const db = new Database(join(path, "source/main.db")),
    weak: ReplicaCodecs = {
      ...desktopReplicaCodecs,
      "history-resources@1": {
        ...desktopReplicaCodecs["history-resources@1"],
        rowValidation: undefined,
      },
    };
  const source = await ReplicaStore.open(
    new ReplicaDriver({}, db),
    { ...namespace, actor: "source" },
    noteValidationPolicies(readReplicationCatalog(db), true, true),
    undefined,
    undefined,
    weak,
    { projector: contentReplicaProjection, publicationPolicy: contentPublicationPolicy }
  );
  source.write(raw =>
    raw
      .prepare(
        "UPDATE content_history_versions SET state=x'00' WHERE id=(SELECT id FROM content_history_versions WHERE document_id=? ORDER BY sequence LIMIT 1)"
      )
      .run(owner.document)
  );
  const later = source
    .frames()
    .filter(bytes => !original.some(previous => Buffer.from(previous).equals(Buffer.from(bytes))));
  expect(later.length).toBeGreaterThan(0);
  source.close();
  const independent = await body(other, "后续独立");
  for (const side of [right, oracle]) {
    for (const bytes of later) await side.store.receive(bytes);
    for (const bytes of other.store.frames()) await side.store.receive(bytes);
    side.store.reconcile();
    expect(
      archives(side).filter(row =>
        (row as { id: string }).id.startsWith(JSON.stringify([owner.document]).slice(0, -1))
      )
    ).toEqual(before);
    expect(
      side.store
        .outcomes()
        .slice(counts)
        .some(outcome => outcome.status === "conflict")
    ).toBe(true);
    expect(
      JSON.stringify(stored(side, localContent(side, independent.document)).content)
    ).toContain("[后续独立]");
  }
  expect(canonicalJson(right.store.logicalRows())).toBe(canonicalJson(oracle.store.logicalRows()));
  host.directory = other.directory;
  const file = join(other.directory, "resources", "后续独立.bin");
  writeFileSync(file, "封存前第三版");
  await write(other, independent.contentId, file, "[封存待重试]");
  other.db.exec(`CREATE TEMP TABLE admission_commit_targets(id INTEGER PRIMARY KEY);
    CREATE TEMP TABLE admission_commit_failure(id TEXT PRIMARY KEY,target INTEGER REFERENCES admission_commit_targets(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TEMP TRIGGER fail_admission_commit AFTER INSERT ON content_history_resources BEGIN INSERT INTO admission_commit_failure VALUES(NEW.version_id,1);END`);
  try {
    await expect(prepareAndClose(other, independent.contentId)).rejects.toThrow(
      "FOREIGN KEY constraint failed"
    );
  } finally {
    other.db.exec("DROP TRIGGER fail_admission_commit");
  }
  expect(other.db.prepare("SELECT * FROM admission_commit_failure").all()).toEqual([]);
  await prepareAndClose(other, independent.contentId);
  for (const id of other.db
    .prepare("SELECT version_id FROM content_history_resources")
    .pluck()
    .all() as string[])
    new HistoryResourceSets(other.db).verify(id);
});

it("已退役且没有载荷的旧历史保留不可恢复标记，两种整数读取方式不补造状态", async () => {
  const path = directory("history-admission-retired"),
    source = await peer(path, "source", offline),
    right = await peer(path, "right", offline, source.store.checkpoint()),
    owner = await body(source, "退役");
  const key = `retired:${randomUUID()}`,
    id = JSON.stringify([owner.document, key]);
  source.db
    .prepare(`INSERT INTO content_history_versions(id,document_id,sequence,version_key,checkpoint,metadata,state,retired)
    VALUES(?,?,(SELECT COALESCE(MAX(sequence),-1)+1 FROM content_history_versions WHERE document_id=?),?,1,?,NULL,1)`)
    .run(
      id,
      owner.document,
      owner.document,
      key,
      canonicalJson({
        kind: "baseline",
        operationId: "retired-material",
        actorId: "legacy",
        actorName: "旧来源",
        time: 1,
      })
    );
  const set = new HistoryResourceSets(source.db).prepareVersion(id);
  expect(set.stateHash).toBeNull();
  expect(set.resources).toEqual([]);
  expect(set.unresolved.length).toBeGreaterThan(0);
  expect(new HistoryResourceSets(source.store.driver.db).verify(id)).toEqual(set);
  source.store.flushPublications();
  for (const bytes of source.store.frames()) await right.store.receive(bytes);
  right.store.reconcile();
  expect(new HistoryResourceSets(right.db).verify(id)).toEqual(set);
  expect(
    right.db.prepare("SELECT state,retired FROM content_history_versions WHERE id=?").get(id)
  ).toEqual({ state: null, retired: 1 });
  expect(
    new LibraryHistory(right.db)
      .list(owner.document)
      .some(row => row.operationId === "retired-material")
  ).toBe(false);
});
