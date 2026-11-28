CREATE TABLE IF NOT EXISTS history_cache.library_history_backup (
  cache_id TEXT NOT NULL, sequence INTEGER NOT NULL, version_key TEXT NOT NULL,
  previous_key TEXT,target_key TEXT,checkpoint INTEGER NOT NULL,metadata TEXT NOT NULL,state BLOB,
  payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1')),
  retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)),
  PRIMARY KEY(cache_id,version_key)
);
