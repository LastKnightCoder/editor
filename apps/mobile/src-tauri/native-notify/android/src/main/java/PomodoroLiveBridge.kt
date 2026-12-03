package app.tauri.local_notify

import java.util.TimeZone
import org.json.JSONObject

/**
 * 经 JNI 直接调用进程内 Rust（libmobile_lib.so）番茄状态机。
 * 后台 WebView 暂停时，通知按钮仍以 Rust 内存与 SQLite 为唯一事实源。
 */
object PomodoroLiveBridge {
  @Volatile
  private var loaded = false

  private fun ensureLoaded(): Boolean {
    if (loaded) return true
    return try {
      System.loadLibrary("mobile_lib")
      loaded = true
      true
    } catch (_: Throwable) {
      false
    }
  }

  @JvmStatic
  private external fun nativeDispatch(action: String, tzId: String): String?

  fun dispatch(action: String): PomodoroLiveResponse? {
    if (!ensureLoaded()) return null
    val tzId = TimeZone.getDefault().id ?: "UTC"
    val raw = try {
      nativeDispatch(action, tzId)
    } catch (_: Throwable) {
      return null
    } ?: return null
    return try {
      PomodoroLiveResponse.fromJson(JSONObject(raw))
    } catch (_: Exception) {
      null
    }
  }
}
