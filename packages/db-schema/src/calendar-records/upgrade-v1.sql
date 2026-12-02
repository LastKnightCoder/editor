-- v1 将番茄钟当作缓存；保留实际历史快照，归属交给首次准备证明。
UPDATE calendar_event_origins SET kind='legacy' WHERE kind='pomodoro';
INSERT INTO calendar_event_records
  (id,create_time,update_time,calendar_id,title,detail_content_id,start_date,end_date,start_time,end_time,color,all_day,todo_item_id,start_utc_ms,end_utc_ms,start_time_zone,end_time_zone,location)
SELECT e.id,e.create_time,e.update_time,e.calendar_id,e.title,e.detail_content_id,e.start_date,e.end_date,e.start_time,e.end_time,e.color,e.all_day,e.todo_item_id,e.start_utc_ms,e.end_utc_ms,e.start_time_zone,e.end_time_zone,e.location
FROM calendar_event e JOIN calendar_event_origins o ON o.calendar_event_id=e.id
WHERE o.kind='legacy' AND NOT EXISTS(SELECT 1 FROM calendar_event_records r WHERE r.id=e.id);
