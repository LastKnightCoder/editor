import { useCallback } from "react";
import * as mediaCommands from "@/commands/media-note";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { getDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";

export function useMediaNoteCommands() {
  const databaseName = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(mediaCommands, databaseName);
  const isCurrent = useCallback(
    () =>
      useSettingStore.getState().setting.database.active === databaseName &&
      getDatabaseConnection(databaseName)?.connectionId === connectionId,
    [databaseName, connectionId]
  );
  return { commands, databaseName, connectionId, isCurrent };
}
