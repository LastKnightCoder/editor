import { desktopI18n } from "@/app/i18n/runtime";
import { mediaNoteMessages } from "./messages";
export const mediaNoteT = desktopI18n.get(mediaNoteMessages).t;
export function mediaNoteTitle(title: string, index: number): string {
  return (
    title ||
    mediaNoteT("note.number", {
      number: (index + 1).toLocaleString(desktopI18n.getSnapshot(), { useGrouping: false }),
    })
  );
}
