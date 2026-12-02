WITH RECURSIVE system_groups(id) AS (
  SELECT id FROM calendar_group WHERE is_system=1
  UNION SELECT g.id FROM calendar_group g JOIN system_groups p ON g.parent_group_id=p.id
)
INSERT OR IGNORE INTO calendar_event_origins(calendar_event_id,kind)
SELECT e.id,CASE WHEN EXISTS(SELECT 1 FROM todo_calendar_mapping m WHERE m.calendar_event_id=e.id)
  OR EXISTS(SELECT 1 FROM pomodoro_calendar_mapping m WHERE m.calendar_event_id=e.id)
  OR EXISTS(SELECT 1 FROM calendar c WHERE c.id=e.calendar_id AND
    (c.system_key IN('todo:deadline','todo:recurring','pomodoro:calendar') OR c.group_id IN(SELECT id FROM system_groups)))
  THEN 'legacy' ELSE 'manual' END FROM calendar_event e;
INSERT INTO calendar_event_records
  (id,create_time,update_time,calendar_id,title,detail_content_id,start_date,end_date,start_time,end_time,color,all_day,todo_item_id,start_utc_ms,end_utc_ms,start_time_zone,end_time_zone,location)
SELECT e.id,e.create_time,e.update_time,e.calendar_id,e.title,e.detail_content_id,e.start_date,e.end_date,e.start_time,e.end_time,e.color,e.all_day,e.todo_item_id,e.start_utc_ms,e.end_utc_ms,e.start_time_zone,e.end_time_zone,e.location
FROM calendar_event e JOIN calendar_event_origins o ON o.calendar_event_id=e.id
WHERE o.kind IN ('manual','legacy') AND NOT EXISTS(SELECT 1 FROM calendar_event_records r WHERE r.id=e.id);
