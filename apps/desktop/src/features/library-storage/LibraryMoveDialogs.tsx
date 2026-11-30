import { useQuery } from "@tanstack/react-query";
import { readLibraryCatalog, readLibraryMoves } from "@/commands/library-storage";
import useSettingStore from "@/stores/useSettingStore";
import { LIBRARY_CATALOG_QUERY, LIBRARY_MOVES_QUERY, useLibraryMoveDialogs } from "./catalog";
import { lastMoveOf, retainedFilesOf } from "./move-state";
import { MoveLibraryDialog } from "./MoveLibraryDialog";
import { MoveResultDialog } from "./MoveResultDialog";

/** 当前数据库的更改位置与迁移结果弹窗，设置页和结果提示共用这一份。 */
export function LibraryMoveDialogs() {
  const active = useSettingStore(state => state.setting.database.active);
  const view = useLibraryMoveDialogs(state => state.view);
  const { open, close } = useLibraryMoveDialogs.getState();
  const catalog = useQuery({
    queryKey: LIBRARY_CATALOG_QUERY,
    queryFn: readLibraryCatalog,
    retry: false,
    staleTime: Infinity,
  });
  const moves = useQuery({
    queryKey: LIBRARY_MOVES_QUERY,
    queryFn: readLibraryMoves,
    retry: false,
    enabled: view !== null,
  });
  const location = catalog.data?.libraries.find(item => item.name === active);
  const last = lastMoveOf(moves.data, active);
  if (!location) return null;
  return (
    <>
      {view === "move" && (
        <MoveLibraryDialog
          key={location.locationId}
          location={location}
          previous={last}
          open
          onOpenChange={value => !value && close()}
        />
      )}
      {view === "result" && last && last.status !== "queued" && last.status !== "running" && (
        <MoveResultDialog
          operation={last}
          retained={retainedFilesOf(moves.data, active)}
          open
          onOpenChange={value => !value && close()}
          onMoveElsewhere={() => open("move")}
        />
      )}
    </>
  );
}
