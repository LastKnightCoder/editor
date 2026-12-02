CREATE TABLE IF NOT EXISTS history_cache.library_history_retirement_backup (
  cache_id TEXT NOT NULL,
  version_key TEXT NOT NULL,
  PRIMARY KEY(cache_id,version_key)
);
