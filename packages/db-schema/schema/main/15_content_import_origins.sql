CREATE TABLE IF NOT EXISTS content_import_origins (
  content_id INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE,
  importer_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  created_at INTEGER,
  updated_at INTEGER,
  properties TEXT NOT NULL DEFAULT '{}'
);
