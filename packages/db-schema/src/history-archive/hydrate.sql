UPDATE content_history_versions AS v SET (payload,payload_codec)=(
  SELECT p.state,'raw' FROM temp.history_input n JOIN temp.history_payload p USING(document_id,sequence)
  WHERE n.document_id=v.document_id AND n.version_key=v.version_key
)
WHERE v.document_id=@document AND v.payload IS NULL AND v.version_key IN (SELECT version_key FROM needed)
  AND EXISTS(SELECT 1 FROM temp.history_input n WHERE n.document_id=v.document_id AND n.version_key=v.version_key);
