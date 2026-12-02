-- 只认旧代码已使用的系统层级；保留重复历史行及其全部引用，不按名字合并用户目录。
UPDATE calendar_group SET system_key='calendar:system'
WHERE system_key IS NULL AND id=(SELECT MIN(id) FROM calendar_group WHERE is_system=1 AND parent_group_id IS NULL)
AND NOT EXISTS(SELECT 1 FROM calendar_group WHERE system_key='calendar:system');
UPDATE calendar_group SET system_key='calendar:todos'
WHERE system_key IS NULL AND id=(SELECT MIN(child.id) FROM calendar_group child JOIN calendar_group root ON root.id=child.parent_group_id WHERE root.system_key='calendar:system' AND child.name='待办清单')
AND NOT EXISTS(SELECT 1 FROM calendar_group WHERE system_key='calendar:todos');
UPDATE calendar SET system_key='todo:deadline'
WHERE system_key IS NULL AND id=(SELECT MIN(c.id) FROM calendar c JOIN calendar_group g ON g.id=c.group_id WHERE g.system_key='calendar:todos' AND c.title='截止任务')
AND NOT EXISTS(SELECT 1 FROM calendar WHERE system_key='todo:deadline');
UPDATE calendar SET system_key='todo:recurring'
WHERE system_key IS NULL AND id=(SELECT MIN(c.id) FROM calendar c JOIN calendar_group g ON g.id=c.group_id WHERE g.system_key='calendar:todos' AND c.title='周期任务')
AND NOT EXISTS(SELECT 1 FROM calendar WHERE system_key='todo:recurring');
UPDATE calendar SET system_key='pomodoro:calendar'
WHERE system_key IS NULL AND id=(SELECT MIN(c.id) FROM calendar c JOIN calendar_group g ON g.id=c.group_id WHERE g.system_key='calendar:system' AND c.title='番茄钟')
AND NOT EXISTS(SELECT 1 FROM calendar WHERE system_key='pomodoro:calendar');
