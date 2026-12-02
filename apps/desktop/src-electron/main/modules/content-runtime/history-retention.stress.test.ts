// @vitest-environment node
import Database from "better-sqlite3";
import * as Y from "yjs";
import { expect, it, vi } from "vitest";
import { copyFileSync, readFileSync, writeFileSync, realpathSync, existsSync } from "node:fs";
import { tmpdir, cpus } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fork, execFile } from "node:child_process";
import { promisify } from "node:util";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import readSql from "@tau/db-schema/src/history-archive/read.sql?raw";
import { ensureMainSchema } from "../main-schema";
import { decodeHistoryPayload } from "../history-payload";
import { readContractDictionaries } from "@tau/database-replication/main/content-contract-store";
import { retainLibraryHistory } from "./history-retention";
import { compressLibraryHistory, requestHistoryCompression } from "./history-compression";
import { LibraryHistory } from "./library-history";

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const run = promisify(execFile);
function directory() {
  const root = realpathSync(process.env.TAU_HISTORY_RETENTION_DIR ?? "");
  if (
    relative(realpathSync(tmpdir()), root).startsWith("..") ||
    !basename(root).startsWith("tau-history-retention-") ||
    !existsSync(join(root, "source.json"))
  )
    throw new Error("必须使用在线备份生成的隔离验证目录");
  return root;
}
function fingerprint(db: Database.Database, table: string) {
  const columns = db.pragma(`table_info("${table}")`) as { name: string; pk: number }[];
  const keys = columns
    .filter(c => c.pk)
    .sort((a, b) => a.pk - b.pk)
    .map(c => `"${c.name}"`);
  const digest = createHash("sha256");
  let rows = 0;
  for (const row of db
    .prepare(`SELECT * FROM "${table}" ORDER BY ${keys.length ? keys.join(",") : "rowid"}`)
    .iterate()) {
    digest.update(JSON.stringify(row));
    digest.update("\n");
    rows++;
  }
  return { rows, sha256: digest.digest("hex") };
}
function statistics(db: Database.Database) {
  return db
    .prepare(`SELECT count(*) rows,sum(retired=0 AND json_extract(metadata,'$.kind')!='baseline') visible,
    sum(state IS NOT NULL) payloads,coalesce(sum(length(state)),0) payloadBytes,
    coalesce(sum(length(metadata)),0) metadataBytes FROM content_history_versions`)
    .get();
}
function list(db: Database.Database, document: string) {
  const history = new LibraryHistory(db),
    entries = [];
  let before: number | undefined;
  for (;;) {
    const page = history.list(document, before);
    if (!page.length) return entries;
    entries.push(...page);
    before = page.at(-1)?.sequence;
  }
}
function chain(db: Database.Database, document: string, sequence: number) {
  return (
    db
      .prepare(readSql.replaceAll("?1", "@document").replaceAll("?2", "@sequence"))
      .all({ document, sequence }) as { state: Buffer; payload_codec: string }[]
  ).map(row => hash(decodeHistoryPayload(row.payload_codec, row.state)));
}
function stateHash(history: LibraryHistory, document: string, sequence: number) {
  const doc = history.replay(document, sequence);
  try {
    return hash(Y.encodeStateAsUpdate(doc));
  } finally {
    doc.destroy();
  }
}
function verify(db: Database.Database, document: string, expected: Map<number, string>) {
  const history = new LibraryHistory(db),
    entries = list(db, document);
  expect(entries).toHaveLength(100);
  for (const entry of entries) {
    expect(stateHash(history, document, entry.sequence)).toBe(expected.get(entry.sequence));
    const previous = history.previousSequence(document, entry.sequence);
    expect(stateHash(history, document, previous)).toBe(expected.get(previous));
  }
  expect(db.pragma("foreign_key_check")).toEqual([]);
  expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  return entries;
}
async function interrupt(root: string, mode: "during" | "after") {
  const target = join(root, `interrupt-${mode}.db`);
  copyFileSync(join(root, "prepared.db"), target);
  const require = createRequire(import.meta.url),
    fromVitest = createRequire(require.resolve("vitest/package.json")),
    cli = join(dirname(fromVitest.resolve("vite-node/package.json")), "vite-node.mjs");
  const desktop = resolve(__dirname, "../../../..");
  await new Promise<void>((done, reject) => {
    const child = fork(
      cli,
      [
        "--config",
        join(desktop, "vitest.config.ts"),
        join(desktop, "scripts/history-retention-child.ts"),
        target,
        mode,
      ],
      { cwd: desktop, execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] }
    );
    let reached = false,
      output = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("未到达中断点：" + output.slice(-1600)));
    }, 30000);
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
      if (reached) done();
      else reject(new Error(output.slice(-1600)));
    });
  });
  return target;
}

it.runIf(process.env.TAU_HISTORY_RETENTION_STRESS === "1")(
  "实际库副本追加一万条历史，跨端清理、中断恢复与保留版本逐版对账",
  async () => {
    const root = directory();
    if (
      relative(realpathSync(tmpdir()), root).startsWith("..") ||
      !basename(root).startsWith("tau-history-retention-") ||
      !existsSync(join(root, "source.json"))
    )
      throw new Error("必须使用在线备份生成的隔离验证目录");
    const source = JSON.parse(readFileSync(join(root, "source.json"), "utf8"));
    expect(hash(readFileSync(source.baseline))).toBe(source.sha256);
    const path = join(root, "desktop.db");
    copyFileSync(source.baseline, path);
    const db = new Database(path);
    const expected = new Map<number, string>();
    try {
      ensureMainSchema(db);
      const originalRows = db
        .prepare("SELECT * FROM content_history_versions ORDER BY document_id,sequence")
        .all();
      const originalStates = new Map<string, string>(),
        originalHistory = new LibraryHistory(db);
      for (const raw of originalRows) {
        const row = raw as { document_id: string; sequence: number };
        originalStates.set(
          `${row.document_id}:${row.sequence}`,
          stateHash(originalHistory, row.document_id, row.sequence)
        );
      }
      expect(retainLibraryHistory(db).processed).toBe(false);
      expect(
        db.prepare("SELECT * FROM content_history_versions ORDER BY document_id,sequence").all()
      ).toEqual(originalRows);
      const names = (
        db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name!='content_history_versions'"
          )
          .all() as { name: string }[]
      ).map(r => r.name);
      expect(names.length).toBeGreaterThan(100);
      const preserved = Object.fromEntries(
        [...names, "sqlite_sequence"].map(name => [name, fingerprint(db, name)])
      );
      await db.backup(join(root, "pristine.db"));
      const selected = db
        .prepare(`SELECT document_id,sequence,version_key FROM content_history_versions
      WHERE checkpoint=1 ORDER BY length(state) DESC LIMIT 1`)
        .get() as { document_id: string; sequence: number; version_key: string };
      const document = selected.document_id,
        doc = originalHistory.replay(document, selected.sequence);
      const sourceId = (
        db.prepare("SELECT source_id FROM library_identity WHERE id=1").get() as {
          source_id: string;
        }
      ).source_id;
      const head = (
        db
          .prepare("SELECT max(sequence) n FROM content_history_versions WHERE document_id=?")
          .get(document) as { n: number }
      ).n;
      const count = 10000,
        start = Date.now() - 1000000;
      const put = db.prepare(
        "INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state) VALUES(json_array(@document,@key),@document,@sequence,@key,json_array(@document,@previous),@checkpoint,@metadata,@state)"
      );
      const expectedPhone: Record<string, string> = {};
      try {
        db.transaction(() => {
          for (let i = 1; i <= count; i++) {
            const vector = Y.encodeStateVector(doc);
            doc.getText("title").insert(0, `[${i}]`);
            const checkpoint = i % 128 === 0;
            put.run({
              document,
              sequence: head + i,
              key: `retention:${i}`,
              previous: i === 1 ? selected.version_key : `retention:${i - 1}`,
              checkpoint: checkpoint ? 1 : 0,
              metadata: JSON.stringify({
                operationId: `retention-${i}`,
                kind: "edit",
                time: start + i,
                sealed: true,
              }),
              state: Buffer.from(Y.encodeStateAsUpdate(doc, checkpoint ? undefined : vector)),
            });
            if (i >= count - 105) expected.set(head + i, hash(Y.encodeStateAsUpdate(doc)));
          }
        })();
        const phone = [Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64")];
        for (let i = 1; i <= 3; i++) {
          const vector = Y.encodeStateVector(doc);
          doc.getText("title").insert(0, `手机${i}`);
          phone.push(Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64"));
          expectedPhone[`retention-phone-${i}`] = hash(Y.encodeStateAsUpdate(doc));
        }
        writeFileSync(
          join(root, "phone-updates.json"),
          JSON.stringify({ document, sourceId, updates: phone })
        );
      } finally {
        doc.destroy();
      }
      const wanted = Array.from({ length: 100 }, (_, i) => head + count - i)
        .map(sequence => ({
          document,
          sequence,
          key: (
            db
              .prepare(
                "SELECT version_key FROM content_history_versions WHERE document_id=? AND sequence=?"
              )
              .get(document, sequence) as { version_key: string }
          ).version_key,
          state: expected.get(sequence),
          chain: chain(db, document, sequence),
          previous: (
            db
              .prepare(
                "SELECT p.sequence FROM content_history_versions v JOIN content_history_versions p ON p.id=v.previous_id WHERE v.document_id=? AND v.sequence=?"
              )
              .get(document, sequence) as { sequence: number }
          ).sequence,
        }))
        .map(row => ({ ...row, previousChain: chain(db, document, row.previous) }));
      writeFileSync(join(root, "retention-expected.json"), JSON.stringify(wanted));
      await db.backup(join(root, "prepared.db"));
      const before = statistics(db),
        started = performance.now();
      expect(retainLibraryHistory(db)).toMatchObject({ processed: true, deferred: false });
      const elapsedMs = performance.now() - started,
        after = statistics(db);
      expect(verify(db, document, expected).map(e => e.versionKey)).toEqual(wanted.map(r => r.key));
      expect(retainLibraryHistory(db).processed).toBe(false);
      const compressed = await compressLibraryHistory(db, {
        now: Date.now() + 45 * 86400000,
        limit: 100000,
      });
      verify(db, document, expected);
      for (const [table, value] of Object.entries(preserved))
        expect(fingerprint(db, table), table).toEqual(value);
      for (const raw of originalRows) {
        const row = raw as { document_id: string; sequence: number };
        if (row.document_id === document) continue;
        expect(stateHash(new LibraryHistory(db), row.document_id, row.sequence)).toBe(
          originalStates.get(`${row.document_id}:${row.sequence}`)
        );
      }
      const interruptions = [];
      for (const mode of ["during", "after"] as const) {
        const target = await interrupt(root, mode),
          reopened = new Database(target);
        try {
          expect(statistics(reopened)).toEqual(mode === "during" ? before : after);
          retainLibraryHistory(reopened);
          verify(reopened, document, expected);
          interruptions.push(mode);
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
          "database::migrator::tests::actual_history_retention_exchange",
          "--",
          "--ignored",
          "--exact",
          "--nocapture",
        ],
        {
          cwd: resolve(__dirname, "../../../../../.."),
          env: { ...process.env, TAU_HISTORY_RETENTION_DIR: root },
          timeout: 240000,
          maxBuffer: 4 * 1024 * 1024,
        }
      );
      writeFileSync(join(root, "native.log"), native.stdout + native.stderr);
      expect(native.stdout).toContain("HISTORY_RETENTION_EXCHANGE_OK");
      const mobile = new Database(join(root, "native.db"), { readonly: true });
      try {
        const entries = list(mobile, document);
        expect(entries).toHaveLength(100);
        expect(entries.filter(e => e.operationId.startsWith("retention-phone-")).length).toBe(3);
        const history = new LibraryHistory(mobile);
        for (const entry of entries)
          expect(stateHash(history, document, entry.sequence)).toBe(
            expectedPhone[entry.operationId] ?? expected.get(entry.sequence)
          );
        for (const [table, value] of Object.entries(preserved))
          expect(fingerprint(mobile, table), table).toEqual(value);
        expect(mobile.pragma("foreign_key_check")).toEqual([]);
        expect(mobile.pragma("integrity_check", { simple: true })).toBe("ok");
      } finally {
        mobile.close();
      }
      expect(hash(readFileSync(source.baseline))).toBe(source.sha256);
      const report = {
        passed: true,
        sourceHash: source.sha256,
        originalVersions: originalRows.length,
        originalDocuments: new Set(
          originalRows.map(r => (r as { document_id: string }).document_id)
        ).size,
        appended: count,
        before,
        after,
        afterCompression: statistics(db),
        elapsedMs,
        compressed,
        interruptions,
        preservedTables: Object.keys(preserved).length,
        checks: {
          allRetainedStatesAndPreviousStates: true,
          otherDocuments: true,
          allOtherTables: true,
          sqliteSequences: true,
          originalSnapshotUnchanged: true,
          nativeOldCacheAndOldLibraryRoundtrip: true,
          nativePhoneVersionsReplayedOnDesktop: true,
        },
        environment: {
          platform: process.platform,
          node: process.version,
          logicalCpus: cpus().length,
          rssAtEnd: process.memoryUsage().rss,
        },
      };
      writeFileSync(join(root, "retention-report.json"), JSON.stringify(report, null, 2));
      console.log("HISTORY_RETENTION_REPORT", JSON.stringify(report));
    } finally {
      db.close();
    }
  },
  300000
);

it.runIf(process.env.TAU_HISTORY_RETENTION_FINALIZE === "1")(
  "实际副本后台调度与手机结果最终复核",
  async () => {
    const root = directory();
    const source = JSON.parse(readFileSync(join(root, "source.json"), "utf8"));
    expect(hash(readFileSync(source.baseline))).toBe(source.sha256);
    const wanted = JSON.parse(readFileSync(join(root, "retention-expected.json"), "utf8")) as {
      document: string;
      sequence: number;
      previous: number;
      key: string;
      state: string;
    }[];
    const document = wanted[0].document,
      expected = new Map(wanted.map(row => [row.sequence, row.state]));
    const pristine = new Database(join(root, "pristine.db"), { readonly: true });
    const prepared = new Database(join(root, "prepared.db"), { readonly: true });
    const path = join(root, "scheduled.db");
    copyFileSync(join(root, "prepared.db"), path);
    const db = new Database(path),
      history = new LibraryHistory(prepared);
    const tables = (
      pristine
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name!='content_history_versions'"
        )
        .all() as { name: string }[]
    ).map(row => row.name);
    const preserved = Object.fromEntries(
      [...tables, "sqlite_sequence"].map(table => [table, fingerprint(pristine, table)])
    );
    function verifyOther(other: Database.Database) {
      for (const [table, value] of Object.entries(preserved))
        expect(fingerprint(other, table), table).toEqual(value);
    }
    const delay = monitorEventLoopDelay({ resolution: 1 });
    try {
      const oldest = wanted.at(-1);
      if (!oldest) throw new Error("缺少保留窗口的预期版本");
      expected.set(oldest.previous, stateHash(history, document, oldest.previous));
      delay.enable();
      await new Promise<void>(done => setImmediate(done));
      const started = performance.now();
      requestHistoryCompression(db);
      await vi.waitFor(
        () =>
          expect(
            db
              .prepare(
                "SELECT count(*) n FROM content_history_versions WHERE document_id=? AND retired=0 AND json_extract(metadata,'$.kind')!='baseline'"
              )
              .get(document)
          ).toEqual({ n: 100 }),
        { timeout: 10000 }
      );
      const backgroundElapsedMs = performance.now() - started;
      delay.disable();
      verify(db, document, expected);
      verifyOther(db);
      const desktop = new Database(join(root, "desktop.db"), { readonly: true });
      try {
        verify(desktop, document, expected);
        verifyOther(desktop);
      } finally {
        desktop.close();
      }
      for (const mode of ["during", "after"]) {
        const reopened = new Database(join(root, `interrupt-${mode}.db`), { readonly: true });
        try {
          verify(reopened, document, expected);
          verifyOther(reopened);
        } finally {
          reopened.close();
        }
      }
      const phone = JSON.parse(readFileSync(join(root, "phone-updates.json"), "utf8"));
      const phoneDoc = new Y.Doc({ gc: false }),
        phoneExpected: Record<string, string> = {};
      try {
        for (const [i, update] of (phone.updates as string[]).entries()) {
          Y.applyUpdate(phoneDoc, Buffer.from(update, "base64"));
          expect(phoneDoc.store.pendingStructs).toBeNull();
          expect(phoneDoc.store.pendingDs).toBeNull();
          phoneExpected[`retention-phone-${i}`] = hash(Y.encodeStateAsUpdate(phoneDoc));
        }
      } finally {
        phoneDoc.destroy();
      }
      const native = new Database(join(root, "native.db"), { readonly: true });
      try {
        const reader = new LibraryHistory(native),
          entries = list(native, document);
        expect(entries).toHaveLength(100);
        expect(entries.filter(e => e.operationId.startsWith("retention-phone-")).length).toBe(3);
        for (const entry of entries)
          expect(stateHash(reader, document, entry.sequence)).toBe(
            phoneExpected[entry.operationId] ?? expected.get(entry.sequence)
          );
        verifyOther(native);
        expect(native.pragma("foreign_key_check")).toEqual([]);
        expect(native.pragma("integrity_check", { simple: true })).toBe("ok");
      } finally {
        native.close();
      }
      const baseline = new Database(join(root, "native-baseline.db"), { readonly: true });
      try {
        for (const table of [
          "content_history_versions",
          "content_document_blocks",
          "content_contract_definitions",
        ])
          expect(fingerprint(baseline, table), table).toEqual(fingerprint(pristine, table));
        const documents = (connection: Database.Database) =>
          connection.prepare("SELECT * FROM content_documents ORDER BY content_id").all() as ({
            contract_ids: string;
          } & Record<string, unknown>)[];
        const beforeDocuments = documents(pristine),
          afterDocuments = documents(baseline);
        const documentMetadata = (row: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(row).filter(([key]) => key !== "contract_ids"));
        expect(afterDocuments.map(documentMetadata)).toEqual(beforeDocuments.map(documentMetadata));
        // Both parsers preserve dictionary entries; object iteration order is not a contract identity.
        expect(
          readContractDictionaries(
            baseline,
            afterDocuments.map(row => row.contract_ids)
          )
        ).toEqual(
          readContractDictionaries(
            pristine,
            beforeDocuments.map(row => row.contract_ids)
          )
        );
        const walk = (connection: Database.Database) =>
          (
            connection.prepare("SELECT * FROM walk_daily_decks ORDER BY date").all() as ({
              items: string;
            } & Record<string, unknown>)[]
          ).map(({ items, ...metadata }) => ({ ...metadata, items: JSON.parse(items) }));
        expect(walk(baseline)).toEqual(walk(pristine));
      } finally {
        baseline.close();
      }
      const originals = pristine
        .prepare("SELECT document_id,sequence FROM content_history_versions")
        .all() as { document_id: string; sequence: number }[];
      for (const row of originals)
        if (row.document_id !== document)
          expect(stateHash(new LibraryHistory(db), row.document_id, row.sequence)).toBe(
            stateHash(new LibraryHistory(pristine), row.document_id, row.sequence)
          );
      const compressed = new Database(join(root, "desktop.db"), { readonly: true });
      const afterCompression = statistics(compressed);
      compressed.close();
      const report = {
        passed: true,
        sourceHash: source.sha256,
        originalVersions: originals.length,
        appended: 10000,
        before: statistics(prepared),
        afterRetention: statistics(db),
        afterCompression,
        backgroundElapsedMs,
        eventLoopP99Ms: delay.percentile(99) / 1e6,
        eventLoopMaxMs: delay.max / 1e6,
        native: JSON.parse(readFileSync(join(root, "native-retention-report.json"), "utf8")),
        preservedTables: Object.keys(preserved).length,
        checks: {
          retainedStatesAndUndoPreviousStates: true,
          otherDocumentVersions: true,
          allOtherTables: true,
          sqliteSequence: true,
          interruptionDuringAndAfterCommit: true,
          originalSnapshotHash: true,
          nativeMigration: true,
          nativeOldCacheAndLibrary: true,
          nativePhoneVersionsOnDesktop: true,
        },
        environment: {
          platform: process.platform,
          node: process.version,
          logicalCpus: cpus().length,
          rssAtEnd: process.memoryUsage().rss,
        },
      };
      expect(hash(readFileSync(source.baseline))).toBe(source.sha256);
      writeFileSync(join(root, "retention-final-report.json"), JSON.stringify(report, null, 2));
      console.log("HISTORY_RETENTION_FINAL", JSON.stringify(report));
    } finally {
      delay.disable();
      db.close();
      prepared.close();
      pristine.close();
    }
  },
  120000
);
