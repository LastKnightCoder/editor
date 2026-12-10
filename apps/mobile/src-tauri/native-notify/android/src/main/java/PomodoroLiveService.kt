package app.tauri.local_notify

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * 番茄钟后台实时横幅前台服务：
 * - 锁屏与通知栏持续展示倒计时/正计时与快捷控制（暂停/继续/跳过/开始/结束）；
 * - 按钮动作在单线程队列中经 JNI 直接驱动 Rust 唯一事实源，并同步更新番茄闹钟；
 * - Android 16 获授实时更新权限时使用原生 Promoted Live Updates，其余机型展示紧凑自定义横幅。
 */
class PomodoroLiveService : Service() {
  companion object {
    const val LIVE_TAP_KEY = "pomodoro:live"
    private const val NOTIFICATION_ID = 0x706F6D
    private const val ACTION_SYNC = "app.tauri.local_notify.POMO_SYNC"
    private const val ACTION_PAUSE = "app.tauri.local_notify.POMO_PAUSE"
    private const val ACTION_RESUME = "app.tauri.local_notify.POMO_RESUME"
    private const val ACTION_SKIP_BREAK = "app.tauri.local_notify.POMO_SKIP_BREAK"
    private const val ACTION_ADVANCE = "app.tauri.local_notify.POMO_ADVANCE"
    private const val ACTION_STOP = "app.tauri.local_notify.POMO_STOP"
    private const val EXTRA_SNAPSHOT = "snapshot"

    @Volatile
    private var instance: PomodoroLiveService? = null

    fun sync(context: Context, snapshot: PomodoroLiveSnapshot?) {
      if (snapshot == null) {
        ReminderStore.replacePomodoroAlarms(context, emptyList(), ReminderStore.loadPomodoroLiveUi(context))
        stop(context)
        return
      }
      if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
        stop(context)
        return
      }
      val intent = Intent(context, PomodoroLiveService::class.java)
        .setAction(ACTION_SYNC)
        .putExtra(EXTRA_SNAPSHOT, snapshot.toJson().toString())
      try {
        if (instance != null) {
          context.startService(intent)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (error: Exception) {
        NotifyDiagnostics.record(
          context,
          "pomodoro-live-start-failed error=${error.javaClass.simpleName}",
          "warn",
        )
      }
    }

    fun stop(context: Context) {
      if (instance == null) return
      instance = null
      try {
        context.stopService(Intent(context, PomodoroLiveService::class.java))
      } catch (_: Exception) {
      }
    }

    /** 番茄到点闹钟在后台触发时调用：更新循环横幅翻页或收起已完成的单次倒计时横幅 */
    fun onAlarmFired(context: Context, onComplete: () -> Unit) {
      val service = instance
      NotifyDiagnostics.record(context, "pomodoro-live-alarm-enter service=${service != null}")
      if (service == null) {
        NotifyDiagnostics.record(context, "pomodoro-live-settle-skipped reason=no-service")
        onComplete()
        return
      }
      service.freezeExpiredCountdown()
      service.dispatchNative("settle_due", onComplete = onComplete)
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadScheduledExecutor()
  @Volatile
  private var lastMainHealthAt = SystemClock.elapsedRealtime()
  private var current: PomodoroLiveSnapshot? = null
  private var expiryGuard: Runnable? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
    NotifyDiagnostics.record(this, "pomodoro-live-created ${NotifyDiagnostics.runtimeState(this)}")
    scheduleHealthCheck()
  }

  private fun scheduleHealthCheck() {
    var lastElapsed = SystemClock.elapsedRealtime()
    var lastUptime = SystemClock.uptimeMillis()
    // 不唤醒 CPU；比较工作线程和主线程的进展，区分休眠、进程停顿与主线程阻塞。
    worker.scheduleWithFixedDelay({
      if (instance !== this) return@scheduleWithFixedDelay
      val nowElapsed = SystemClock.elapsedRealtime()
      val nowUptime = SystemClock.uptimeMillis()
      val gap = nowElapsed - lastElapsed
      val sleep = gap - (nowUptime - lastUptime)
      lastElapsed = nowElapsed
      lastUptime = nowUptime
      NotifyDiagnostics.record(this,
        "pomodoro-live-health worker_gap_ms=$gap sleep_gap_ms=$sleep main_ack_age_ms=${nowElapsed - lastMainHealthAt} ${NotifyDiagnostics.runtimeState(this)}")
      main.post { lastMainHealthAt = SystemClock.elapsedRealtime() }
    }, 60L, 60L, TimeUnit.SECONDS)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: return START_NOT_STICKY
    NotifyDiagnostics.record(this, "pomodoro-live-command action=$action start_id=$startId")
    when (action) {
      ACTION_SYNC -> {
        val raw = intent.getStringExtra(EXTRA_SNAPSHOT)
        val snapshot = raw?.let {
          try { PomodoroLiveSnapshot.fromJson(JSONObject(it)) } catch (_: Exception) { null }
        }
        if (snapshot == null) {
          stopForegroundAndSelf()
        } else {
          render(snapshot)
          // 立即从 Rust 重排，避免锁屏后 WebView 的延迟排期任务不再执行。
          dispatchNative("sync", notifyChanged = false)
        }
      }
      ACTION_PAUSE -> dispatchNative("pause")
      ACTION_RESUME -> dispatchNative("resume")
      ACTION_SKIP_BREAK -> dispatchNative("skip_break")
      ACTION_ADVANCE -> dispatchNative("advance")
      ACTION_STOP -> dispatchNative("stop")
    }
    return START_NOT_STICKY
  }

  private fun dispatchNative(
    nativeAction: String,
    notifyChanged: Boolean = true,
    onComplete: () -> Unit = {},
  ) {
    val queuedAt = SystemClock.elapsedRealtime()
    NotifyDiagnostics.record(this, "pomodoro-live-action-queued action=$nativeAction")
    val wakeLock = acquireSettleWakeLock()
    val finish = {
      try {
        onComplete()
      } finally {
        if (wakeLock.isHeld) wakeLock.release()
      }
    }
    try {
      worker.execute {
        try {
          NotifyDiagnostics.record(this,
            "pomodoro-live-action-start action=$nativeAction queue_ms=${SystemClock.elapsedRealtime() - queuedAt}")
          // sync 也会在 Rust 里结算阶段，先投递到期提醒，避免重排把旧阶段的提醒清掉。
          if (nativeAction == "sync" || nativeAction == "settle_due") deliverDueReminders()
          val nativeStartedAt = SystemClock.elapsedRealtime()
          val response = PomodoroLiveBridge.dispatch(nativeAction)
          NotifyDiagnostics.record(
            this,
            "pomodoro-live-action action=$nativeAction ok=${response?.ok} active=${response?.live != null} alarms=${response?.alarms?.size ?: 0} native_ms=${SystemClock.elapsedRealtime() - nativeStartedAt} error=${response?.error?.substringBefore(':') ?: if (response == null) "no-response" else "none"}",
            if (response?.ok != true) "warn" else "info",
          )
          if (response?.ok != true) {
            finish()
            return@execute
          }
          val ui = ReminderStore.loadPomodoroLiveUi(this)
          ReminderStore.replacePomodoroAlarms(this, response.alarms, ui)
          val renderQueuedAt = SystemClock.elapsedRealtime()
          main.post {
            try {
              if (instance === this) {
                NotifyDiagnostics.record(this,
                  "pomodoro-live-render-start action=$nativeAction queue_ms=${SystemClock.elapsedRealtime() - renderQueuedAt}")
                val live = response.live
                if (live == null) stopForegroundAndSelf() else render(live)
                if (notifyChanged) LocalNotifyPlugin.notifyPomodoroChanged()
              }
            } finally {
              finish()
            }
          }
        } catch (error: Exception) {
          NotifyDiagnostics.record(this, "pomodoro-live-action-failed action=$nativeAction error=${error.javaClass.simpleName}", "warn")
          finish()
        }
      }
    } catch (error: Exception) {
      NotifyDiagnostics.record(this, "pomodoro-live-dispatch-failed action=$nativeAction error=${error.javaClass.simpleName}", "warn")
      finish()
    }
  }

  private fun render(snapshot: PomodoroLiveSnapshot) {
    current = snapshot
    val ui = ReminderStore.loadPomodoroLiveUi(this)
    ReminderStore.ensurePomodoroLiveChannel(this, ui.channelName, ui.channelDescription)
    val notification = buildNotification(snapshot, ui)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
    NotifyDiagnostics.record(this,
      "pomodoro-live-rendered session=${snapshot.sessionId} status=${snapshot.status} phase=${snapshot.phase} target_at=${snapshot.targetAt} remain_ms=${snapshot.remainMs}")
    scheduleExpiryGuard(snapshot)
  }

  private fun acquireSettleWakeLock(): PowerManager.WakeLock =
    getSystemService(PowerManager::class.java)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:pomodoro-settle")
      .apply { acquire(10_000L) }

  private fun deliverDueReminders(): Int {
    val overdue = ReminderStore.takeDuePomodoroEntries(this, System.currentTimeMillis())
    val plugin = LocalNotifyPlugin.instance
    for (entry in overdue) {
      val inApp = plugin != null && plugin.deliverInForeground(entry)
      if (!inApp) ReminderStore.show(this, entry)
    }
    if (overdue.isNotEmpty()) NotifyDiagnostics.record(this,
      "pomodoro-live-overdue entries=${overdue.size} foreground=${plugin?.isInForeground() == true}")
    return overdue.size
  }

  private fun freezeExpiredCountdown() {
    val snapshot = current ?: return
    val targetAt = snapshot.targetAt ?: return
    if (!snapshot.isRunning || !snapshot.isCountdown || targetAt > System.currentTimeMillis()) return
    render(snapshot.copy(remainMs = 0L, targetAt = null))
  }

  /** CPU 唤醒时的兜底；锁屏准点唤醒由 AlarmManager 的用户闹钟负责。 */
  private fun scheduleExpiryGuard(snapshot: PomodoroLiveSnapshot) {
    expiryGuard?.let { main.removeCallbacks(it) }
    expiryGuard = null
    if (!snapshot.isRunning || !snapshot.isCountdown) return
    val targetAt = snapshot.targetAt ?: return
    val scheduledElapsed = SystemClock.elapsedRealtime()
    val scheduledUptime = SystemClock.uptimeMillis()
    val delayMs = (targetAt - System.currentTimeMillis()).coerceAtLeast(0L)
    NotifyDiagnostics.record(this, "pomodoro-live-expiry-scheduled at=$targetAt in_ms=$delayMs")
    val guard = Runnable {
      val elapsed = SystemClock.elapsedRealtime() - scheduledElapsed
      val awake = SystemClock.uptimeMillis() - scheduledUptime
      NotifyDiagnostics.record(this,
        "pomodoro-live-expiry-enter at=$targetAt delay_ms=${System.currentTimeMillis() - targetAt} since_schedule_ms=$elapsed sleep_since_schedule_ms=${elapsed - awake} ${NotifyDiagnostics.runtimeState(this)}")
      freezeExpiredCountdown()
      val wakeLock = acquireSettleWakeLock()
      val queuedAt = SystemClock.elapsedRealtime()
      try {
        worker.execute {
          try {
            val count = deliverDueReminders()
            val foreground = LocalNotifyPlugin.instance?.isInForeground() == true
            NotifyDiagnostics.record(this,
              "pomodoro-live-expiry at=$targetAt delay_ms=${System.currentTimeMillis() - targetAt} queue_ms=${SystemClock.elapsedRealtime() - queuedAt} entries=$count foreground=$foreground")
            // 前台页面还负责提示音和完成态，后台不依赖 WebView 结算。
            if (!foreground) dispatchNative("settle_due")
          } catch (error: Exception) {
            NotifyDiagnostics.record(this,
              "pomodoro-live-expiry-failed at=$targetAt error=${error.javaClass.simpleName}", "warn")
          } finally {
            if (wakeLock.isHeld) wakeLock.release()
          }
        }
      } catch (error: Exception) {
        if (wakeLock.isHeld) wakeLock.release()
        NotifyDiagnostics.record(this,
          "pomodoro-live-expiry-dispatch-failed at=$targetAt error=${error.javaClass.simpleName}", "warn")
      }
    }
    expiryGuard = guard
    main.postDelayed(guard, delayMs)
  }

  private fun buildNotification(snapshot: PomodoroLiveSnapshot, ui: PomodoroLiveUi): Notification {
    val tapIntent = ReminderStore.launchIntent(this, LIVE_TAP_KEY, snapshot.owner, ReminderStore.ACTION_TAP)
    val primarySpec = resolvePrimaryAction(snapshot, ui)
    val primaryIntent = serviceActionIntent(primarySpec.serviceAction, 101)
    val stopIntent = serviceActionIntent(ACTION_STOP, 102)
    val subtitle = ui.subtitle(snapshot)

    if (Build.VERSION.SDK_INT >= 36) {
      val manager = getSystemService(NotificationManager::class.java)
      if (manager.canPostPromotedNotifications()) {
        return buildPromotedLiveUpdate(snapshot, ui, subtitle, tapIntent, primarySpec, primaryIntent, stopIntent)
      }
    }
    return buildCustomBanner(snapshot, ui, subtitle, tapIntent, primarySpec, primaryIntent, stopIntent)
  }

  private data class PrimaryActionSpec(
    val serviceAction: String,
    val label: String,
    val iconRes: Int,
  )

  private fun resolvePrimaryAction(snapshot: PomodoroLiveSnapshot, ui: PomodoroLiveUi): PrimaryActionSpec =
    when {
      snapshot.isWaiting -> PrimaryActionSpec(ACTION_ADVANCE, ui.advanceAction, R.drawable.ic_pomo_play)
      snapshot.isResting -> PrimaryActionSpec(ACTION_SKIP_BREAK, ui.skipBreakAction, R.drawable.ic_pomo_skip)
      snapshot.isPaused -> PrimaryActionSpec(ACTION_RESUME, ui.resumeAction, R.drawable.ic_pomo_play)
      else -> PrimaryActionSpec(ACTION_PAUSE, ui.pauseAction, R.drawable.ic_pomo_pause)
    }

  private fun serviceActionIntent(action: String, requestCode: Int): PendingIntent {
    val intent = Intent(this, PomodoroLiveService::class.java).setAction(action)
    return PendingIntent.getService(
      this,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  @RequiresApi(36)
  private fun buildPromotedLiveUpdate(
    snapshot: PomodoroLiveSnapshot,
    ui: PomodoroLiveUi,
    subtitle: String,
    tapIntent: PendingIntent?,
    primary: PrimaryActionSpec,
    primaryIntent: PendingIntent,
    stopIntent: PendingIntent,
  ): Notification {
    val builder = Notification.Builder(this, ReminderStore.CHANNEL_POMODORO_LIVE)
      .setSmallIcon(R.drawable.ic_stat_tau)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
      .setShortCriticalText(ui.phaseShortLabel(snapshot))
      .addAction(Notification.Action.Builder(null, primary.label, primaryIntent).build())
      .addAction(Notification.Action.Builder(null, ui.stopAction, stopIntent).build())

    if (tapIntent != null) builder.setContentIntent(tapIntent)

    val targetAt = snapshot.targetAt
    if (snapshot.usesChronometer(System.currentTimeMillis()) && targetAt != null) {
      builder
        .setContentTitle(subtitle)
        .setContentText(if (snapshot.presetName.isNotBlank() && snapshot.presetName != subtitle) snapshot.presetName else ui.kindLabel)
        .setWhen(targetAt)
        .setShowWhen(true)
        .setUsesChronometer(true)
        .setChronometerCountDown(snapshot.isCountdown)
    } else {
      val clock = formatLiveClock(snapshot.clockMs(System.currentTimeMillis()))
      builder
        .setContentTitle("$clock · $subtitle")
        .setContentText(snapshot.presetName.ifBlank { ui.kindLabel })
        .setShowWhen(false)
    }
    return builder.build()
  }

  private fun buildCustomBanner(
    snapshot: PomodoroLiveSnapshot,
    ui: PomodoroLiveUi,
    subtitle: String,
    tapIntent: PendingIntent?,
    primary: PrimaryActionSpec,
    primaryIntent: PendingIntent,
    stopIntent: PendingIntent,
  ): Notification {
    val views = RemoteViews(packageName, R.layout.notification_pomodoro_live)
    val resting = snapshot.isResting
    views.setImageViewResource(
      R.id.pomo_icon,
      if (resting) R.drawable.ic_pomo_hourglass_break else R.drawable.ic_pomo_hourglass_focus,
    )
    views.setTextViewText(R.id.pomo_subtitle, subtitle)

    val targetAt = snapshot.targetAt
    if (snapshot.usesChronometer(System.currentTimeMillis()) && targetAt != null) {
      val nowWall = System.currentTimeMillis()
      val nowElapsed = SystemClock.elapsedRealtime()
      val delta = targetAt - nowWall
      val base = if (snapshot.isCountdown) {
        nowElapsed + maxOf(0L, delta)
      } else {
        nowElapsed + minOf(0L, delta)
      }
      views.setViewVisibility(R.id.pomo_chronometer, View.VISIBLE)
      views.setViewVisibility(R.id.pomo_static_time, View.GONE)
      views.setChronometerCountDown(R.id.pomo_chronometer, snapshot.isCountdown)
      views.setChronometer(R.id.pomo_chronometer, base, null, true)
    } else {
      val clock = formatLiveClock(snapshot.clockMs(System.currentTimeMillis()))
      views.setViewVisibility(R.id.pomo_chronometer, View.GONE)
      views.setViewVisibility(R.id.pomo_static_time, View.VISIBLE)
      views.setTextViewText(R.id.pomo_static_time, clock)
    }

    views.setInt(
      R.id.pomo_btn_primary,
      "setBackgroundResource",
      if (resting) R.drawable.bg_pomo_btn_break else R.drawable.bg_pomo_btn_focus,
    )
    views.setImageViewResource(R.id.pomo_btn_primary, primary.iconRes)
    views.setContentDescription(R.id.pomo_btn_primary, primary.label)
    views.setOnClickPendingIntent(R.id.pomo_btn_primary, primaryIntent)

    views.setContentDescription(R.id.pomo_btn_stop, ui.stopAction)
    views.setOnClickPendingIntent(R.id.pomo_btn_stop, stopIntent)

    val fallbackClock = formatLiveClock(snapshot.clockMs(System.currentTimeMillis()))
    val builder = NotificationCompat.Builder(this, ReminderStore.CHANNEL_POMODORO_LIVE)
      .setSmallIcon(R.drawable.ic_stat_tau)
      .setContentTitle("$fallbackClock · $subtitle")
      .setContentText(snapshot.presetName.ifBlank { ui.kindLabel })
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setStyle(NotificationCompat.DecoratedCustomViewStyle())
      .setCustomContentView(views)
      .setCustomBigContentView(views)

    if (tapIntent != null) builder.setContentIntent(tapIntent)
    return builder.build()
  }

  private fun stopForegroundAndSelf() {
    NotifyDiagnostics.record(this, "pomodoro-live-stop session=${current?.sessionId}")
    expiryGuard?.let { main.removeCallbacks(it) }
    expiryGuard = null
    current = null
    if (instance === this) instance = null
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    NotifyDiagnostics.record(this, "pomodoro-live-destroyed session=${current?.sessionId}")
    expiryGuard?.let { main.removeCallbacks(it) }
    expiryGuard = null
    if (instance === this) instance = null
    worker.shutdown()
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    NotifyDiagnostics.record(this, "pomodoro-live-task-removed ${NotifyDiagnostics.runtimeState(this)}")
    super.onTaskRemoved(rootIntent)
  }
}
