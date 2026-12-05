use super::*;
use crate::database::{
    assistant_tasks,
    calendar_holidays::{self, HolidayDays},
    calendar_time::CalendarTimeZone,
};
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceDaysPayload {
    pub ids: Vec<i64>,
    pub start_date: i64,
    pub end_date: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoRecurrenceDay {
    pub recurrence_id: i64,
    pub scheduled_date: i64,
    pub original_scheduled_date: i64,
    pub completed_at: Option<i64>,
    pub skipped: bool,
}

pub(super) async fn load_item_holidays(
    app: &AppHandle,
    ids: &[i64],
    start: i64,
    end: i64,
    zone: CalendarTimeZone,
) -> Result<HolidayDays, String> {
    let needs_holidays = {
        let conn = schema::open_active_database(app)?;
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM todo_recurrence r WHERE r.todo_item_id IN (SELECT value FROM json_each(?1)) AND (r.exclude_holidays=1 OR EXISTS(SELECT 1 FROM todo_recurrence_history h WHERE h.todo_item_id=r.todo_item_id AND json_extract(h.rule_json,'$.excludeHolidays')=1)))",
            [serde_json::to_string(ids).map_err(|e| e.to_string())?], |row| row.get::<_,bool>(0),
        ).map_err(|e| format_db_error("TODO_RECURRENCE_QUERY_FAILED", "check holiday rules", e))?
    };
    if needs_holidays {
        calendar_holidays::load_holidays(app, start, end, zone).await
    } else {
        Ok(HolidayDays::new())
    }
}

#[tauri::command]
pub async fn todo_get_recurrence_days(
    app: AppHandle,
    payload: RecurrenceDaysPayload,
    time_zone: CalendarTimeZone,
) -> Result<BTreeMap<i64, Vec<TodoRecurrenceDay>>, String> {
    if payload.ids.len() > 1000
        || payload.end_date < payload.start_date
        || chrono::DateTime::from_timestamp_millis(payload.start_date).is_none()
        || chrono::DateTime::from_timestamp_millis(payload.end_date).is_none()
        || payload.end_date.saturating_sub(payload.start_date) > 366 * 86_400_000
    {
        return Err("TODO_RECURRENCE_QUERY_INVALID: 查询最多包含一千个待办与一年日期".into());
    }
    if payload.ids.is_empty() {
        return Ok(BTreeMap::new());
    }
    let holidays = load_item_holidays(
        &app,
        &payload.ids,
        payload.start_date,
        payload.end_date,
        time_zone,
    )
    .await?;
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("TODO_RECURRENCE_QUERY_FAILED", "begin transaction", e))?;
    let days = recurrence_days_in_tx(&tx, &payload, time_zone, &holidays)?;
    tx.commit()
        .map_err(|e| format_db_error("TODO_RECURRENCE_QUERY_FAILED", "commit transaction", e))?;
    Ok(days)
}

pub(super) fn recurrence_days_in_tx(
    tx: &Transaction<'_>,
    payload: &RecurrenceDaysPayload,
    zone: CalendarTimeZone,
    holidays: &HolidayDays,
) -> Result<BTreeMap<i64, Vec<TodoRecurrenceDay>>, String> {
    let ids = serde_json::to_string(&payload.ids).map_err(|e| e.to_string())?;
    let mut statement = tx.prepare("SELECT r.todo_item_id,r.id FROM todo_recurrence r JOIN todo_item t ON t.id=r.todo_item_id WHERE t.type='recurring' AND t.id IN (SELECT value FROM json_each(?1))").map_err(|e| e.to_string())?;
    let rules = statement
        .query_map([&ids], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let start = zone.day(payload.start_date);
    let end = zone.day(payload.end_date);
    let mut plans = Vec::new();
    let mut wanted = Vec::new();
    for (todo_id, recurrence_id) in rules {
        let metadata = assistant_tasks::recurrence_state(tx, todo_id)?;
        let candidates = todo_calendar_sync::scheduled_occurrences(
            tx, todo_id, &metadata, start, end, zone, holidays,
        )?;
        for original in candidates.keys() {
            wanted.push((
                recurrence_id,
                zone.day_start(*original),
                zone.day_start(*original + 1),
            ));
        }
        plans.push((todo_id, recurrence_id, metadata, candidates));
    }
    let mut statement = tx.prepare("SELECT c.recurrence_id,c.scheduled_date,c.completed_at,c.skipped FROM json_each(?1) wanted JOIN todo_recurrence_completion c ON c.recurrence_id=json_extract(wanted.value,'$[0]') AND c.scheduled_date>=json_extract(wanted.value,'$[1]') AND c.scheduled_date<json_extract(wanted.value,'$[2]')").map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(
            [serde_json::to_string(&wanted).map_err(|e| e.to_string())?],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, bool>(3)?,
                ))
            },
        )
        .map_err(|e| e.to_string())?;
    let mut completions = HashMap::new();
    for row in rows {
        let (id, date, completed, skipped) = row.map_err(|e| e.to_string())?;
        completions.insert((id, zone.day(date)), (completed, skipped));
    }
    let mut result = BTreeMap::new();
    for (todo_id, recurrence_id, metadata, candidates) in plans {
        let mut days = Vec::new();
        for (original, actual) in candidates {
            let date = (chrono::NaiveDate::from_ymd_opt(1970, 1, 1).unwrap()
                + chrono::Duration::days(original))
            .format("%Y-%m-%d")
            .to_string();
            let segment = metadata["segments"].as_array().and_then(|segments| {
                segments.iter().rev().find(|segment| {
                    segment["effectiveDate"]
                        .as_str()
                        .is_some_and(|effective| effective <= date.as_str())
                })
            });
            let state = segment
                .and_then(|segment| segment["seriesId"].as_str())
                .map(|series| &metadata["occurrenceState"][format!("{series}/{date}")]);
            let (legacy_completed, legacy_skipped) = completions
                .get(&(recurrence_id, original))
                .copied()
                .unwrap_or((None, false));
            let completed_at = match state.and_then(|state| state.get("completedAt")) {
                Some(value) => value.as_i64(),
                None => legacy_completed,
            };
            let skipped = state
                .and_then(|state| state["skipped"].as_bool())
                .unwrap_or(legacy_skipped);
            days.push(TodoRecurrenceDay {
                recurrence_id,
                scheduled_date: zone.day_start(actual),
                original_scheduled_date: zone.day_start(original),
                completed_at,
                skipped,
            });
        }
        days.sort_by_key(|day| (day.scheduled_date, day.original_scheduled_date));
        result.insert(todo_id, days);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{assistant_tasks, calendar_time::CalendarTimeZone};
    use rusqlite::Connection;

    fn day(text: &str) -> i64 {
        chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d")
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp_millis()
    }

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&db).unwrap();
        db.execute_batch("INSERT INTO todo_group(id,title,create_time,update_time) VALUES(1,'工作',1,1);
            INSERT INTO todo_item(id,group_id,title,type,create_time,update_time) VALUES(1,1,'周期','recurring',1,1);").unwrap();
        db.execute("INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) VALUES(1,1,'daily',1,?1,1,1)", [day("2026-10-01")]).unwrap();
        db
    }

    #[test]
    fn holiday_shift_and_occurrence_limit_match_calendar_materialization() {
        let mut db = database();
        db.execute(
            "UPDATE todo_recurrence SET exclude_holidays=1,max_occurrences=1 WHERE id=1",
            [],
        )
        .unwrap();
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let first = day("2026-10-01");
        let next = day("2026-10-02");
        let holidays = HolidayDays::from([(zone.day(first), true)]);
        let tx = db.transaction().unwrap();
        let days = recurrence_days_in_tx(
            &tx,
            &RecurrenceDaysPayload {
                ids: vec![1],
                start_date: first,
                end_date: next,
            },
            zone,
            &holidays,
        )
        .unwrap();
        assert_eq!(
            days[&1]
                .iter()
                .map(|day| day.scheduled_date)
                .collect::<Vec<_>>(),
            [next]
        );
        assert!(assistant_tasks::original_date(&tx, 1, first, zone, &holidays).is_err());
        assert_eq!(
            assistant_tasks::original_date(&tx, 1, next, zone, &holidays).unwrap(),
            next
        );
    }

    #[test]
    fn skipped_rescheduled_instance_can_be_completed_without_losing_its_original_identity() {
        let mut db = database();
        let first = day("2026-10-01");
        let actual = day("2026-10-02");
        db.execute(
            "UPDATE todo_recurrence SET max_occurrences=1 WHERE id=1",
            [],
        )
        .unwrap();
        let rule = serde_json::json!({"type":"daily","interval":1,"startDate":"2026-10-01","maxOccurrences":1});
        db.execute(
            "INSERT INTO todo_recurrence_history VALUES('series',1,1,'2026-10-01',?1,1)",
            [rule.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO todo_occurrence_override VALUES(1,1,'series','2026-10-01',?1,1)",
            [serde_json::json!({"scheduledAt":"2026-10-02","skipped":true}).to_string()],
        )
        .unwrap();
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let tx = db.transaction().unwrap();
        let payload = RecurrenceDaysPayload {
            ids: vec![1],
            start_date: actual,
            end_date: actual,
        };
        let before = recurrence_days_in_tx(&tx, &payload, zone, &HolidayDays::new()).unwrap();
        assert!(before[&1][0].skipped);
        let original =
            assistant_tasks::original_date(&tx, 1, actual, zone, &HolidayDays::new()).unwrap();
        assert_eq!(original, first);
        assistant_tasks::sync_completion(&tx, 1, original, Some(123), false, zone).unwrap();
        let after = recurrence_days_in_tx(&tx, &payload, zone, &HolidayDays::new()).unwrap();
        assert_eq!(
            (
                after[&1][0].scheduled_date,
                after[&1][0].original_scheduled_date,
                after[&1][0].completed_at,
                after[&1][0].skipped
            ),
            (actual, first, Some(123), false)
        );
        assistant_tasks::sync_completion(&tx, 1, original, None, false, zone).unwrap();
        let restored = recurrence_days_in_tx(&tx, &payload, zone, &HolidayDays::new()).unwrap();
        assert_eq!(
            (restored[&1][0].completed_at, restored[&1][0].skipped),
            (None, false)
        );
    }

    #[test]
    fn first_checkin_creates_an_override_and_batch_queries_keep_tasks_separate() {
        let mut db = database();
        db.execute_batch("INSERT INTO todo_item(id,group_id,title,type,create_time,update_time) VALUES(2,1,'另一个周期','recurring',1,1);
            INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) SELECT 2,2,'daily',1,start_date,1,1 FROM todo_recurrence WHERE id=1;").unwrap();
        let rule = serde_json::json!({"type":"daily","interval":1,"startDate":"2026-10-01"});
        db.execute(
            "INSERT INTO todo_recurrence_history VALUES('series',1,1,'2026-10-01',?1,1)",
            [rule.to_string()],
        )
        .unwrap();
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let date = day("2026-10-01");
        let tx = db.transaction().unwrap();
        assistant_tasks::sync_completion(&tx, 1, date, Some(456), false, zone).unwrap();
        let days = recurrence_days_in_tx(
            &tx,
            &RecurrenceDaysPayload {
                ids: vec![1, 2],
                start_date: date,
                end_date: date,
            },
            zone,
            &HolidayDays::new(),
        )
        .unwrap();
        assert_eq!(days[&1][0].completed_at, Some(456));
        assert_eq!(days[&2][0].completed_at, None);
    }
}
