package app.tauri.local_notify

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * 排期表与待处理动作都存 SharedPreferences：AlarmManager 闹钟重启即失效，
 * 开机广播据此重排；通知按钮在 App 未运行时点击，动作排队等 App 打开后由前端落库。
 */
object ReminderStore {
  private const val PREFS = "tau_local_notify"
  private const val KEY_ENTRIES = "entries"
  private const val KEY_ACTIONS = "actions"
  private const val KEY_SHOWN = "shown"
  private const val KEY_SNOOZE = "snooze_minutes"
  private const val KEY_CHANNELS = "ui_channels"
  private const val KEY_POMODORO_LIVE_UI = "pomodoro_live_ui"
  private const val SHOWN_LIMIT = 20
  const val CHANNEL_TODO = "tau_todo_reminders"
  const val CHANNEL_EVENT = "tau_event_reminders"
  const val CHANNEL_POMODORO = "tau_pomodoro"
  /** 进行中番茄的常驻实时横幅渠道（静默但锁屏可见，避免被折叠到静音区） */
  const val CHANNEL_POMODORO_LIVE = "tau_pomodoro_live"
  /** 不排期、立即发出的通知（反馈回复） */
  const val CHANNEL_INSTANT = "tau_instant"
  const val EXTRA_KEY = "tau_reminder_key"
  const val EXTRA_AT = "tau_reminder_at"
  const val EXTRA_ARMED_ELAPSED = "tau_reminder_armed_elapsed"
  const val EXTRA_ARMED_UPTIME = "tau_reminder_armed_uptime"
  const val EXTRA_ACTION = "tau_reminder_action"
  const val EXTRA_OWNER = "tau_reminder_owner"
  const val ACTION_TAP = "tap"
  const val ACTION_DONE = "done"
  const val ACTION_SNOOZE = "snooze"
  const val ACTION_ACK = "ack"

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** 「稍后提醒」间隔（分钟），由前端随排期写入；原生按钮在 App 未运行时也要用到 */
  fun snoozeMinutes(context: Context) = prefs(context).getInt(KEY_SNOOZE, 10)

  fun setSnoozeMinutes(context: Context, minutes: Int) {
    prefs(context).edit().putInt(KEY_SNOOZE, minutes.coerceIn(1, 120)).apply()
  }

  @Synchronized
  fun entries(context: Context): MutableMap<String, ReminderEntry> {
    val raw = prefs(context).getString(KEY_ENTRIES, "[]") ?: "[]"
    val result = LinkedHashMap<String, ReminderEntry>()
    try {
      val array = JSONArray(raw)
      for (i in 0 until array.length()) {
        val entry = ReminderEntry.fromJson(array.getJSONObject(i))
        result[entry.key] = entry
      }
    } catch (_: Exception) {
    }
    return result
  }

  @Synchronized
  fun save(context: Context, entries: Map<String, ReminderEntry>) {
    val array = JSONArray()
    entries.values.forEach { array.put(it.toJson()) }
    prefs(context).edit().putString(KEY_ENTRIES, array.toString()).apply()
  }

  /** 原子取出一条已到点排期，保证 AlarmReceiver 与前台服务到期兜底不会重复弹通知 */
  @Synchronized
  fun takeEntry(context: Context, key: String): ReminderEntry? {
    val map = entries(context)
    val entry = map.remove(key) ?: return null
    save(context, map)
    return entry
  }

  @Synchronized
  fun takeDuePomodoroEntries(context: Context, untilMs: Long): List<ReminderEntry> {
    val map = entries(context)
    val due = map.values.filter { it.kind == "pomodoro" && it.at <= untilMs }
    if (due.isEmpty()) return emptyList()
    due.forEach {
      map.remove(it.key)
      disarm(context, it.key)
    }
    save(context, map)
    return due
  }

  /** 仅替换排期表中的番茄条目，不影响待办与日程提醒 */
  @Synchronized
  fun replacePomodoroAlarms(context: Context, alarms: List<PomodoroLiveAlarm>, ui: PomodoroLiveUi) {
    val map = entries(context)
    val oldKeys = map.values.filter { it.kind == "pomodoro" }.map { it.key }
    oldKeys.forEach {
      map.remove(it)
      disarm(context, it)
    }
    val added = alarms.map { ui.formatAlarmEntry(it) }
    added.forEach { map[it.key] = it }
    save(context, map)
    added.forEach { arm(context, it) }
  }

  fun savePomodoroLiveUi(context: Context, raw: JSONObject?) {
    if (raw == null) return
    val normalized = PomodoroLiveUi.fromJson(raw)
    prefs(context).edit().putString(KEY_POMODORO_LIVE_UI, normalized.toJson().toString()).apply()
    ensurePomodoroLiveChannel(context, normalized.channelName, normalized.channelDescription)
  }

  fun loadPomodoroLiveUi(context: Context): PomodoroLiveUi {
    val raw = prefs(context).getString(KEY_POMODORO_LIVE_UI, null) ?: return PomodoroLiveUi()
    return try {
      PomodoroLiveUi.fromJson(JSONObject(raw))
    } catch (_: Exception) {
      PomodoroLiveUi()
    }
  }

  fun ensurePomodoroLiveChannel(context: Context, name: String, description: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java)
    val channel = manager.getNotificationChannel(CHANNEL_POMODORO_LIVE)
      ?: NotificationChannel(CHANNEL_POMODORO_LIVE, name, NotificationManager.IMPORTANCE_DEFAULT).apply {
        setSound(null, null)
        enableVibration(false)
        setShowBadge(false)
        lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      }
    channel.name = name
    channel.description = description
    manager.createNotificationChannel(channel)
  }

  /** 已送达的提醒留底（有上限）：通知按钮「稍后」需要原条目，进程可能已被回收 */
  @Synchronized
  fun remember(context: Context, entry: ReminderEntry) {
    val array = JSONArray(prefs(context).getString(KEY_SHOWN, "[]") ?: "[]")
    val kept = JSONArray()
    for (i in 0 until array.length()) {
      val item = array.getJSONObject(i)
      if (item.optString("key") != entry.key) kept.put(item)
    }
    kept.put(entry.toJson())
    val start = maxOf(0, kept.length() - SHOWN_LIMIT)
    val trimmed = JSONArray()
    for (i in start until kept.length()) trimmed.put(kept.getJSONObject(i))
    prefs(context).edit().putString(KEY_SHOWN, trimmed.toString()).apply()
  }

  @Synchronized
  fun recall(context: Context, key: String): ReminderEntry? {
    val array = JSONArray(prefs(context).getString(KEY_SHOWN, "[]") ?: "[]")
    for (i in array.length() - 1 downTo 0) {
      val item = array.getJSONObject(i)
      if (item.optString("key") == key) return ReminderEntry.fromJson(item)
    }
    return null
  }

  @Synchronized
  fun pushAction(context: Context, action: JSONObject) {
    val array = JSONArray(prefs(context).getString(KEY_ACTIONS, "[]") ?: "[]")
    array.put(action)
    prefs(context).edit().putString(KEY_ACTIONS, array.toString()).apply()
  }

  @Synchronized
  fun takeActions(context: Context): JSONArray {
    val array = JSONArray(prefs(context).getString(KEY_ACTIONS, "[]") ?: "[]")
    prefs(context).edit().putString(KEY_ACTIONS, "[]").apply()
    return array
  }

  /** 通知 id 取 key 的稳定哈希；同一提醒重排覆盖旧闹钟与旧通知 */
  fun notificationId(key: String) = key.hashCode()

  fun applyChannelDisplay(context: Context, value: JSONObject?) {
    val channels = ReminderChannels.fromJson(value) ?: return
    prefs(context).edit().putString(KEY_CHANNELS, channels.toJson().toString()).apply()
    ensureChannels(context)
  }

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java)
    val raw = prefs(context).getString(KEY_CHANNELS, null)
    val channels = try { ReminderChannels.fromJson(raw?.let { JSONObject(it) }) } catch (_: Exception) { null }
    fun update(id: String, display: ReminderChannel?, name: String, description: String) {
      val channel = manager.getNotificationChannel(id)
        ?: NotificationChannel(id, display?.name ?: name, NotificationManager.IMPORTANCE_HIGH)
      channel.name = display?.name ?: name
      channel.description = display?.description ?: description
      manager.createNotificationChannel(channel)
    }
    update(CHANNEL_TODO, channels?.todo, "待办提醒", "截止任务到点前提醒")
    update(CHANNEL_EVENT, channels?.event, "日程提醒", "日程开始前提醒")
    update(CHANNEL_POMODORO, channels?.pomodoro, "番茄专注", "倒计时专注结束")
  }

  private fun alarmIntent(context: Context, key: String): Intent =
    Intent(context, ReminderAlarmReceiver::class.java).putExtra(EXTRA_KEY, key)

  fun canExact(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
    return context.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()
  }

  /** 番茄用用户可见闹钟唤醒设备，其余准点提醒允许空闲触发；无权限时仍由系统决定延后。 */
  fun arm(context: Context, entry: ReminderEntry) {
    val manager = context.getSystemService(AlarmManager::class.java)
    val exact = canExact(context)
    val mode = when {
      exact && entry.kind == "pomodoro" -> "alarm-clock"
      exact -> "exact-allow-idle"
      else -> "allow-idle"
    }
    val startedAt = SystemClock.elapsedRealtime()
    val intent = alarmIntent(context, entry.key)
      .putExtra(EXTRA_AT, entry.at)
      .putExtra(EXTRA_ARMED_ELAPSED, startedAt)
      .putExtra(EXTRA_ARMED_UPTIME, SystemClock.uptimeMillis())
    val pending = PendingIntent.getBroadcast(
      context, notificationId(entry.key), intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    if (entry.kind == "pomodoro") NotifyDiagnostics.record(context,
      "alarm-arm key=${entry.key} at=${entry.at} in_ms=${entry.at - System.currentTimeMillis()} exact=$exact mode=$mode ${NotifyDiagnostics.runtimeState(context)}")
    try {
      when {
        exact && entry.kind == "pomodoro" -> manager.setAlarmClock(
          AlarmManager.AlarmClockInfo(entry.at, launchIntent(context, entry, ACTION_TAP)), pending,
        )
        exact -> manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.at, pending)
        else -> manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, entry.at, pending)
      }
    } catch (error: Exception) {
      NotifyDiagnostics.record(context,
        "alarm-arm-failed key=${entry.key} at=${entry.at} mode=$mode error=${error.javaClass.simpleName}", "warn")
      throw error
    }
    if (entry.kind == "pomodoro") NotifyDiagnostics.record(context,
      "alarm-armed key=${entry.key} at=${entry.at} mode=$mode registration_ms=${SystemClock.elapsedRealtime() - startedAt} next_alarm_at=${manager.nextAlarmClock?.triggerTime}")
  }

  fun disarm(context: Context, key: String) {
    if (key.startsWith("pomodoro:")) NotifyDiagnostics.record(context, "alarm-cancel key=$key")
    // 撤销时保留已在投递中的 Intent 元数据，以便识别迟到的广播。
    val pending = PendingIntent.getBroadcast(
      context, notificationId(key), alarmIntent(context, key),
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
    ) ?: return
    context.getSystemService(AlarmManager::class.java).cancel(pending)
  }

  @Synchronized
  fun rearmAll(context: Context) {
    val now = System.currentTimeMillis()
    val entries = entries(context)
    val expired = entries.values.filter { it.at <= now - 60_000 }.map { it.key }
    expired.forEach { entries.remove(it) }
    save(context, entries)
    entries.values.forEach { arm(context, it) }
  }

  private fun actionIntent(context: Context, entry: ReminderEntry, action: String): PendingIntent {
    val intent = Intent(context, ReminderActionReceiver::class.java)
      .putExtra(EXTRA_KEY, entry.key).putExtra(EXTRA_ACTION, action)
    return PendingIntent.getBroadcast(
      context, (entry.key + action).hashCode(), intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  /** 点通知本体 / 「完成」：拉起应用主界面，带上 key 与动作交给插件转发给前端落库 */
  private fun launchIntent(context: Context, entry: ReminderEntry, action: String): PendingIntent? =
    launchIntent(context, entry.key, entry.owner, action)

  internal fun launchIntent(context: Context, key: String, owner: String, action: String): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      .putExtra(EXTRA_KEY, key).putExtra(EXTRA_ACTION, action).putExtra(EXTRA_OWNER, owner)
    return PendingIntent.getActivity(
      context, (key + action).hashCode(), launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  /** 立即发一条不排期的通知（如反馈回复）：点开拉起应用，动作同样经队列交给前端 */
  fun showNow(context: Context, key: String, owner: String, channelName: String, title: String, body: String) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = context.getSystemService(NotificationManager::class.java)
      val channel = manager.getNotificationChannel(CHANNEL_INSTANT)
        ?: NotificationChannel(CHANNEL_INSTANT, channelName, NotificationManager.IMPORTANCE_HIGH)
      channel.name = channelName
      manager.createNotificationChannel(channel)
    }
    val builder = NotificationCompat.Builder(context, CHANNEL_INSTANT)
      .setSmallIcon(R.drawable.ic_stat_tau)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
    launchIntent(context, key, owner, ACTION_TAP)?.let { builder.setContentIntent(it) }
    try {
      NotificationManagerCompat.from(context).notify(notificationId(key), builder.build())
    } catch (_: SecurityException) {
      // 用户关掉了通知权限：静默放弃
    }
  }

  fun show(context: Context, entry: ReminderEntry) {
    ensureChannels(context)
    remember(context, entry)
    val (channel, label, category) = when (entry.kind) {
      "event" -> Triple(CHANNEL_EVENT, "日程", NotificationCompat.CATEGORY_EVENT)
      "pomodoro" -> Triple(CHANNEL_POMODORO, "番茄专注", NotificationCompat.CATEGORY_ALARM)
      else -> Triple(CHANNEL_TODO, "待办", NotificationCompat.CATEGORY_REMINDER)
    }
    val manager = context.getSystemService(NotificationManager::class.java)
    val channelState = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) manager.getNotificationChannel(channel) else null
    val channelImportance = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) channelState?.importance else null
    val channelSound = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) channelState?.let { it.sound != null } else null
    val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
    val power = context.getSystemService(PowerManager::class.java)
    NotifyDiagnostics.record(context,
      "notification-post key=${entry.key} at=${entry.at} delay_ms=${System.currentTimeMillis() - entry.at} enabled=$enabled channel=$channel importance=$channelImportance sound=$channelSound interruption_filter=${manager.currentInterruptionFilter} idle=${power.isDeviceIdleMode} battery_exempt=${power.isIgnoringBatteryOptimizations(context.packageName)}",
      if (!enabled || channelImportance == NotificationManager.IMPORTANCE_NONE) "warn" else "info")
    val builder = NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.ic_stat_tau)
      .setContentTitle(entry.title)
      .setContentText(entry.body)
      .setSubText(entry.ui?.kindLabel ?: label)
      .setCategory(category)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setAutoCancel(true)
      .setWhen(entry.at)
      .setShowWhen(true)
    when (entry.actions) {
      "complete" -> launchIntent(context, entry, ACTION_DONE)?.let { builder.addAction(0, entry.ui?.completeLabel ?: "完成", it) }
      "ack" -> builder.addAction(0, entry.ui?.ackLabel ?: "知道了", actionIntent(context, entry, ACTION_ACK))
    }
    if (entry.actions != "none") {
      builder.addAction(0, entry.ui?.snoozeLabel ?: "${snoozeMinutes(context)} 分钟后", actionIntent(context, entry, ACTION_SNOOZE))
    }
    launchIntent(context, entry, ACTION_TAP)?.let { builder.setContentIntent(it) }
    try {
      NotificationManagerCompat.from(context).notify(notificationId(entry.key), builder.build())
      NotifyDiagnostics.record(context, "notification-submitted key=${entry.key}")
    } catch (_: SecurityException) {
      NotifyDiagnostics.record(context, "notification-denied key=${entry.key}", "warn")
    }
  }
}
