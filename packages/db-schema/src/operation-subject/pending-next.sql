SELECT id,
 COALESCE(length(CAST(operation_time AS BLOB)),0)+COALESCE(length(CAST(operation_content_type AS BLOB)),0)
 +COALESCE(length(CAST(operation_action AS BLOB)),0)+COALESCE(length(CAST(operation_id AS BLOB)),0) AS bytes
FROM operation WHERE subject IS NULL AND id>?1 ORDER BY id LIMIT ?2
