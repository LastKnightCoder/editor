import { useQuery } from "@tanstack/react-query";
import { Button } from "@tau/ui";
import { getVideoDeleteImpact } from "@/commands/video-source";
import useSettingStore from "@/stores/useSettingStore";
import type { VideoDeleteTarget } from "@/types/video-source";
import { useVideoNoteShareI18n } from "../i18n";

export function useVideoDeleteImpact(target: VideoDeleteTarget | null) {
  const database = useSettingStore(state => state.setting.database.active);
  const { t } = useVideoNoteShareI18n();
  const query = useQuery({
    queryKey: ["video-delete-impact", database.replace(/\.db$/, ""), target],
    queryFn: () => {
      if (!target) throw new Error("缺少删除对象");
      return getVideoDeleteImpact(target);
    },
    enabled: !!target,
    staleTime: 0,
  });
  const description = !target ? null : query.isPending || query.isFetching ? (
    <span>{t("delete.checking")}</span>
  ) : query.isError ? (
    <span>
      {t("delete.checkFailed")}{" "}
      <Button size="sm" variant="ghost" onClick={() => void query.refetch()}>
        {t("state.retry")}
      </Button>
    </span>
  ) : (
    <span className="flex flex-col gap-1">
      {query.data.retainedContents > 0 && <span>{t("delete.videoKeepsBody")}</span>}
      {query.data.sharedNotes > 0 && (
        <span>{t("delete.sharedNotes", { count: query.data.sharedNotes })}</span>
      )}
      {query.data.references > 0 && (
        <span>{t("delete.videoReferences", { count: query.data.references })}</span>
      )}
    </span>
  );
  return {
    ready: !target || (query.isSuccess && !query.isFetching),
    description,
    error: query.error,
  };
}
