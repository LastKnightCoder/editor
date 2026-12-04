export function nativeAnnotationFixture({
  readOnly = false,
  duplicate = false,
  comment = "Reviewer comment",
}: { readOnly?: boolean; duplicate?: boolean; comment?: string | null } = {}) {
  const text = "BT /F1 14 Tf 40 740 Td (hello world) Tj ET";
  return new TextEncoder().encode(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R/Annots[6 0 R 7 0 R 8 0 R${duplicate ? " 9 0 R" : ""}]>>endobj
4 0 obj<</Length ${text.length}>>stream
${text}
endstream
endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
6 0 obj<</Type/Annot/Subtype/Highlight/Rect[40 738 120 756]/QuadPoints[40 756 120 756 40 738 120 738]/C[1 1 0]${comment === null ? "" : `/Contents(${comment})`}${readOnly ? "/F 64" : ""}>>endobj
7 0 obj<</Type/Annot/Subtype/Square/Rect[150 600 250 650]/C[1 0 0]>>endobj
8 0 obj<</Type/Annot/Subtype/Text/Rect[250 650 270 670]/Contents(Sticky note)>>endobj
${duplicate ? "9 0 obj<</Type/Annot/Subtype/Highlight/Rect[40 738 120 756]/QuadPoints[40 756 120 756 40 738 120 738]/C[1 1 0]/Contents(Other comment)>>endobj" : ""}
trailer<</Root 1 0 R>>
%%EOF`);
}
