SELECT 'op:content-intent:'||intent_id AS version_key,
  json_object('operationId','content-intent:'||intent_id,
    'actorId',COALESCE(json_extract(payload,'$.actor.actorId'),'local'),
    'actorName',COALESCE(json_extract(payload,'$.actor.actorName'),'本机'),
    'source',COALESCE(json_extract(payload,'$.actor.source'),CASE kind WHEN 'title' THEN '标题写入' ELSE '快照写入' END),
    'time',COALESCE(json_extract(payload,'$.time'),0),
    'kind','edit','sealed',json('true'),
    'sourceRevision',json_extract(payload,'$.after.revision'),
    'stateHash',?3) AS metadata
FROM content_document_intents WHERE content_id=?1 AND intent_id=?2;
