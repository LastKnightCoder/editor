package app.tauri.local_notify

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/** WebView 挂起或进程冷启动时也保留原生事件，恢复后汇入同一份反馈日志。 */
object NotifyDiagnostics {
  private const val LIMIT = 256

  private fun prefs(context: Context) = context.getSharedPreferences("tau_notify_diagnostics", Context.MODE_PRIVATE)

  @Synchronized
  fun record(context: Context, message: String, level: String = "info") {
    try {
      val prefs = prefs(context)
      val rows = JSONArray(prefs.getString("events", "[]") ?: "[]")
      rows.put(JSONObject().put("at", System.currentTimeMillis()).put("level", level).put("message", message))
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
