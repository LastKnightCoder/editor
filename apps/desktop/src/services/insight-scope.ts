import { insightActionText } from "./insight-actions.i18n";
import useSettingStore from "@/stores/useSettingStore";
import { getWindowDatabaseConnection, bindDatabaseCommands } from "./command-context";

export function captureInsightScope() {
  const databaseName = useSettingStore.getState().setting.database.active;
  const connectionId = getWindowDatabaseConnection()?.connectionId ?? "";
  const isCurrent = () =>
    useSettingStore.getState().setting.database.active === databaseName &&
    (getWindowDatabaseConnection()?.connectionId ?? "") === connectionId;
  const assertCurrent = () => {
    if (!isCurrent()) throw new DOMException(insightActionText("requestExpired"), "AbortError");
  };
  return {
    databaseName,
    connectionId,
    isCurrent,
    assertCurrent,
    bind: <T extends object>(commands: T) =>
      bindDatabaseCommands(commands, { databaseName, connectionId }),
  };
}
export type InsightScope = ReturnType<typeof captureInsightScope>;
