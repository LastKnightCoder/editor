-- 公开分享服务：空间、设备授权、分享修订、对象持有、发布任务、运营处置与回收。
-- 时间统一为毫秒时间戳；用量不存计数器，均由 objects × holdings × publishes 派生。

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  restricted INTEGER NOT NULL DEFAULT 0 CHECK(restricted IN (0, 1)),
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

-- merged 为内部状态：合并后的源空间只保留跳转，对外不再出现。
CREATE TABLE spaces (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active', 'banned', 'merged')),
  merged_into TEXT,
  created_by_device TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 资料库来源到空间的唯一映射；合并后同一空间可有多个来源。
CREATE TABLE space_sources (
  source_id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  added_at INTEGER NOT NULL
);
CREATE INDEX space_sources_space ON space_sources(space_id);

CREATE TABLE grants (
  space_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  granted_by_device TEXT,
  revoked_at INTEGER,
  PRIMARY KEY(space_id, device_id)
);
CREATE INDEX grants_device ON grants(device_id);

CREATE TABLE pairings (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  code TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending', 'approved', 'rejected', 'expired')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by_device TEXT
);
CREATE INDEX pairings_space ON pairings(space_id, state, created_at);

-- 作者状态与运营状态分列，任一方的动作不改写另一方。
CREATE TABLE shares (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK(content_type IN ('doc', 'article', 'card')),
  title TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  current_revision_id TEXT,
  author_state TEXT NOT NULL DEFAULT 'active' CHECK(author_state IN ('active', 'cancelled')),
  cancelled_at INTEGER,
  cancelled_objects TEXT,
  moderation_state TEXT NOT NULL DEFAULT 'allowed' CHECK(moderation_state IN ('allowed', 'disabled')),
  moderation_reason TEXT,
  moderation_at INTEGER,
  created_at INTEGER NOT NULL,
  published_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by_device TEXT NOT NULL,
  updated_by_device TEXT NOT NULL
);
CREATE UNIQUE INDEX shares_active_source ON shares(source_kind, source_id, entity_id) WHERE author_state = 'active';
CREATE INDEX shares_space ON shares(space_id, created_at, id);
CREATE INDEX shares_updated ON shares(updated_at, id);

-- 修订：current 为公开版本，retained 为上一版（只保留快照，到期释放）。
CREATE TABLE revisions (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  snapshot_object_id TEXT NOT NULL,
  snapshot_sha256 TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('current', 'retained', 'released')),
  retain_until INTEGER,
  created_at INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  UNIQUE(share_id, number)
);
CREATE UNIQUE INDEX revisions_current ON revisions(share_id) WHERE state = 'current';
CREATE INDEX revisions_retained ON revisions(state, retain_until);

-- 空间内按摘要去重的对象；r2_key 每次（重新）上传都换新，generation 防止旧回收任务误删新对象。
CREATE TABLE objects (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('snapshot', 'image', 'style', 'plugin')),
  r2_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending', 'stored', 'reclaiming', 'deleting')),
  generation INTEGER NOT NULL DEFAULT 1,
  reclaim_after INTEGER,
  claimed_at INTEGER,
  created_at INTEGER NOT NULL,
  verified_at INTEGER,
  UNIQUE(space_id, sha256)
);
CREATE INDEX objects_reclaim ON objects(state, reclaim_after);

-- 持有关系：revision 当前版本、retained 上一版快照、publish 进行中发布、review 运营复核保留。
CREATE TABLE holdings (
  object_id TEXT NOT NULL,
  holder_kind TEXT NOT NULL CHECK(holder_kind IN ('revision', 'retained', 'publish', 'review')),
  holder_id TEXT NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY(object_id, holder_kind, holder_id)
);
CREATE INDEX holdings_holder ON holdings(holder_kind, holder_id);

CREATE TABLE publishes (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  space_id TEXT NOT NULL,
  share_id TEXT NOT NULL,
  is_new INTEGER NOT NULL CHECK(is_new IN (0, 1)),
  base_revision INTEGER,
  device_id TEXT NOT NULL,
  request_json TEXT NOT NULL,
  declared_json TEXT NOT NULL,
  declared_shas TEXT NOT NULL,
  plugins_json TEXT NOT NULL,
  reserved_bytes INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending', 'committed', 'failed', 'expired', 'cancelled')),
  receipt_json TEXT,
  error_json TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE UNIQUE INDEX publishes_pending_space ON publishes(space_id) WHERE state = 'pending';
CREATE INDEX publishes_expiry ON publishes(state, expires_at);

-- 中心发行的派生产物（不计入用户额度）；同一发行重复处理得到同一记录。
CREATE TABLE center_artifacts (
  plugin_id TEXT NOT NULL,
  version TEXT NOT NULL,
  main_sha256 TEXT NOT NULL,
  release_sha256 TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  files_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(plugin_id, version, main_sha256)
);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('copyright', 'illegal', 'spam', 'other')),
  note TEXT,
  contact TEXT,
  state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'resolved', 'dismissed')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX reports_share ON reports(share_id, state);
CREATE INDEX reports_state ON reports(state, created_at);

CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  actor_github_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT
);
CREATE INDEX audit_target ON audit(target, at);
CREATE INDEX audit_at ON audit(at, id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO settings(key, value, updated_at) VALUES ('uploads_paused', '0', 0);

CREATE TABLE rate_counters (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE merges (
  operation_id TEXT PRIMARY KEY,
  source_space_id TEXT NOT NULL,
  target_space_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- D1 batch 内的条件断言：插入 NULL 触发 NOT NULL 约束使整个批次回滚。
CREATE TABLE batch_guards (
  id TEXT PRIMARY KEY,
  ok INTEGER NOT NULL
);
