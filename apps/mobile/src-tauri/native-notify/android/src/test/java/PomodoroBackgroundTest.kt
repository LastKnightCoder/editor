package app.tauri.local_notify

import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.os.PowerManager
import android.webkit.WebView
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import androidx.activity.ComponentActivity
import app.tauri.plugin.Invoke
import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.After
import org.junit.Before
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlarmManager
import org.json.JSONObject
import org.json.JSONArray

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28, 35])
class PomodoroBackgroundTest {
  private val context: Context get() = RuntimeEnvironment.getApplication()

  @Before
  fun allowReminders() {
    shadowOf(RuntimeEnvironment.getApplication()).grantPermissions("android.permission.POST_NOTIFICATIONS")
    ShadowAlarmManager.setCanScheduleExactAlarms(true)
  }

  @After
  fun resetPlugin() {
    LocalNotifyPlugin.instance = null
  }

  @Test
  fun `切入后台和恢复前台不依赖 Tauri 的插件生命周期转发`() {
    val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup()
    val plugin = LocalNotifyPlugin(activity.get())
    plugin.load(WebView(activity.get()))
    assertTrue(plugin.isInForeground())

    // 反馈中 Tauri 未转发 onPause，后台提醒被误交给已经挂起的页面。
    activity.pause().stop()
    assertFalse(plugin.isInForeground())
    activity.start().resume()
    assertTrue(plugin.isInForeground())
    activity.pause().stop().destroy()
    assertFalse(plugin.isInForeground())
    assertNull(LocalNotifyPlugin.instance)
  }

  @Test
  fun `插件在后台加载时不会误判前台且熄屏后不向页面投递提醒`() {
    val activity = Robolectric.buildActivity(ComponentActivity::class.java).create().start()
    val plugin = LocalNotifyPlugin(activity.get())
    plugin.load(WebView(activity.get()))
    assertFalse(plugin.isInForeground())
    activity.resume()
    assertTrue(plugin.isInForeground())

    // 熄屏与 Activity 的暂停回调可能先后到达，熄屏后必须走系统提醒。
    val power = shadowOf(context.getSystemService(PowerManager::class.java))
    power.turnScreenOn(false)
    assertFalse(plugin.isInForeground())
    power.turnScreenOn(true)
    activity.pause().stop().destroy()
  }

  @Test
  fun `番茄到点作为可唤醒设备的用户闹钟排期并可撤销`() {
    val entry = reminder(System.currentTimeMillis() + 600_000L)
    val manager = context.getSystemService(AlarmManager::class.java)
    ReminderStore.arm(context, entry)
    val alarm = manager.nextAlarmClock
    assertNotNull(alarm)
    assertEquals(entry.at, alarm.triggerTime)
    ReminderStore.disarm(context, entry.key)
    assertNull(manager.nextAlarmClock)
  }

  @Test
  fun `迟到的页面排期不会覆盖原生番茄也不会复活已结束阶段`() {
    val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup()
    val plugin = LocalNotifyPlugin(activity.get())
    val current = reminder(System.currentTimeMillis() + 600_000L)
    ReminderStore.save(context, mapOf(current.key to current))
    ReminderStore.arm(context, current)
    val stale = reminder(current.at + 300_000L)
    val todo = current.copy(key = "todo:3", owner = "todo:3", kind = "todo")
    val args = JSONObject()
      .put("items", JSONArray().put(stale.toJson()).put(todo.toJson()))
      .put("owners", JSONArray().put(todo.owner))
    fun schedule() = plugin.schedule(Invoke(
      0L, "schedule", 1L, 2L,
      { callback, data -> assertEquals("排期拒绝：$data", 1L, callback) },
      args.toString(), ObjectMapper(),
    ))
    schedule()
    assertEquals(setOf(current.key, todo.key), ReminderStore.entries(context).keys)
    assertEquals(current.at, context.getSystemService(AlarmManager::class.java).nextAlarmClock.triggerTime)

    ReminderStore.replacePomodoroAlarms(context, emptyList(), PomodoroLiveUi())
    schedule()
    assertEquals(setOf(todo.key), ReminderStore.entries(context).keys)
    assertNull(context.getSystemService(AlarmManager::class.java).nextAlarmClock)
    activity.pause().stop().destroy()
  }

  @Test
  fun `后台到点提交有声系统提醒且重复闹钟不重复提醒`() {
    val entry = reminder(System.currentTimeMillis())
    ReminderStore.save(context, mapOf(entry.key to entry))
    val receiver = ReminderAlarmReceiver()
    val intent = Intent().putExtra(ReminderStore.EXTRA_KEY, entry.key)
    receiver.onReceive(context, intent)
    shadowOf(Looper.getMainLooper()).idle()

    val manager = context.getSystemService(NotificationManager::class.java)
    val notification = manager.activeNotifications.single().notification
    assertNotNull(manager.getNotificationChannel(notification.channelId).sound)
    assertTrue(ReminderStore.entries(context).isEmpty())

    // 模拟用户清掉已送达的提醒，后来的重复广播不得再次弹出。
    manager.cancelAll()
    receiver.onReceive(context, intent)
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun `兜底先取走到点提醒时闹钟广播不会重复提醒也不会提前取走下一阶段`() {
    val now = System.currentTimeMillis()
    val due = reminder(now)
    val future = reminder(now + 60_000L)
    ReminderStore.save(context, mapOf(due.key to due, future.key to future))
    val taken = ReminderStore.takeDuePomodoroEntries(context, now)
    assertEquals(listOf(due.key), taken.map { it.key })
    assertEquals(setOf(future.key), ReminderStore.entries(context).keys)
    taken.forEach { ReminderStore.show(context, it) }

    val manager = context.getSystemService(NotificationManager::class.java)
    manager.cancelAll()
    ReminderAlarmReceiver().onReceive(context, Intent().putExtra(ReminderStore.EXTRA_KEY, due.key))
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun `到期排期被兜底取走后迟到广播仍保留原定时间供排障`() {
    val entry = reminder(System.currentTimeMillis())
    ReminderStore.save(context, mapOf(entry.key to entry))
    ReminderStore.arm(context, entry)
    val manager = context.getSystemService(AlarmManager::class.java)
    val pending = shadowOf(manager).scheduledAlarms.single().operation
    ReminderStore.takeDuePomodoroEntries(context, entry.at)
    val intent = shadowOf(pending).savedIntent
    assertEquals(entry.at, intent.getLongExtra(ReminderStore.EXTRA_AT, -1L))

    NotifyDiagnostics.take(context)
    ReminderAlarmReceiver().onReceive(context, intent)
    val diagnostics = NotifyDiagnostics.take(context)
    val messages = (0 until diagnostics.length()).map { diagnostics.getJSONObject(it).getString("message") }
    assertTrue(messages.any { it.startsWith("alarm-receive-enter ") && it.contains("at=${entry.at} ") })
    assertTrue(messages.any { it.startsWith("alarm-received ") && it.contains("found=false ") })
    assertTrue(context.getSystemService(NotificationManager::class.java).activeNotifications.isEmpty())
  }

  @Test
  fun `同步阶段前先投递旧阶段到期提醒且迟到闹钟不重复通知`() {
    // 恢复时的新阶段快照可能先于旧阶段的到期回调到达，不能直接重排丢掉旧提醒。
    val due = reminder(System.currentTimeMillis() - 120_000L)
    ReminderStore.save(context, mapOf(due.key to due))
    val controller = Robolectric.buildService(PomodoroLiveService::class.java).create()
    val service = controller.get()
    try {
      syncService(service)
      awaitWorker(service)
      val manager = context.getSystemService(NotificationManager::class.java)
      assertTrue(manager.activeNotifications.any { it.id == ReminderStore.notificationId(due.key) })
      assertTrue(ReminderStore.entries(context).isEmpty())

      manager.cancel(ReminderStore.notificationId(due.key))
      ReminderAlarmReceiver().onReceive(context, Intent().putExtra(ReminderStore.EXTRA_KEY, due.key))
      assertFalse(manager.activeNotifications.any { it.id == ReminderStore.notificationId(due.key) })
    } finally {
      controller.destroy()
    }
  }

  @Test
  fun `原生桥暂时不可用时保留计时横幅和未到期闹钟`() {
    val future = reminder(System.currentTimeMillis() + 600_000L)
    ReminderStore.save(context, mapOf(future.key to future))
    ReminderStore.arm(context, future)
    val controller = Robolectric.buildService(PomodoroLiveService::class.java).create()
    val service = controller.get()
    try {
      // JVM 环境没有 Rust 动态库，走真实的原生桥不可用分支。
      syncService(service)
      awaitWorker(service)
      shadowOf(Looper.getMainLooper()).idle()
      val manager = context.getSystemService(NotificationManager::class.java)
      assertTrue(manager.activeNotifications.any { it.notification.flags and android.app.Notification.FLAG_FOREGROUND_SERVICE != 0 })
      assertEquals(setOf(future.key), ReminderStore.entries(context).keys)
      assertEquals(future.at, context.getSystemService(AlarmManager::class.java).nextAlarmClock.triggerTime)
    } finally {
      controller.destroy()
    }
  }

  @Test
  fun `过期倒计时快照停在零而暂停和等待状态保持各自时长`() {
    val now = System.currentTimeMillis()
    val snapshot = PomodoroLiveSnapshot.fromJson(JSONObject()
      .put("status", "running")
      .put("mode", "countdown")
      .put("remainMs", 600_000L)
      .put("targetAt", now + 600_000L))
    assertEquals(1L, snapshot.clockMs(now + 599_999L))
    assertEquals(0L, snapshot.clockMs(now + 600_000L))
    assertFalse(snapshot.usesChronometer(now + 600_000L))
    // 反馈截图已超时五分钟；恢复旧快照时也不能重启负数计时。
    assertEquals(0L, snapshot.clockMs(now + 900_000L))
    assertFalse(snapshot.usesChronometer(now + 900_000L))

    val paused = snapshot.copy(status = "paused", remainMs = 120_000L, targetAt = null)
    assertEquals(120_000L, paused.clockMs(now + 900_000L))
    assertFalse(paused.usesChronometer(now + 900_000L))
    val waiting = snapshot.copy(status = "waiting", remainMs = 300_000L, targetAt = null)
    assertEquals(300_000L, waiting.clockMs(now + 900_000L))
    assertFalse(waiting.usesChronometer(now + 900_000L))
    val countup = snapshot.copy(mode = "countup", remainMs = null, targetAt = now)
    assertEquals(900_000L, countup.clockMs(now + 900_000L))
    assertTrue(countup.usesChronometer(now + 900_000L))
  }

  private fun syncService(service: PomodoroLiveService) {
    val snapshot = JSONObject()
      .put("sessionId", 17L)
      .put("owner", "pomodoro:17")
      .put("status", "running")
      .put("mode", "countdown")
      .put("phase", "focus")
      .put("remainMs", 600_000L)
      .put("targetAt", System.currentTimeMillis() + 600_000L)
    service.onStartCommand(Intent(context, PomodoroLiveService::class.java)
      .setAction("app.tauri.local_notify.POMO_SYNC")
      .putExtra("snapshot", snapshot.toString()), 0, 1)
  }

  private fun awaitWorker(service: PomodoroLiveService) {
    val field = PomodoroLiveService::class.java.getDeclaredField("worker").apply { isAccessible = true }
    val worker = field.get(service) as ExecutorService
    worker.submit {}.get(10, TimeUnit.SECONDS)
  }

  private fun reminder(at: Long) = ReminderEntry(
    key = "pomodoro:17:$at",
    owner = "pomodoro:17",
    kind = "pomodoro",
    ownerId = 17L,
    title = "完成",
    body = "",
    detail = "",
    actions = "none",
    at = at,
  )
}
