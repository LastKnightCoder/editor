import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { LibraryRegistry } from "../../src-electron/main/services/library-storage/registry";
import { LibraryCreation } from "../../src-electron/main/services/library-storage/creation";
import {
  LibraryMigration,
  type MoveLibraryRequest,
} from "../../src-electron/main/services/library-storage/migration";
import { libraryDatabaseFiles } from "../../src-electron/main/services/library-storage/database-files";
import {
  fingerprintLibraryTree,
  verifyLibraryTree,
  type LibraryTree,
} from "../../src-electron/main/services/library-storage/tree";
import type { LibraryLocation } from "../../src/commands/contracts/library-storage";

interface VerificationFixture {
  source: LibraryLocation;
  request: MoveLibraryRequest;
  baseline: LibraryTree;
}

export async function run(mode: string, directory: string, interruptAt?: string): Promise<void> {
  const registry = new LibraryRegistry({
    profileDirectory: () => path.join(directory, "profile"),
    appDirectory: () => path.join(directory, "legacy"),
  });
  const transactionsDirectory = () => path.join(directory, "profile", "transactions");
  const fixtureFile = path.join(directory, "fixture.json");
  if (mode === "prepare") {
    const creation = new LibraryCreation({
      registry,
      transactionsDirectory,
      database: libraryDatabaseFiles,
    });
    const source = (
      await creation.create({
        id: randomUUID(),
        name: "中断验证",
        parent: path.join(directory, "source"),
      })
    ).location;
    const db = new Database(path.join(source.root, source.name));
    try {
      db.prepare(
        "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES (1,1,?,3,1)"
      ).run(
        JSON.stringify([
          { type: "paragraph", children: [{ text: "进程中断前最后一笔已提交数据" }] },
        ])
      );
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
    await fs.mkdir(path.join(source.root, "resources", "嵌套"), { recursive: true });
    await fs.writeFile(
      path.join(source.root, "resources", "嵌套", "附件 100%.bin"),
      Buffer.alloc(2 * 1024 * 1024, 91)
    );
    await fs.writeFile(path.join(source.root, ".未知文件"), "必须保全");
    const fixture: VerificationFixture = {
      source,
      request: {
        id: randomUUID(),
        name: source.name,
        locationId: source.locationId,
        target: path.join(directory, "target"),
      },
      baseline: await fingerprintLibraryTree(source.root),
    };
    await fs.writeFile(fixtureFile, JSON.stringify(fixture));
    return;
  }

  const fixture = JSON.parse(await fs.readFile(fixtureFile, "utf8")) as VerificationFixture;
  if (
    mode === "crash" &&
    ["published-before-journal", "registry-before-journal"].includes(interruptAt ?? "")
  ) {
    const rename = fs.rename.bind(fs);
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (
        (interruptAt === "published-before-journal" && to === fixture.request.target) ||
        (interruptAt === "registry-before-journal" && String(to).endsWith("library-locations.json"))
      )
        process.exit(79);
    };
  }
  if (mode === "crash" && interruptAt === "cleaning") {
    const unlink = fs.unlink.bind(fs);
    fs.unlink = async filename => {
      await unlink(filename);
      if (String(filename).startsWith(fixture.source.root + path.sep)) process.exit(79);
    };
  }
  const migration = new LibraryMigration({
    registry,
    transactionsDirectory,
    database: libraryDatabaseFiles,
    exclusive: async () => async () => undefined,
    adaptCandidate: async () => undefined,
    progress: (phase, copied) => {
      if (mode === "crash" && phase === interruptAt && (phase !== "copying" || copied > 0))
        process.exit(79);
    },
  });
  const result = await migration.move(fixture.request);
  if (mode === "crash") throw new Error("未到达预期的中断阶段");
  assert.equal(result.location.root, fixture.request.target);
  assert.equal(result.location.id, fixture.source.id);
  assert.equal(result.location.sourceId, fixture.source.sourceId);
  await verifyLibraryTree(result.location.root, fixture.baseline);
  const actual = await libraryDatabaseFiles.inspect(
    path.join(result.location.root, result.location.name)
  );
  assert.equal(actual.sourceId, fixture.source.sourceId);
  const db = new Database(path.join(result.location.root, result.location.name), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    assert.deepEqual(db.prepare("SELECT content FROM contents").pluck().all(), [
      JSON.stringify([{ type: "paragraph", children: [{ text: "进程中断前最后一笔已提交数据" }] }]),
    ]);
  } finally {
    db.close();
  }
  await fs.writeFile(
    path.join(directory, "result.json"),
    JSON.stringify({
      interruptedAt: interruptAt,
      recovered: true,
      sourceIdPreserved: true,
      databaseIntegrity: "ok",
      directory: result.location.root,
      retainedSource: result.retainedSource,
    })
  );
}
