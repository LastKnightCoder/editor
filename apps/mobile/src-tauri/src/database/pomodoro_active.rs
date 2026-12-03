use rusqlite::params;
use tauri::AppHandle;

use super::pomodoro_common::{
    format_db_error, now_millis, query_preset_by_id, with_active, MIN_FOCUS_MS,
};
use super::pomodoro_cycle::{enter_phase, settle, skip_break, PhaseStep};
use super::pomodoro_types::{
    ActivePomodoro, PomodoroCycleState, PomodoroPauseSpan, PomodoroPhase, PomodoroSession,
    StartPomodoroSessionPayload, StopPomodoroSessionPayload,
};
use crate::database::calendar_time::CalendarTimeZone;
use crate::database::schema;

fn log_session(event: &str, session: &PomodoroSession) {
    crate::logger::info(format!(
        "[pomodoro] {event} session_id={} start_at={} expected_ms={:?} pause_total_ms={} status={} cycle_id={:?} phase={:?} round={:?} waiting={}",
        session.id,
        session.start_time,
        session.expected_ms,
        session.pause_total_ms,
        session.status,
        session.cycle.as_ref().map(|cycle| cycle.cycle_id),
        session.cycle.as_ref().map(|cycle| cycle.phase),
        session.cycle.as_ref().map(|cycle| cycle.round),
        session.cycle.as_ref().is_some_and(|cycle| cycle.waiting.is_some()),
    ));
}

/// 把活动循环里已经到点的阶段结算到现在：到点的专注在同一事务里落库，成功后才推进槽位；
/// 落库失败时槽位不变，下次调用重试，不会重复记。
pub(crate) fn settle_active(
    app: &AppHandle,
    slot: &mut Option<ActivePomodoro>,
    time_zone: CalendarTimeZone,
) -> Result<(), String> {
    let Some(active) = slot.as_ref() else {
        return Ok(());
    };
    if active.session.cycle.is_none() {
        return Ok(());
    }
    let now = now_millis();
    let (next, mut records) = settle(&active.session, now);
    let changed = next.as_ref() != Some(&active.session);
    if changed {
        let due_at = active.session.start_time
            + active.session.pause_total_ms
            + active.session.expected_ms.unwrap_or(0);
        log_session("settle-start", &active.session);
        crate::logger::info(format!(
            "[pomodoro] settle-timing due_at={due_at} processed_at={now} delay_ms={} records={}",
            now - due_at,
            records.len(),
        ));
    }
    if !records.is_empty() {
        if let Err(error) = insert_finished_sessions(app, &mut records, time_zone) {
            crate::logger::warn(format!("[pomodoro] settle-failed: {error}"));
            return Err(error);
        }
    }
    if changed {
        match &next {
            Some(session) => log_session("settle-complete", session),
            None => crate::logger::info("[pomodoro] cycle-completed"),
        }
    }
    match next {
        Some(session) => slot.as_mut().unwrap().session = session,
        None => *slot = None,
    }
    Ok(())
}

// ── 会话命令 ──

#[tauri::command]
pub fn pomodoro_get_active_session(
    app: AppHandle,
    time_zone: CalendarTimeZone,
) -> Result<Option<PomodoroSession>, String> {
    with_active(&app, |slot, _| {
        settle_active(&app, slot, time_zone)?;
        Ok(slot.as_ref().map(|a| a.session.clone()))
    })
}

#[tauri::command]
pub fn pomodoro_start_session(
    app: AppHandle,
    payload: StartPomodoroSessionPayload,
) -> Result<PomodoroSession, String> {
    let conn = schema::open_active_database(&app)?;
    let preset = query_preset_by_id(&conn, payload.preset_id)?
        .ok_or_else(|| "POMODORO_PRESET_NOT_FOUND: 预设不存在".to_string())?;
    if preset.archived {
        return Err("POMODORO_PRESET_ARCHIVED: 预设已归档".to_string());
    }
    let now = now_millis();
    let expected_ms = payload.expected_ms.filter(|v| *v > 0);
    let minute = 60_000;
    // 倒计时且轮数 ≥ 2 才是循环；预设快照进会话，运行中改预设不影响这一组
    let cycle = expected_ms
        .filter(|_| preset.mode == "countdown" && preset.rounds > 1)
        .map(|focus_ms| PomodoroCycleState {
            cycle_id: now,
            rounds: preset.rounds,
            round: 1,
            phase: PomodoroPhase::Focus,
            focus_ms,
            break_ms: preset.break_min * minute,
            long_break_ms: preset.long_break_min * minute,
            auto_advance: preset.auto_advance,
            waiting: None,
        });
    let session = PomodoroSession {
        id: now,
        preset_id: preset.id,
        start_time: now,
        end_time: None,
        expected_ms,
        focus_ms: 0,
        pause_total_ms: 0,
        pause_count: 0,
        pauses: vec![],
        status: "running".to_string(),
        create_time: now,
        update_time: now,
        cycle_id: None,
        cycle_round: None,
        cycle,
    };
    // "无活动会话"检查与放入在同一临界区：并发 start 只有一个能成功
    with_active(&app, |slot, db_name| {
        if slot.is_some() {
            return Err("POMODORO_ACTIVE_EXISTS: 已有进行中的专注".to_string());
        }
        *slot = Some(ActivePomodoro {
            db_name: db_name.to_string(),
            preset_name: preset.name.clone(),
            session: session.clone(),
        });
        log_session("session-started", &session);
        Ok(session)
    })
}

#[tauri::command]
pub fn pomodoro_pause_session(
    app: AppHandle,
    time_zone: CalendarTimeZone,
) -> Result<Option<PomodoroSession>, String> {
    with_active(&app, |slot, _| {
        settle_active(&app, slot, time_zone)?;
        let Some(active) = slot.as_mut() else {
            return Err("POMODORO_NO_ACTIVE: 没有进行中的专注".to_string());
        };
        let waiting = active
            .session
            .cycle
            .as_ref()
            .is_some_and(|c| c.waiting.is_some());
        if active.session.status != "running" || waiting {
            return Err("POMODORO_NOT_RUNNING: 专注不在运行状态".to_string());
        }
        let now = now_millis();
        active.session.pauses.push(PomodoroPauseSpan {
            start: now,
            end: None,
        });
        active.session.pause_count += 1;
        active.session.status = "paused".to_string();
        active.session.update_time = now;
        log_session("session-paused", &active.session);
        Ok(Some(active.session.clone()))
    })
}

#[tauri::command]
pub fn pomodoro_resume_session(app: AppHandle) -> Result<Option<PomodoroSession>, String> {
    with_active(&app, |slot, _| {
        let Some(active) = slot.as_mut() else {
            return Err("POMODORO_NO_ACTIVE: 没有进行中的专注".to_string());
        };
        if active.session.status != "paused" {
            return Err("POMODORO_NOT_PAUSED: 专注不在暂停状态".to_string());
        }
        let now = now_millis();
        if let Some(last) = active.session.pauses.last_mut() {
            if last.end.is_none() {
                last.end = Some(now);
            }
        }
        active.session.pause_total_ms = active
            .session
            .pauses
            .iter()
            .map(|p| p.end.unwrap_or(now) - p.start)
            .sum::<i64>()
            .max(0);
        active.session.status = "running".to_string();
        active.session.update_time = now;
        log_session("session-resumed", &active.session);
        Ok(Some(active.session.clone()))
    })
}

#[tauri::command]
pub fn pomodoro_stop_session(
    app: AppHandle,
    payload: StopPomodoroSessionPayload,
    time_zone: CalendarTimeZone,
) -> Result<Option<PomodoroSession>, String> {
    // 锁内结算并取出会话，锁外落库；落库失败且槽位未被新会话占用时放回，避免误丢
    let taken = with_active(&app, |slot, _| {
        let had_session = slot.is_some();
        settle_active(&app, slot, time_zone)?;
        Ok((had_session, slot.take()))
    })?;
    let (preset_name, mut session) = match taken {
        (_, Some(active)) => (active.preset_name, active.session),
        // 结算时整组刚好走完：记录已落库，没有可结束的了
        (true, None) => return Ok(None),
        (false, None) => return Err("POMODORO_NO_ACTIVE: 没有进行中的专注".to_string()),
    };
    log_session("session-stop-request", &session);
    // 休息中或停住等确认时结束只收组，没有要记的专注
    if let Some(cycle) = &session.cycle {
        if cycle.phase != PomodoroPhase::Focus || cycle.waiting.is_some() {
            crate::logger::info("[pomodoro] session-stopped saved=false reason=rest-or-waiting");
            return Ok(None);
        }
    }
    let now = now_millis();
    if session.status == "paused" {
        if let Some(last) = session.pauses.last_mut() {
            if last.end.is_none() {
                last.end = Some(now);
            }
        }
    }
    let pause_total_ms = session
        .pauses
        .iter()
        .map(|p| p.end.unwrap_or(now) - p.start)
        .sum::<i64>()
        .max(0);
    let mut focus_ms = (now - session.start_time - pause_total_ms).max(0);
    let mut end_time = now;
    // 倒计时在后台到点时 WebView 已挂起，回到前台才收尾：专注时长与结束时刻按到点那一刻记，
    // 不把锁屏后多出的时间算进去
    if let Some(expected) = session.expected_ms.filter(|value| focus_ms > *value) {
        focus_ms = expected;
        end_time = session.start_time + pause_total_ms + expected;
    }
    // 对齐桌面端：不足 5 分钟不落库，直接丢弃
    if focus_ms < MIN_FOCUS_MS {
        crate::logger::info(format!(
            "[pomodoro] session-stopped session_id={} saved=false reason=too-short focus_ms={focus_ms}",
            session.id,
        ));
        return Ok(None);
    }
    session.end_time = Some(end_time);
    session.focus_ms = focus_ms;
    session.pause_total_ms = pause_total_ms;
    session.status = if payload.as_complete {
        "completed"
    } else {
        "stopped"
    }
    .to_string();
    session.update_time = now;
    crate::logger::info(format!(
        "[pomodoro] session-stop-timing session_id={} ended_at={end_time} processed_at={now} delay_ms={} as_complete={}",
        session.id,
        now - end_time,
        payload.as_complete,
    ));
    let live = session.clone();
    session.cycle_id = live.cycle.as_ref().map(|c| c.cycle_id);
    session.cycle_round = live.cycle.as_ref().map(|c| c.round);
    session.cycle = None;

    let mut records = vec![session];
    if let Err(error) = insert_finished_sessions(&app, &mut records, time_zone) {
        crate::logger::warn(format!("[pomodoro] session-save-failed: {error}"));
        let _ = with_active(&app, |slot, db_name| {
            if slot.is_none() {
                *slot = Some(ActivePomodoro {
                    db_name: db_name.to_string(),
                    preset_name: preset_name.clone(),
                    session: live,
                });
            }
            Ok(())
        });
        return Err(error);
    }
    crate::logger::info(format!(
        "[pomodoro] session-stopped saved=true record_id={:?}",
        records.last().map(|session| session.id),
    ));
    Ok(records.pop())
}

/// 跳过休息：普通休息进下一轮专注，长休息直接收组
#[tauri::command]
pub fn pomodoro_skip_break(
    app: AppHandle,
    time_zone: CalendarTimeZone,
) -> Result<Option<PomodoroSession>, String> {
    with_active(&app, |slot, _| {
        settle_active(&app, slot, time_zone)?;
        let Some(active) = slot.as_mut() else {
            return Err("POMODORO_NO_ACTIVE: 没有进行中的专注".to_string());
        };
        let step = active
            .session
            .cycle
            .as_ref()
            .and_then(skip_break)
            .ok_or_else(|| "POMODORO_NOT_IN_BREAK: 当前不在休息".to_string())?;
        match step {
            PhaseStep::Done => *slot = None,
            PhaseStep::Phase { phase, round } => {
                enter_phase(&mut active.session, phase, round, now_millis())
            }
        }
        match slot.as_ref() {
            Some(active) => log_session("break-skipped", &active.session),
            None => crate::logger::info("[pomodoro] break-skipped cycle_completed=true"),
        }
        Ok(slot.as_ref().map(|a| a.session.clone()))
    })
}

/// 停住等确认时继续：进入待开始的阶段
#[tauri::command]
pub fn pomodoro_advance_phase(
    app: AppHandle,
    time_zone: CalendarTimeZone,
) -> Result<Option<PomodoroSession>, String> {
    with_active(&app, |slot, _| {
        settle_active(&app, slot, time_zone)?;
        let Some(active) = slot.as_mut() else {
            return Err("POMODORO_NO_ACTIVE: 没有进行中的专注".to_string());
        };
        let Some(cycle) = active.session.cycle.as_ref() else {
            return Err("POMODORO_NOT_WAITING: 没有待开始的阶段".to_string());
        };
        let Some(next) = cycle.waiting.as_ref().map(|w| w.next) else {
            return Err("POMODORO_NOT_WAITING: 没有待开始的阶段".to_string());
        };
        // 停在专注结束后时 round 还是上一轮，进入专注要 +1
        let round = if next == PomodoroPhase::Focus {
            cycle.round + 1
        } else {
            cycle.round
        };
        enter_phase(&mut active.session, next, round, now_millis());
        log_session("phase-advanced", &active.session);
        Ok(Some(active.session.clone()))
    })
}

/// 已结束的专注落库（同一事务）：会话与日历联动一起提交，失败时整体回滚
fn insert_finished_sessions(
    app: &AppHandle,
    sessions: &mut [PomodoroSession],
    time_zone: CalendarTimeZone,
) -> Result<(), String> {
    let mut conn = schema::open_active_database(app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("POMODORO_STOP_FAILED", "begin transaction", e))?;
    for session in sessions.iter_mut() {
        insert_finished_session(&tx, session, time_zone)?;
    }
    tx.commit()
        .map_err(|e| format_db_error("POMODORO_STOP_FAILED", "commit session", e))?;
    Ok(())
}

fn insert_finished_session(
    tx: &rusqlite::Transaction,
    session: &mut PomodoroSession,
    time_zone: CalendarTimeZone,
) -> Result<(), String> {
    tx.execute(
        "INSERT INTO pomodoro_sessions \
         (preset_id, start_time, end_time, expected_ms, focus_ms, pause_total_ms, pause_count, pauses, status, \
          create_time, update_time, cycle_id, cycle_round) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            session.preset_id,
            session.start_time,
            session.end_time,
            session.expected_ms,
            session.focus_ms,
            session.pause_total_ms,
            session.pause_count,
            serde_json::to_string(&session.pauses)
                .map_err(|e| format_db_error("POMODORO_STOP_FAILED", "serialize pauses", e))?,
            session.status,
            session.create_time,
            session.update_time,
            session.cycle_id,
            session.cycle_round,
        ],
    )
    .map_err(|e| format_db_error("POMODORO_STOP_FAILED", "insert session", e))?;
    session.id = tx.last_insert_rowid();
    let preset_name = query_preset_by_id(tx, session.preset_id)
        .ok()
        .flatten()
        .map(|preset| preset.name)
        .unwrap_or_else(|| "未知".to_string());
    let session_end = session.end_time.unwrap_or(session.start_time);
    crate::database::calendar::create_calendar_events_for_session(
        tx,
        session.id,
        &preset_name,
        session.start_time,
        session_end,
        time_zone,
    )?;
    Ok(())
}
