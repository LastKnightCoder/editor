use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use tauri::AppHandle;

use super::pomodoro_common::{format_db_error, now_millis, parse_session_row, SESSION_COLUMNS};
use super::pomodoro_types::{
    DeletePomodoroSessionPayload, DeletePomodoroSessionsPayload, ListPomodoroSessionsPayload,
    PomodoroNote, PomodoroNotePage, PomodoroNoteRequest, PomodoroPauseSpan, PomodoroSession,
    UpdatePomodoroSessionPayload,
};
use crate::database::{calendar_time::CalendarTimeZone, schema};

#[tauri::command]
pub fn pomodoro_list_notes(
    app: AppHandle,
    payload: PomodoroNoteRequest,
) -> Result<PomodoroNotePage, String> {
    let conn = schema::open_active_database(&app)?;
    list_notes(&conn, payload)
}

fn list_notes(conn: &Connection, payload: PomodoroNoteRequest) -> Result<PomodoroNotePage, String> {
    let after = payload.after.unwrap_or(0);
    let limit = payload.limit.unwrap_or(50);
    if payload.session_id < 1 || after < 0 || !(1..=100).contains(&limit) {
        return Err("专注备注分页参数无效".into());
    }
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pomodoro_sessions WHERE id=?1)",
            [payload.session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("专注记录不存在".into());
    }
    let missing:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM pomodoro_calendar_mapping m LEFT JOIN calendar_event_records r ON r.id=m.calendar_event_id WHERE m.pomodoro_session_id=?1 AND r.id IS NULL)",[payload.session_id],|row|row.get(0)).map_err(|e|e.to_string())?;
    if missing {
        return Err("专注历史记录缺失，请先恢复资料".into());
    }
    let mut statement=conn.prepare("SELECT r.id,r.detail_content_id,r.title,r.start_date,r.start_time,r.end_time,NOT EXISTS(SELECT 1 FROM calendar_event e WHERE e.id=r.id) FROM calendar_event_records r WHERE r.id>?1 AND coalesce(r.detail_content_id,0)>0 AND EXISTS(SELECT 1 FROM pomodoro_calendar_mapping m WHERE m.pomodoro_session_id=?2 AND m.calendar_event_id=r.id) ORDER BY r.id LIMIT ?3").map_err(|e|e.to_string())?;
    let mut items = statement
        .query_map(params![after, payload.session_id, limit + 1], |row| {
            Ok(PomodoroNote {
                event_id: row.get(0)?,
                content_id: row.get(1)?,
                title: row.get(2)?,
                start_date: row.get(3)?,
                start_time: row.get(4)?,
                end_time: row.get(5)?,
                hidden: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if items.iter().any(|item| {
        item.event_id > 9_007_199_254_740_991
            || item.content_id > 9_007_199_254_740_991
            || item.start_date.abs_diff(0) > 8_640_000_000_000_000
    }) {
        return Err("专注备注地址或日期不能安全读取，原资料保留".into());
    }
    let more = items.len() > limit as usize;
    items.truncate(limit as usize);
    let next_after = if more {
        items.last().map(|item| item.event_id)
    } else {
        None
    };
    Ok(PomodoroNotePage { items, next_after })
}

#[tauri::command]
pub fn pomodoro_list_sessions(
    app: AppHandle,
    payload: ListPomodoroSessionsPayload,
) -> Result<Vec<PomodoroSession>, String> {
    let conn = schema::open_active_database(&app)?;
    let limit = payload.limit.unwrap_or(50).clamp(1, 200);
    let offset = payload.offset.unwrap_or(0).max(0);
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {SESSION_COLUMNS} FROM pomodoro_sessions \
             WHERE (?1 IS NULL OR preset_id = ?1) \
               AND (?2 IS NULL OR end_time >= ?2) \
               AND (?3 IS NULL OR end_time <= ?3) \
             ORDER BY end_time DESC, id DESC LIMIT ?4 OFFSET ?5"
        ))
        .map_err(|e| format_db_error("POMODORO_QUERY_FAILED", "prepare list sessions", e))?;
    let rows = stmt
        .query_map(
            params![payload.preset_id, payload.start, payload.end, limit, offset],
            parse_session_row,
        )
        .map_err(|e| format_db_error("POMODORO_QUERY_FAILED", "query sessions", e))?;
    let mut sessions = vec![];
    for row in rows {
        sessions.push(
            row.map_err(|e| format_db_error("POMODORO_QUERY_FAILED", "parse session row", e))?,
        );
    }
    Ok(sessions)
}

#[tauri::command]
pub fn pomodoro_update_session(
    app: AppHandle,
    payload: UpdatePomodoroSessionPayload,
    time_zone: CalendarTimeZone,
) -> Result<PomodoroSession, String> {
    let mut conn = schema::open_active_database(&app)?;
    update_session(&mut conn, payload.session_id, payload.focus_ms, time_zone)
}

pub(crate) fn update_session(
    conn: &mut Connection,
    session_id: i64,
    focus_ms: i64,
    time_zone: CalendarTimeZone,
) -> Result<PomodoroSession, String> {
    let tx = crate::database::capture::transaction_with_behavior(&conn, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let result = update_session_in_transaction(&tx, session_id, focus_ms, time_zone)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn update_session_in_transaction(
    tx: &Transaction<'_>,
    session_id: i64,
    focus_ms: i64,
    time_zone: CalendarTimeZone,
) -> Result<PomodoroSession, String> {
    if !(0..=9_007_199_254_740_991).contains(&focus_ms) {
        return Err("POMODORO_INVALID_FOCUS: 专注时长必须是非负毫秒整数".into());
    }
    let session = tx
        .query_row(
            &format!("SELECT {SESSION_COLUMNS} FROM pomodoro_sessions WHERE id = ?1"),
            [session_id],
            parse_session_row,
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("POMODORO_NOT_FOUND: 会话不存在")?;
    if session.end_time.is_none() {
        return Err("POMODORO_NOT_FOUND: 会话仍在进行中".into());
    }
    // 编辑不得把损坏的暂停 JSON 按空列表覆盖。
    let raw_pauses: String = tx
        .query_row(
            "SELECT pauses FROM pomodoro_sessions WHERE id=?1",
            [session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mut pauses: Vec<PomodoroPauseSpan> = serde_json::from_str(&raw_pauses)
        .map_err(|e| format!("暂停记录不能安全解释，原资料保留: {e}"))?;
    pauses.sort_by_key(|pause| pause.start);
    let mut end = session
        .start_time
        .checked_add(focus_ms)
        .ok_or("调整后的结束时间超出范围")?;
    let mut pause_end_at = session.start_time;
    let mut valid_pauses = Vec::new();
    let mut pause_total = 0i64;
    for pause in pauses {
        if pause.start.abs_diff(0) > 9_007_199_254_740_991
            || pause
                .end
                .is_some_and(|stop| stop < pause.start || stop.abs_diff(0) > 9_007_199_254_740_991)
            || pause.start < pause_end_at
        {
            return Err("暂停记录不能安全解释，原资料保留".into());
        }
        pause_end_at = pause.end.unwrap_or(pause.start);
        if pause.start < end {
            if let Some(stop) = pause.end {
                let length = stop - pause.start;
                if length > 0 {
                    end = end.checked_add(length).ok_or("调整后的结束时间超出范围")?;
                    pause_total = pause_total
                        .checked_add(length)
                        .ok_or("暂停总时长超出范围")?;
                    valid_pauses.push(pause);
                }
            }
        }
    }
    use chrono::TimeZone;
    if end.abs_diff(0) > 8_640_000_000_000_000
        || time_zone.0.timestamp_millis_opt(end).single().is_none()
    {
        return Err("调整后的结束时间超出范围".into());
    }
    tx.execute("UPDATE pomodoro_sessions SET focus_ms=?1,end_time=?2,pause_total_ms=?3,pause_count=?4,pauses=?5,update_time=?6 WHERE id=?7",params![focus_ms,end,pause_total,valid_pauses.len() as i64,serde_json::to_string(&valid_pauses).map_err(|e|e.to_string())?,now_millis(),session_id]).map_err(|e|e.to_string())?;
    crate::database::calendar::replan_session_calendar(
        tx,
        session_id,
        session.start_time,
        end,
        time_zone,
    )?;
    tx.query_row(
        &format!("SELECT {SESSION_COLUMNS} FROM pomodoro_sessions WHERE id=?1"),
        [session_id],
        parse_session_row,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pomodoro_delete_session(
    app: AppHandle,
    payload: DeletePomodoroSessionPayload,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn.transaction()
        .map_err(|e| format_db_error("POMODORO_DELETE_FAILED", "begin transaction", e))?;
    // 删会话同步清日历事件与映射（对齐桌面 deleteSession）
    crate::database::calendar::delete_calendar_events_for_session(&tx, payload.session_id)?;
    tx.execute(
        "DELETE FROM pomodoro_sessions WHERE id = ?1",
        params![payload.session_id],
    )
    .map_err(|e| format_db_error("POMODORO_DELETE_FAILED", "delete session", e))?;
    tx.commit()
        .map_err(|e| format_db_error("POMODORO_DELETE_FAILED", "commit delete session", e))?;
    Ok(payload.session_id)
}

#[tauri::command]
pub fn pomodoro_delete_sessions(
    app: AppHandle,
    payload: DeletePomodoroSessionsPayload,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    // 事务保证要么全删要么全留；total 只计实际删除的行数
    let tx = conn.transaction()
        .map_err(|e| format_db_error("POMODORO_DELETE_FAILED", "begin transaction", e))?;
    let mut total = 0i64;
    for id in &payload.session_ids {
        crate::database::calendar::delete_calendar_events_for_session(&tx, *id)?;
        total += tx
            .execute("DELETE FROM pomodoro_sessions WHERE id = ?1", params![id])
            .map_err(|e| format_db_error("POMODORO_DELETE_FAILED", "delete sessions", e))?
            as i64;
    }
    tx.commit()
        .map_err(|e| format_db_error("POMODORO_DELETE_FAILED", "commit delete sessions", e))?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::DateTime;
    use serde::Deserialize;

    pub(super) const MINUTE: i64 = 60_000;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct DurationCase {
        name: String,
        zone: String,
        start: String,
        focus_minutes: i64,
        pauses: Vec<PauseCase>,
        end_minutes: i64,
        pause_minutes: i64,
        segments: Vec<SegmentCase>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PauseCase {
        start_minutes: i64,
        end_minutes: i64,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SegmentCase {
        day: String,
        end_date: bool,
        from: i64,
        to: i64,
    }

    pub(super) fn instant(text: &str) -> i64 {
        DateTime::parse_from_rfc3339(text)
            .unwrap()
            .timestamp_millis()
    }

    pub(super) fn database(start: i64, pauses: &str) -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&connection).unwrap();
        connection.execute_batch("INSERT INTO calendar_group(id,name,is_system,system_key,create_time,update_time)VALUES(99,'system',1,'calendar:system',1,1);INSERT INTO calendar(id,title,color,group_id,system_key,create_time,update_time)VALUES(99,'pomo','red',99,'pomodoro:calendar',1,1);INSERT INTO pomodoro_presets(id,name,mode,create_time,update_time)VALUES(1,'renamed preset','countup',1,1)").unwrap();
        connection.execute("INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,pauses,create_time,update_time)VALUES(1,1,?1,?2,'completed',?3,1,1)",params![start,start+60*MINUTE,pauses]).unwrap();
        connection
    }

    pub(super) fn snapshot(connection: &Connection) -> Vec<Vec<String>> {
        [
            "pomodoro_sessions",
            "pomodoro_calendar_mapping",
            "calendar_event",
            "calendar_event_records",
            "calendar_event_origins",
            "contents",
            "operation",
            "data_change_log",
            "replica_install_context",
        ]
        .iter()
        .map(|table| {
            let mut statement = connection
                .prepare(&format!("SELECT * FROM {table} ORDER BY 1"))
                .unwrap();
            let count = statement.column_count();
            statement
                .query_map([], |row| {
                    Ok((0..count)
                        .map(|index| format!("{:?}", row.get_ref(index).unwrap()))
                        .collect::<Vec<_>>()
                        .join("|"))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        })
        .collect()
    }

    #[test]
    fn notes_page_includes_hidden_history_without_materializing_or_crossing_session_owner() {
        let start = instant("2026-02-01T23:30:00Z");
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let mut connection = database(start, "[]");
        let tx = connection.transaction().unwrap();
        crate::database::calendar::create_calendar_events_for_session(
            &tx,
            1,
            "notes",
            start,
            start + 60 * MINUTE,
            zone,
        )
        .unwrap();
        tx.execute_batch("INSERT INTO contents(id,content,ref_count,create_time,update_time)VALUES(500,'note',2,1,1);UPDATE calendar_event SET detail_content_id=500").unwrap();
        tx.commit().unwrap();
        update_session(&mut connection, 1, 5 * MINUTE, zone).unwrap();
        let before = snapshot(&connection);
        let first = list_notes(
            &connection,
            PomodoroNoteRequest {
                session_id: 1,
                after: None,
                limit: Some(1),
            },
        )
        .unwrap();
        assert_eq!(first.items.len(), 1);
        assert!(!first.items[0].hidden);
        assert_eq!(first.items[0].content_id, 500);
        let second = list_notes(
            &connection,
            PomodoroNoteRequest {
                session_id: 1,
                after: first.next_after,
                limit: Some(1),
            },
        )
        .unwrap();
        assert_eq!(second.items.len(), 1);
        assert!(second.items[0].hidden);
        assert_eq!(second.items[0].content_id, 500);
        assert_ne!(first.items[0].event_id, second.items[0].event_id);
        assert!(second.next_after.is_none());
        assert_eq!(snapshot(&connection), before);
        connection.execute_batch("INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,status,create_time,update_time)VALUES(2,1,0,1,'completed',1,1)").unwrap();
        assert!(list_notes(
            &connection,
            PomodoroNoteRequest {
                session_id: 2,
                after: None,
                limit: None
            }
        )
        .unwrap()
        .items
        .is_empty());
        assert!(list_notes(
            &connection,
            PomodoroNoteRequest {
                session_id: 999,
                after: None,
                limit: None
            }
        )
        .is_err());
        for limit in [0, 101] {
            assert!(list_notes(
                &connection,
                PomodoroNoteRequest {
                    session_id: 1,
                    after: None,
                    limit: Some(limit)
                }
            )
            .is_err());
        }
    }

    #[test]
    fn duration_and_calendar_match_shared_cross_platform_contract() {
        let cases: Vec<DurationCase> = serde_json::from_str(include_str!(
            "../../../../../packages/db-schema/fixtures/pomodoro-duration-v1.json"
        ))
        .unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let start = instant(&case.start);
            let pauses: Vec<_> = case
                .pauses
                .iter()
                .map(|pause| PomodoroPauseSpan {
                    start: start + pause.start_minutes * MINUTE,
                    end: Some(start + pause.end_minutes * MINUTE),
                })
                .collect();
            let mut connection = database(start, &serde_json::to_string(&pauses).unwrap());
            let zone = CalendarTimeZone(case.zone.parse().unwrap());
            let result = update_session(&mut connection, 1, case.focus_minutes * MINUTE, zone)
                .unwrap_or_else(|error| panic!("{}: {error}", case.name));
            assert_eq!(
                result.end_time,
                Some(start + case.end_minutes * MINUTE),
                "{}",
                case.name
            );
            assert_eq!(
                result.focus_ms,
                case.focus_minutes * MINUTE,
                "{}",
                case.name
            );
            assert_eq!(
                result.pause_total_ms,
                case.pause_minutes * MINUTE,
                "{}",
                case.name
            );
            let mut statement=connection.prepare("SELECT start_date,end_date,start_time,end_time FROM calendar_event ORDER BY start_date").unwrap();
            let actual = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            let expected: Vec<_> = case
                .segments
                .iter()
                .map(|span| {
                    (
                        instant(&span.day),
                        span.end_date.then(|| instant(&span.day)),
                        span.from,
                        span.to,
                    )
                })
                .collect();
            assert_eq!(actual, expected, "{}", case.name);
        }
    }

    #[test]
    fn shortening_and_extending_preserve_hidden_notes_original_times_and_addresses() {
        let start = instant("2026-02-01T23:30:00Z");
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let mut connection = database(start, "[]");
        {
            let tx = connection.transaction().unwrap();
            crate::database::calendar::create_calendar_events_for_session(
                &tx,
                1,
                "historical preset",
                start,
                start + 60 * MINUTE,
                zone,
            )
            .unwrap();
            tx.execute_batch("INSERT INTO contents(id,content,ref_count,create_time,update_time)VALUES(500,'historical note',1,1,1);UPDATE calendar_event SET detail_content_id=500,title='historical note label' WHERE start_time=0").unwrap();
            tx.commit().unwrap();
        }
        let originals = snapshot(&connection)[3].clone();
        let second: i64 = connection
            .query_row(
                "SELECT id FROM calendar_event WHERE start_time=0",
                [],
                |row| row.get(0),
            )
            .unwrap();
        update_session(&mut connection, 1, 10 * MINUTE, zone).unwrap();
        let tx = connection.transaction().unwrap();
        crate::database::calendar::create_calendar_events_for_session(
            &tx,
            1,
            "renamed",
            start,
            start + 10 * MINUTE,
            zone,
        )
        .unwrap();
        tx.commit().unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM calendar_event WHERE id=?1",
                    [second],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        assert_eq!(snapshot(&connection)[3], originals);
        update_session(&mut connection, 1, 75 * MINUTE, zone).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT title,detail_content_id,end_time FROM calendar_event WHERE id=?1",
                    [second],
                    |row| Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?
                    ))
                )
                .unwrap(),
            ("historical note label".into(), 500, 45)
        );
        assert_eq!(snapshot(&connection)[3], originals);
        assert_eq!(
            connection
                .query_row("SELECT ref_count FROM contents WHERE id=500", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        update_session(&mut connection, 1, 27 * 60 * MINUTE, zone).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT title FROM calendar_event ORDER BY start_date DESC LIMIT 1",
                    [],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
            "🍅 historical preset"
        );
    }

    #[test]
    fn invalid_duration_pause_ownership_and_projection_failure_keep_every_fact_unchanged() {
        let start = instant("2026-02-01T23:30:00Z");
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let mut connection = database(start, "[]");
        let tx = connection.transaction().unwrap();
        crate::database::calendar::create_calendar_events_for_session(
            &tx,
            1,
            "history",
            start,
            start + 60 * MINUTE,
            zone,
        )
        .unwrap();
        tx.commit().unwrap();
        for focus in [-1, i64::MAX, 4096 * 86_400_000] {
            let before = snapshot(&connection);
            assert!(update_session(&mut connection, 1, focus, zone).is_err());
            assert_eq!(snapshot(&connection), before);
        }
        for pauses in [
            "broken",
            r#"[{"start":0,"end":1}]"#,
            r#"[{"start":1769989200000,"end":1769989199999}]"#,
        ] {
            connection
                .execute("UPDATE pomodoro_sessions SET pauses=?1", [pauses])
                .unwrap();
            let before = snapshot(&connection);
            assert!(update_session(&mut connection, 1, 10 * MINUTE, zone).is_err());
            assert_eq!(snapshot(&connection), before);
        }
        connection
            .execute("UPDATE pomodoro_sessions SET pauses='[]'", [])
            .unwrap();
        connection.execute_batch("CREATE TRIGGER fail_duration_projection BEFORE DELETE ON calendar_event BEGIN SELECT RAISE(ABORT,'duration-projection-failure');END").unwrap();
        let before = snapshot(&connection);
        assert!(update_session(&mut connection, 1, 10 * MINUTE, zone)
            .unwrap_err()
            .contains("duration-projection-failure"));
        assert_eq!(snapshot(&connection), before);
        connection.execute_batch("DROP TRIGGER fail_duration_projection;UPDATE pomodoro_sessions SET calendar_plan='[{\"eventId\":\"999999\",\"startDate\":0,\"endDate\":null,\"startTime\":0,\"endTime\":1}]'").unwrap();
        let before = snapshot(&connection);
        assert!(update_session(&mut connection, 1, 10 * MINUTE, zone).is_err());
        assert_eq!(snapshot(&connection), before);
        connection
            .execute_batch("UPDATE pomodoro_sessions SET calendar_plan=NULL,end_time=NULL")
            .unwrap();
        let before = snapshot(&connection);
        assert!(update_session(&mut connection, 1, 10 * MINUTE, zone).is_err());
        assert_eq!(snapshot(&connection), before);
    }
}

#[cfg(test)]
#[path = "pomodoro_duration_stress_tests.rs"]
mod stress_tests;
