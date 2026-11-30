UPDATE content_history_versions SET payload=@payload,payload_codec='gzip-v1'
WHERE document_id=@document_id AND sequence=@sequence AND version_key=@version_key
  AND metadata=@metadata AND payload_codec='raw' AND payload=@before_payload
  AND COALESCE((SELECT json_array(source_id,baseline_id) FROM library_identity WHERE id=1),'null')=@library_identity;
