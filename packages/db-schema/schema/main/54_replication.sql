-- 复制元数据仅在宿主显式启用后初始化；不作为跨设备用户事实复制。
CREATE TABLE IF NOT EXISTS replica_state (
  id TEXT PRIMARY KEY NOT NULL CHECK(id='main'),
  source_id TEXT NOT NULL,
  epoch TEXT NOT NULL,
  profile_hash TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  next_sequence INTEGER NOT NULL CHECK(next_sequence>=0),
  lamport INTEGER NOT NULL CHECK(lamport>=0),
  revision INTEGER NOT NULL CHECK(revision>=0),
  checkpoint BLOB NOT NULL,
  materialized BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS replica_identity (
  table_name TEXT NOT NULL,
  global_key TEXT NOT NULL,
  birth TEXT NOT NULL,
  local_key TEXT NOT NULL,
  PRIMARY KEY(table_name,global_key,birth),
  UNIQUE(table_name,local_key)
);
CREATE TABLE IF NOT EXISTS replica_events (
  id TEXT PRIMARY KEY NOT NULL,
  actor TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence>0),
  lamport INTEGER NOT NULL CHECK(lamport>0),
  payload BLOB NOT NULL,
  equivocated INTEGER NOT NULL DEFAULT 0 CHECK(equivocated IN (0,1)),
  UNIQUE(actor,sequence)
);
CREATE TABLE IF NOT EXISTS replica_inbox (
  encoding_id TEXT PRIMARY KEY NOT NULL,
  payload BLOB NOT NULL,
  event_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('received','known','incompatible','invalid')),
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_replica_inbox_event ON replica_inbox(event_id);
CREATE TABLE IF NOT EXISTS replica_outbox (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES replica_events(id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS replica_applications (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES replica_events(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('applied','waiting','conflict')),
  detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_replica_applications_status ON replica_applications(status,event_id);
CREATE TABLE IF NOT EXISTS replica_rows (
  row_key TEXT PRIMARY KEY NOT NULL,
  table_name TEXT NOT NULL,
  global_key TEXT NOT NULL,
  birth TEXT NOT NULL,
  baseline BLOB,
  materialized BLOB,
  CHECK(baseline IS NOT NULL OR materialized IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_replica_rows_entity ON replica_rows(table_name,global_key,birth);
CREATE INDEX IF NOT EXISTS idx_replica_inbox_status_event ON replica_inbox(status,event_id);
CREATE INDEX IF NOT EXISTS idx_replica_events_order ON replica_events(lamport,actor,sequence);
CREATE INDEX IF NOT EXISTS idx_replica_events_equivocated ON replica_events(id) WHERE equivocated=1;

CREATE TABLE IF NOT EXISTS replica_publications (
  id TEXT PRIMARY KEY NOT NULL,
  manifest TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS replica_publication_members (
  event_id TEXT PRIMARY KEY NOT NULL,
  publication_id TEXT NOT NULL REFERENCES replica_publications(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_replica_publication_members_group
  ON replica_publication_members(publication_id,event_id);

CREATE TABLE IF NOT EXISTS replica_publication_pending (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES replica_events(id) ON DELETE RESTRICT,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS replica_publication_links (
  event_id TEXT NOT NULL REFERENCES replica_publication_pending(event_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('scope','dependency')),
  link_key TEXT NOT NULL,
  PRIMARY KEY(event_id,kind,link_key)
);
CREATE INDEX IF NOT EXISTS idx_replica_publication_links_target
  ON replica_publication_links(kind,link_key,event_id);

CREATE TABLE IF NOT EXISTS replica_publication_disputes (
  manifest TEXT PRIMARY KEY NOT NULL
);

CREATE TABLE IF NOT EXISTS replica_install_context (
  id TEXT PRIMARY KEY NOT NULL CHECK(id='main'),
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN(0,1))
);
INSERT OR IGNORE INTO replica_install_context(id,active) VALUES('main',0);

-- 原生事务先耐久捕获，锁外转换前始终是本机原材料，不作为网络事件发布。
CREATE TABLE IF NOT EXISTS replica_capture_state (
  id TEXT PRIMARY KEY NOT NULL CHECK(id='main'),
  configuration TEXT NOT NULL CHECK(json_valid(configuration)),
  schema_cookie INTEGER NOT NULL CHECK(schema_cookie>=0)
);
CREATE TABLE IF NOT EXISTS replica_capture_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id TEXT NOT NULL UNIQUE,
  configuration TEXT NOT NULL CHECK(json_valid(configuration)),
  byte_length INTEGER NOT NULL CHECK(byte_length>=0),
  part_count INTEGER NOT NULL CHECK(part_count>=0),
  payload_hash TEXT NOT NULL CHECK(length(payload_hash)=64)
);
CREATE TABLE IF NOT EXISTS replica_capture_parts (
  batch_id INTEGER NOT NULL REFERENCES replica_capture_batches(id) ON DELETE CASCADE,
  part INTEGER NOT NULL CHECK(part>=0),
  bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 524288),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  PRIMARY KEY(batch_id,part)
);
