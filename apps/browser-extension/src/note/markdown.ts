import { editorMarkdownCodecs } from "@tau/editor/markdown";
import { blockquoteCodec } from "@tau/editor/extensions/blockquote/markdown";
import { codeBlockV2Codec } from "@tau/editor/extensions/code-block/markdown";
import { divideLineCodec } from "@tau/editor/extensions/divide-line/markdown";
import { headerCodec } from "@tau/editor/extensions/header/markdown";
import { linkCodec } from "@tau/editor/extensions/link/markdown";
import { listMarkdownCodecs } from "@tau/editor/extensions/list/markdown";
import { textFormattingCodec } from "@tau/editor/extensions/text-formatting/markdown";
import { underlineCodec } from "@tau/editor/extensions/underline/markdown";
import { createMarkdownProcessor } from "@tau/markdown";
import type { Descendant } from "slate";

const noteMarkdown = createMarkdownProcessor({
  codecs: [
    ...editorMarkdownCodecs,
    headerCodec,
    ...listMarkdownCodecs,
    blockquoteCodec,
    linkCodec,
    divideLineCodec,
    underlineCodec,
    codeBlockV2Codec,
  ],
  textCodecs: [textFormattingCodec],
});

export const markdownToNodes = (markdown: string): Descendant[] =>
  noteMarkdown.importFromMarkdown(markdown);
