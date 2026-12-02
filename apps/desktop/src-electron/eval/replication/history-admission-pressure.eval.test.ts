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
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
  canonicalJson,
  readReplicaPublicationFrame,
  decodeReplicaEvent,
  type ReplicaEvent,
} from "@tau/db-schema/replication";
import { resourceInputFixture } from "./resource-input-fixture";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import { bytesHash } from "@tau/database-replication/transport";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  host.databases.clear();
  host.resources.clear();
  vi.restoreAllMocks();
});
const { peer, create, write, prepareAndClose, stored, localContent } = resourceInputFixture(
  host,
  cleanup
);
it.runIf(process.env.TAU_CONTENT_RESOURCE_STRESS === "1")(
  "三来源的坏历史和正常正文经真实HTTP乱序重送，安装回滚与重开后只隔离相关发布组",
  async () => {
    const path = resolve("../../output/replica-business/history-admission-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    const relay = await startLocalReplicaRelay({ database: join(path, "relay.db") });
    cleanup.push(() => relay.close());
    const provider = new LoopbackReplicaProvider(relay.url, relay.token),
      first = await peer(path, "source-0", provider),
      checkpoint = first.store.checkpoint(),
      sources = [
        first,
        await peer(path, "source-1", provider, checkpoint),
        await peer(path, "source-2", provider, checkpoint),
      ];
    let right = await peer(path, "right", provider, checkpoint);
    const third = await peer(path, "third", provider, checkpoint),
      oracle = await peer(path, "oracle", provider, checkpoint, true),
      documents: {
        document: string;
        bad: boolean;
        mode: number;
        contentId: number;
        actor: number;
        index: number;
      }[] = [];
    for (const [actor, side] of sources.entries())
      for (let index = 0; index < 4; index++) {
        host.directory = side.directory;
        const file = join(side.directory, "resources", `业务-${index}.bin`);
        writeFileSync(file, Buffer.alloc(8192, actor * 8 + index));
        const owner = await create(side, file, index % 2 ? "article" : "card");
        await prepareAndClose(side, owner.contentId);
        for (let round = 0; round < 3; round++) {
          writeFileSync(file, Buffer.from(`${actor}:${index}:${round}`.repeat(2048)));
          await write(side, owner.contentId, file, `[${actor}:${index}:${round}]`);
          await prepareAndClose(side, owner.contentId);
        }
        documents.push({
          document: owner.document,
          contentId: owner.contentId,
          bad: index < 2,
          mode: (actor * 2 + index) % 3,
          actor,
          index,
        });
      }
    for (const side of sources)
      for (let pass = 0; pass < 4; pass++) await side.files.sync(() => undefined, 32);
    const poisoned = new Set<string>(),
      badEvents = new Set<string>();
    const frames = sources
      .flatMap(side =>
        side.store.frames().map(bytes => {
          const publication = readReplicaPublicationFrame(
              bytes,
              side.store.profile,
              side.store.limits
            ),
            event =
              publication?.event ??
              decodeReplicaEvent(bytes, side.store.profile, side.store.limits);
          const mutations = event.mutations.map(mutation => {
            const doc = documents.find(
              doc =>
                doc.bad && !poisoned.has(doc.document) && mutation.row.key.includes(doc.document)
            );
            if (
              !doc ||
              mutation.kind === "delete" ||
              mutation.row.table !== "content_history_resources"
            )
              return mutation;
            const field = mutation.fields.data;
            if (field?.kind !== "values" || field.values[0]?.kind !== "text")
              throw new Error("mixed inventory encoding missing");
            const value = JSON.parse(field.values[0].value);
            if (doc.mode === 0) value.stateHash = "0".repeat(64);
            else if (doc.mode === 1) value.payloadHash = "0".repeat(64);
            else value.resources = [];
            poisoned.add(doc.document);
            badEvents.add(event.id);
            return {
              ...mutation,
              fields: {
                ...mutation.fields,
                data: {
                  ...field,
                  values: field.values.map((sql, index) =>
                    index === 0 ? { kind: "text" as const, value: canonicalJson(value) } : sql
                  ),
                  ...(doc.mode === 2 ? { references: [] } : {}),
                },
              },
            };
          });
          const changed: ReplicaEvent = { ...event, mutations };
          return Buffer.from(
            canonicalJson(
              publication
                ? { kind: "publication", protocol: 2, group: publication.group, event: changed }
                : changed
            )
          );
        })
      )
      .reverse();
    expect(poisoned.size).toBe(6);
    const expectedIds = new Set(
      frames.map(bytes => {
        const frame = JSON.parse(bytes.toString());
        return frame.event?.id ?? frame.id;
      })
    );
    let installationFailures = 0,
      injectingInstallFailure = true;
    right.db.function("mixed_history_fault", () => {
      installationFailures++;
      return 1;
    });
    right.db.exec(
      "CREATE TEMP TRIGGER fail_mixed_history BEFORE INSERT ON content_history_resources BEGIN SELECT mixed_history_fault();SELECT RAISE(ABORT,'mixed history install rollback');END"
    );
    const expectedError = async (side: typeof right) => {
      try {
        await side.sync.flush();
      } catch (error) {
        if (
          !/(同步修改存在冲突|mixed history install rollback)/.test(String(error)) &&
          !(
            side === right &&
            injectingInstallFailure &&
            installationFailures > 0 &&
            String(error).includes("同步原生回放失败: 4")
          )
        )
          throw error;
      }
    };
    await right.sync.start();
    await third.sync.start();
    await oracle.sync.start();
    let duplicates = 0;
    for (const [index, bytes] of frames.entries()) {
      const name = `${right.sync.dataRoot}events/${bytesHash(bytes)}.bin`;
      await provider.putImmutable(name, bytes);
      if (index % 3 === 0) {
        await provider.putImmutable(name, bytes);
        duplicates++;
      }
      if (index === Math.floor(frames.length / 2)) {
        await expectedError(right);
        expect(installationFailures).toBeGreaterThan(0);
        expect(right.db.prepare("SELECT * FROM content_history_resources").all()).toEqual([]);
        right.store.driver.db.exec("DROP TRIGGER fail_mixed_history");
        injectingInstallFailure = false;
        await right.close();
        right = await peer(path, "right", provider);
        try {
          await right.sync.start();
        } catch (error) {
          if (!String(error).includes("同步修改存在冲突")) throw error;
        }
      }
    }
    for (let pass = 0; pass < 12; pass++)
      for (const side of [right, third, oracle]) await expectedError(side);
    for (const side of [right, third, oracle]) {
      expect(side.store.backlog().conflict).toBe(true);
      const outcomes = side.store.outcomes();
      for (const event of badEvents)
        expect(outcomes.find(outcome => outcome.event === event)?.status).toBe("conflict");
      const ids = side.db.prepare("SELECT id FROM replica_events").pluck().all();
      expect(new Set(ids)).toEqual(expectedIds);
      for (const sample of documents) {
        const count = Number(
          side.db
            .prepare(
              "SELECT count(*) FROM content_history_resources r JOIN content_history_versions v ON v.id=r.version_id WHERE v.document_id=?"
            )
            .pluck()
            .get(sample.document)
        );
        if (sample.bad) {
          expect(count).toBe(0);
          continue;
        }
        expect(count).toBeGreaterThan(0);
        const value = JSON.stringify(stored(side, localContent(side, sample.document)).content);
        for (let round = 0; round < 3; round++)
          expect(value.split(`[${sample.actor}:${sample.index}:${round}]`).length - 1).toBe(1);
      }
      for (const id of side.db
        .prepare("SELECT version_id FROM content_history_resources")
        .pluck()
        .all() as string[]) {
        const set = new HistoryResourceSets(side.db).verify(id);
        for (const ref of set.resources) {
          const file = await side.files.resolve(`tau-resource:${ref}`);
          if (!file || !readFileSync(file).length)
            throw new Error("mixed independent attachment missing");
        }
      }
      expect(canonicalJson(side.store.logicalRows())).toBe(
        canonicalJson(oracle.store.logicalRows())
      );
      expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(side.db.pragma("foreign_key_check")).toEqual([]);
    }
    const report = {
      path,
      sources: 3,
      documents: documents.length,
      badDocuments: poisoned.size,
      corruptModes: ["state", "payload", "omitted-resource"],
      events: expectedIds.size,
      duplicates,
      installationFailures,
      reopenedMidReceive: true,
      actualHttp: true,
      fullReplay: true,
      conflicts: right.store.outcomes().filter(outcome => outcome.status === "conflict").length,
      waiting: right.store.outcomes().filter(outcome => outcome.status === "waiting").length,
      fullObjectiveComplete: false,
    };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      "../../output/replica-business/history-admission-pressure-latest.json",
      JSON.stringify(report, null, 2)
    );
  },
  600000
);
