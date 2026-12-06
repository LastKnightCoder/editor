import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useEffect, useState } from "react";
import { Button, Dialog, DialogBody, Select, toast } from "@tau/ui";
import type { MediaNoteEntry } from "@/types/media-note";
import { useMediaNoteMutations } from "../queries";

export function LinkToProjectDialog({
  entries,
  projects,
  open,
  onOpenChange,
  onLinked,
}: {
  entries: MediaNoteEntry[];
  projects: Array<{ id: number; title: string }>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLinked?: () => void;
}) {
  useMediaNoteI18n();
  const mutations = useMediaNoteMutations();
  const [projectId, setProjectId] = useState<string>("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && projects.length > 0 && !projects.some(p => String(p.id) === projectId)) {
      setProjectId(String(projects[0].id));
    }
  }, [open, projects, projectId]);

  const handleConfirm = async () => {
    const pid = Number(projectId);
    if (!pid || entries.length === 0) return;
    setSaving(true);
    try {
      const res = await mutations.linkToProject(
        entries.map(e => ({ kind: e.kind, id: e.id })),
        pid
      );
      const proj = projects.find(p => p.id === pid);
      if (res.linked > 0) {
        toast.success(
          mediaNoteT("library.link.done", { value1: res.linked, value2: proj?.title ?? "" }) +
            (res.skipped > 0 ? mediaNoteT("library.link.skipped", { value1: res.skipped }) : "")
        );
      } else {
        toast.info(mediaNoteT("library.link.alreadyLinked"));
      }
      onOpenChange(false);
      onLinked?.();
    } catch {
      toast.error(mediaNoteT("library.link.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={mediaNoteT("library.link.title")}
      width={420}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {mediaNoteT("library.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={saving}
            disabled={!projectId || projects.length === 0}
            onClick={() => void handleConfirm()}
          >
            {mediaNoteT("library.link.confirm")}
          </Button>
        </div>
      }
    >
      <DialogBody className="space-y-3 text-xs">
        <p className="text-ink-2 m-0 leading-relaxed">
          {mediaNoteT("library.link.descriptionStart")}
          <strong>{entries.length}</strong> {mediaNoteT("library.link.descriptionEnd")}
        </p>
        {projects.length === 0 ? (
          <div className="border-line-1 bg-surface text-ink-3 rounded-tau-md border px-3 py-4 text-center">
            {mediaNoteT("library.link.noProjects")}
          </div>
        ) : (
          <div className="space-y-1">
            <span className="text-ink-2 block font-medium">
              {mediaNoteT("library.link.choose")}
            </span>
            <Select<string>
              size="sm"
              aria-label={mediaNoteT("library.link.target")}
              value={projectId}
              options={projects.map(p => ({ value: String(p.id), label: p.title }))}
              onValueChange={setProjectId}
            />
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}
