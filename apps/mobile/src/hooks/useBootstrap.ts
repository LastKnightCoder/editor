import { useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import type { BootstrapResponse, DatabaseListResponse, SyncVersionResponse } from "../types";
import * as tauri from "../services/tauri";
import { waitForMobilePluginReady } from "../app/plugins/content";

export function useBootstrap() {
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [databases, setDatabases] = useState<DatabaseListResponse | null>(null);
  const [versions, setVersions] = useState<SyncVersionResponse | null>(null);

  const target = useRef({ name: "" });
  const selectDatabase = useMemoizedFn((name: string) => {
    if (target.current.name !== name) {
      target.current = { name };
      setVersions(null);
      setDatabases(previous => ({ activeDatabase: name, databases: previous?.databases ?? [] }));
    }
  });

  const refreshDatabases = useMemoizedFn(async () => {
    const request = target.current;
    const result = await tauri.listDatabases();
    if (request === target.current) {
      selectDatabase(result.activeDatabase);
      setDatabases(result);
    }
    return result;
  });

  const refreshVersions = useMemoizedFn(async () => {
    const request = target.current;
    await waitForMobilePluginReady(undefined, request.name);
    if (request !== target.current) throw new Error("DATABASE_REPLACED");
    const result = await tauri.syncCheckVersions();
    if (request !== target.current || result.databaseName !== request.name)
      throw new Error("DATABASE_REPLACED");
    setVersions(result);
    return result;
  });

  const initialize = useMemoizedFn(async () => {
    const boot = await tauri.bootstrapApp();
    selectDatabase(boot.activeDatabase);
    setBootstrap(boot);
    setDatabases({ activeDatabase: boot.activeDatabase, databases: boot.databases });
    return boot;
  });

  // 返回值 memo 化：字段不变时引用稳定，避免 AppContext 因新对象引用全量重渲染
  return useMemo(
    () => ({
      bootstrap,
      databases,
      versions,
      initialize,
      refreshDatabases,
      refreshVersions,
      setVersions,
      selectDatabase,
    }),
    [
      bootstrap,
      databases,
      versions,
      initialize,
      refreshDatabases,
      refreshVersions,
      setVersions,
      selectDatabase,
    ]
  );
}
