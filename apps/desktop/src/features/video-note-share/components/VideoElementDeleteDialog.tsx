import { ConfirmDialog } from "@tau/ui";
import { useVideoNoteShareI18n } from "../i18n";
import { useVideoDeleteImpact } from "./VideoDeleteImpact";

export function VideoElementDeleteDialog({
  ids,
  onConfirm,
  onCancel,
}: {
  ids: number[];
  onConfirm(): void;
  onCancel(): void;
}) {
  const { t } = useVideoNoteShareI18n();
  const impact = useVideoDeleteImpact(ids[0] ? { kind: "video", id: ids[0], videoIds: ids } : null);
  return (
    <ConfirmDialog
      open
      onOpenChange={open => !open && onCancel()}
      title={t("delete.videoTitle")}
      description={impact.description}
      danger
      confirmDisabled={!impact.ready}
      onConfirm={onConfirm}
    />
  );
}
