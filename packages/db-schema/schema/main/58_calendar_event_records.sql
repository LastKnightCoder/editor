-- 用户安排及已完成番茄钟保留日程事实；待办窗口标记只在本机物化。
CREATE TABLE IF NOT EXISTS calendar_event_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  calendar_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  detail_content_id INTEGER DEFAULT 0,
  start_date INTEGER NOT NULL,
  end_date INTEGER,
  start_time INTEGER,
  end_time INTEGER,
  color TEXT,
  all_day INTEGER DEFAULT 0,
  todo_item_id INTEGER,
  start_utc_ms INTEGER,
  end_utc_ms INTEGER,
  start_time_zone TEXT,
  end_time_zone TEXT,
  location TEXT
);
CREATE TABLE IF NOT EXISTS calendar_event_origins (
  calendar_event_id INTEGER PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('manual','todo','pomodoro','legacy'))
);

CREATE TRIGGER IF NOT EXISTS trg_calendar_records_insert
AFTER INSERT ON calendar_event
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  INSERT OR IGNORE INTO calendar_event_origins(calendar_event_id,kind)
  VALUES(NEW.id,CASE WHEN EXISTS(SELECT 1 FROM todo_calendar_mapping WHERE calendar_event_id=NEW.id)
    OR EXISTS(SELECT 1 FROM pomodoro_calendar_mapping WHERE calendar_event_id=NEW.id) THEN 'legacy' ELSE 'manual' END);
  INSERT INTO calendar_event_records
    (id,create_time,update_time,calendar_id,title,detail_content_id,start_date,end_date,start_time,end_time,color,all_day,todo_item_id,start_utc_ms,end_utc_ms,start_time_zone,end_time_zone,location)
  SELECT NEW.id,NEW.create_time,NEW.update_time,NEW.calendar_id,NEW.title,NEW.detail_content_id,NEW.start_date,NEW.end_date,NEW.start_time,NEW.end_time,NEW.color,NEW.all_day,NEW.todo_item_id,NEW.start_utc_ms,NEW.end_utc_ms,NEW.start_time_zone,NEW.end_time_zone,NEW.location
  WHERE (SELECT kind FROM calendar_event_origins WHERE calendar_event_id=NEW.id) IN ('manual','pomodoro','legacy')
  ON CONFLICT(id) DO UPDATE SET
    create_time=excluded.create_time,update_time=excluded.update_time,calendar_id=excluded.calendar_id,title=excluded.title,
    detail_content_id=excluded.detail_content_id,start_date=excluded.start_date,end_date=excluded.end_date,
    start_time=excluded.start_time,end_time=excluded.end_time,color=excluded.color,all_day=excluded.all_day,
    todo_item_id=excluded.todo_item_id,start_utc_ms=excluded.start_utc_ms,end_utc_ms=excluded.end_utc_ms,
    start_time_zone=excluded.start_time_zone,end_time_zone=excluded.end_time_zone,location=excluded.location
  WHERE calendar_event_records.create_time IS NOT excluded.create_time OR calendar_event_records.update_time IS NOT excluded.update_time
    OR calendar_event_records.calendar_id IS NOT excluded.calendar_id OR calendar_event_records.title IS NOT excluded.title
    OR calendar_event_records.detail_content_id IS NOT excluded.detail_content_id OR calendar_event_records.start_date IS NOT excluded.start_date
    OR calendar_event_records.end_date IS NOT excluded.end_date OR calendar_event_records.start_time IS NOT excluded.start_time
    OR calendar_event_records.end_time IS NOT excluded.end_time OR calendar_event_records.color IS NOT excluded.color
    OR calendar_event_records.all_day IS NOT excluded.all_day OR calendar_event_records.todo_item_id IS NOT excluded.todo_item_id
    OR calendar_event_records.start_utc_ms IS NOT excluded.start_utc_ms OR calendar_event_records.end_utc_ms IS NOT excluded.end_utc_ms
    OR calendar_event_records.start_time_zone IS NOT excluded.start_time_zone OR calendar_event_records.end_time_zone IS NOT excluded.end_time_zone OR calendar_event_records.location IS NOT excluded.location;
END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_records_update
AFTER UPDATE ON calendar_event
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
  AND (SELECT kind FROM calendar_event_origins WHERE calendar_event_id=NEW.id) IN ('manual','pomodoro','legacy')
  AND NOT EXISTS(SELECT 1 FROM pomodoro_calendar_mapping m JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id WHERE m.calendar_event_id=NEW.id AND s.calendar_plan IS NOT NULL)
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM calendar_event_records WHERE id=NEW.id)
    THEN RAISE(ABORT,'calendar canonical record missing; preserve input and recover') END;
  UPDATE calendar_event_records SET
    create_time=NEW.create_time,update_time=NEW.update_time,calendar_id=NEW.calendar_id,title=NEW.title,
    detail_content_id=NEW.detail_content_id,start_date=NEW.start_date,end_date=NEW.end_date,
    start_time=NEW.start_time,end_time=NEW.end_time,color=NEW.color,all_day=NEW.all_day,
    todo_item_id=NEW.todo_item_id,start_utc_ms=NEW.start_utc_ms,end_utc_ms=NEW.end_utc_ms,
    start_time_zone=NEW.start_time_zone,end_time_zone=NEW.end_time_zone,location=NEW.location
  WHERE id=NEW.id AND (create_time IS NOT NEW.create_time OR update_time IS NOT NEW.update_time
    OR calendar_id IS NOT NEW.calendar_id OR title IS NOT NEW.title OR detail_content_id IS NOT NEW.detail_content_id
    OR start_date IS NOT NEW.start_date OR end_date IS NOT NEW.end_date OR start_time IS NOT NEW.start_time
    OR end_time IS NOT NEW.end_time OR color IS NOT NEW.color OR all_day IS NOT NEW.all_day
    OR todo_item_id IS NOT NEW.todo_item_id OR start_utc_ms IS NOT NEW.start_utc_ms OR end_utc_ms IS NOT NEW.end_utc_ms
    OR start_time_zone IS NOT NEW.start_time_zone OR end_time_zone IS NOT NEW.end_time_zone OR location IS NOT NEW.location);
END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_records_plan_metadata
AFTER UPDATE ON calendar_event
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
 AND EXISTS(SELECT 1 FROM pomodoro_calendar_mapping m JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id WHERE m.calendar_event_id=NEW.id AND s.calendar_plan IS NOT NULL)
BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM calendar_event_records WHERE id=NEW.id)
    THEN RAISE(ABORT,'calendar canonical record missing; preserve input and recover') END;
  UPDATE calendar_event_records SET create_time=NEW.create_time,update_time=NEW.update_time,calendar_id=NEW.calendar_id,
    title=NEW.title,detail_content_id=NEW.detail_content_id,color=NEW.color,todo_item_id=NEW.todo_item_id,location=NEW.location
    WHERE id=NEW.id AND (create_time IS NOT NEW.create_time OR update_time IS NOT NEW.update_time OR calendar_id IS NOT NEW.calendar_id
      OR title IS NOT NEW.title OR detail_content_id IS NOT NEW.detail_content_id OR color IS NOT NEW.color OR todo_item_id IS NOT NEW.todo_item_id OR location IS NOT NEW.location);
END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_records_plan_time_guard
BEFORE UPDATE ON calendar_event
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
 AND (OLD.start_date,OLD.end_date,OLD.start_time,OLD.end_time,OLD.all_day,OLD.start_utc_ms,OLD.end_utc_ms,OLD.start_time_zone,OLD.end_time_zone)
 IS NOT (NEW.start_date,NEW.end_date,NEW.start_time,NEW.end_time,NEW.all_day,NEW.start_utc_ms,NEW.end_utc_ms,NEW.start_time_zone,NEW.end_time_zone)
 AND EXISTS(SELECT 1 FROM pomodoro_calendar_mapping m JOIN pomodoro_sessions s ON s.id=m.pomodoro_session_id WHERE m.calendar_event_id=NEW.id AND s.calendar_plan IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'pomodoro timeline must be changed through its session'); END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_records_delete
BEFORE DELETE ON calendar_event
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  DELETE FROM calendar_event_records WHERE id=OLD.id;
  DELETE FROM calendar_event_origins WHERE calendar_event_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_calendar_todo_record_guard
BEFORE INSERT ON todo_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
 AND (EXISTS(SELECT 1 FROM replica_identity WHERE table_name='calendar_event_records'
   AND local_key=json_array(json_object('kind','integer','value',CAST(NEW.calendar_event_id AS TEXT))))
   OR EXISTS(SELECT 1 FROM calendar_event_origins WHERE calendar_event_id=NEW.calendar_event_id AND kind='pomodoro'))
BEGIN SELECT RAISE(ABORT,'published manual calendar event cannot become a marker'); END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_todo_record_update_guard
BEFORE UPDATE OF calendar_event_id ON todo_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
 AND OLD.calendar_event_id IS NOT NEW.calendar_event_id
 AND (EXISTS(SELECT 1 FROM replica_identity WHERE table_name='calendar_event_records'
   AND local_key=json_array(json_object('kind','integer','value',CAST(NEW.calendar_event_id AS TEXT))))
   OR EXISTS(SELECT 1 FROM calendar_event_origins WHERE calendar_event_id=NEW.calendar_event_id AND kind='pomodoro'))
BEGIN SELECT RAISE(ABORT,'published manual calendar event cannot become a marker'); END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_todo_record_source
AFTER INSERT ON todo_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  UPDATE calendar_event_origins SET kind='todo' WHERE calendar_event_id=NEW.calendar_event_id AND kind='manual';
  DELETE FROM calendar_event_records WHERE id=NEW.calendar_event_id
    AND (SELECT kind FROM calendar_event_origins WHERE calendar_event_id=NEW.calendar_event_id)='todo';
END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_todo_record_update
AFTER UPDATE OF calendar_event_id ON todo_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  UPDATE calendar_event_origins SET kind='todo' WHERE calendar_event_id=NEW.calendar_event_id AND kind='manual';
  DELETE FROM calendar_event_records WHERE id=NEW.calendar_event_id
    AND (SELECT kind FROM calendar_event_origins WHERE calendar_event_id=NEW.calendar_event_id)='todo';
END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_pomodoro_record_guard
BEFORE INSERT ON pomodoro_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
 AND (EXISTS(SELECT 1 FROM replica_identity WHERE table_name='calendar_event_records'
   AND local_key=json_array(json_object('kind','integer','value',CAST(NEW.calendar_event_id AS TEXT))))
   OR EXISTS(SELECT 1 FROM calendar_event_origins WHERE calendar_event_id=NEW.calendar_event_id AND kind='todo'))
BEGIN SELECT RAISE(ABORT,'published manual calendar event cannot become a marker'); END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_pomodoro_record_update_guard
BEFORE UPDATE OF calendar_event_id ON pomodoro_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
 AND OLD.calendar_event_id IS NOT NEW.calendar_event_id
 AND (EXISTS(SELECT 1 FROM replica_identity WHERE table_name='calendar_event_records'
   AND local_key=json_array(json_object('kind','integer','value',CAST(NEW.calendar_event_id AS TEXT))))
   OR EXISTS(SELECT 1 FROM calendar_event_origins WHERE calendar_event_id=NEW.calendar_event_id AND kind='todo'))
BEGIN SELECT RAISE(ABORT,'published manual calendar event cannot become a marker'); END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_pomodoro_record_source
AFTER INSERT ON pomodoro_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  UPDATE calendar_event_origins SET kind='pomodoro' WHERE calendar_event_id=NEW.calendar_event_id AND kind='manual';
END;
CREATE TRIGGER IF NOT EXISTS trg_calendar_pomodoro_record_update
AFTER UPDATE OF calendar_event_id ON pomodoro_calendar_mapping
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  UPDATE calendar_event_origins SET kind='pomodoro' WHERE calendar_event_id=NEW.calendar_event_id AND kind='manual';
END;
