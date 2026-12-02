CREATE TABLE IF NOT EXISTS content_history_versions (
  id TEXT NOT NULL PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL DEFAULT -1 CHECK (sequence>=-1),
  version_key TEXT NOT NULL,
  previous_id TEXT REFERENCES content_history_versions(id) DEFERRABLE INITIALLY DEFERRED,
  target_id TEXT REFERENCES content_history_versions(id) DEFERRABLE INITIALLY DEFERRED,
  checkpoint INTEGER NOT NULL CHECK (checkpoint IN (0,1)),
  metadata TEXT NOT NULL,
  payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1') AND (payload_codec='raw' OR length(state)>=54)),
  state BLOB CHECK (length(state) BETWEEN 1 AND 8388608),
  retired INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0,1)),
  UNIQUE (document_id,version_key),
  CHECK (id=json_array(document_id,version_key)),
  CHECK (previous_id IS NULL OR (json_array_length(previous_id)=2 AND json_extract(previous_id,'$[0]')=document_id)),
  CHECK (target_id IS NULL OR (json_array_length(target_id)=2 AND json_extract(target_id,'$[0]')=document_id)),
  CHECK (json_extract(metadata,'$.kind')='baseline' OR previous_id IS NOT NULL),
  CHECK (state IS NOT NULL OR retired=1)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_content_history_sequence ON content_history_versions(document_id,sequence) WHERE sequence>=0;

CREATE TABLE IF NOT EXISTS content_document_history_receipts (
  content_id INTEGER NOT NULL PRIMARY KEY REFERENCES content_documents(content_id) ON DELETE CASCADE,
  state_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS content_history_resources (
  version_id TEXT NOT NULL PRIMARY KEY REFERENCES content_history_versions(id) ON DELETE CASCADE,
  data TEXT NOT NULL CHECK(json_valid(data))
);

CREATE TABLE IF NOT EXISTS content_history_retirements (
  version_id TEXT NOT NULL PRIMARY KEY,
  document_id TEXT NOT NULL,
  version_key TEXT NOT NULL,
  CHECK(version_id=json_array(document_id,version_key))
);
CREATE INDEX IF NOT EXISTS idx_content_history_retirements_document ON content_history_retirements(document_id);
