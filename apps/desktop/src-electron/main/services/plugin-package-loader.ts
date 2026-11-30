import { createHash } from "node:crypto";
import path from "node:path";
import { assertLocalId } from "@tau/plugins/package";
import type { DesktopPluginPackage } from "../../../shared/plugin-package";
import {
  readDistributionManifest,
  readPluginPackage,
  verifyPluginPackage,
  type PluginPackageReadMetrics,
} from "./plugin-package";
import { PluginPackageIntegrityCache } from "./plugin-package-integrity-cache";
import { recordStage } from "../modules/perf-record";
import { isTemplateManifest, isSkillPackageManifest } from "@tau/plugins/template";

interface PackageSnapshot {
  key: string;
  ready: boolean;
  promise: Promise<DesktopPluginPackage>;
  verification?: Promise<void>;
}

export class PluginPackageLoader {
  readonly integrityCache = new PluginPackageIntegrityCache();
  private readonly snapshots = new Map<string, PackageSnapshot>();
  private readonly generations = new Map<string, number>();

  constructor(
    private readonly directory: string,
    private readonly clientVersion: string,
    private readonly onRead = (id: string, metrics: PluginPackageReadMetrics, ms: number) => {
      recordStage(("plugin-package:load:" + id).slice(0, 120), ms, metrics.files);
      console.info("[plugin-package] Verified package", { id, ...metrics, ms });
    }
  ) {}

  invalidate(id: string) {
    assertLocalId(id);
    this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
    this.snapshots.delete(id);
    this.integrityCache.invalidate(path.join(this.directory, id));
  }

  async load(id: string, expectedPackageKey?: string): Promise<DesktopPluginPackage> {
    assertLocalId(id);
    const generation = this.generations.get(id) ?? 0;
    const location = path.join(this.directory, id);
    const manifest = await readDistributionManifest(location, this.clientVersion);
    if (manifest.id !== id || isTemplateManifest(manifest) || isSkillPackageManifest(manifest))
      throw new Error("所选插件不是可执行代码包");
    const key = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
    if (expectedPackageKey && expectedPackageKey !== key)
      throw new Error("插件包已变化，请刷新后重试");
    const assertCurrent = () => {
      if ((this.generations.get(id) ?? 0) !== generation)
        throw new Error("插件包已变化，请刷新后重试");
    };
    assertCurrent();
    let entry = this.snapshots.get(id);
    if (entry?.key !== key) {
      this.snapshots.delete(id);
      entry = undefined;
    }
    if (!entry) {
      const metrics: PluginPackageReadMetrics = { files: 0, bytes: 0, readMs: 0, hashMs: 0 };
      const started = performance.now();
      const snapshot: PackageSnapshot = {
        key,
        ready: false,
        promise: readPluginPackage(location, this.clientVersion, this.integrityCache, metrics).then(
          artifact => {
            assertCurrent();
            if (JSON.stringify(artifact.manifest) !== JSON.stringify(manifest))
              throw new Error("插件包已变化，请刷新后重试");
            snapshot.ready = true;
            this.onRead(id, metrics, performance.now() - started);
            return artifact;
          }
        ),
      };
      this.snapshots.set(id, snapshot);
      entry = snapshot;
    } else if (entry.ready) {
      const current = entry;
      current.verification ??= verifyPluginPackage(location, manifest, this.integrityCache).finally(
        () => {
          current.verification = undefined;
        }
      );
      try {
        await current.verification;
      } catch (error) {
        if (this.snapshots.get(id) === current) this.snapshots.delete(id);
        throw error;
      }
    }
    const current = entry;
    try {
      const artifact = await current.promise;
      assertCurrent();
      if (this.snapshots.get(id) !== current) throw new Error("插件包已变化，请刷新后重试");
      return artifact;
    } catch (error) {
      if (this.snapshots.get(id) === current) this.snapshots.delete(id);
      throw error;
    }
  }
}

const loaders = new Map<string, PluginPackageLoader>();
export function getPluginPackageLoader(directory: string, clientVersion: string) {
  const key = path.resolve(directory) + ":" + clientVersion;
  let loader = loaders.get(key);
  if (!loader) {
    loader = new PluginPackageLoader(directory, clientVersion);
    loaders.set(key, loader);
  }
  return loader;
}
