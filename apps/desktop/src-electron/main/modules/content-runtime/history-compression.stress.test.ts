// @vitest-environment node
import Database from "better-sqlite3";
import * as Y from "yjs";
import { expect, it } from "vitest";
import { copyFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fork, execFile } from "node:child_process";
import { promisify } from "node:util";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { ensureMainSchema } from "../main-schema";
import { decodeHistoryPayload } from "../history-payload";
import {
  readContractDictionaries,
  readContractDictionary,
} from "@tau/database-replication/main/content-contract-store";
import { compressLibraryHistory } from "./history-compression";
import { LibraryHistory } from "./library-history";

interface Original {
  document_id: string;
  sequence: number;
  version_key: string;
  previous_key: string | null;
  target_key: string | null;
  checkpoint: number;
  metadata: string;
  state: Buffer;
}
interface Stored extends Omit<Original, "state"> {
  payload: Buffer;
  payload_codec: string;
  retired: number;
}
type SourceDocument = { content_id: number; contracts: string; format_version: number } & Record<
  string,
  unknown
>;
const run = promisify(execFile);
const enabled = process.env.TAU_HISTORY_COMPRESSION_STRESS === "1";
let future = Date.parse("2027-01-01T00:00:00+08:00");
let current = Date.parse("2026-11-28T00:00:00+08:00");
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
function directory(): string {
  const root = realpathSync(process.env.TAU_HISTORY_COMPRESSION_DIR ?? "");
  if (
    relative(realpathSync(tmpdir()), root).startsWith("..") ||
    !basename(root).startsWith("tau-history-compression-") ||
    !existsSync(join(root, "source.json"))
  )
    throw new Error("必须使用在线备份生成的隔离验证目录");
  return root;
}
function fingerprint(db: Database.Database, table: string) {
  const digest = createHash("sha256");
  let rows = 0;
  const keys = (db.pragma(`table_info("${table}")`) as { name: string; pk: number }[])
    .filter(c => c.pk)
    .sort((a, b) => a.pk - b.pk)
    .map(c => `"${c.name}"`);
  for (const row of db
    .prepare(`SELECT * FROM "${table}" ORDER BY ${keys.length ? keys.join(",") : "rowid"}`)
    .iterate()) {
    digest.update(JSON.stringify(row));
    digest.update("\n");
    rows++;
  }
  return { rows, sha256: digest.digest("hex") };
}
function originalRows(db: Database.Database): Original[] {
  const columns = db.pragma("table_info(content_history_versions)") as { name: string }[];
  const stable = columns.some(column => column.name === "id");
  const hasCodec = columns.some(column => column.name === "payload_codec");
  const payload = columns.some(column => column.name === "state") ? "state" : "payload";
  const select = stable
    ? "document_id,sequence,version_key,json_extract(previous_id,'$[1]') AS previous_key,json_extract(target_id,'$[1]') AS target_key,checkpoint,metadata"
    : "document_id,sequence,version_key,previous_key,target_key,checkpoint,metadata";
  return (
    db
      .prepare(
        `SELECT ${select},${payload} AS payload,${hasCodec ? "payload_codec" : "'raw' AS payload_codec"} FROM content_history_versions ORDER BY document_id,sequence`
      )
      .all() as Stored[]
  ).map(({ payload, payload_codec, ...metadata }) => ({
    ...metadata,
    state: decodeHistoryPayload(payload_codec, payload),
  }));
}

function sourceDocuments(db: Database.Database): SourceDocument[] {
  return (
    db.prepare("SELECT * FROM content_documents ORDER BY content_id").all() as Record<
      string,
      unknown
    >[]
  ).map(row => {
    const { contracts, contract_ids, ...metadata } = row;
    return {
      ...metadata,
      contracts: contracts ?? JSON.stringify(readContractDictionary(db, String(contract_ids))),
    } as SourceDocument;
  });
}
function verifyDocuments(db: Database.Database, documents: SourceDocument[]) {
  const updated = db.prepare("SELECT * FROM content_documents ORDER BY content_id").all() as ({
    contract_ids: string;
    format_version: number;
  } & Record<string, unknown>)[];
  expect(updated.length).toBe(documents.length);
  const dictionaries = readContractDictionaries(
    db,
    updated.map(row => row.contract_ids)
  );
  for (const [i, row] of updated.entries()) {
    const metadata = Object.fromEntries(
      Object.entries(row).filter(([key]) => key !== "contract_ids" && key !== "format_version")
    );
    const { contracts, format_version: legacy, ...expected } = documents[i];
    expect(metadata).toEqual(expected);
    expect(row.format_version).toBe(legacy <= 3 ? legacy + 2 : legacy);
    expect(dictionaries[i]).toEqual(JSON.parse(contracts));
  }
}
function verifyWalk(db: Database.Database, decks: Record<string, unknown>[]) {
  const rows = db.prepare("SELECT * FROM walk_daily_decks ORDER BY date").all() as Record<
    string,
    unknown
  >[];
  expect(rows.length).toBe(decks.length);
  for (const [i, row] of rows.entries()) {
    const { items, ...metadata } = row;
    const { items: old, ...expected } = decks[i];
    expect(metadata).toEqual(expected);
    expect(JSON.parse(String(items))).toEqual(
      JSON.parse(String(old)).map(({ ref, reason }: { ref: unknown; reason: unknown }) => ({
        ref,
        reason,
      }))
    );
  }
}
function verify(db: Database.Database, original: Original[]) {
  expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
  expect(db.pragma("foreign_key_check")).toEqual([]);
  const rows = db
    .prepare(
      "SELECT document_id,sequence,version_key,json_extract(previous_id,'$[1]') AS previous_key,json_extract(target_id,'$[1]') AS target_key,checkpoint,metadata,state AS payload,payload_codec,retired FROM content_history_versions ORDER BY document_id,sequence"
    )
    .all() as Stored[];
  expect(rows.length).toBe(original.length);
  const index = new Map(original.map(row => [row.document_id + ":" + row.version_key, row]));
  const reader = new LibraryHistory(db);
  for (const [i, row] of rows.entries()) {
    const { payload, payload_codec, retired, ...metadata } = row;
    expect(retired).toBe(0);
    const { state, ...expected } = original[i];
    expect(metadata).toEqual(expected);
    expect(hash(decodeHistoryPayload(payload_codec, payload))).toBe(hash(state));
    const chain: Original[] = [];
    let item: Original | undefined = original[i];
    while (item) {
      chain.unshift(item);
      if (item.checkpoint) break;
      item = index.get(item.document_id + ":" + item.previous_key);
      if (!item) throw new Error("基线缺少前序版本");
    }
    const before = new Y.Doc({ gc: false });
    const after = reader.replay(row.document_id, row.sequence);
    try {
      for (const item of chain) Y.applyUpdate(before, item.state);
      expect(before.store.pendingStructs).toBeNull();
      expect(before.store.pendingDs).toBeNull();
      expect(hash(Y.encodeStateAsUpdate(after))).toBe(hash(Y.encodeStateAsUpdate(before)));
    } finally {
      before.destroy();
      after.destroy();
    }
  }
  return rows.filter(row => row.payload_codec === "gzip-v1").length;
}
async function interrupt(root: string, mode: "during" | "after") {
  const target = join(root, `interrupt-${mode}.db`);
  copyFileSync(join(root, "ready.db"), target);
  const require = createRequire(import.meta.url);
  const fromVitest = createRequire(require.resolve("vitest/package.json"));
  const cli = join(dirname(fromVitest.resolve("vite-node/package.json")), "vite-node.mjs");
  const desktop = resolve(__dirname, "../../../..");
  await new Promise<void>((resolveDone, reject) => {
    const child = fork(
      cli,
      [
        "--config",
        join(desktop, "vitest.config.ts"),
        join(desktop, "scripts/history-compression-child.ts"),
        target,
        String(future),
        mode,
      ],
      { cwd: desktop, execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] }
    );
    let output = "",
      reached = false;
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("压测子进程未到达中断点: " + output.slice(-1800)));
    }, 30_000);
    child.stdout?.on("data", data => {
      output += String(data);
    });
    child.stderr?.on("data", data => {
      output += String(data);
    });
    child.on("message", message => {
      if (message === (mode === "during" ? "inside-write" : "committed")) {
        reached = true;
        child.kill("SIGKILL");
      }
    });
    child.on("error", error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("exit", () => {
      clearTimeout(timeout);
      if (reached) resolveDone();
      else reject(new Error("子进程提前退出: " + output.slice(-1800)));
    });
  });
  return target;
}

it.runIf(enabled)(
  "真实资料库两端无损压缩、完整回放与进程中断逐项对账",
  async () => {
    const root = directory();
    const source = JSON.parse(readFileSync(join(root, "source.json"), "utf8"));
    expect(hash(readFileSync(source.baseline))).toBe(source.sha256);
    const before = new Database(source.baseline, { readonly: true });
    const original = originalRows(before);
    current = Math.min(...original.map(row => JSON.parse(row.metadata).time));
    future =
      Math.max(
        Date.parse(source.createdAt),
        ...original.map(row => JSON.parse(row.metadata).time)
      ) +
      45 * 86_400_000;
    const tables = (
      before
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    ).map(r => r.name);
    expect(tables.length).toBeGreaterThan(0);
    const preserved = Object.fromEntries(
      tables
        .filter(
          name =>
            ![
              "schema_meta",
              "content_documents",
              "content_history_versions",
              "walk_daily_decks",
            ].includes(name)
        )
        .map(name => [name, fingerprint(before, name)])
    );
    const sequences = fingerprint(before, "sqlite_sequence");
    const documents = sourceDocuments(before);
    const decks = before.prepare("SELECT * FROM walk_daily_decks ORDER BY date").all() as Record<
      string,
      unknown
    >[];
    const path = join(root, "desktop.db");
    copyFileSync(source.baseline, path);
    const db = new Database(path);
    try {
      ensureMainSchema(db);
      verify(db, original);
      expect((await compressLibraryHistory(db, { now: current, limit: 100000 })).compressed).toBe(
        0
      );
      await db.backup(join(root, "ready.db"));
      const started = performance.now();
      const result = await compressLibraryHistory(db, { now: future, limit: 100000 });
      const elapsedMs = performance.now() - started;
      expect(result.compressed).toBeGreaterThan(0);
      expect(verify(db, original)).toBe(result.compressed);
      expect((await compressLibraryHistory(db, { now: future, limit: 100000 })).compressed).toBe(0);
      for (const [table, expected] of Object.entries(preserved))
        expect(fingerprint(db, table), table).toEqual(expected);
      expect(fingerprint(db, "sqlite_sequence")).toEqual(sequences);
      verifyDocuments(db, documents);
      verifyWalk(db, decks);
      const chainHashes = (row: Original): string[] => {
        const chain: Original[] = [];
        let at: Original | undefined = row;
        while (at) {
          chain.unshift(at);
          if (at.checkpoint) break;
          at = original.find(
            r => r.document_id === at?.document_id && r.version_key === at?.previous_key
          );
        }
        return chain.map(r => hash(r.state));
      };
      writeFileSync(
        join(root, "expected.json"),
        JSON.stringify(
          original.map(row => ({
            document: row.document_id,
            sequence: row.sequence,
            versionKey: row.version_key,
            hash: hash(row.state),
            metadata: row.metadata,
            chain: chainHashes(row),
          })),
          null,
          2
        )
      );
      const interrupted = [];
      for (const mode of ["during", "after"] as const) {
        const file = await interrupt(root, mode);
        const reopened = new Database(file);
        try {
          verify(reopened, original);
          await compressLibraryHistory(reopened, { now: future, limit: 100000 });
          verify(reopened, original);
          interrupted.push(mode);
        } finally {
          reopened.close();
        }
      }
      const native = await run(
        "cargo",
        [
          "test",
          "--offline",
          "--locked",
          "--manifest-path",
          resolve(__dirname, "../../../../../../apps/mobile/src-tauri/Cargo.toml"),
          "--lib",
          "database::migrator::tests::actual_history_compression_exchange",
          "--",
          "--ignored",
          "--exact",
          "--nocapture",
        ],
        {
          cwd: resolve(__dirname, "../../../../../.."),
          env: { ...process.env, TAU_HISTORY_COMPRESSION_DIR: root },
          timeout: 240_000,
          maxBuffer: 4 * 1024 * 1024,
        }
      );
      writeFileSync(join(root, "native-exchange.log"), native.stdout + native.stderr);
      expect(native.stdout).toContain("HISTORY_COMPRESSION_EXCHANGE_OK");
      const mobile = new Database(join(root, "mobile.db"), { readonly: true });
      try {
        verify(mobile, original);
        verifyDocuments(mobile, documents);
        verifyWalk(mobile, decks);
        for (const [table, expected] of Object.entries(preserved))
          expect(fingerprint(mobile, table), table).toEqual(expected);
      } finally {
        mobile.close();
      }
      expect(hash(readFileSync(source.baseline))).toBe(source.sha256);
      writeFileSync(
        join(root, "verification.json"),
        JSON.stringify(
          {
            passed: true,
            sourceHash: source.sha256,
            versions: original.length,
            documents: new Set(original.map(r => r.document_id)).size,
            preserved,
            result,
            elapsedMs,
            interrupted,
            checks: {
              migration: true,
              currentAgeUntouched: true,
              allPayloadBytes: true,
              allReplayStates: true,
              allVersionMetadata: true,
              allOtherBusinessTables: true,
              allDocumentMetadataAndContracts: true,
              walkProgress: true,
              sqliteSequences: true,
              idempotent: true,
              interruptionRecovery: true,
              nativeExchange: true,
              integrity: true,
              foreignKeys: true,
              baselineUnchanged: true,
            },
            paths: { baseline: source.baseline, desktop: path, mobile: join(root, "mobile.db") },
          },
          null,
          2
        )
      );
    } finally {
      db.close();
      before.close();
    }
  },
  240_000
);

it.runIf(enabled)(
  "放大实际历史载荷并分批压缩，记录吞吐和事件循环延迟",
  async () => {
    const root = directory();
    const originalDb = new Database(join(root, "baseline.db"), { readonly: true });
    const original = originalRows(originalDb);
    originalDb.close();
    future =
      Math.max(Date.now(), ...original.map(row => JSON.parse(row.metadata).time)) + 45 * 86_400_000;
    const path = join(root, "pressure.db");
    copyFileSync(join(root, "ready.db"), path);
    const db = new Database(path);
    try {
      const rounds = Number(process.env.TAU_HISTORY_COMPRESSION_ROUNDS ?? 128);
      if (!Number.isSafeInteger(rounds) || rounds < 2 || rounds > 512)
        throw new Error("压力倍率须在2到512之间");
      const grouped = Map.groupBy(original, row => row.document_id);
      const triggers = db
        .prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND sql IS NOT NULL")
        .all() as { name: string; sql: string }[];
      db.transaction(() => {
        for (const trigger of triggers)
          db.exec('DROP TRIGGER "' + trigger.name.replaceAll('"', '""') + '"');
        const addContent = db.prepare(
          "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,'[]',0,1)"
        );
        const addDocument = db.prepare(
          "INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(?,?,4,'[]','pressure')"
        );
        const addVersion = db.prepare(
          "INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state) VALUES(json_array(@document,@key),@document,@sequence,@key,CASE WHEN @previous IS NOT NULL THEN json_array(@document,@previous) END,CASE WHEN @target IS NOT NULL THEN json_array(@document,@target) END,@checkpoint,@metadata,@state)"
        );
        for (let round = 1; round < rounds; round++)
          for (const [document, versions] of grouped) {
            const id = `pressure:${round}:${document}`;
            addDocument.run(addContent.run().lastInsertRowid, id);
            for (const row of versions)
              addVersion.run({
                document: id,
                sequence: row.sequence,
                key: row.version_key,
                previous: row.previous_key,
                target: row.target_key,
                checkpoint: row.checkpoint,
                metadata: row.metadata,
                state: row.state,
              });
          }
        for (const trigger of triggers) db.exec(trigger.sql);
      })();
      const before = db
        .prepare("SELECT count(*) n,sum(length(state)) bytes FROM content_history_versions")
        .get() as { n: number; bytes: number };
      const histogram = monitorEventLoopDelay({ resolution: 10 });
      histogram.enable();
      const started = performance.now();
      let cursor;
      const durations: number[] = [];
      let compressed = 0;
      do {
        const start = performance.now();
        const result = await compressLibraryHistory(db, { now: future, limit: 64, after: cursor });
        durations.push(performance.now() - start);
        compressed += result.compressed;
        cursor = result.scanned === 64 ? result.cursor : undefined;
      } while (cursor);
      const elapsedMs = performance.now() - started;
      histogram.disable();
      let checked = 0;
      const index = new Map(
        original.map(row => [row.document_id + ":" + row.sequence, hash(row.state)])
      );
      for (const row of db
        .prepare(
          "SELECT document_id,sequence,state AS payload,payload_codec FROM content_history_versions"
        )
        .iterate() as Iterable<{
        document_id: string;
        sequence: number;
        payload: Buffer;
        payload_codec: string;
      }>) {
        const doc = row.document_id.replace(/^pressure:\d+:/, "");
        expect(hash(decodeHistoryPayload(row.payload_codec, row.payload))).toBe(
          index.get(doc + ":" + row.sequence)
        );
        checked++;
      }
      expect(checked).toBe(before.n);
      expect(compressed).toBeGreaterThan(0);
      expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect((await compressLibraryHistory(db, { now: future, limit: 100000 })).compressed).toBe(0);
      const after = db
        .prepare("SELECT count(*) n,sum(length(state)) bytes FROM content_history_versions")
        .get();
      durations.sort((a, b) => a - b);
      writeFileSync(
        join(root, "pressure-report.json"),
        JSON.stringify(
          {
            passed: true,
            rounds,
            fixturePreparation:
              "derived triggers paused only while cloning payload fixtures; restored before maintenance",
            before,
            after,
            compressed,
            checked,
            elapsedMs,
            rawMiBPerSecond: before.bytes / 1048576 / (elapsedMs / 1000),
            batchP95Ms: durations[Math.floor((durations.length - 1) * 0.95)],
            eventLoopP99Ms: histogram.percentile(99) / 1e6,
            eventLoopMaxMs: histogram.max / 1e6,
            rssBytes: process.memoryUsage().rss,
            checks: {
              allPayloadBytes: true,
              rowCount: true,
              idempotent: true,
              integrity: true,
              foreignKeys: true,
            },
          },
          null,
          2
        )
      );
    } finally {
      db.close();
    }
  },
  240_000
);
