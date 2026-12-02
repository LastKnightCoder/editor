INSERT OR IGNORE INTO history_cache.library_history_retirement_backup(cache_id,version_key)
SELECT d.cache_id,r.version_key FROM temp.history_documents d JOIN content_history_retirements r USING(document_id);
