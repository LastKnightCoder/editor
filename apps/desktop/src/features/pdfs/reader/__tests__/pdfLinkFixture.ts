import { localEngine } from "@embedpdf/engine/portable";
import { annotationPlugin } from "@embedpdf/react/annotation";
import { interactionPlugin } from "@embedpdf/react/interaction";
import { linkPlugin } from "@embedpdf/react/link";
import { createKernel } from "@embedpdf/react/runtime";
import { searchPlugin } from "@embedpdf/react/search";
import { selectionPlugin } from "@embedpdf/react/selection";
import { stagePlugin } from "@embedpdf/react/stage";

export async function openLinkPdf() {
  const engine = localEngine({ defaultFallbackFonts: false });
  const kernel = createKernel({
    engine,
    plugins: [
      interactionPlugin(),
      selectionPlugin(),
      annotationPlugin({ editable: false }),
      linkPlugin(),
      searchPlugin(),
      stagePlugin({
        zoom: { level: 1 },
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        responsive: [],
      }),
    ],
  });
  await kernel.start();
  const content =
    "BT /F1 14 Tf 72 800 Td (alpha beta gamma) Tj 0 -500 Td (target citation appears here) Tj ET";
  const bytes = new TextEncoder().encode(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 1000]/Resources<</Font<</F1 5 0 R>>>>/Contents 6 0 R/Annots[7 0 R 8 0 R 9 0 R 10 0 R]>>endobj
4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 1000]/Resources<</Font<</F1 5 0 R>>>>/Contents 6 0 R>>endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
6 0 obj<</Length ${content.length}>>stream
${content}
endstream
endobj
7 0 obj<</Type/Annot/Subtype/Link/Rect[72 795 190 820]/A<</S/URI/URI(https://example.com/paper)>>>>endobj
8 0 obj<</Type/Annot/Subtype/Link/Rect[200 795 240 820]/Dest[4 0 R/XYZ 72 300 null]>>endobj
9 0 obj<</Type/Annot/Subtype/Highlight/Rect[200 795 240 820]/QuadPoints[200 820 240 820 200 795 240 795]/C[1 1 0]>>endobj
10 0 obj<</Type/Annot/Subtype/Link/Rect[260 795 300 820]/A<</S/URI/URI(javascript:alert\(1\))>>>>endobj
trailer<</Root 1 0 R>>
%%EOF`);
  const { document } = await kernel.documents.open({ kind: "bytes", bytes });
  if (document.status !== "ready") throw new Error("PDF fixture did not open");
  return {
    engine,
    kernel,
    documentId: document.id,
    pages: kernel.documents.listPages(document.id),
    async close() {
      await kernel.destroy();
      await engine.destroy();
    },
  };
}
