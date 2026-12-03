/**
 * 会影响提醒排期的写命令：命令完成后通知排期器重排（排期器自行合并抖动）。
 * 正文保存与插件提交待办修改也会改变排期。
 */
const WRITE =
  /^(todo_(?!list|get)|calendar_event_(create|update|delete)|reminder_set$|plugin_tasks_write$|pomodoro_((start|pause|resume|stop)_session|skip_break|advance_phase)$|update_content$|create_database$|set_active_database$|sync_download_database$)/;
const POMODORO_LIVE_WRITE =
  /^(pomodoro_((start|pause|resume|stop)_session|skip_break|advance_phase)|create_database|set_active_database|sync_download_database)$/;

const listeners = new Set<() => void>();
const pomodoroLiveListeners = new Set<() => void>();

export function publishReminderChange() {
  for (const listener of listeners) listener();
}

export function notifyReminderSourceChanged(command: string) {
  if (WRITE.test(command)) publishReminderChange();
  if (POMODORO_LIVE_WRITE.test(command)) {
    for (const listener of pomodoroLiveListeners) listener();
  }
}

export function onReminderSourceChanged(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** 番茄会话状态变更或切库时立即通知，不经排期器的 1.5s 防抖 */
export function onPomodoroLiveSourceChanged(listener: () => void) {
  pomodoroLiveListeners.add(listener);
  return () => void pomodoroLiveListeners.delete(listener);
}
