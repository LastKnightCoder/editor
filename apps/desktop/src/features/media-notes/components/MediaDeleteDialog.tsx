import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button, Dialog, DialogBody, Loading, toast } from "@tau/ui";
import type { MediaNoteDeleteImpact, MediaNoteEntry } from "@/types/media-note";
import { useMediaNoteMutations } from "../queries";

export function MediaDeleteDialog({
  entries,
  open,
  onOpenChange,
  onDeleted,
}: {
  entries: MediaNoteEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => void;
}) {
  useMediaNoteI18n();
  const mutations = useMediaNoteMutations();
  const [impact, setImpact] = useState<MediaNoteDeleteImpact | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open || entries.length === 0) {
      setImpact(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setImpact(null);
    setFailed(false);
    mutations.commands
      .getMediaNoteDeleteImpact(entries.map(e => ({ kind: e.kind, id: e.id })))
      .then(res => {
        if (!cancelled) setImpact(res);
      })
      .catch(() => {
        if (!cancelled) {
          setImpact(null);
          setFailed(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, entries, mutations.commands, attempt]);

  const handleConfirm = async () => {
    if (entries.length === 0 || !impact || loading || failed) return;
    setDeleting(true);
    try {
      await mutations.deleteBatch(entries.map(e => ({ kind: e.kind, id: e.id })));
      toast.success(mediaNoteT("library.delete.done", { value1: entries.length }));
      onOpenChange(false);
      onDeleted?.();
    } catch {
      toast.error(mediaNoteT("library.delete.failed"));
    } finally {
      setDeleting(false);
    }
  };

  const hasRisk =
    impact &&
    (impact.linkedProjects.length > 0 ||
      impact.noteCount > 0 ||
      impact.sharedNotes > 0 ||
      impact.references > 0);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={mediaNoteT("library.delete.title")}
      width={440}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {mediaNoteT("library.cancel")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            loading={deleting}
            disabled={loading || failed || !impact}
            onClick={() => void handleConfirm()}
          >
            {mediaNoteT("library.delete.confirm")}
          </Button>
        </div>
      }
    >
      <DialogBody className="space-y-3 text-sm">
        <p className="text-ink-1 m-0 leading-relaxed">
          {mediaNoteT("library.delete.descriptionStart")}
          <strong>{entries.length}</strong> {mediaNoteT("library.delete.descriptionItems")}
          {entries.length === 1 ? `（${entries[0].title}）` : ""}
          {mediaNoteT("library.delete.descriptionEnd")}
        </p>
        {loading ? (
          <Loading minHeight={48} label={mediaNoteT("library.delete.checking")} />
        ) : failed ? (
          <div className="text-danger text-xs">
            {mediaNoteT("library.delete.checkFailed")}
            <Button size="sm" variant="ghost" onClick={() => setAttempt(value => value + 1)}>
              {mediaNoteT("library.retry")}
            </Button>
          </div>
        ) : hasRisk && impact ? (
          <div className="rounded-tau-md border-danger/30 bg-danger-soft border p-3 text-xs leading-relaxed">
            <div className="text-danger mb-1 flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="size-3.5" />
              {mediaNoteT("library.delete.impact")}
            </div>
            <ul className="text-ink-1 m-0 list-disc space-y-1 pl-4">
              {impact.linkedProjects.length > 0 && (
                <li>
                  {mediaNoteT("library.delete.linkedStart")}
                  <strong>{impact.linkedProjects.length}</strong>{" "}
                  {mediaNoteT("library.delete.linkedProjects")}
                  {impact.linkedProjects
                    .slice(0, 3)
                    .map(p => p.title)
                    .join("、")}
                  {mediaNoteT("library.delete.linkedEnd")}
                </li>
              )}
              {impact.noteCount > 0 && (
                <li>
                  {mediaNoteT("library.delete.notesStart")}
                  <strong>{impact.noteCount}</strong> {mediaNoteT("library.delete.notes")}
                  {impact.sharedNotes > 0
                    ? mediaNoteT("library.delete.sharedNotes", { value1: impact.sharedNotes })
                    : mediaNoteT("library.delete.unsharedNotes")}
                </li>
              )}
              {impact.references > 0 && (
                <li>
                  {mediaNoteT("library.delete.referencesStart")}
                  <strong>{impact.references}</strong> {mediaNoteT("library.delete.referencesEnd")}
                </li>
              )}
            </ul>
          </div>
        ) : (
          <div className="border-line-1 bg-surface rounded-tau-md text-ink-2 border px-3 py-2 text-xs">
            {mediaNoteT("library.delete.noImpact")}
          </div>
        )}
        <p className="text-ink-3 m-0 text-xs">{mediaNoteT("library.delete.unlinkHint")}</p>
      </DialogBody>
    </Dialog>
  );
}
