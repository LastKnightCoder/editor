import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import type Database from "better-sqlite3";
import {
  canonicalJson,
  readSqlValue,
  readObject,
  nativeValue,
  sqlValue,
  readLogicalRows,
} from "@tau/db-schema/replication";
import type { ReplicaCheckpoint, TablePolicy } from "@tau/db-schema/replication";
import {
  ReplicaStore,
  type ReplicaConfiguration,
} from "@tau/database-replication/store";
import { ReplicaDriver } from "../../../apps/desktop/src-electron/main/modules/database-replication/driver";
import { managedReplicaDatabase } from "../../../apps/desktop/src-electron/main/modules/database-replication/managed";
import {
  AutomaticReplicaSync,
  bytesHash,
} from "@tau/database-replication/transport";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../../apps/desktop/src-electron/main/modules/database-replication/local-relay";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
  type NativePeerConnection,
} from "../../../apps/desktop/src-electron/main/modules/database-replication/native-endpoint";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import metadata from "@tau/db-schema/schema/main/54_replication.sql?raw";

interface Config {
  role: "relay" | "pc" | "phone";
  directory: string;
  schema: string;
  nativeBinding: string;
  nativeExecutable: string;
  checkpoint: ReplicaCheckpoint;
  configuration: ReplicaConfiguration;
  policies: Record<string, TablePolicy>;
  relay: { url: string; token: string };
  schemaRevision?: number;
  eventWindow?: false;
}
const config = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as Config;
const output = (value: Record<string, unknown>): Promise<void> =>
  new Promise((resolve, reject) => {
    if (!process.send || !process.connected) {
      reject(new Error("验证控制通道已断开"));
      return;
    }
    process.send(value, error => (error ? reject(error) : resolve()));
  });
let relay: Awaited<ReturnType<typeof startLocalReplicaRelay>> | undefined,
  store: ReplicaStore | undefined,
  phone: NativeReplicaEndpoint | undefined,
  sync: AutomaticReplicaSync | undefined,
  native: ChildProcess | undefined,
  connection: NativePeerConnection | undefined;
let commits = 0;
const pageGeneration = 1;
const configuration = config.configuration;
let shutdownTask: Promise<void> | undefined;
let terminating = false;
function shutdown(): Promise<void> {
  shutdownTask ??= (async () => {
    await sync?.stop();
    await phone?.close();
    if (connection)
      await nativePeerRequest(connection, { command: "shutdown" }).catch(() => undefined);
    if (native?.exitCode === null) native.kill();
    if (store?.driver.db.open) store.close();
    await relay?.close();
  })();
  return shutdownTask;
}
function disconnected(): void {
  if (terminating) return;
  terminating = true;
  void shutdown().then(
    () => {
      process.exitCode ??= 0;
      if (process.connected) process.disconnect();
    },
    error => {
      console.error("验证进程关闭失败", error instanceof Error ? error.message : String(error));
      if (native?.exitCode === null) native.kill();
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    }
  );
}

async function startPhone(): Promise<void> {
  const schema = join(config.directory, "schema.sql"),
    info = join(config.directory, `native-${Date.now()}.json`);
  writeFileSync(schema, config.schema + metadata);
  native = spawn(config.nativeExecutable, [join(config.directory, "main.db"), schema, info], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "inherit"],
  });
  connection = await new Promise<NativePeerConnection>((resolve, reject) => {
    const timer = setInterval(() => {
      if (existsSync(info)) {
        try {
          const infoValue = JSON.parse(readFileSync(info, "utf8")) as NativePeerConnection;
          clearInterval(timer);
          clearTimeout(timeout);
          resolve(infoValue);
        } catch {
          /* 就绪文件可能仍在写入，下一轮再读。 */
        }
      }
    }, 10);
    const timeout = setTimeout(() => {
      clearInterval(timer);
      reject(new Error("Rust peer did not become ready"));
    }, 10000);
    native?.once("exit", () => {
      clearInterval(timer);
      clearTimeout(timeout);
      reject(new Error("Rust peer exited during startup"));
    });
  });
  phone = await NativeReplicaEndpoint.open(
    connection,
    { nativeBinding: config.nativeBinding },
    configuration,
    config.policies,
    config.checkpoint,
    standardReplicaCodecs,
    { eventWindow: config.eventWindow }
  );
  phone.onCommitted(change => {
    commits++;
    void output({
      type: "committed",
      origin: change.origin,
      tables: change.tables,
      pageGeneration,
    }).catch(disconnected);
  });
}

async function startSync(): Promise<void> {
  const endpoint = store ?? phone;
  if (!endpoint) throw new Error("Peer is not initialized");
  sync = new AutomaticReplicaSync(
    endpoint,
    new LoopbackReplicaProvider(config.relay.url, config.relay.token),
    config.schemaRevision ?? 1,
    200
  );
  await sync.start();
}
async function initialize(): Promise<void> {
  if (config.role === "relay") {
    relay = await startLocalReplicaRelay({ database: join(config.directory, "relay.db") });
    writeFileSync(
      join(config.directory, "relay-private.json"),
      JSON.stringify({ url: relay.url, token: relay.token }),
      { mode: 0o600 }
    );
    return;
  }
  if (config.role === "phone") await startPhone();
  else {
    const driver = new ReplicaDriver(
      { nativeBinding: config.nativeBinding },
      join(config.directory, "main.db")
    );
    driver.db.exec(config.schema + metadata);
    store = await ReplicaStore.open(
      driver,
      configuration,
      config.policies,
      config.checkpoint,
      undefined,
      standardReplicaCodecs,
      { eventWindow: config.eventWindow }
    );
    store.onCommitted(change => {
      commits++;
      void output({
        type: "committed",
        origin: change.origin,
        tables: change.tables,
        pageGeneration,
      }).catch(disconnected);
    });
  }
  await startSync();
}

async function run(input: Record<string, unknown>): Promise<unknown> {
  switch (input.command) {
    case "emit-diagnostics":
      console.log("[fixture] stdout diagnostic");
      console.warn("[fixture] stderr diagnostic");
      return { acknowledged: true };
    case "write": {
      if (!Array.isArray(input.statements)) throw new Error("Missing statements");
      const statements = input.statements.map(item => {
        const value = readObject(item);
        if (typeof value.sql !== "string" || !Array.isArray(value.parameters))
          throw new Error("Invalid statement");
        return { sql: value.sql, parameters: value.parameters.map(readSqlValue) };
      });
      const write = (db: Database.Database) => {
        for (const statement of statements)
          db.prepare(statement.sql).run(
            ...statement.parameters.map(value => {
              const native = nativeValue(value);
              return native instanceof Uint8Array ? Buffer.from(native) : native;
            })
          );
      };
      if (store) {
        const database = managedReplicaDatabase(store);
        database.transaction(() => write(database))();
      } else if (phone) await phone.write(write, input.crashBeforeCommit === true);
      else throw new Error("No writer");
      return { committed: true };
    }
    case "state": {
      if (relay) return { objects: relay.objects() };
      let rows, frames;
      if (store) {
        rows = store.logicalRows();
        frames = store.frames();
      } else if (phone) {
        const values = await phone.rows(
          "SELECT COALESCE(materialized,baseline) AS payload FROM replica_rows ORDER BY row_key"
        );
        rows = readLogicalRows(
          values.map(value => {
            const bytes = value.payload;
            if (!(bytes instanceof Uint8Array)) throw new Error("Missing phone state");
            return JSON.parse(Buffer.from(bytes).toString());
          }),
          phone.profile
        );
        frames = await phone.frames();
      } else throw new Error("Peer unavailable");
      return {
        digest: bytesHash(Buffer.from(canonicalJson(rows))),
        rows,
        frames: frames.length,
        frameIds: frames.map(bytes => JSON.parse(new TextDecoder().decode(bytes)).id),
        commits,
        pageGeneration,
        mainConnectionGeneration: 1,
        nativePid: native?.pid,
        nativeDiagnostics: phone?.diagnostics,
        replayDiagnostics: phone?.replayDiagnostics ?? store?.replayDiagnostics,
        sync: sync?.status,
      };
    }
    case "query": {
      if (typeof input.sql !== "string") throw new Error("Missing query");
      const rows = phone
        ? await phone.rows(input.sql)
        : (() => {
            if (!store) throw new Error("No reader");
            const statement = store.driver.db.prepare(input.sql as string);
            if (!statement.readonly) throw new Error("Read query required");
            return statement.all() as Record<string, null | bigint | number | string | Buffer>[];
          })();
      return rows.map(row =>
        Object.fromEntries(
          Object.entries(row).map(([name, value]) => [
            name,
            sqlValue(value as null | bigint | number | string | Uint8Array),
          ])
        )
      );
    }
    case "pause":
      await sync?.stop();
      return { paused: true };
    case "set-relay": {
      const value = readObject(input.relay);
      if (typeof value.url !== "string" || typeof value.token !== "string")
        throw new Error("Invalid relay configuration");
      await sync?.stop();
      config.relay = { url: value.url, token: value.token };
      await startSync();
      return { connected: true };
    }
    case "resume":
      await sync?.start();
      return { resumed: true };
    case "flush":
      await sync?.flush();
      return { flushed: true };
    case "restart-native":
      if (!phone) throw new Error("Native peer required");
      await sync?.stop();
      await phone.close();
      if (connection)
        await nativePeerRequest(connection, { command: "shutdown" }).catch(() => undefined);
      await startPhone();
      await startSync();
      return { restarted: true };
    case "stop":
      await shutdown();
      return { stopped: true };
    default:
      throw new Error("Unknown peer command");
  }
}

let queue = Promise.resolve();
process.on("message", message => {
  queue = queue
    .then(async () => {
      let request: Record<string, unknown> | undefined;
      try {
        request = readObject(message);
        const value = await run(request);
        await output({ type: "response", id: request.id, ok: true, value });
        if (request.command === "stop") {
          process.exitCode = 0;
          if (process.connected) process.disconnect();
        }
      } catch (error) {
        await output({
          type: "response",
          id: request?.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })
    .catch(disconnected);
});
process.once("disconnect", disconnected);
process.once("SIGTERM", disconnected);
process.once("SIGINT", disconnected);
try {
  await initialize();
  await output({ type: "ready", role: config.role, pid: process.pid });
} catch (error) {
  console.error("验证进程启动失败", error instanceof Error ? error.message : String(error));
  await shutdown().catch(() => undefined);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
