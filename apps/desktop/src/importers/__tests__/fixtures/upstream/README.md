# Published import fixtures

These files come from `obsidianmd/obsidian-importer` at commit `fa9444a188459f227b07ec121ad03d26bd6b301a`, under the adjacent MIT license.

- `image-size.enex`, `test-file-with-many-dots.enex`, `test-task-lists.enex`, `code-block-indentation.enex`: `tests/evernote/`.
- `test-table.enex`: `tests/evernote/yarle/`.
- `tables.html`, `embeds.html`: `tests/html/`.
- `example.textpack`: `tests/textbundle/`.
- `notion-testspace.zip`: `tests/notion/`.

They exercise source application exports rather than generated copies of the conversion implementation. Expected semantics are asserted independently in the importer tests.

- `keep/`: the original JSON exports and invalid-input fixtures from `tests/keep/`; attachment bytes are not included upstream and are supplied explicitly by tests when resource copying is exercised.

- `bear/`: four original `.bear2bk` exports from `tests/bear/`, including archived/trashed/encrypted notes, original image bytes, Markdown constructs and multilingual tags.

- `tomboy/`: twelve original `.note` XML exports from `tests/tomboy/`, with original namespace, timestamps, lists, formatting, tags and internal note links.
