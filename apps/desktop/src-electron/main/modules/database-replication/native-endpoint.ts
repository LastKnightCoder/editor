import { createConnection } from "node:net";
import type { ReplicaCheckpoint, ReplicaCodecs, TablePolicy } from "@tau/db-schema/replication";
import type { ReplicaConfiguration, ReplicaStoreOptions } from "@tau/database-replication/store";
import { PlannedReplicaEndpoint } from "@tau/database-replication/planned-endpoint";
import { ReplicaDriver, holdDatabaseCommitEffects, type ReplicaDriverOptions } from "./driver";
export interface NativePeerConnection {
  readonly port: number;
  readonly token: string;
}
export async function nativePeerRequest(
  connection: NativePeerConnection,
  input: Readonly<Record<string, unknown>>
): Promise<unknown> {
  const bytes = Buffer.from(JSON.stringify({ ...input, token: connection.token })),
    length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port: connection.port });
    let buffer = Buffer.alloc(0),
      size: number | undefined,
      settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };
    socket.setTimeout(15000, () => fail(new Error("手机原生请求超时")));
    socket.on("error", fail);
    socket.on("close", () => {
      if (!settled) fail(new Error("手机原生连接中断，原事务可重试"));
    });
    socket.on("connect", () => socket.write(Buffer.concat([length, bytes])));
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (size === undefined && buffer.length >= 4) {
        size = buffer.readUInt32BE();
        buffer = buffer.subarray(4);
        if (size > 256 * 1024 * 1024) {
          fail(new Error("手机原生回执超限"));
          return;
        }
      }
      if (size === undefined || buffer.length < size) return;
      try {
        const response: unknown = JSON.parse(buffer.subarray(0, size).toString());
        if (!response || typeof response !== "object") throw new Error("手机原生回执无效");
        if (Reflect.get(response, "ok") !== true)
          throw new Error(String(Reflect.get(response, "error")));
        settled = true;
        socket.end();
        resolve(Reflect.get(response, "value"));
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

/** Node TCP适配；隔离规划和确认调度由两端共用实现负责。 */
export class NativeReplicaEndpoint extends PlannedReplicaEndpoint {
  private constructor(
    readonly connection: NativePeerConnection,
    readonly driverOptions: ReplicaDriverOptions,
    configuration: ReplicaConfiguration,
    policies: Readonly<Record<string, TablePolicy>>,
    codecs: ReplicaCodecs,
    storeOptions: ReplicaStoreOptions
  ) {
    super(
      {
        request: input => nativePeerRequest(connection, input),
        createDriver: image => new ReplicaDriver(driverOptions, Buffer.from(image)),
        check() {
          if (!connection.port) throw new Error("手机原生连接无效");
        },
        effects: holdDatabaseCommitEffects,
      },
      configuration,
      policies,
      codecs,
      storeOptions
    );
  }
  static async open(
    connection: NativePeerConnection,
    driverOptions: ReplicaDriverOptions,
    configuration: ReplicaConfiguration,
    policies: Readonly<Record<string, TablePolicy>>,
    checkpoint?: ReplicaCheckpoint,
    codecs: ReplicaCodecs = {},
    storeOptions: ReplicaStoreOptions = {}
  ): Promise<NativeReplicaEndpoint> {
    const endpoint = new NativeReplicaEndpoint(
      connection,
      driverOptions,
      configuration,
      policies,
      codecs,
      storeOptions
    );
    await endpoint.initialize(checkpoint);
    return endpoint;
  }
}
