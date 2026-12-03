-- 扩展终态并保留提交、反馈、审核及发行的外键；D1 在事务内执行迁移。
PRAGMA defer_foreign_keys=ON;
CREATE TABLE submissions_next (
  id TEXT PRIMARY KEY, publisher_id TEXT NOT NULL REFERENCES publishers(id),
  client_request_id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending_review','changes_requested','rejected','approved','superseded')),
  package_upload_id TEXT REFERENCES uploads(id), content_json TEXT,
  repository TEXT NOT NULL DEFAULT '', source_commit TEXT, repository_id TEXT,
  plugin_id TEXT, plugin_version TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, submitted_at TEXT,
  superseded_by TEXT REFERENCES submissions(id),
  CHECK((status='superseded')=(superseded_by IS NOT NULL)),
  CHECK(superseded_by IS NULL OR superseded_by<>id),
  UNIQUE(publisher_id,client_request_id)
);
INSERT INTO submissions_next
  SELECT id,publisher_id,client_request_id,revision,status,package_upload_id,content_json,
    repository,source_commit,repository_id,plugin_id,plugin_version,created_at,updated_at,submitted_at,NULL
  FROM submissions;
DROP TABLE submissions;
ALTER TABLE submissions_next RENAME TO submissions;
CREATE INDEX submissions_owner ON submissions(publisher_id,created_at,id);
CREATE UNIQUE INDEX submissions_pending_version ON submissions(plugin_id,plugin_version)
  WHERE status IN ('pending_review','changes_requested','approved','superseded');
CREATE INDEX submissions_plugin_status ON submissions(plugin_id,status);

-- 审核集合单独计版本，不让待审变化使公开目录缓存失效。
CREATE TABLE plugin_review_revisions (
  plugin_id TEXT PRIMARY KEY REFERENCES plugins(id),
  revision INTEGER NOT NULL
);
CREATE TRIGGER submission_review_insert AFTER INSERT ON submissions
WHEN NEW.plugin_id IS NOT NULL AND NEW.status IN ('pending_review','approved') BEGIN
  INSERT INTO plugin_review_revisions VALUES(NEW.plugin_id,1)
    ON CONFLICT(plugin_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER submission_review_update AFTER UPDATE OF status,plugin_id,plugin_version ON submissions
WHEN NEW.plugin_id IS NOT NULL AND (OLD.status IN ('pending_review','approved') OR NEW.status IN ('pending_review','approved')) BEGIN
  INSERT INTO plugin_review_revisions VALUES(NEW.plugin_id,1)
    ON CONFLICT(plugin_id) DO UPDATE SET revision=revision+1;
END;

-- 先核对真实外键，再清除重建旧表留下的延迟检查计数。
CREATE TABLE submission_migration_check (valid INTEGER CHECK(valid=1));
INSERT INTO submission_migration_check SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check);
DROP TABLE submission_migration_check;
PRAGMA defer_foreign_keys=OFF;
