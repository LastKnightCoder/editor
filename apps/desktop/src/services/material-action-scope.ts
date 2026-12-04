import useSettingStore from "@/stores/useSettingStore";
import { getDatabaseConnection, type CommandScope } from "./command-context";

export interface MaterialActionScope extends CommandScope {
  databaseName: string;
}

export function captureMaterialActionScope(scope?: CommandScope): MaterialActionScope {
  const databaseName = scope?.databaseName ?? useSettingStore.getState().setting.database.active;
  if (!databaseName.trim()) throw new Error("工作区尚未就绪，请先打开工作区");
  return {
    ...scope,
    databaseName,
    connectionId: scope?.connectionId ?? getDatabaseConnection(databaseName)?.connectionId,
    signal: scope?.signal,
  };
}

export function assertMaterialActionActive(scope: MaterialActionScope): void {
  scope.signal?.throwIfAborted();
  if (
    scope.databaseName !== useSettingStore.getState().setting.database.active ||
    scope.connectionId !== getDatabaseConnection(scope.databaseName)?.connectionId
  )
    throw new Error("数据库连接已切换，请重新选择来源");
}

export function isMaterialActionActive(scope: MaterialActionScope): boolean {
  return (
    !scope.signal?.aborted &&
    scope.databaseName === useSettingStore.getState().setting.database.active &&
    scope.connectionId === getDatabaseConnection(scope.databaseName)?.connectionId
  );
}
