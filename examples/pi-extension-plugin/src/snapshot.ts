import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseSnapshot,
  snapshotPayload,
  type InstalledPackage,
  type PackageSnapshot,
} from "./model";

export const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function readPackage(reference: InstalledPackage): PackageSnapshot {
  const snapshot = parseSnapshot(
    JSON.parse(readFileSync(join(reference.root, "snapshot.json"), "utf8"))
  );
  if (
    snapshot.installationId !== reference.installationId ||
    snapshot.revision !== reference.revision ||
    digest(JSON.stringify(snapshotPayload(snapshot))) !== reference.revision
  )
    throw new Error("原 Pi 资源快照已改变，请重新安装该来源");
  return snapshot;
}
