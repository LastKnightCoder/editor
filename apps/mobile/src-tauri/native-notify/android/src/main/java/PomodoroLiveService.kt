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
import android.os.SystemClock
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import java.util.concurrent.Executors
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
    private const val ACTION_SETTLE_DUE = "app.tauri.local_notify.POMO_SETTLE_DUE"
    private const val EXTRA_SNAPSHOT = "snapshot"

    @Volatile
    private var running = false

    fun sync(context: Context, snapshot: PomodoroLiveSnapshot?) {
      if (snapshot == null) {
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
        if (running) {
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
      if (!running) return
      running = false
      try {
        context.stopService(Intent(context, PomodoroLiveService::class.java))
      } catch (_: Exception) {
      }
    }

    /** 番茄到点闹钟在后台触发时调用：更新循环横幅翻页或收起已完成的单次倒计时横幅 */
    fun onAlarmFired(context: Context) {
      if (!running) return
      try {
        context.startService(Intent(context, PomodoroLiveService::class.java).setAction(ACTION_SETTLE_DUE))
      } catch (_: Exception) {
      }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val worker = Executors.newSingleThreadExecutor()
  private var current: PomodoroLiveSnapshot? = null
  private var expiryGuard: Runnable? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = true
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: return START_NOT_STICKY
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
        }
      }
      ACTION_PAUSE -> dispatchNative("pause")
      ACTION_RESUME -> dispatchNative("resume")
      ACTION_SKIP_BREAK -> dispatchNative("skip_break")
      ACTION_ADVANCE -> dispatchNative("advance")
      ACTION_STOP -> dispatchNative("stop")
      ACTION_SETTLE_DUE -> dispatchNative("settle_due")
    }
    return START_NOT_STICKY
  }

  private fun dispatchNative(nativeAction: String) {
    worker.execute {
      val response = PomodoroLiveBridge.dispatch(nativeAction)
      NotifyDiagnostics.record(
        this,
        "pomodoro-live-action action=$nativeAction ok=${response?.ok} active=${response?.live != null} alarms=${response?.alarms?.size ?: 0}",
        if (response?.ok == false && response.error != null) "warn" else "info",
      )
      if (response == null) {
        main.post { stopForegroundAndSelf() }
        return@execute
      }
      val ui = ReminderStore.loadPomodoroLiveUi(this)
      ReminderStore.replacePomodoroAlarms(this, response.alarms, ui)
      LocalNotifyPlugin.notifyPomodoroChanged()
      main.post {
        val live = response.live
        if (live == null) {
          stopForegroundAndSelf()
        } else {
          render(live)
        }
      }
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
    scheduleExpiryGuard(snapshot)
  }

  /**
   * 兜底准点结算：未授「准点闹钟」权限时 AlarmManager 可能延后，前台服务活着时在到点后
   * 主动触发到期提示与状态结算，防止倒计时跨过 00:00 进入负数。
   */
  private fun scheduleExpiryGuard(snapshot: PomodoroLiveSnapshot) {
    expiryGuard?.let { main.removeCallbacks(it) }
    expiryGuard = null
    if (!snapshot.isRunning || !snapshot.isCountdown) return
    val targetAt = snapshot.targetAt ?: return
    val delayMs = (targetAt - System.currentTimeMillis() + 600L).coerceAtLeast(300L)
    val guard = Runnable {
      worker.execute {
        val now = System.currentTimeMillis()
        val overdue = ReminderStore.takeDuePomodoroEntries(this, now + 1000L)
        val plugin = LocalNotifyPlugin.instance
        for (entry in overdue) {
          val inApp = plugin != null && plugin.deliverInForeground(entry)
          if (!inApp) ReminderStore.show(this, entry)
        }
        // 前台由前端控制器自行收尾，仅后台或已触发到期时由原生结算
        if (plugin == null || !plugin.isInForeground()) {
          val response = PomodoroLiveBridge.dispatch("settle_due")
          if (response != null) {
            val ui = ReminderStore.loadPomodoroLiveUi(this)
            ReminderStore.replacePomodoroAlarms(this, response.alarms, ui)
            LocalNotifyPlugin.notifyPomodoroChanged()
            main.post {
              val live = response.live
              if (live == null) stopForegroundAndSelf() else render(live)
            }
          }
        }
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
    if (snapshot.isRunning && targetAt != null) {
      builder
        .setContentTitle(subtitle)
        .setContentText(if (snapshot.presetName.isNotBlank() && snapshot.presetName != subtitle) snapshot.presetName else ui.kindLabel)
        .setWhen(targetAt)
        .setShowWhen(true)
        .setUsesChronometer(true)
        .setChronometerCountDown(snapshot.isCountdown)
    } else {
      val clock = formatLiveClock(snapshot.remainMs ?: snapshot.elapsedMs)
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
    if (snapshot.isRunning && targetAt != null) {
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
      val clock = formatLiveClock(snapshot.remainMs ?: snapshot.elapsedMs)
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

    val fallbackClock = formatLiveClock(snapshot.remainMs ?: snapshot.elapsedMs)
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
    expiryGuard?.let { main.removeCallbacks(it) }
    expiryGuard = null
    current = null
    running = false
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    expiryGuard?.let { main.removeCallbacks(it) }
    expiryGuard = null
    running = false
    worker.shutdownNow()
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
}
