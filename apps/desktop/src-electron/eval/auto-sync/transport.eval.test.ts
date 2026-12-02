// @vitest-environment node
import Database from "better-sqlite3";
import { randomUUID, createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rename,
  link,
  unlink,
  readdir,
  stat,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { SyncProvider, RemoteFileInfo } from "@tau/plugins/sync";
import { uploadChunkedFile, downloadChunkedFile } from "@tau/db-schema/src/chunked-storage";
import {
  databaseSyncObjects,
  readDatabaseSyncVersion,
  encodeDatabaseSyncVersion,
} from "@tau/db-schema/src/database-sync";

const roots: string[] = [];
const digest = async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** 文件系统仅替代远端传输边界；分块、摘要与版本对象使用现有生产实现。 */
class ObjectStore implements SyncProvider {
  constructor(readonly root: string) {}
  private path(name: string) {
    const value = resolve(this.root, name);
    if (!value.startsWith(resolve(this.root) + sep)) throw new Error("INVALID_OBJECT_PATH");
    return value;
  }
  async uploadFile(name: string, bytes: Uint8Array) {
    const path = this.path(name);
    await mkdir(dirname(path), { recursive: true });
    const pending = join(dirname(path), `.pending-${randomUUID()}`);
    await writeFile(pending, bytes);
    await rename(pending, path);
    return true;
  }
  async createFileIfAbsent(name: string, bytes: Uint8Array) {
    const path = this.path(name);
    await mkdir(dirname(path), { recursive: true });
    const pending = join(dirname(path), `.pending-${randomUUID()}`);
    await writeFile(pending, bytes);
    try {
      await link(pending, path);
      return true;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "EEXIST")
        return false;
      throw error;
    } finally {
      await unlink(pending);
    }
  }
  async downloadFile(name: string) {
    return new Uint8Array(await readFile(this.path(name)));
  }
  async fileExists(name: string) {
    try {
      await stat(this.path(name));
      return true;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return false;
      throw error;
    }
  }
  async listFiles(prefix = "") {
    const files: RemoteFileInfo[] = [];
    const walk = async (directory: string) => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name.startsWith(".pending-")) continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) await walk(path);
        else {
          const key = relative(this.root, path).split(sep).join("/");
          if (key.startsWith(prefix))
            files.push({ name: entry.name, path: key, size: (await stat(path)).size });
        }
      }
    };
    await walk(this.root);
    return files;
  }
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "tau-auto-sync-spike-store-"));
  roots.push(root);
  return { root, store: new ObjectStore(root) };
}
function snapshot(text: string) {
  const db = new Database(":memory:");
  try {
    db.exec("CREATE TABLE notes (body TEXT NOT NULL)");
    db.prepare("INSERT INTO notes VALUES (?)").run(text);
    return new Uint8Array(db.serialize());
  } finally {
    db.close();
  }
}
async function upload(store: SyncProvider, object: string, data: Uint8Array) {
  return uploadChunkedFile(
    store,
    object,
    "library.db",
    { size: data.length, read: async (offset, length) => data.slice(offset, offset + length) },
    digest
  );
}
async function download(store: SyncProvider, object: string) {
  const parts: Uint8Array[] = [];
  await downloadChunkedFile(
    store,
    object,
    async bytes => {
      parts.push(bytes);
    },
    digest
  );
  return Buffer.concat(parts);
}
function text(bytes: Buffer) {
  const db = new Database(bytes);
  try {
    return (db.prepare("SELECT body FROM notes").get() as { body: string }).body;
  } finally {
    db.close();
  }
}

it("两端基于同一旧版本发布到现有固定位置时，版本号不能保全双方快照", async () => {
  const { store } = await fixture();
  const objects = await databaseSyncObjects("同一资料库", digest);
  const beforeA = await readDatabaseSyncVersion(store, objects.version);
  const beforeB = await readDatabaseSyncVersion(store, objects.version);
  await upload(store, objects.database, snapshot("电脑离线新建"));
  await store.uploadFile(objects.version, encodeDatabaseSyncVersion(beforeA.version + 1));
  await upload(store, objects.database, snapshot("手机离线新建"));
  await store.uploadFile(objects.version, encodeDatabaseSyncVersion(beforeB.version + 1));
  expect(text(await download(store, objects.database))).toBe("手机离线新建");
  expect((await readDatabaseSyncVersion(store, objects.version)).version).toBe(beforeA.version + 1);
  const output = resolve(process.cwd(), "../../output/tau-auto-sync-spike");
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, "fixed-object-observation.json"),
    JSON.stringify(
      {
        outcome: "observed-gap",
        bothReadVersion: beforeA.version,
        publishedVersion: beforeB.version + 1,
        reachableSnapshot: "手机离线新建",
        earlierBranchInCurrentHead: false,
        transport: "temporary-filesystem",
      },
      null,
      2
    )
  );
});

it("不可变批次经并发发布、确认丢失和中断后仍可分别发现并安全重试", async () => {
  const { store } = await fixture();
  const publish = async (device: string, payload: Uint8Array, loseAck = false) => {
    const object = `spike/batches/${device}/${await digest(payload)}/data.db`;
    const manifest = await upload(store, object, payload);
    const receipt = new TextEncoder().encode(
      JSON.stringify({ object, rootHash: manifest.rootHash })
    );
    const commit = `spike/commits/${device}.json`;
    if (!(await store.createFileIfAbsent(commit, receipt))) {
      if ((await digest(await store.downloadFile(commit))) !== (await digest(receipt)))
        throw new Error("BATCH_IDENTITY_CONFLICT");
    }
    if (loseAck) throw new Error("ACK_LOST");
  };
  const left = snapshot("电脑离线新建"),
    right = snapshot("手机离线新建");
  const results = await Promise.allSettled([publish("a", left, true), publish("b", right)]);
  expect(results.map(result => result.status)).toEqual(["rejected", "fulfilled"]);
  await publish("a", left);
  await upload(store, "spike/batches/interrupted/data.db", snapshot("尚未发布"));
  const reopened = new ObjectStore(store.root);
  const commits = await reopened.listFiles("spike/commits/");
  const restored = await Promise.all(
    commits.map(async file => {
      const value = JSON.parse(
        new TextDecoder().decode(await reopened.downloadFile(file.path))
      ) as { object: string };
      return text(await download(reopened, value.object));
    })
  );
  expect(new Set(restored)).toEqual(new Set(["电脑离线新建", "手机离线新建"]));
  await expect(publish("a", snapshot("改写同一批次"))).rejects.toThrow("BATCH_IDENTITY_CONFLICT");
  const committed = JSON.parse(
    new TextDecoder().decode(await reopened.downloadFile("spike/commits/a.json"))
  ) as { object: string };
  expect(text(await download(reopened, committed.object))).toBe("电脑离线新建");
  const output = resolve(process.cwd(), "../../output/tau-auto-sync-spike");
  await mkdir(output, { recursive: true });
  await writeFile(
    join(output, "immutable-batch-observation.json"),
    JSON.stringify(
      {
        outcome: "verified",
        retainedBranches: restored,
        acknowledgmentLossRecovered: true,
        unpublishedOrphanIgnored: true,
        providerContractOnly: true,
        productionVendorTested: false,
      },
      null,
      2
    )
  );
});
