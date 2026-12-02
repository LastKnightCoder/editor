// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import ts from "@typescript/typescript6";
import * as Y from "yjs";
import * as collaboration from "@tau/collaboration";
import * as replication from "@tau/db-schema/replication";
import {
  prepareHistoryResources,
  type HistoryResourceCandidate,
} from "../../../../mobile/src/services/content-history-resources";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

it.runIf(process.env.TAU_MOBILE_HISTORY_RESOURCE_PRESSURE === "1")(
  "真实移动历史通过浏览器计算和原生CAS端口在祖先竞态、缺清单、回滚、丢确认与重开后逐版保全",
  async () => {
    const previous = JSON.parse(
        readFileSync(
          resolve("../../output/replica-business/mobile-history-preparation-latest.json"),
          "utf8"
        )
      ) as { path: string },
      originalFile = join(previous.path, "library.db"),
      originalHash = hash(readFileSync(originalFile)),
      source = new Database(originalFile, { readonly: true, fileMustExist: true }),
      directory = resolve("../../output/replica-business/mobile-history-resources", randomUUID());
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "library.db");
    await source.backup(file);
    source.close();
    const db = new Database(file);
    db.pragma("foreign_keys=ON");
    const originals = db.prepare("SELECT * FROM content_history_versions ORDER BY id").all();
    const originalArchive = hash(JSON.stringify(originals));
    db.exec("DELETE FROM content_history_resources");
    const scopes = db
      .prepare<
        [],
        {
          contentId: number;
          expectedCreatedAt: number;
          expectedDocumentId: string;
          expectedSourceId: string;
        }
      >(
        "SELECT c.id AS contentId,c.create_time AS expectedCreatedAt,d.document_id AS expectedDocumentId,l.source_id AS expectedSourceId FROM contents c JOIN content_documents d ON d.content_id=c.id CROSS JOIN library_identity l WHERE l.id=1 ORDER BY c.id"
      )
      .all()
      .map(row => ({
        ...row,
        expectedDatabaseName: "library",
        expectedGeneration: "mobile-pressure-generation",
      }));
    expect(scopes.length).toBeGreaterThan(0);
    const log = join(directory, "native.log"),
      child = spawn(
        process.execPath,
        [
          resolve("../../output/run-mobile-history-resources-native.mjs"),
          "test",
          "--manifest-path",
          "apps/mobile/src-tauri/Cargo.toml",
          "--lib",
          "history_resources::tests::real_history_resource_native_ports",
          "--",
          "--include-ignored",
          "--nocapture",
          "--test-threads=1",
        ],
        {
          cwd: resolve("../.."),
          env: { ...process.env, TAU_MOBILE_HISTORY_RESOURCE_DB: file },
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        }
      );
    let buffered = "",
      closed = false;
    let awaiting: { resolve: (value: unknown) => void; reject: (error: Error) => void } | undefined;
    child.stdout.on("data", chunk => {
      appendFileSync(log, chunk);
      buffered += String(chunk);
      for (;;) {
        const index = buffered.indexOf("\n");
        if (index < 0) break;
        const line = buffered.slice(0, index);
        buffered = buffered.slice(index + 1);
        const marker = line.indexOf("TAU_HISTORY_RESOURCE_REPLY:");
        if (marker < 0) continue;
        const reply = JSON.parse(line.slice(marker + 27)) as { ok?: unknown; error?: string },
          current = awaiting;
        awaiting = undefined;
        if (!current) throw new Error("unexpected native history reply");
        if (reply.error) current.reject(new Error(reply.error));
        else current.resolve(reply.ok);
      }
    });
    child.stderr.on("data", chunk => appendFileSync(log, chunk));
    const stopped = new Promise<void>((done, reject) => {
      child.on("error", reject);
      child.on("exit", code => {
        closed = true;
        awaiting?.reject(new Error(`native peer exited ${code}`));
        if (code === 0) done();
        else reject(new Error(`native peer exited ${code}`));
      });
    });
    const request = (input: unknown) =>
      new Promise<unknown>((resolve, reject) => {
        if (closed || awaiting) {
          reject(new Error("native history peer unavailable"));
          return;
        }
        awaiting = { resolve, reject };
        child.stdin.write(JSON.stringify(input) + "\n");
      });
    let commits = 0,
      rollbacks = 0,
      ancestorRaces = 0,
      missingManifests = 0,
      lostAcks = 0,
      reopens = 0,
      pages = 0;
    try {
      const ready = new Set<number>();
      for (let round = 0; ready.size < scopes.length && round < 100; round++)
        for (const [index, scope] of scopes.entries()) {
          if (ready.has(index)) continue;
          try {
            const complete = await prepareHistoryResources(
              {
                read: async () =>
                  (await request({ action: "read", scope })) as HistoryResourceCandidate,
                check: () => undefined,
                commit: async input => {
                  const payload = { scope, ...input },
                    ordinal = commits + 1;
                  if (ordinal % 19 === 0) {
                    await request({ action: "fail" });
                    await expect(request({ action: "commit", payload })).rejects.toThrow(
                      "native inventory fault"
                    );
                    await request({ action: "resume" });
                    expect(
                      db
                        .prepare("SELECT 1 FROM content_history_resources WHERE version_id=?")
                        .get(input.versionId)
                    ).toBeUndefined();
                    rollbacks++;
                  }
                  if (ordinal % 23 === 0 && input.chain.length > 1) {
                    const parent = input.chain[0];
                    if (!parent) throw new Error("ancestor missing");
                    const raw = db
                      .prepare("SELECT metadata FROM content_history_versions WHERE id=?")
                      .pluck()
                      .get(parent.id) as string;
                    db.prepare("UPDATE content_history_versions SET metadata=? WHERE id=?").run(
                      raw + " ",
                      parent.id
                    );
                    await expect(request({ action: "commit", payload })).rejects.toThrow(
                      "计算期间已变化"
                    );
                    db.prepare("UPDATE content_history_versions SET metadata=? WHERE id=?").run(
                      raw,
                      parent.id
                    );
                    ancestorRaces++;
                  }
                  if (ordinal % 31 === 0 && input.value.resources[0]) {
                    const id = input.value.resources[0],
                      manifest = db
                        .prepare("SELECT manifest FROM resource_blobs WHERE id=?")
                        .pluck()
                        .get(id) as string;
                    db.prepare("DELETE FROM resource_blobs WHERE id=?").run(id);
                    await expect(request({ action: "commit", payload })).rejects.toThrow(
                      "资源清单缺失"
                    );
                    db.prepare("INSERT INTO resource_blobs VALUES(?,?)").run(id, manifest);
                    missingManifests++;
                  }
                  await request({ action: "commit", payload });
                  commits++;
                  if (ordinal % 17 === 0) {
                    await request({ action: "commit", payload });
                    lostAcks++;
                    throw new Error("simulated receipt lost");
                  }
                  if (ordinal % 16 === 0) {
                    await request({ action: "reopen" });
                    reopens++;
                  }
                },
              },
              4
            );
            pages++;
            if (complete) ready.add(index);
          } catch (error) {
            if (!(error instanceof Error) || error.message !== "simulated receipt lost")
              throw error;
          }
        }
      expect(ready.size).toBe(scopes.length);
      child.stdin.end(JSON.stringify({ action: "stop" }) + "\n");
      await stopped;
      expect(commits).toBe(originals.length);
      expect(
        hash(JSON.stringify(db.prepare("SELECT * FROM content_history_versions ORDER BY id").all()))
      ).toBe(originalArchive);
      const history = new LibraryHistory(db),
        sets = new HistoryResourceSets(db);
      // 保存的旧实现独立执行，证明提取到共享模块后每个原载荷、资源与状态摘要相同。
      const oldSource = readFileSync(
          resolve("../../output/history-resource-value-before.ts"),
          "utf8"
        ),
        oldCode = ts.transpileModule(oldSource, {
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
        oldExports: {
          historyResourceValue?: (
            version: unknown,
            replay: () => Y.Doc
          ) => replication.HistoryResourceSet;
        } = {};
      const nativeRequire = createRequire(import.meta.url);
      new Function("require", "exports", "Buffer", oldCode)(
        (name: string) =>
          name === "yjs"
            ? Y
            : name === "@tau/collaboration"
              ? collaboration
              : name === "@tau/db-schema/replication"
                ? replication
                : nativeRequire(name),
        oldExports,
        Buffer
      );
      if (!oldExports.historyResourceValue) throw new Error("previous core not exported");
      for (const version of originals as (collaboration.HistoryResourceVersion & {
        sequence: number;
      })[]) {
        const actual = sets.verify(version.id),
          independent = oldExports.historyResourceValue(version, () =>
            history.replay(version.document_id, version.sequence)
          );
        expect(actual).toEqual(independent);
      }
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(hash(readFileSync(originalFile))).toBe(originalHash);
      const report = {
        directory,
        originalFile,
        originalHash,
        sourceUnchanged: true,
        documents: scopes.length,
        archivedVersions: originals.length,
        commits,
        rollbacks,
        ancestorRaces,
        missingManifests,
        lostAcks,
        reopens,
        pages,
        browserInventory: true,
        realNativeCommit: true,
        originalArchive,
        oldCoreEquivalent: true,
        mobileFileServicePending: true,
        nativeBackgroundInventoryPending: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/mobile-history-resources-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      db.close();
      if (!closed) {
        child.stdin.end(JSON.stringify({ action: "stop" }) + "\n");
        await stopped;
      }
    }
  },
  240000
);
