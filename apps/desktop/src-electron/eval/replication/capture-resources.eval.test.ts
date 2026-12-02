// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { auditMainReplicationCatalog } from "@tau/db-schema/main-replication";
import {
  compileReplicationProfile,
  replicaMetadataPolicies,
  type TablePolicy,
} from "@tau/db-schema/replication";
import { CHUNK_BYTES } from "@tau/db-schema/sync-protocol";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import {
  convertCapturedSource,
  type CapturedSourceAccess,
} from "@tau/database-replication/captured-source";
import { ReplicaResourceFiles } from "../../main/modules/database-replication/resource-files";
import {
  AutomaticReplicaSync,
  type ReplicaObjectProvider,
} from "@tau/database-replication/transport";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort, nativeCaptureTail } from "./native-resource-port";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
it.runIf(process.env.TAU_CAPTURE_RESOURCES === "1")(
  "已接管的Rust资料库导入资源后真实增量发布，崩溃重试及HTTP缺片坏片恢复保持原文件字节",
  async () => {
    const originalRoot = process.env.TAU_REPLICA_RESOURCE_SOURCE;
    if (!originalRoot) throw new Error("actual read-only resource directory required");
    const originals = readdirSync(originalRoot, { recursive: true })
      .filter((name): name is string => typeof name === "string")
      .map(name => join(originalRoot, name))
      .filter(
        file =>
          /\.(png|jpe?g|webp|pdf|m[4p][a34])$/i.test(file) &&
          statSync(file).isFile() &&
          statSync(file).size > 0 &&
          statSync(file).size <= CHUNK_BYTES
      )
      .sort((a, b) => statSync(b).size - statSync(a).size)
      .slice(0, 4)
      .map(file => ({ file, hash: hash(readFileSync(file)) }));
    if (originals.length !== 4)
      throw new Error("four actual resources within the test input budget required");
    const directory = resolve("../../output/replica-business/capture-resources", randomUUID());
    mkdirSync(join(directory, "inputs"), { recursive: true });
    const file = join(directory, "main.db"),
      db = new Database(file);
    db.exec(schema);
    db.pragma("foreign_keys=ON");
    db.exec(
      "INSERT INTO library_identity VALUES(1,'library','base',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1)"
    );
    const catalog = readReplicationCatalog(db),
      audit = auditMainReplicationCatalog(catalog);
    const policies: Record<string, TablePolicy> = Object.fromEntries(
      catalog.map(table => [
        table.name,
        table.name === "resource_blobs" ? audit.policies.resource_blobs : { scope: "local" },
      ])
    );
    const profile = await compileReplicationProfile(
      catalog,
      { ...policies, ...replicaMetadataPolicies },
      async bytes => hash(bytes)
    );
    const configuration = {
      sourceId: "library",
      generation: "generation",
      epoch: "captured-resources",
      actor: "native-resource-source",
      profileHash: profile.hash,
      tables: ["resource_blobs", "resource_local_files"],
    };
    const scope = {
      expectedDatabaseName: "library",
      expectedGeneration: "generation",
      expectedSourceId: "library",
    };
    const open = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = open();
    const stores: ReplicaStore[] = [],
      syncs: AutomaticReplicaSync[] = [];
    let relay: Awaited<ReturnType<typeof startLocalReplicaRelay>> | undefined;
    const records: { reference: string; hash: string; bytes: number }[] = [];
    let converted = 0,
      faults = 0,
      crashes = 0,
      reopens = 0,
      duplicateImports = 0;
    const access: CapturedSourceAccess = {
      tail: input => nativeCaptureTail(port, configuration, input),
      observe: () =>
        port.request<{ stamp: string; pending: boolean }>({
          action: "observe",
          scope: { database: "library", configuration },
        }),
      async snapshot() {
        const value = await port.request<{ stamp: string; image: string }>({ action: "snapshot" });
        return { stamp: value.stamp, image: Buffer.from(value.image, "base64") };
      },
      async inverse(receipt) {
        return Buffer.from(
          await port.request<string>({
            action: "inverse",
            scope: { database: "library", configuration },
            receipt,
          }),
          "base64"
        );
      },
      async commit(input) {
        return port.request({
          action: "convert",
          scope: { database: "library", configuration },
          ...input,
          bytes: Buffer.from(input.bytes).toString("base64"),
        });
      },
      check() {
        if (!db.open) throw new Error("resource fixture closed");
      },
    };
    try {
      await port.request({ action: "configure", configuration });
      const baseline = await ReplicaStore.open(
        new ReplicaDriver({}, db),
        { source: "library", epoch: configuration.epoch, actor: configuration.actor },
        policies,
        undefined,
        undefined,
        desktopReplicaCodecs
      );
      const checkpoint = baseline.checkpoint();
      const receiverDriver = new ReplicaDriver({}, join(directory, "receiver.db"));
      receiverDriver.db.exec(schema);
      const receiver = await ReplicaStore.open(
        receiverDriver,
        { source: "library", epoch: configuration.epoch, actor: "receiver" },
        policies,
        checkpoint,
        undefined,
        desktopReplicaCodecs
      );
      stores.push(receiver);
      const pending = () =>
        Number(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get());
      const convert = async () => {
        const result = await convertCapturedSource(access, {
          createDriver: (image: Uint8Array) => new ReplicaDriver({}, Buffer.from(image)),
          configuration,
          policies,
          codecs: desktopReplicaCodecs,
          maxBatches: 5,
        });
        if (result.status !== "committed") throw new Error("resource capture did not commit");
        converted += result.converted;
      };
      for (let round = 0; round < 36; round++) {
        const path = join(directory, "inputs", "same-path.bin");
        if (round < originals.length) {
          const original = originals[round];
          if (!original) throw new Error("actual resource fixture absent");
          copyFileSync(original.file, path);
        } else
          writeFileSync(
            path,
            Buffer.concat([
              Buffer.alloc(CHUNK_BYTES, 37),
              Buffer.from(`resource-capture-round-${round}-中文`),
            ])
          );
        const bytes = readFileSync(path),
          before = pending();
        if (round % 6 === 0) {
          await port.request({ action: "fail" });
          const manifests = db.prepare("SELECT count(*) FROM resource_blobs").pluck().get(),
            receipts = db.prepare("SELECT count(*) FROM resource_local_files").pluck().get();
          await expect(port.request({ action: "importResource", path, scope })).rejects.toThrow(
            "native capture fault"
          );
          faults++;
          expect(pending()).toBe(before);
          expect(db.prepare("SELECT count(*) FROM resource_blobs").pluck().get()).toBe(manifests);
          expect(db.prepare("SELECT count(*) FROM resource_local_files").pluck().get()).toBe(
            receipts
          );
          await port.request({ action: "resume" });
        }
        if (round === 9 || round === 21) {
          if (round === 9) await port.request({ action: "armCrash" });
          await expect(
            port.request({ action: "importResource", path, scope, crashAfter: round === 21 })
          ).rejects.toThrow("exited 93");
          await port.close().catch(() => undefined);
          crashes++;
          port = open();
          expect(pending()).toBe(before + (round === 21 ? 1 : 0));
        }
        const reference = await port.request<string>({ action: "importResource", path, scope });
        expect(pending()).toBe(before + 1);
        records.push({ reference, hash: hash(bytes), bytes: bytes.length });
        if (round % 4 === 0) {
          await port.request({ action: "importResource", path, scope });
          duplicateImports++;
          expect(pending()).toBe(before + 1);
        }
        if (round % 8 === 7) {
          while (pending()) await convert();
          await port.request({ action: "reopen" });
          reopens++;
        }
      }
      while (pending()) await convert();
      expect(converted).toBe(records.length);
      expect(db.prepare("SELECT count(*) FROM replica_capture_parts").pluck().get()).toBe(0n);
      await db.backup(join(directory, "sender.db"));
      const sender = await ReplicaStore.open(
        new ReplicaDriver({}, join(directory, "sender.db")),
        { source: "library", epoch: configuration.epoch, actor: configuration.actor },
        policies,
        undefined,
        undefined,
        desktopReplicaCodecs
      );
      stores.push(sender);
      relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
      const provider = new LoopbackReplicaProvider(relay.url, relay.token);
      for (const store of [sender, receiver]) {
        const sync = new AutomaticReplicaSync(store, provider, 1, 60000);
        syncs.push(sync);
        await sync.start();
      }
      for (const sync of syncs) await sync.flush();
      expect(receiver.driver.db.prepare("SELECT * FROM resource_blobs ORDER BY id").all()).toEqual(
        db.prepare("SELECT * FROM resource_blobs ORDER BY id").all()
      );
      expect(
        receiver.driver.db.prepare("SELECT count(*) FROM resource_local_files").pluck().get()
      ).toBe(0n);
      const sourceFiles = new ReplicaResourceFiles(
        sender,
        join(directory, "resource-cache"),
        provider
      );
      let delay = true,
        corrupt = true;
      const delayed: ReplicaObjectProvider = {
        get: async name => {
          if (delay) return undefined;
          const bytes = await provider.get(name);
          if (bytes && corrupt) {
            const result = Uint8Array.from(bytes);
            result[0] = (result[0] ?? 0) ^ 255;
            return result;
          }
          return bytes;
        },
        putImmutable: provider.putImmutable.bind(provider),
        list: provider.list.bind(provider),
      };
      let targetFiles = new ReplicaResourceFiles(
        receiver,
        join(directory, "receiver-files"),
        delayed
      );
      const check = () => {
        if (!db.open) throw new Error("fixture closed");
      };
      for (let page = 0; page < 6; page++) await sourceFiles.sync(check, 8);
      const absent = await targetFiles.sync(check, 8);
      expect(absent.pending).toBeGreaterThan(0);
      delay = false;
      const damaged = await targetFiles.sync(check, 8);
      expect(damaged.failed.length).toBeGreaterThan(0);
      corrupt = false;
      targetFiles = new ReplicaResourceFiles(receiver, join(directory, "receiver-files"), delayed);
      for (let page = 0; page < 6; page++) await targetFiles.sync(check, 8);
      for (const record of records) {
        const sourcePath = await sourceFiles.resolve(record.reference, check),
          targetPath = await targetFiles.resolve(record.reference, check);
        if (!sourcePath || !targetPath)
          throw new Error("resource bytes still unavailable after retry");
        expect(hash(readFileSync(sourcePath))).toBe(record.hash);
        expect(hash(readFileSync(targetPath))).toBe(record.hash);
      }
      for (const original of originals)
        expect(hash(readFileSync(original.file))).toBe(original.hash);
      for (const connection of [db, ...stores.map(store => store.driver.db)]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      const report = {
        directory,
        originals,
        records,
        converted,
        faults,
        crashes,
        reopens,
        duplicateImports,
        fileBytes: records.reduce((sum, record) => sum + record.bytes, 0),
        eventBytes: Number(
          db.prepare("SELECT sum(length(payload)) FROM replica_events").pluck().get()
        ),
        nativeManifestCaptureAtomic: true,
        sourceFilesUnchanged: true,
        httpManifestAndBytesEqual: true,
        delayedAndCorruptChunksRecovered: true,
        automaticMobileHostPending: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/capture-resources-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      for (const sync of syncs.reverse()) await sync.stop();
      await relay?.close();
      await port.close();
      for (const store of stores.reverse()) if (store.driver.db.open) store.close();
      if (db.open) db.close();
    }
  },
  300000
);
