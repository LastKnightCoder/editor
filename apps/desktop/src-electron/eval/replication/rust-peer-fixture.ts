import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import {
  nativePeerRequest,
  type NativePeerConnection,
} from "../../main/modules/database-replication/native-endpoint";

export async function openRustReplicaPeer(directory: string, sql: string) {
  const schema = join(directory, "schema.sql"),
    info = join(directory, `peer-${randomUUID()}.json`);
  writeFileSync(schema, sql);
  const child = spawn(
    resolve("../../output/native-database-sync/rust-target/debug/tau-replica-mobile-peer.exe"),
    [join(directory, "main.db"), schema, info],
    { windowsHide: true, stdio: "ignore" }
  );
  const stopped = new Promise<void>(resolve => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  let startupError: Error | undefined, connection: NativePeerConnection | undefined;
  child.once("error", error => {
    startupError = error;
  });
  try {
    await vi.waitFor(
      () => {
        if (startupError) throw startupError;
        connection = JSON.parse(readFileSync(info, "utf8")) as NativePeerConnection;
      },
      { timeout: 8000 }
    );
    if (!connection) throw new Error("原生副本未就绪");
    const ready = connection;
    return {
      connection: ready,
      async close() {
        await nativePeerRequest(ready, { command: "shutdown" }).catch(() => undefined);
        if (child.exitCode === null) child.kill();
        await stopped;
      },
    };
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  }
}
