-- 反馈回复通道：内部状态增加 waiting_user，另存反馈者可见的状态与变化时间；回复可带附件。
-- 重建 app_feedback 以扩展 CHECK，附件表先快照再按新结构恢复，保留全部已有反馈与附件。
CREATE TABLE app_feedback_next (
  id TEXT PRIMARY KEY,
  visitor_id TEXT NOT NULL REFERENCES visitors(id),
  client_request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('bug','idea','other')),
  message TEXT NOT NULL,
  contact TEXT,
  context_json TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','doing','waiting_user','done','ignored')),
  note TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  public_status TEXT NOT NULL DEFAULT 'received' CHECK(public_status IN ('received','doing','waiting_user','done')),
  public_updated_at TEXT NOT NULL,
  UNIQUE(visitor_id,client_request_id)
);
INSERT INTO app_feedback_next
  SELECT id,visitor_id,client_request_id,kind,message,contact,context_json,status,note,revision,created_at,updated_at,
    CASE status WHEN 'doing' THEN 'doing' WHEN 'done' THEN 'done' ELSE 'received' END,
    created_at
  FROM app_feedback;
CREATE TABLE app_feedback_attachments_snapshot AS SELECT * FROM app_feedback_attachments;
DROP TABLE app_feedback_attachments;
DROP TABLE app_feedback;
ALTER TABLE app_feedback_next RENAME TO app_feedback;
CREATE INDEX app_feedback_page ON app_feedback(status,created_at DESC,id DESC);
CREATE INDEX app_feedback_time ON app_feedback(created_at DESC,id DESC);
CREATE INDEX app_feedback_visitor ON app_feedback(visitor_id,created_at);
CREATE INDEX app_feedback_visitor_public ON app_feedback(visitor_id,public_updated_at);

CREATE TABLE app_feedback_replies (
  id TEXT PRIMARY KEY,
  feedback_id TEXT NOT NULL REFERENCES app_feedback(id) ON DELETE CASCADE,
  author TEXT NOT NULL CHECK(author IN ('staff','user')),
  body TEXT NOT NULL,
  requests_json TEXT NOT NULL DEFAULT '[]',
  client_request_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(feedback_id,author,client_request_id)
);
CREATE INDEX app_feedback_replies_feedback ON app_feedback_replies(feedback_id,created_at,id);

CREATE TABLE app_feedback_attachments (
  id TEXT PRIMARY KEY,
  feedback_id TEXT NOT NULL REFERENCES app_feedback(id) ON DELETE CASCADE,
  reply_id TEXT REFERENCES app_feedback_replies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('image','log','perf')),
  object_key TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  position INTEGER NOT NULL
);
INSERT INTO app_feedback_attachments(id,feedback_id,reply_id,kind,object_key,mime,size,position)
  SELECT id,feedback_id,NULL,kind,object_key,mime,size,position FROM app_feedback_attachments_snapshot;
DROP TABLE app_feedback_attachments_snapshot;
CREATE INDEX app_feedback_attachments_feedback ON app_feedback_attachments(feedback_id,position);
CREATE INDEX app_feedback_attachments_reply ON app_feedback_attachments(reply_id,position);
