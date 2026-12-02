/**
 * 说话人修正：点转录里的名字行可改名或合并到另一位说话人；划选一句可改归给某位说话人（或新的一位）。
 * 分离会在交叉说话、远场录音时分错，这里让用户手动纠正。
 */

import { useMediaNoteI18n } from "./i18n";
import { useEffect, useState, type ReactNode } from "react";
import { Users } from "lucide-react";
import { Button, Dialog, DialogBody, Input, cn } from "@tau/ui";

export type SpeakerDialogTarget =
  | { kind: "speaker"; speakerId: string }
  | { kind: "segment"; segmentIndex: number; speakerId?: string };

interface SpeakerDialogProps {
  target: SpeakerDialogTarget | null;
  /** 转录里出现过的说话人，按出现顺序 */
  speakerIds: string[];
  nameOf: (speakerId: string) => string;
  onClose: () => void;
  onRename: (speakerId: string, name: string) => void;
  onMerge: (from: string, into: string) => void;
  onReassign: (segmentIndex: number, speakerId: string) => void;
  /** 改名时帮助认人的内容（视频：这位说话人发言时的截帧） */
  renderPreview?: (speakerId: string) => ReactNode;
}

export function SpeakerDialog({
  target,
  speakerIds,
  nameOf,
  onClose,
  onRename,
  onMerge,
  onReassign,
  renderPreview,
}: SpeakerDialogProps) {
  const { t } = useMediaNoteI18n();
  const [name, setName] = useState("");
  const speakerTarget = target?.kind === "speaker" ? target.speakerId : null;
  useEffect(() => {
    if (speakerTarget) setName(nameOf(speakerTarget));
  }, [speakerTarget, nameOf]);

  const others = target ? speakerIds.filter(id => id !== target.speakerId) : [];
  const nextId = `S${speakerIds.reduce((max, id) => Math.max(max, Number(id.slice(1)) || 0), 0) + 1}`;
  const option = (id: string, label: string, onClick: () => void) => (
    <button
      key={id}
      type="button"
      onClick={onClick}
      className={cn(
        "text-tau-body text-ink-1 hover:bg-hover rounded-tau-sm flex h-8 w-full cursor-pointer items-center gap-2 px-2.5 text-left"
      )}
    >
      <span aria-hidden className="bg-accent-text size-1.5 rounded-full" />
      {label}
    </button>
  );

  return (
    <Dialog
      open={target != null}
      onOpenChange={open => !open && onClose()}
      title={target?.kind === "segment" ? t("speakers.reassign") : t("speakers.edit")}
      icon={<Users className="size-4" strokeWidth={1.75} />}
      size="sm"
      footer={
        target?.kind === "speaker" ? (
          <>
            <Button variant="secondary" size="sm" onClick={onClose}>
              {t("speakers.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                onRename(target.speakerId, name.trim());
                onClose();
              }}
            >
              {t("speakers.save")}
            </Button>
          </>
        ) : undefined
      }
    >
      <DialogBody>
        {target?.kind === "speaker" ? (
          <div className="flex flex-col gap-4">
            {renderPreview?.(target.speakerId)}
            <Input
              data-autofocus
              aria-label={t("speakers.rename")}
              value={name}
              placeholder={t("speakers.name", { number: target.speakerId.slice(1) })}
              onChange={event => setName(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  onRename(target.speakerId, name.trim());
                  onClose();
                }
              }}
            />
            {others.length > 0 && (
              <div>
                <p className="text-tau-sm text-ink-3 mb-1">{t("speakers.mergeHint")}</p>
                {others.map(id =>
                  option(id, t("speakers.mergeInto", { name: nameOf(id) }), () => {
                    onMerge(target.speakerId, id);
                    onClose();
                  })
                )}
              </div>
            )}
          </div>
        ) : target ? (
          <div className="flex flex-col">
            {others.map(id =>
              option(id, nameOf(id), () => {
                onReassign(target.segmentIndex, id);
                onClose();
              })
            )}
            {option(nextId, t("speakers.newSpeaker"), () => {
              onReassign(target.segmentIndex, nextId);
              onClose();
            })}
          </div>
        ) : null}
      </DialogBody>
    </Dialog>
  );
}
