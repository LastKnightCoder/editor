import { app } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { canonicalContractJson } from "@tau/db-schema/content-contracts";
import { libraryRegistry, libraryExecution } from "./host";
import { RestartLibraryMigration } from "./restart-migration";
import { writeJsonAtomically } from "./files";
import { isMissingFile } from "./error";
import type { MoveLibraryRequest } from "@/commands/contracts/library-storage";

const directory = () => path.join(app.getPath("userData"), "library-transactions");
const videoIdentityKey = (target: unknown) =>
  createHash("sha256").update(canonicalContractJson(target)).digest("hex");

async function prepareVideoIdentities(request: MoveLibraryRequest): Promise<void> {
  const location = libraryRegistry.location(request.name);
  if (location.layout !== "legacy") return;
  console.info("[LibraryStorage] 开始迁移前资源检查", {
    operationId: request.id,
    database: request.name,
  });
  const { collectLibraryResourceReferences } = await import("./resource-references");
  const references = await collectLibraryResourceReferences(location);
  const identities: Record<string, string> = {};
  if (references.onlineVideos.size) {
    const { onlineVideoCacheId } = await import("../../modules/online-video-cache");
    await libraryExecution.run(location.name, location.locationId, async () => {
      for (const target of references.onlineVideos.values())
        identities[videoIdentityKey(target)] = await onlineVideoCacheId(target);
    });
  }
  await writeJsonAtomically(path.join(directory(), request.id + ".video-identities.json"), {
    version: 1,
    sourceId: location.sourceId,
    locationId: request.locationId,
    identities,
  });
  console.info("[LibraryStorage] 迁移前资源检查完成", {
    operationId: request.id,
    videoIdentities: Object.keys(identities).length,
  });
}

export const libraryMigrations = new RestartLibraryMigration({
  directory,
  registry: libraryRegistry,
  create(progress, request, activity) {
    return {
      async move(input) {
        const { LibraryMigration } = await import("./migration");
        const { libraryDatabaseFiles } = await import("./database-files");
        const { adaptLibraryMetadata } = await import("./metadata");
        const { OfflineLibraryLeases } = await import("./offline-leases");
        const leases = new OfflineLibraryLeases(libraryRegistry, directory);
        let identities: Record<string, string> = {};
        try {
          const value = JSON.parse(
            await fs.readFile(path.join(directory(), request.id + ".video-identities.json"), "utf8")
          );
          if (
            value.version !== 1 ||
            value.sourceId !== libraryRegistry.location(request.name).sourceId ||
            value.locationId !== request.locationId ||
            !value.identities ||
            typeof value.identities !== "object" ||
            Object.entries(value.identities).some(
              ([key, id]) =>
                !/^[a-f\d]{64}$/.test(key) || typeof id !== "string" || !/^[a-f\d]{64}$/.test(id)
            )
          )
            throw new Error("离线视频缓存归属记录无效，原数据已保留");
          identities = value.identities;
        } catch (error) {
          if (!isMissingFile(error)) throw error;
        }
        return new LibraryMigration({
          registry: libraryRegistry,
          transactionsDirectory: directory,
          database: libraryDatabaseFiles,
          exclusive: location => leases.acquire(location, request),
          sourceLockDirectories: (location, root) => leases.exclusions(location, root),
          assertExclusive: location => leases.assertSource(location),
          beforeCommit: async (location, target) => leases.lock(target, location.name),
          beforeRetire: async (location, target) => leases.unlock(target, location.name),
          adaptCandidate: async (location, candidate, target) => {
            await adaptLibraryMetadata(location, candidate, target);
          },
          legacyInventory: {
            recoveryCacheFiles: request.recoveryCacheFiles,
            async videoCacheId(target) {
              const id = identities[videoIdentityKey(target)];
              if (!id) throw new Error("此视频缓存尚未确认归属，请回原库重试迁移");
              return id;
            },
          },
          progress,
          activity,
        }).move(input);
      },
    };
  },
  async restartStrictly(arm, request) {
    const { requestAppMaintenanceRestart } = await import("../../app-quit-controller");
    await requestAppMaintenanceRestart(arm, async () => {
      const { modelStorage } = await import("../model-storage");
      const { default: sync } = await import("../../modules/resource-sync");
      const { default: sessions } = await import("../../modules/pi-session-host");
      modelStorage.assertIdle();
      const locations = libraryRegistry.snapshot().libraries.filter(item => !item.detached);
      sync.assertIdle(locations.map(item => item.root));
      const releases: Array<() => void> = [];
      try {
        releases.push(await sessions.acquireRestart());
        await prepareVideoIdentities(request);
        for (const location of locations) {
          const filename = path.join(location.root, location.name);
          const available = await fs.lstat(filename).catch(error => {
            if (isMissingFile(error)) return null;
            throw error;
          });
          if (available) releases.push(await sessions.acquireLibrary(location.name));
        }
        releases.push(libraryExecution.pauseForRestart());
        modelStorage.assertIdle();
        sync.assertIdle(locations.map(item => item.root));
        return () => {
          for (const release of releases.reverse()) release();
        };
      } catch (error) {
        for (const release of releases.reverse()) release();
        throw error;
      }
    });
  },
});

export const resumeLibraryMigrationsBeforeOpening = () => libraryMigrations.resumeBeforeLibraries();
