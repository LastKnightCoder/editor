-- 原生标量写入与协同检查点之间的耐久屏障；处理完成前不发布旧状态。
CREATE TABLE IF NOT EXISTS content_document_intents (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  intent_id TEXT NOT NULL UNIQUE,
  content_id INTEGER NOT NULL REFERENCES content_documents(content_id) ON DELETE CASCADE,
  base_hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_content_document_intents_content
  ON content_document_intents(content_id,sequence);
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_document_initial_intent
  ON content_document_intents(content_id) WHERE kind='initial';

CREATE TABLE IF NOT EXISTS content_document_cache_receipts (
  content_id INTEGER NOT NULL REFERENCES content_documents(content_id) ON DELETE CASCADE,
  cache_id TEXT NOT NULL,
  cache_revision TEXT NOT NULL,
  state_hash TEXT NOT NULL,
  PRIMARY KEY(content_id,cache_id)
);

CREATE TRIGGER IF NOT EXISTS content_initial_intent
BEFORE INSERT ON content_document_intents
WHEN NEW.kind IN ('title','snapshot')
 AND NOT EXISTS(SELECT 1 FROM content_document_states WHERE content_id=NEW.content_id)
 AND NOT EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial')
BEGIN
  SELECT RAISE(ABORT,'CONTENT_STATE_CONFLICT: 正文原检查点缺失，原数据已保留')
  WHERE EXISTS(SELECT 1 FROM content_documents WHERE content_id=NEW.content_id AND state_established=1)
    OR EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id);
  INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload)
  SELECT lower(hex(randomblob(16))),NEW.content_id,NEW.base_hash,'initial',
    CASE NEW.kind WHEN 'snapshot' THEN json_extract(NEW.payload,'$.initial') ELSE
      json_object('sourceId',l.source_id,'documentId',d.document_id,'revision',d.revision,
        'title',COALESCE(NULLIF((SELECT title FROM articles WHERE content_id=NEW.content_id ORDER BY id LIMIT 1),''),
          NULLIF((SELECT title FROM project_item WHERE content_id=NEW.content_id ORDER BY id LIMIT 1),''),
          CASE WHEN EXISTS(SELECT 1 FROM articles WHERE content_id=NEW.content_id UNION ALL
            SELECT 1 FROM project_item WHERE content_id=NEW.content_id) THEN '' ELSE NULL END),
        'content',json(c.content),'contracts',json((SELECT json_group_object(k.value,json(v.definition))
          FROM json_each(d.contract_ids) k JOIN content_contract_definitions v ON v.hash=k.value))) END
  FROM content_documents d JOIN content_snapshots c ON c.id=d.content_id JOIN library_identity l ON l.id=1
  WHERE d.content_id=NEW.content_id AND NEW.base_hash='initial:'||json_array(l.source_id,d.document_id);
  SELECT RAISE(ABORT,'CONTENT_STATE_CONFLICT: 正文初始化锚未保存')
  WHERE NOT EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial');
END;

CREATE TRIGGER IF NOT EXISTS content_article_title_intent
BEFORE UPDATE OF title ON articles
WHEN OLD.title IS NOT NEW.title AND OLD.content_id IS NEW.content_id
 AND COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0
 AND NOT EXISTS(SELECT 1 FROM collaboration_bindings WHERE content_id=NEW.content_id)
BEGIN
  SELECT RAISE(ABORT,'CONTENT_STATE_CONFLICT: 正文原检查点缺失，原数据已保留')
  WHERE (EXISTS(SELECT 1 FROM content_documents WHERE content_id=NEW.content_id AND state_established=1)
    OR (EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id)
      AND NOT EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial')))
    AND NOT EXISTS(SELECT 1 FROM content_document_states WHERE content_id=NEW.content_id);
  INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload)
  SELECT lower(hex(randomblob(16))),NEW.content_id,COALESCE(s.state_hash,'initial:'||json_array(l.source_id,d.document_id)),'title',
    json_object('before',OLD.title,'after',NEW.title,'time',NEW.update_time)
  FROM content_documents d JOIN library_identity l ON l.id=1 LEFT JOIN content_document_states s ON s.content_id=d.content_id
  WHERE d.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS content_project_title_intent
BEFORE UPDATE OF title ON project_item
WHEN OLD.title IS NOT NEW.title AND OLD.content_id IS NEW.content_id
 AND COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0
 AND NOT EXISTS(SELECT 1 FROM collaboration_bindings WHERE content_id=NEW.content_id)
BEGIN
  SELECT RAISE(ABORT,'CONTENT_STATE_CONFLICT: 正文原检查点缺失，原数据已保留')
  WHERE (EXISTS(SELECT 1 FROM content_documents WHERE content_id=NEW.content_id AND state_established=1)
    OR (EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id)
      AND NOT EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial')))
    AND NOT EXISTS(SELECT 1 FROM content_document_states WHERE content_id=NEW.content_id);
  INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload)
  SELECT lower(hex(randomblob(16))),NEW.content_id,COALESCE(s.state_hash,'initial:'||json_array(l.source_id,d.document_id)),'title',
    json_object('before',OLD.title,'after',NEW.title,'time',NEW.update_time)
  FROM content_documents d JOIN library_identity l ON l.id=1 LEFT JOIN content_document_states s ON s.content_id=d.content_id
  WHERE d.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS content_article_initial_title_intent
BEFORE INSERT ON articles
WHEN EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial')
 AND COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0
 AND NOT EXISTS(SELECT 1 FROM articles WHERE content_id=NEW.content_id UNION ALL SELECT 1 FROM project_item WHERE content_id=NEW.content_id)
 AND NOT EXISTS(SELECT 1 FROM collaboration_bindings WHERE content_id=NEW.content_id)
BEGIN
  INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload)
  SELECT lower(hex(randomblob(16))),NEW.content_id,base_hash,'title',json_object('before','','after',NEW.title,'time',NEW.update_time)
  FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial';
END;

CREATE TRIGGER IF NOT EXISTS content_project_initial_title_intent
BEFORE INSERT ON project_item
WHEN EXISTS(SELECT 1 FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial')
 AND COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0
 AND NOT EXISTS(SELECT 1 FROM articles WHERE content_id=NEW.content_id UNION ALL SELECT 1 FROM project_item WHERE content_id=NEW.content_id)
 AND NOT EXISTS(SELECT 1 FROM collaboration_bindings WHERE content_id=NEW.content_id)
BEGIN
  INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload)
  SELECT lower(hex(randomblob(16))),NEW.content_id,base_hash,'title',json_object('before','','after',NEW.title,'time',NEW.update_time)
  FROM content_document_intents WHERE content_id=NEW.content_id AND kind='initial';
END;
