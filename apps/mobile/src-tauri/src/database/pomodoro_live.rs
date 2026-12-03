use serde::Serialize;
use tauri::AppHandle;

use super::pomodoro_active::settle_active;
use super::pomodoro_common::{now_millis, with_active};
use super::pomodoro_cycle::phase_ms;
#[cfg(any(target_os = "android", test))]
use super::pomodoro_cycle::{next_phase, PhaseStep};
use super::pomodoro_types::{PomodoroPhase, PomodoroSession};
use crate::database::calendar_time::CalendarTimeZone;

#[cfg(target_os = "android")]
use std::sync::OnceLock;
#[cfg(target_os = "android")]
use tauri::Emitter;

#[cfg(target_os = "android")]
static LIVE_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

/// 启动阶段登记 AppHandle，供安卓原生前台服务按钮经 JNI 直接驱动 Rust 番茄状态机。
pub fn register_pomodoro_live_app(app: AppHandle) {
    #[cfg(target_os = "android")]
    {
        let _ = LIVE_APP_HANDLE.set(app);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroLiveSnapshot {
    pub session_id: i64,
    pub owner: String,
    pub preset_name: String,
    /// running | paused | waiting
    pub status: String,
    /// countdown | countup
    pub mode: String,
    /// focus | break | long-break
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_next: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rounds: Option<i64>,
    pub elapsed_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remain_ms: Option<i64>,
    /// Chronometer 基准时刻（epoch ms）：倒计时运行态为结束时刻，正计时运行态为等效起点
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_at: Option<i64>,
    pub synced_at: i64,
}

#[cfg(any(target_os = "android", test))]
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroLiveAlarm {
    pub key: String,
    pub owner: String,
    pub owner_id: i64,
    pub at: i64,
    /// single-done | break-next | long-break-next | focus-next | cycle-done
    pub kind: String,
    pub round: i64,
    pub rounds: i64,
    pub minutes: i64,
    pub waiting: bool,
}

#[cfg(target_os = "android")]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroLiveResponse {
    pub ok: bool,
    pub live: Option<PomodoroLiveSnapshot>,
    pub alarms: Vec<PomodoroLiveAlarm>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn phase_str(phase: PomodoroPhase) -> &'static str {
    match phase {
        PomodoroPhase::Focus => "focus",
        PomodoroPhase::Break => "break",
        PomodoroPhase::LongBreak => "long-break",
    }
}

fn compute_elapsed_ms(session: &PomodoroSession, now: i64) -> i64 {
    let mut pause_total = session.pause_total_ms;
    if session.status == "paused" {
        if let Some(last) = session.pauses.last() {
            if last.end.is_none() {
                pause_total += (now - last.start).max(0);
            }
        }
    }
    (now - session.start_time - pause_total).max(0)
}

#[cfg(any(target_os = "android", test))]
fn rounded_minutes(ms: i64) -> i64 {
    ((ms as f64) / 60_000.0).round() as i64
}

pub(crate) fn build_live_snapshot(
    session: &PomodoroSession,
    preset_name: &str,
    now: i64,
) -> PomodoroLiveSnapshot {
    let elapsed_ms = compute_elapsed_ms(session, now);
    let expected = session.expected_ms.filter(|v| *v > 0);
    let mode = if expected.is_some() {
        "countdown"
    } else {
        "countup"
    };
    let owner = match &session.cycle {
        Some(cycle) => format!("pomodoro:{}", cycle.cycle_id),
        None => format!("pomodoro:{}", session.id),
    };
    let phase = session
        .cycle
        .as_ref()
        .map_or("focus", |cycle| phase_str(cycle.phase))
        .to_string();
    let waiting_next = session
        .cycle
        .as_ref()
        .and_then(|cycle| cycle.waiting.as_ref())
        .map(|waiting| phase_str(waiting.next).to_string());
    let status = if waiting_next.is_some() {
        "waiting".to_string()
    } else {
        session.status.clone()
    };
    let remain_ms = if let Some(cycle) = &session.cycle {
        if let Some(waiting) = &cycle.waiting {
            Some(phase_ms(cycle, waiting.next))
        } else {
            expected.map(|exp| (exp - elapsed_ms).max(0))
        }
    } else {
        expected.map(|exp| (exp - elapsed_ms).max(0))
    };
    let target_at = if status == "running" {
        if let Some(rem) = remain_ms {
            Some(now + rem)
        } else {
            Some(now - elapsed_ms)
        }
    } else {
        None
    };

    PomodoroLiveSnapshot {
        session_id: session.id,
        owner,
        preset_name: preset_name.to_string(),
        status,
        mode: mode.to_string(),
        phase,
        waiting_next,
        round: session.cycle.as_ref().map(|c| c.round),
        rounds: session.cycle.as_ref().map(|c| c.rounds),
        elapsed_ms,
        remain_ms,
        target_at,
        synced_at: now,
    }
}

/// 推算当前活动会话未来的到点闹钟（口径与前端 scheduler.ts 一致），
/// 供安卓后台按钮暂停/继续/跳过后原生直接重排 `pomodoro:*` 闹钟。
#[cfg(any(target_os = "android", test))]
pub(crate) fn build_live_alarms(session: &PomodoroSession, now: i64) -> Vec<PomodoroLiveAlarm> {
    if session.status != "running" {
        return vec![];
    }
    let Some(expected) = session.expected_ms.filter(|v| *v > 0) else {
        return vec![];
    };
    let elapsed_ms = compute_elapsed_ms(session, now);
    if let Some(cycle) = &session.cycle {
        if cycle.waiting.is_some() {
            return vec![];
        }
        let mut alarms = Vec::new();
        let mut at = now + (expected - elapsed_ms).max(0);
        let mut current = cycle.clone();
        let limit = (cycle.rounds.max(1) * 2 + 1) as usize;
        for _ in 0..limit {
            let step = next_phase(&current);
            let (kind, round, minutes, waiting, next_state) = match step {
                PhaseStep::Done => ("cycle-done", current.round, 0, false, None),
                PhaseStep::Phase { phase, round } => {
                    let (kind, display_round, minutes) = match phase {
                        PomodoroPhase::Focus => ("focus-next", round, 0),
                        PomodoroPhase::Break => {
                            ("break-next", current.round, rounded_minutes(cycle.break_ms))
                        }
                        PomodoroPhase::LongBreak => (
                            "long-break-next",
                            current.round,
                            rounded_minutes(cycle.long_break_ms),
                        ),
                    };
                    (
                        kind,
                        display_round,
                        minutes,
                        !cycle.auto_advance,
                        Some((phase, round)),
                    )
                }
            };
            if at > now {
                alarms.push(PomodoroLiveAlarm {
                    key: format!("pomodoro:{}:{}", cycle.cycle_id, at),
                    owner: format!("pomodoro:{}", cycle.cycle_id),
                    owner_id: cycle.cycle_id,
                    at,
                    kind: kind.to_string(),
                    round,
                    rounds: cycle.rounds,
                    minutes,
                    waiting,
                });
            }
            let Some((next_p, next_r)) = next_state else {
                break;
            };
            if !cycle.auto_advance {
                break;
            }
            at += phase_ms(cycle, next_p);
            current.phase = next_p;
            current.round = next_r;
        }
        return alarms;
    }

    let at = now + (expected - elapsed_ms).max(0);
    if at <= now {
        return vec![];
    }
    vec![PomodoroLiveAlarm {
        key: format!("pomodoro:{}", session.id),
        owner: format!("pomodoro:{}", session.id),
        owner_id: session.id,
        at,
        kind: "single-done".to_string(),
        round: 1,
        rounds: 1,
        minutes: rounded_minutes(expected),
        waiting: false,
    }]
}

/// 单次倒计时闹钟触发时留 1.5s 抖动容差，避免 AlarmManager 略早唤醒导致未结算。
#[cfg(any(target_os = "android", test))]
pub(crate) fn is_single_countdown_due(session: &PomodoroSession, now: i64) -> bool {
    if session.cycle.is_some() || session.status != "running" {
        return false;
    }
    let Some(expected) = session.expected_ms.filter(|v| *v > 0) else {
        return false;
    };
    let end_at = session.start_time + session.pause_total_ms + expected;
    end_at <= now + 1_500
}

#[tauri::command]
pub fn pomodoro_get_live_snapshot(
    app: AppHandle,
    time_zone: CalendarTimeZone,
) -> Result<Option<PomodoroLiveSnapshot>, String> {
    with_active(&app, |slot, _| {
        settle_active(&app, slot, time_zone)?;
        let now = now_millis();
        Ok(slot
            .as_ref()
            .map(|active| build_live_snapshot(&active.session, &active.preset_name, now)))
    })
}

#[cfg(target_os = "android")]
fn read_live_state(
    app: &AppHandle,
    time_zone: CalendarTimeZone,
) -> Result<(Option<PomodoroLiveSnapshot>, Vec<PomodoroLiveAlarm>), String> {
    with_active(app, |slot, _| {
        settle_active(app, slot, time_zone)?;
        let now = now_millis();
        Ok(match slot.as_ref() {
            Some(active) => (
                Some(build_live_snapshot(
                    &active.session,
                    &active.preset_name,
                    now,
                )),
                build_live_alarms(&active.session, now),
            ),
            None => (None, vec![]),
        })
    })
}

#[cfg(target_os = "android")]
fn dispatch_live_action(
    app: &AppHandle,
    action: &str,
    time_zone: CalendarTimeZone,
) -> PomodoroLiveResponse {
    use super::pomodoro_active::{
        pomodoro_advance_phase, pomodoro_pause_session, pomodoro_resume_session,
        pomodoro_skip_break, pomodoro_stop_session,
    };
    use super::pomodoro_types::StopPomodoroSessionPayload;

    let mut mutated = false;
    let action_result: Result<(), String> = match action {
        "pause" => {
            mutated = true;
            pomodoro_pause_session(app.clone(), time_zone).map(|_| ())
        }
        "resume" => {
            mutated = true;
            pomodoro_resume_session(app.clone()).map(|_| ())
        }
        "stop" => {
            mutated = true;
            pomodoro_stop_session(
                app.clone(),
                StopPomodoroSessionPayload { as_complete: true },
                time_zone,
            )
            .map(|_| ())
        }
        "skip_break" => {
            mutated = true;
            pomodoro_skip_break(app.clone(), time_zone).map(|_| ())
        }
        "advance" => {
            mutated = true;
            pomodoro_advance_phase(app.clone(), time_zone).map(|_| ())
        }
        "settle_due" => {
            let before = with_active(app, |slot, _| {
                let prev_id = slot.as_ref().map(|a| a.session.id);
                let prev_waiting = slot
                    .as_ref()
                    .and_then(|a| a.session.cycle.as_ref())
                    .and_then(|c| c.waiting.as_ref())
                    .map(|w| w.next);
                settle_active(app, slot, time_zone)?;
                let now = now_millis();
                let single_due = slot
                    .as_ref()
                    .is_some_and(|a| is_single_countdown_due(&a.session, now));
                let next_id = slot.as_ref().map(|a| a.session.id);
                let next_waiting = slot
                    .as_ref()
                    .and_then(|a| a.session.cycle.as_ref())
                    .and_then(|c| c.waiting.as_ref())
                    .map(|w| w.next);
                Ok((
                    single_due,
                    prev_id != next_id || prev_waiting != next_waiting,
                ))
            });
            match before {
                Ok((true, _)) => {
                    mutated = true;
                    pomodoro_stop_session(
                        app.clone(),
                        StopPomodoroSessionPayload { as_complete: true },
                        time_zone,
                    )
                    .map(|_| ())
                }
                Ok((false, changed)) => {
                    mutated = changed;
                    Ok(())
                }
                Err(error) => Err(error),
            }
        }
        "sync" | "refresh" => Ok(()),
        other => Err(format!("POMODORO_LIVE_UNKNOWN_ACTION: {other}")),
    };

    if mutated {
        let _ = app.emit("pomodoro-live-changed", ());
    }

    match read_live_state(app, time_zone) {
        Ok((live, alarms)) => PomodoroLiveResponse {
            ok: action_result.is_ok(),
            live,
            alarms,
            error: action_result.err(),
        },
        Err(read_error) => PomodoroLiveResponse {
            ok: false,
            live: None,
            alarms: vec![],
            error: Some(action_result.err().unwrap_or(read_error)),
        },
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_app_tauri_local_1notify_PomodoroLiveBridge_nativeDispatch<'local>(
    mut env: jni::JNIEnv<'local>,
    _class: jni::objects::JClass<'local>,
    action: jni::objects::JString<'local>,
    tz_id: jni::objects::JString<'local>,
) -> jni::sys::jstring {
    let action_str: String = env
        .get_string(&action)
        .map(Into::into)
        .unwrap_or_else(|_| "sync".to_string());
    let tz_str: String = env
        .get_string(&tz_id)
        .map(Into::into)
        .unwrap_or_else(|_| "UTC".to_string());

    let payload = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let Some(app) = LIVE_APP_HANDLE.get() else {
            return PomodoroLiveResponse {
                ok: false,
                live: None,
                alarms: vec![],
                error: Some("POMODORO_APP_NOT_READY".to_string()),
            };
        };
        let tz = tz_str.parse::<chrono_tz::Tz>().unwrap_or(chrono_tz::UTC);
        dispatch_live_action(app, &action_str, CalendarTimeZone(tz))
    }))
    .unwrap_or_else(|_| PomodoroLiveResponse {
        ok: false,
        live: None,
        alarms: vec![],
        error: Some("POMODORO_LIVE_PANIC".to_string()),
    });

    let json = serde_json::to_string(&payload).unwrap_or_else(|_| {
        r#"{"ok":false,"live":null,"alarms":[],"error":"SERIALIZE_FAILED"}"#.to_string()
    });
    env.new_string(json)
        .map(|value| value.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

#[cfg(test)]
mod tests {
    use super::super::pomodoro_types::{
        PomodoroCycleState, PomodoroCycleWaiting, PomodoroPauseSpan,
    };
    use super::*;

    fn base_session(start: i64, expected_ms: Option<i64>) -> PomodoroSession {
        PomodoroSession {
            id: start,
            preset_id: 1,
            start_time: start,
            end_time: None,
            expected_ms,
            focus_ms: 0,
            pause_total_ms: 0,
            pause_count: 0,
            pauses: vec![],
            status: "running".to_string(),
            create_time: start,
            update_time: start,
            cycle_id: None,
            cycle_round: None,
            cycle: None,
        }
    }

    #[test]
    fn snapshot_and_alarms_for_running_and_paused_countdown() {
        let start = 1_700_000_000_000;
        let mut session = base_session(start, Some(25 * 60_000));
        let now = start + 10 * 60_000;

        let running = build_live_snapshot(&session, "深度工作", now);
        assert_eq!(running.status, "running");
        assert_eq!(running.mode, "countdown");
        assert_eq!(running.phase, "focus");
        assert_eq!(running.elapsed_ms, 10 * 60_000);
        assert_eq!(running.remain_ms, Some(15 * 60_000));
        assert_eq!(running.target_at, Some(start + 25 * 60_000));

        let alarms = build_live_alarms(&session, now);
        assert_eq!(alarms.len(), 1);
        assert_eq!(alarms[0].key, format!("pomodoro:{start}"));
        assert_eq!(alarms[0].at, start + 25 * 60_000);
        assert_eq!(alarms[0].kind, "single-done");
        assert_eq!(alarms[0].minutes, 25);

        session.status = "paused".to_string();
        session.pauses.push(PomodoroPauseSpan {
            start: now,
            end: None,
        });
        let paused = build_live_snapshot(&session, "深度工作", now + 3 * 60_000);
        assert_eq!(paused.status, "paused");
        assert_eq!(paused.remain_ms, Some(15 * 60_000));
        assert_eq!(paused.target_at, None);
        assert!(build_live_alarms(&session, now + 3 * 60_000).is_empty());
    }

    #[test]
    fn snapshot_for_countup_and_cycle_waiting() {
        let start = 1_700_000_000_000;
        let countup = base_session(start, None);
        let snap = build_live_snapshot(&countup, "自由专注", start + 120_000);
        assert_eq!(snap.mode, "countup");
        assert_eq!(snap.remain_ms, None);
        assert_eq!(snap.target_at, Some(start));
        assert!(build_live_alarms(&countup, start + 120_000).is_empty());

        let mut cycle_session = base_session(start, Some(25 * 60_000));
        cycle_session.cycle = Some(PomodoroCycleState {
            cycle_id: start,
            rounds: 2,
            round: 1,
            phase: PomodoroPhase::Focus,
            focus_ms: 25 * 60_000,
            break_ms: 5 * 60_000,
            long_break_ms: 15 * 60_000,
            auto_advance: true,
            waiting: None,
        });
        let alarms = build_live_alarms(&cycle_session, start + 60_000);
        assert_eq!(alarms.len(), 4);
        assert_eq!(alarms[0].kind, "break-next");
        assert_eq!(alarms[1].kind, "focus-next");
        assert_eq!(alarms[2].kind, "long-break-next");
        assert_eq!(alarms[3].kind, "cycle-done");

        cycle_session.cycle.as_mut().unwrap().waiting = Some(PomodoroCycleWaiting {
            next: PomodoroPhase::Break,
        });
        let waiting = build_live_snapshot(&cycle_session, "循环", start + 25 * 60_000);
        assert_eq!(waiting.status, "waiting");
        assert_eq!(waiting.waiting_next.as_deref(), Some("break"));
        assert_eq!(waiting.remain_ms, Some(5 * 60_000));
        assert_eq!(waiting.target_at, None);
        assert!(build_live_alarms(&cycle_session, start + 25 * 60_000).is_empty());
    }

    #[test]
    fn single_countdown_due_allows_small_alarm_jitter() {
        let start = 1_700_000_000_000;
        let session = base_session(start, Some(25 * 60_000));
        let end = start + 25 * 60_000;
        assert!(!is_single_countdown_due(&session, end - 5_000));
        assert!(is_single_countdown_due(&session, end - 1_000));
        assert!(is_single_countdown_due(&session, end + 2_000));
    }
}
