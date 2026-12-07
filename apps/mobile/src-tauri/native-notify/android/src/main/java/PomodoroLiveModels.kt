package app.tauri.local_notify

import org.json.JSONObject

data class PomodoroLiveSnapshot(
  val sessionId: Long,
  val owner: String,
  val presetName: String,
  val status: String,
  val mode: String,
  val phase: String,
  val waitingNext: String?,
  val round: Int?,
  val rounds: Int?,
  val elapsedMs: Long,
  val remainMs: Long?,
  val targetAt: Long?,
  val syncedAt: Long,
) {
  val isRunning: Boolean get() = status == "running"
  val isPaused: Boolean get() = status == "paused"
  val isWaiting: Boolean get() = status == "waiting"
  val isCountdown: Boolean get() = mode == "countdown"
  val isResting: Boolean
    get() = if (isWaiting) waitingNext != null && waitingNext != "focus" else phase != "focus"

  fun clockMs(now: Long): Long = if (isRunning && targetAt != null) {
    (if (isCountdown) targetAt - now else now - targetAt).coerceAtLeast(0L)
  } else {
    remainMs ?: elapsedMs
  }

  fun usesChronometer(now: Long): Boolean =
    isRunning && targetAt != null && (!isCountdown || targetAt > now)

  fun toJson(): JSONObject = JSONObject()
    .put("sessionId", sessionId)
    .put("owner", owner)
    .put("presetName", presetName)
    .put("status", status)
    .put("mode", mode)
    .put("phase", phase)
    .apply {
      if (waitingNext != null) put("waitingNext", waitingNext)
      if (round != null) put("round", round)
      if (rounds != null) put("rounds", rounds)
      if (remainMs != null) put("remainMs", remainMs)
      if (targetAt != null) put("targetAt", targetAt)
    }
    .put("elapsedMs", elapsedMs)
    .put("syncedAt", syncedAt)

  companion object {
    fun fromJson(json: JSONObject): PomodoroLiveSnapshot = PomodoroLiveSnapshot(
      sessionId = json.optLong("sessionId", 0L),
      owner = json.optString("owner", "pomodoro:0"),
      presetName = json.optString("presetName", ""),
      status = json.optString("status", "running"),
      mode = json.optString("mode", "countdown"),
      phase = json.optString("phase", "focus"),
      waitingNext = json.optString("waitingNext", "").ifBlank { null },
      round = if (json.has("round") && !json.isNull("round")) json.optInt("round") else null,
      rounds = if (json.has("rounds") && !json.isNull("rounds")) json.optInt("rounds") else null,
      elapsedMs = json.optLong("elapsedMs", 0L),
      remainMs = if (json.has("remainMs") && !json.isNull("remainMs")) json.optLong("remainMs") else null,
      targetAt = if (json.has("targetAt") && !json.isNull("targetAt")) json.optLong("targetAt") else null,
      syncedAt = json.optLong("syncedAt", System.currentTimeMillis()),
    )
  }
}

data class PomodoroLiveAlarm(
  val key: String,
  val owner: String,
  val ownerId: Long,
  val at: Long,
  val kind: String,
  val round: Int,
  val rounds: Int,
  val minutes: Int,
  val waiting: Boolean,
) {
  companion object {
    fun fromJson(json: JSONObject): PomodoroLiveAlarm = PomodoroLiveAlarm(
      key = json.optString("key"),
      owner = json.optString("owner"),
      ownerId = json.optLong("ownerId", 0L),
      at = json.optLong("at", 0L),
      kind = json.optString("kind", "single-done"),
      round = json.optInt("round", 1),
      rounds = json.optInt("rounds", 1),
      minutes = json.optInt("minutes", 0),
      waiting = json.optBoolean("waiting", false),
    )
  }
}

data class PomodoroLiveResponse(
  val ok: Boolean,
  val live: PomodoroLiveSnapshot?,
  val alarms: List<PomodoroLiveAlarm>,
  val error: String?,
) {
  companion object {
    fun fromJson(json: JSONObject): PomodoroLiveResponse {
      val liveObj = json.optJSONObject("live")
      val alarmArray = json.optJSONArray("alarms")
      val alarms = ArrayList<PomodoroLiveAlarm>(alarmArray?.length() ?: 0)
      if (alarmArray != null) {
        for (i in 0 until alarmArray.length()) {
          val item = alarmArray.optJSONObject(i) ?: continue
          alarms.add(PomodoroLiveAlarm.fromJson(item))
        }
      }
      return PomodoroLiveResponse(
        ok = json.optBoolean("ok", false),
        live = liveObj?.let(PomodoroLiveSnapshot::fromJson),
        alarms = alarms,
        error = json.optString("error", "").ifBlank { null },
      )
    }
  }
}

/**
 * 实时横幅与后台重排番茄闹钟所需的本地化文案快照（由前端下发并持久化到 SharedPreferences）。
 */
data class PomodoroLiveUi(
  val locale: String = "zh-CN",
  val channelName: String = "番茄计时",
  val channelDescription: String = "显示进行中的番茄倒计时与快捷操作",
  val focusLabel: String = "专注",
  val breakLabel: String = "休",
  val longBreakLabel: String = "长休",
  val pausedLabel: String = "已暂停",
  val waitingBreakLabel: String = "待开始休息",
  val waitingLongBreakLabel: String = "待开始长休息",
  val waitingFocusTemplate: String = "待开始第 {{round}} 轮",
  val pauseAction: String = "暂停",
  val resumeAction: String = "继续",
  val skipBreakAction: String = "跳过休息",
  val advanceAction: String = "开始",
  val stopAction: String = "结束",
  val kindLabel: String = "番茄专注",
  val singleDoneTitle: String = "番茄完成",
  val singleDoneBodyTemplate: String = "专注 {{count}} 分钟，休息一下",
  val breakNextTemplate: String = "第 {{round}} 轮完成，休息 {{count}} 分钟",
  val longBreakNextTemplate: String = "最后一轮完成，长休息 {{count}} 分钟",
  val focusNextTemplate: String = "休息结束，开始第 {{round}} 轮",
  val cycleDoneTemplate: String = "本组完成：{{count}} 个番茄",
  val tapToContinue: String = "打开 Tau 继续下一阶段",
) {
  fun toJson(): JSONObject = JSONObject()
    .put("locale", locale)
    .put("channelName", channelName)
    .put("channelDescription", channelDescription)
    .put("focusLabel", focusLabel)
    .put("breakLabel", breakLabel)
    .put("longBreakLabel", longBreakLabel)
    .put("pausedLabel", pausedLabel)
    .put("waitingBreakLabel", waitingBreakLabel)
    .put("waitingLongBreakLabel", waitingLongBreakLabel)
    .put("waitingFocusTemplate", waitingFocusTemplate)
    .put("pauseAction", pauseAction)
    .put("resumeAction", resumeAction)
    .put("skipBreakAction", skipBreakAction)
    .put("advanceAction", advanceAction)
    .put("stopAction", stopAction)
    .put("kindLabel", kindLabel)
    .put("singleDoneTitle", singleDoneTitle)
    .put("singleDoneBodyTemplate", singleDoneBodyTemplate)
    .put("breakNextTemplate", breakNextTemplate)
    .put("longBreakNextTemplate", longBreakNextTemplate)
    .put("focusNextTemplate", focusNextTemplate)
    .put("cycleDoneTemplate", cycleDoneTemplate)
    .put("tapToContinue", tapToContinue)

  fun formatAlarmEntry(alarm: PomodoroLiveAlarm): ReminderEntry {
    val title: String
    val body: String
    when (alarm.kind) {
      "single-done" -> {
        title = singleDoneTitle
        body = replaceVars(singleDoneBodyTemplate, "count" to alarm.minutes.toString())
      }
      "break-next" -> {
        title = replaceVars(breakNextTemplate, "round" to alarm.round.toString(), "count" to alarm.minutes.toString())
        body = if (alarm.waiting) tapToContinue else ""
      }
      "long-break-next" -> {
        title = replaceVars(longBreakNextTemplate, "round" to alarm.round.toString(), "count" to alarm.minutes.toString())
        body = if (alarm.waiting) tapToContinue else ""
      }
      "focus-next" -> {
        title = replaceVars(focusNextTemplate, "round" to alarm.round.toString())
        body = if (alarm.waiting) tapToContinue else ""
      }
      else -> {
        title = replaceVars(cycleDoneTemplate, "count" to alarm.rounds.toString())
        body = ""
      }
    }
    return ReminderEntry(
      key = alarm.key,
      owner = alarm.owner,
      kind = "pomodoro",
      ownerId = alarm.ownerId,
      title = title,
      body = body,
      detail = "",
      actions = "none",
      at = alarm.at,
      ui = ReminderUi(
        locale = locale,
        snoozeMinutes = 10,
        kindLabel = kindLabel,
        completeLabel = "",
        ackLabel = "",
        snoozeLabel = "",
        snoozedBody = "",
      ),
    )
  }

  fun phaseShortLabel(snapshot: PomodoroLiveSnapshot): String = when {
    snapshot.isWaiting -> when (snapshot.waitingNext) {
      "long-break" -> longBreakLabel
      "break" -> breakLabel
      else -> focusLabel
    }
    snapshot.isPaused -> pausedLabel
    snapshot.phase == "long-break" -> longBreakLabel
    snapshot.phase == "break" -> breakLabel
    else -> focusLabel
  }

  fun subtitle(snapshot: PomodoroLiveSnapshot): String {
    val roundSuffix = if (snapshot.round != null && snapshot.rounds != null) {
      "${snapshot.round}/${snapshot.rounds}"
    } else {
      null
    }
    val base = when {
      snapshot.isWaiting -> when (snapshot.waitingNext) {
        "long-break" -> waitingLongBreakLabel
        "break" -> waitingBreakLabel
        else -> replaceVars(waitingFocusTemplate, "round" to ((snapshot.round ?: 1) + 1).toString())
      }
      snapshot.isPaused -> pausedLabel
      snapshot.phase == "long-break" -> longBreakLabel
      snapshot.phase == "break" -> breakLabel
      else -> snapshot.presetName.ifBlank { focusLabel }
    }
    return when {
      roundSuffix != null && !snapshot.isWaiting -> "$base · $roundSuffix"
      snapshot.isPaused && snapshot.presetName.isNotBlank() && roundSuffix == null -> "$base · ${snapshot.presetName}"
      else -> base
    }
  }

  companion object {
    fun fromJson(json: JSONObject?): PomodoroLiveUi {
      if (json == null) return PomodoroLiveUi()
      val d = PomodoroLiveUi()
      fun str(key: String, fallback: String) = json.optString(key, "").ifBlank { fallback }
      return PomodoroLiveUi(
        locale = str("locale", d.locale),
        channelName = str("channelName", d.channelName),
        channelDescription = str("channelDescription", d.channelDescription),
        focusLabel = str("focusLabel", d.focusLabel),
        breakLabel = str("breakLabel", d.breakLabel),
        longBreakLabel = str("longBreakLabel", d.longBreakLabel),
        pausedLabel = str("pausedLabel", d.pausedLabel),
        waitingBreakLabel = str("waitingBreakLabel", d.waitingBreakLabel),
        waitingLongBreakLabel = str("waitingLongBreakLabel", d.waitingLongBreakLabel),
        waitingFocusTemplate = str("waitingFocusTemplate", d.waitingFocusTemplate),
        pauseAction = str("pauseAction", d.pauseAction),
        resumeAction = str("resumeAction", d.resumeAction),
        skipBreakAction = str("skipBreakAction", d.skipBreakAction),
        advanceAction = str("advanceAction", d.advanceAction),
        stopAction = str("stopAction", d.stopAction),
        kindLabel = str("kindLabel", d.kindLabel),
        singleDoneTitle = str("singleDoneTitle", d.singleDoneTitle),
        singleDoneBodyTemplate = str("singleDoneBodyTemplate", d.singleDoneBodyTemplate),
        breakNextTemplate = str("breakNextTemplate", d.breakNextTemplate),
        longBreakNextTemplate = str("longBreakNextTemplate", d.longBreakNextTemplate),
        focusNextTemplate = str("focusNextTemplate", d.focusNextTemplate),
        cycleDoneTemplate = str("cycleDoneTemplate", d.cycleDoneTemplate),
        tapToContinue = str("tapToContinue", d.tapToContinue),
      )
    }

    private fun replaceVars(template: String, vararg pairs: Pair<String, String>): String {
      var result = template
      for ((k, v) in pairs) {
        result = result.replace("{{$k}}", v)
      }
      return result
    }
  }
}

fun formatLiveClock(ms: Long): String {
  val total = (if (ms < 0L) 0L else ms) / 1000L
  val hours = total / 3600L
  val minutes = (total % 3600L) / 60L
  val seconds = total % 60L
  return if (hours > 0L) {
    String.format("%d:%02d:%02d", hours, minutes, seconds)
  } else {
    String.format("%02d:%02d", minutes, seconds)
  }
}
