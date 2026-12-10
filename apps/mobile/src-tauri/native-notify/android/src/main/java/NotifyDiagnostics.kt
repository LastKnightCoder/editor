package app.tauri.local_notify

import android.app.ActivityManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/** WebView 挂起或进程冷启动时也保留原生事件，恢复后汇入同一份反馈日志。 */
object NotifyDiagnostics {
  private const val LIMIT = 256

  private fun prefs(context: Context) = context.getSharedPreferences("tau_notify_diagnostics", Context.MODE_PRIVATE)

  fun record(context: Context, message: String, level: String = "info") {
    // 先取时间并写 logcat，避免等诊断缓存锁的时间被误算成回调迟到。
    val at = System.currentTimeMillis()
    val detail = "$message elapsed_ms=${SystemClock.elapsedRealtime()} uptime_ms=${SystemClock.uptimeMillis()} pid=${Process.myPid()} tid=${Process.myTid()}"
    Log.println(if (level == "warn") Log.WARN else Log.INFO, "TauNotify", "occurred_at=$at $detail")
    synchronized(this) {
      try {
        val prefs = prefs(context)
        val rows = JSONArray(prefs.getString("events", "[]") ?: "[]")
        rows.put(JSONObject().put("at", at).put("level", level).put("message", detail))
        val kept = JSONArray()
        val removed = maxOf(0, rows.length() - LIMIT)
        for (i in removed until rows.length()) kept.put(rows.getJSONObject(i))
        if (!prefs.edit().putString("events", kept.toString())
            .putInt("dropped", prefs.getInt("dropped", 0) + removed).commit()) {
          Log.w("TauNotify", "诊断记录保存失败")
        }
      } catch (error: Exception) {
        Log.w("TauNotify", "诊断记录写入失败", error)
      }
      Unit
    }
  }

  fun runtimeState(context: Context): String = try {
    val power = context.getSystemService(PowerManager::class.java)
    val process = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(process)
    val restricted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      context.getSystemService(ActivityManager::class.java).isBackgroundRestricted
    } else null
    val standby = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      context.getSystemService(UsageStatsManager::class.java).appStandbyBucket
    } else null
    "interactive=${power.isInteractive} idle=${power.isDeviceIdleMode} power_save=${power.isPowerSaveMode} battery_exempt=${power.isIgnoringBatteryOptimizations(context.packageName)} background_restricted=$restricted standby_bucket=$standby importance=${process.importance}"
  } catch (error: Exception) {
    "runtime_state_error=${error.javaClass.simpleName}"
  }

  @Synchronized
  fun take(context: Context): JSONArray {
    return try {
      val prefs = prefs(context)
      val rows = JSONArray(prefs.getString("events", "[]") ?: "[]")
      val dropped = prefs.getInt("dropped", 0)
      if (dropped > 0) rows.put(JSONObject().put("at", System.currentTimeMillis())
        .put("level", "warn").put("message", "diagnostics-truncated dropped=$dropped"))
      if (!prefs.edit().remove("events").remove("dropped").commit()) {
        Log.w("TauNotify", "诊断记录清理失败")
      }
      rows
    } catch (error: Exception) {
      Log.w("TauNotify", "诊断记录读取失败", error)
      JSONArray()
    }
  }
}
