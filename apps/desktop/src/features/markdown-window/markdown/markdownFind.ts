import type { Editor as CodeMirrorEditor } from "codemirror";
import type { FindResults } from "@/components/GlobalFindBar/findOwner";
import { literalPattern } from "@/components/MarkdownViewport";
import { scrollSourceCursorIntoView } from "./scrollSourceCursorIntoView";

export function findSourceText(
  editor: CodeMirrorEditor,
  query: string,
  outerScroll: HTMLElement | null
): FindResults {
  const text = editor.getValue();
  const matches = [...text.matchAll(literalPattern(query))].map(match => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  return {
    count: matches.length,
    reveal(index, scroll) {
      const match = matches[index];
      if (!match || editor.getValue() !== text) return;
      const from = editor.posFromIndex(match.start);
      const to = editor.posFromIndex(match.end);
      const mark = editor.markText(from, to, { className: "tau-source-find-current" });
      if (scroll) {
        editor.scrollIntoView({ from, to }, 24);
        if (outerScroll) scrollSourceCursorIntoView(editor, outerScroll, from);
      }
      return () => mark.clear();
    },
  };
}
