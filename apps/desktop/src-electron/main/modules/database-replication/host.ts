import type Database from "better-sqlite3";
import { desktopReplicaCodecs } from "./codecs";
import {
  compileReplicationProfile,
  replicaMetadataPolicies,
  type TableDefinition,
  type TablePolicy,
  type ReplicaCodecs,
} from "@tau/db-schema/replication";
import { requireMainReplicationPolicies } from "@tau/db-schema/main-replication";
import type { DatabaseConnection } from "@/types/database-connection";
import type { DatabaseReplicaNotice } from "../../../../shared/database-reads";
import { ReplicaDriver } from "./driver";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaStore, type ReplicaConfiguration, type ReplicaStoreOptions } from "@tau/database-replication/store";
import { managedReplicaDatabase } from "./managed";
import {
  AutomaticReplicaSync,
  bytesHash,
  libraryObjectRoot,
  type ReplicaObjectProvider,
} from "@tau/database-replication/transport";
import { readReplicaCheckpoint } from "@tau/database-replication/checkpoint-transfer";
import { connectReplicaQueryNotifications } from "./live";
import { ReplicaResourceFiles } from "./resource-files";

export interface DesktopReplicaRegistration {
  readonly configuration: ReplicaConfiguration;
  readonly schemaRevision: number;
  readonly join: boolean;
  readonly provider: () => Promise<ReplicaObjectProvider & { close?(): Promise<void> }>;
  readonly policies?: (
    catalog: readonly TableDefinition[]
  ) => Readonly<Record<string, TablePolicy>>;
  readonly codecs?: ReplicaCodecs;
  readonly storeOptions?: ReplicaStoreOptions;
  readonly validationTables?: readonly string[];
  readonly validateConnection?: (database: Database.Database) => void;
  readonly resourceDirectory?: string;
}
interface Session {
  store: ReplicaStore;
  sync: AutomaticReplicaSync;
  provider: ReplicaObjectProvider & { close?(): Promise<void> };
  release: () => void;
  validationTables?: readonly string[];
  resources?: ReplicaResourceFiles;
  closing?: boolean;
}
const key = (name: string) => name.replace(/\.db$/, "");

/** 连接、传输和提交订阅共享一个资料库生命周期，普通接收保留原连接身份。 */
export class DesktopReplicaHost {
  private readonly registrations = new Map<string, DesktopReplicaRegistration>();
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly notify: (notice: DatabaseReplicaNotice) => void) {}

  register(name: string, registration: DesktopReplicaRegistration): void {
    if (this.sessions.has(key(name))) throw new Error("资料库复制仍在运行，先关闭原实例");
    this.registrations.set(key(name), registration);
  }
  configured(name: string): boolean {
    return this.registrations.has(key(name));
  }
  includes(name: string, table: string): boolean {
    return (
      this.sessions.get(key(name))?.store.profile.tables.some(fact => fact.name === table) === true
    );
  }
  joining(name: string): boolean {
    return this.registrations.get(key(name))?.join === true;
  }
  status(name: string) {
    const session = this.sessions.get(key(name));
    return session
      ? { ...session.sync.status, validationTables: session.validationTables }
      : { phase: "stopped" as const };
  }

  async open(
    name: string,
    database: Database.Database,
    connection: DatabaseConnection
  ): Promise<Database.Database> {
    const registration = this.registrations.get(key(name));
    if (!registration) return database;
    if (this.sessions.has(key(name))) throw new Error("资料库复制已经登记到另一连接");
    const policies =
      registration.policies?.(readReplicationCatalog(database)) ??
      requireMainReplicationPolicies(readReplicationCatalog(database));
    registration.validateConnection?.(database);
    const driver = new ReplicaDriver({}, database);
    let provider: Session["provider"] | undefined;
    let store: ReplicaStore | undefined;
    try {
      const profile = await compileReplicationProfile(
        readReplicationCatalog(database),
        { ...policies, ...replicaMetadataPolicies },
        async bytes => bytesHash(bytes)
      );
      provider = await registration.provider();
      const checkpoint =
        registration.join && !database.prepare("SELECT 1 FROM replica_state LIMIT 1").get()
          ? await readReplicaCheckpoint(
              provider,
              `${libraryObjectRoot(registration.configuration.source, registration.configuration.epoch)}data/${registration.schemaRevision}/${profile.hash}/`,
              profile
            )
          : undefined;
      store = await ReplicaStore.open(
        driver,
        registration.configuration,
        policies,
        checkpoint,
        undefined,
        { ...desktopReplicaCodecs, ...registration.codecs },
        registration.storeOptions
      );
      const hasResources = store.profile.tables.some(table => table.name === "resource_blobs");
      if (hasResources && !registration.resourceDirectory)
        throw new Error("资料库资源宿主目录尚未配置");
      const resources =
        hasResources && registration.resourceDirectory
          ? new ReplicaResourceFiles(store, registration.resourceDirectory, provider)
          : undefined;
      const sync = new AutomaticReplicaSync(
        store,
        provider,
        registration.schemaRevision,
        1000,
        resources && (check => resources.sync(check))
      );
      const session: Session = {
        store,
        sync,
        provider,
        release: connectReplicaQueryNotifications(store, connection, this.notify),
        validationTables: registration.validationTables,
        resources,
      };
      this.sessions.set(key(name), session);
      return managedReplicaDatabase(store);
    } catch (error) {
      await provider?.close?.();
      if (store) store.close();
      throw error;
    }
  }

  async start(name: string): Promise<void> {
    const session = this.sessions.get(key(name));
    if (session) await session.sync.start();
  }

  async importResource(
    name: string,
    path: string,
    check: () => void = () => undefined
  ): Promise<string> {
    const session = this.sessions.get(key(name));
    if (!session?.resources) throw new Error("资料库资源同步尚未就绪");
    return session.resources.importFile(path, () => {
      check();
      if (session.closing || this.sessions.get(key(name)) !== session)
        throw new Error("资源所属资料库已切换");
    });
  }
  async resolveResource(
    name: string,
    reference: string,
    check: () => void = () => undefined
  ): Promise<string | undefined> {
    const session = this.sessions.get(key(name));
    if (!session?.resources) throw new Error("资料库资源同步尚未就绪");
    return session.resources.resolve(reference, () => {
      check();
      if (session.closing || this.sessions.get(key(name)) !== session)
        throw new Error("资源所属资料库已切换");
    });
  }

  async close(name: string): Promise<void> {
    const session = this.sessions.get(key(name));
    if (!session) return;
    session.closing = true;
    try {
      await session.sync.stop();
      await session.provider.close?.();
    } finally {
      session.release();
      session.store.close();
      this.sessions.delete(key(name));
    }
  }
}
