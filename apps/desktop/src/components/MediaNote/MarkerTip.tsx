import { useMediaNoteI18n } from "./i18n";
import { mediaNoteTitle } from "./binding";
import type { NoteMarker } from "./noteMarkers";

/** 播放器刻度的悬停内容：所在段落文字，下面一行是类型与所在笔记 */
export function MarkerTip({ marker }: { marker: NoteMarker }) {
  const { t } = useMediaNoteI18n();
  const kind = t(`marker.${marker.kind}`);
  return (
    <>
      {marker.text || kind}
      <span className="text-ink-3 text-tau-micro mt-0.5 block">
        {kind} · {mediaNoteTitle(marker.noteTitle, marker.noteIndex ?? 0)}
      </span>
    </>
  );
}
