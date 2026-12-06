-- 助理操作回执与撤销材料；请求身份在当前库内唯一。
CREATE TABLE IF NOT EXISTS task_assistant_operation (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  tool_name TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  request_json TEXT,
  conversation_key TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed','undone')),
  phase TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  result_json TEXT,
  error_json TEXT,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  undo_until INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_assistant_batch ON task_assistant_operation(batch_id, create_time);
CREATE INDEX IF NOT EXISTS idx_task_assistant_status ON task_assistant_operation(status, update_time);
CREATE INDEX IF NOT EXISTS idx_task_assistant_expiry ON task_assistant_operation(undo_until);

-- 一份操作对正文只持有一个保留引用，释放时经过内容层。
CREATE TABLE IF NOT EXISTS task_assistant_content_pin (
  operation_id TEXT NOT NULL,
  content_id INTEGER NOT NULL,
  content_created_at INTEGER NOT NULL,
  PRIMARY KEY(operation_id, content_id)
);

CREATE TABLE IF NOT EXISTS doc_task_calendar_link (
  calendar_event_id INTEGER PRIMARY KEY,
  content_id INTEGER NOT NULL,
  content_created_at INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  series_id TEXT,
  occurrence_date TEXT,
  create_time INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_doc_task_calendar_source ON doc_task_calendar_link(content_id, task_id);

CREATE TABLE IF NOT EXISTS todo_recurrence_history (
  series_id TEXT PRIMARY KEY,
  todo_item_id INTEGER NOT NULL,
  todo_created_at INTEGER NOT NULL,
  effective_date TEXT NOT NULL,
  rule_json TEXT,
  create_time INTEGER NOT NULL,
  UNIQUE(todo_item_id, todo_created_at, effective_date)
);
CREATE INDEX IF NOT EXISTS idx_todo_recurrence_history_task ON todo_recurrence_history(todo_item_id, todo_created_at);

CREATE TABLE IF NOT EXISTS todo_occurrence_override (
  todo_item_id INTEGER NOT NULL,
  todo_created_at INTEGER NOT NULL,
  series_id TEXT NOT NULL,
  occurrence_date TEXT NOT NULL,
  state_json TEXT NOT NULL,
  update_time INTEGER NOT NULL,
  PRIMARY KEY(todo_item_id, todo_created_at, series_id, occurrence_date)
);

CREATE TABLE IF NOT EXISTS todo_schedule_occurrence (
  calendar_event_id INTEGER PRIMARY KEY,
  series_id TEXT NOT NULL,
  occurrence_date TEXT NOT NULL
);

-- 提醒：owner_type = 'todo' 时只存首个之外的追加提醒（首个仍在 todo_item.remind_before），
-- 'event' 时存日程的全部提醒；offset_ms = 基准时刻 - 提醒时刻（全天日程基准为当天零点）。
CREATE TABLE IF NOT EXISTS item_reminder (
  owner_type TEXT NOT NULL CHECK(owner_type IN ('todo','event')),
  owner_id INTEGER NOT NULL,
  offset_ms INTEGER NOT NULL,
  PRIMARY KEY(owner_type, owner_id, offset_ms)
) WITHOUT ROWID;
-- 只认 remind_before 的写入方改动首个提醒时，追加提醒随之失效，保持「单值写入 = 只剩一个提醒」。
CREATE TRIGGER IF NOT EXISTS trg_item_reminder_todo_reset
AFTER UPDATE OF remind_before ON todo_item
WHEN OLD.remind_before IS NOT NEW.remind_before
BEGIN
  DELETE FROM item_reminder WHERE owner_type = 'todo' AND owner_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_item_reminder_todo_delete
AFTER DELETE ON todo_item
BEGIN
  DELETE FROM item_reminder WHERE owner_type = 'todo' AND owner_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_item_reminder_event_delete
AFTER DELETE ON calendar_event
BEGIN
  DELETE FROM item_reminder WHERE owner_type = 'event' AND owner_id = OLD.id;
END;

-- 日程原生重复规则（每条主日程最多 1 条规则；weekdays / month_weekday 遵循 0=周日..6=周六）。
CREATE TABLE IF NOT EXISTS calendar_event_recurrence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK(type IN ('daily','weekdays','weekly','monthly','yearly')),
  interval INTEGER NOT NULL DEFAULT 1 CHECK(interval >= 1),
  weekdays TEXT,
  month_day INTEGER,
  month_nth INTEGER,
  month_weekday INTEGER,
  year_month INTEGER,
  year_day INTEGER,
  end_date INTEGER,
  max_occurrences INTEGER,
  exclude_holidays INTEGER NOT NULL DEFAULT 0 CHECK(exclude_holidays IN (0,1)),
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

-- 日程重复单次例外（仅此日程删除，或编辑后拆出独立 override_event_id）。
CREATE TABLE IF NOT EXISTS calendar_event_exception (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  occurrence_date INTEGER NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK(is_deleted IN (0,1)),
  override_event_id INTEGER,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  UNIQUE(event_id, occurrence_date)
);

-- 日程关联多笔记（对称 todo_note_link，业务层经 ContentTable 维护 ref_count）。
CREATE TABLE IF NOT EXISTS calendar_event_note_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  content_id INTEGER NOT NULL,
  title TEXT,
  type TEXT,
  sort_index INTEGER NOT NULL DEFAULT 0,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

-- 提醒投递与推迟状态（持久化去重 + Snooze）。
CREATE TABLE IF NOT EXISTS reminder_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reminder_key TEXT NOT NULL UNIQUE,
  owner_type TEXT NOT NULL CHECK(owner_type IN ('todo','event')),
  owner_id INTEGER NOT NULL,
  occurrence_date INTEGER,
  status TEXT NOT NULL CHECK(status IN ('delivered','snoozed','dismissed')),
  snooze_until INTEGER,
  fired_at INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

DROP TRIGGER IF EXISTS trg_calendar_event_recurrence_cleanup;
CREATE TRIGGER IF NOT EXISTS trg_calendar_event_recurrence_cleanup
AFTER DELETE ON calendar_event
BEGIN
  DELETE FROM calendar_event_recurrence WHERE event_id = OLD.id;
  DELETE FROM calendar_event_exception WHERE event_id = OLD.id;
  UPDATE calendar_event_exception SET is_deleted = 1, override_event_id = NULL,
    update_time = MAX(update_time + 1, OLD.update_time)
    WHERE override_event_id = OLD.id;
  DELETE FROM reminder_delivery WHERE owner_type = 'event' AND owner_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_todo_reminder_delivery_cleanup
AFTER DELETE ON todo_item
BEGIN
  DELETE FROM reminder_delivery WHERE owner_type = 'todo' AND owner_id = OLD.id;
END;

-- 文档待办提醒使用正文身份键，不冒用独立待办的 owner_id。
CREATE TABLE IF NOT EXISTS document_reminder_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reminder_key TEXT NOT NULL UNIQUE,
  owner_type TEXT NOT NULL CHECK(owner_type = 'document'),
  owner_id INTEGER NOT NULL,
  occurrence_date INTEGER,
  status TEXT NOT NULL CHECK(status IN ('delivered','snoozed','dismissed')),
  snooze_until INTEGER,
  fired_at INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS trg_document_reminder_delivery_cleanup
AFTER DELETE ON contents
BEGIN
  DELETE FROM document_reminder_delivery WHERE owner_id = OLD.id;
END;
