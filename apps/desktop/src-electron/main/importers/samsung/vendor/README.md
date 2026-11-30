# Samsung Notes reader

`parse.ts` and `drawing.ts` are adapted from `obsidianmd/obsidian-importer`, commit
`fa9444a188459f227b07ec121ad03d26bd6b301a`, `src/formats/samsung-notes/`.
The upstream MIT license is preserved in LICENSE.

The reader exposes page ordering and individual page parsing so callers can
release one page before reading the next. Span, paragraph and drawing structure
budgets reject excessive input before unbounded structures are accumulated.
The drawing serializer reuses the attributed OneNote SVG serializer.
