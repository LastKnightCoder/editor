use chrono::{Datelike, NaiveDate, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::calendar_calendars::load_group_map;
use super::calendar_events::{
    delete_event_in_tx, get_event_by_id_with_conn, insert_event_in_tx, parse_event_row_pub,
    update_event_in_tx, EVENT_JOIN_COLUMNS_PUB,
};
use super::calendar_types::{
    CalendarEventDto, CreateCalendarEventPayload, UpdateCalendarEventPayload,
};
use crate::database::calendar_holidays::{cached_holidays_snapshot, HolidayDays};
use crate::database::calendar_time::CalendarTimeZone;
use crate::database::common::{db_err, now_millis, trigger_reconcile};
use crate::database::schema;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventRecurrenceDto {
    pub id: Option<i64>,
    pub event_id: Option<i64>,
    pub r#type: String,
    #[serde(default = "default_interval")]
    pub interval: i64,
    pub weekdays: Option<Vec<i64>>,
    pub month_day: Option<i64>,
    pub month_nth: Option<i64>,
    pub month_weekday: Option<i64>,
    pub year_month: Option<i64>,
    pub year_day: Option<i64>,
    pub end_date: Option<i64>,
    pub max_occurrences: Option<i64>,
    #[serde(default)]
    pub exclude_holidays: bool,
}

fn default_interval() -> i64 {
    1
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRecurringCalendarEventPayload {
    pub master_id: i64,
    pub occurrence_date: i64,
    pub scope: String,
    pub event: UpdateCalendarEventPayload,
    #[serde(default, deserialize_with = "crate::database::common::present")]
    pub recurrence: Option<Option<CalendarEventRecurrenceDto>>,
    pub reminders: Option<Vec<i64>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRecurringCalendarEventPayload {
    pub master_id: i64,
    pub occurrence_date: i64,
    pub scope: String,
    pub expected_update_time: Option<i64>,
}

fn parse_weekdays(raw: Option<String>) -> Option<Vec<i64>> {
    let text = raw?;
    serde_json::from_str::<Vec<i64>>(&text)
        .ok()
        .map(|v| v.into_iter().filter(|d| (0..=6).contains(d)).collect())
}

pub(crate) fn get_recurrence_by_event_id(
    conn: &Connection,
    event_id: i64,
) -> Result<Option<CalendarEventRecurrenceDto>, String> {
    conn.query_row(
        "SELECT id, event_id, type, interval, weekdays, month_day, month_nth, month_weekday,
                year_month, year_day, end_date, max_occurrences, exclude_holidays
         FROM calendar_event_recurrence WHERE event_id = ?1 LIMIT 1",
        params![event_id],
        |row| {
            Ok(CalendarEventRecurrenceDto {
                id: Some(row.get(0)?),
                event_id: Some(row.get(1)?),
                r#type: row.get(2)?,
                interval: row.get::<_, i64>(3)?.max(1),
                weekdays: parse_weekdays(row.get(4)?),
                month_day: row.get(5)?,
                month_nth: row.get(6)?,
                month_weekday: row.get(7)?,
                year_month: row.get(8)?,
                year_day: row.get(9)?,
                end_date: row.get(10)?,
                max_occurrences: row.get(11)?,
                exclude_holidays: row.get::<_, i64>(12).unwrap_or(0) != 0,
            })
        },
    )
    .optional()
    .map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "query recurrence", e))
}

pub(crate) fn upsert_recurrence_in_tx(
    tx: &Transaction<'_>,
    event_id: i64,
    rule: Option<&CalendarEventRecurrenceDto>,
) -> Result<(), String> {
    tx.execute(
        "UPDATE calendar_event SET update_time = MAX(update_time + 1, ?1) WHERE id = ?2",
        params![now_millis(), event_id],
    )
    .map_err(|e| {
        db_err(
            "CALENDAR_RECURRENCE_SAVE_FAILED",
            "advance series revision",
            e,
        )
    })?;
    let Some(r) = rule else {
        tx.execute(
            "DELETE FROM calendar_event_recurrence WHERE event_id = ?1",
            params![event_id],
        )
        .map_err(|e| db_err("CALENDAR_RECURRENCE_SAVE_FAILED", "delete recurrence", e))?;
        return Ok(());
    };
    let now = now_millis();
    let weekdays_json = r
        .weekdays
        .as_ref()
        .filter(|w| !w.is_empty())
        .and_then(|w| serde_json::to_string(w).ok());
    tx.execute(
        "INSERT INTO calendar_event_recurrence
          (event_id, type, interval, weekdays, month_day, month_nth, month_weekday,
           year_month, year_day, end_date, max_occurrences, exclude_holidays, create_time, update_time)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)
         ON CONFLICT(event_id) DO UPDATE SET
          type = excluded.type,
          interval = excluded.interval,
          weekdays = excluded.weekdays,
          month_day = excluded.month_day,
          month_nth = excluded.month_nth,
          month_weekday = excluded.month_weekday,
          year_month = excluded.year_month,
          year_day = excluded.year_day,
          end_date = excluded.end_date,
          max_occurrences = excluded.max_occurrences,
          exclude_holidays = excluded.exclude_holidays,
          update_time = excluded.update_time",
        params![
            event_id,
            r.r#type,
            r.interval.max(1),
            weekdays_json,
            r.month_day,
            r.month_nth,
            r.month_weekday,
            r.year_month,
            r.year_day,
            r.end_date,
            r.max_occurrences,
            if r.exclude_holidays { 1 } else { 0 },
            now
        ],
    )
    .map_err(|e| db_err("CALENDAR_RECURRENCE_SAVE_FAILED", "upsert recurrence", e))?;
    Ok(())
}

fn days_in_month(year: i32, month: u32) -> u32 {
    let (ny, nm) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    NaiveDate::from_ymd_opt(ny, nm, 1)
        .and_then(|d| d.pred_opt())
        .map(|d| d.day())
        .unwrap_or(28)
}

fn sunday_zero_weekday(d: NaiveDate) -> i64 {
    d.weekday().num_days_from_sunday() as i64
}

fn matches_monthly_nth(d: NaiveDate, nth: i64, weekday: i64) -> bool {
    if sunday_zero_weekday(d) != weekday {
        return false;
    }
    let dom = d.day();
    if nth == -1 {
        dom + 7 > days_in_month(d.year(), d.month())
    } else if (1..=4).contains(&nth) {
        ((dom - 1) / 7 + 1) as i64 == nth
    } else {
        false
    }
}

pub(crate) fn relocated_rule(
    existing: &CalendarEventRecurrenceDto,
    requested: Option<CalendarEventRecurrenceDto>,
    from: i64,
    to: i64,
    zone: CalendarTimeZone,
) -> Result<Option<CalendarEventRecurrenceDto>, String> {
    let Some(mut next) = requested else {
        return Ok(None);
    };
    let weekdays = |rule: &CalendarEventRecurrenceDto| {
        let mut days = rule.weekdays.clone().unwrap_or_default();
        days.sort_unstable();
        days
    };
    let same_pattern = existing.r#type == next.r#type
        && weekdays(existing) == weekdays(&next)
        && existing.month_day == next.month_day
        && existing.month_nth == next.month_nth
        && existing.month_weekday == next.month_weekday
        && existing.year_month == next.year_month
        && existing.year_day == next.year_day;
    let delta = zone.day(to) - zone.day(from);
    if !same_pattern || delta == 0 {
        return Ok(Some(next));
    }
    let target = zone
        .0
        .timestamp_millis_opt(to)
        .single()
        .ok_or("CALENDAR_DATE_INVALID")?
        .date_naive();
    match next.r#type.as_str() {
        "weekly" => {
            let days = next.weekdays.clone().filter(|days| !days.is_empty()).unwrap_or_else(|| {
                vec![zone.0.timestamp_millis_opt(from).single().unwrap().weekday().num_days_from_sunday() as i64]
            });
            next.weekdays = Some(days.into_iter().map(|day| (day + delta).rem_euclid(7)).collect());
        }
        "monthly" if next.month_nth.is_some() && next.month_weekday.is_some() => {
            next.month_weekday = Some(sunday_zero_weekday(target));
            let nth = ((target.day() - 1) / 7 + 1) as i64;
            next.month_nth = Some(if nth > 4 || (next.month_nth == Some(-1) && target.day()+7 > days_in_month(target.year(),target.month())) { -1 } else { nth });
        }
        "monthly" => next.month_day = Some(target.day() as i64),
        "yearly" => { next.year_month = Some(target.month() as i64); next.year_day = Some(target.day() as i64); }
        "weekdays" if matches!(sunday_zero_weekday(target), 0 | 6) => return Err("CALENDAR_RECURRENCE_DATE_CONFLICT: 工作日规则不能移到周末，请选择仅此日程或修改重复规则".into()),
        _ => {}
    }
    if next.end_date.is_some() && next.end_date == existing.end_date {
        next.end_date = next
            .end_date
            .map(|end| zone.day_start(zone.day(end) + delta));
    }
    Ok(Some(next))
}

pub(crate) fn expand_occurrence_dates(
    rule: &CalendarEventRecurrenceDto,
    start_date_ms: i64,
    range_start_ms: i64,
    range_end_ms: i64,
    zone: CalendarTimeZone,
) -> Vec<i64> {
    if rule.exclude_holidays {
        let snap = cached_holidays_snapshot();
        return expand_occurrence_dates_with_holidays(
            rule,
            start_date_ms,
            range_start_ms,
            range_end_ms,
            zone,
            Some(&snap),
        );
    }
    expand_occurrence_dates_with_holidays(
        rule,
        start_date_ms,
        range_start_ms,
        range_end_ms,
        zone,
        None,
    )
}

pub(crate) fn expand_occurrence_dates_with_holidays(
    rule: &CalendarEventRecurrenceDto,
    start_date_ms: i64,
    range_start_ms: i64,
    range_end_ms: i64,
    zone: CalendarTimeZone,
    holidays: Option<&HolidayDays>,
) -> Vec<i64> {
    if range_end_ms < range_start_ms {
        return Vec::new();
    }
    let to_naive = |ms: i64| -> Option<NaiveDate> {
        chrono::DateTime::from_timestamp_millis(ms).map(|dt| dt.with_timezone(&zone.0).date_naive())
    };
    let to_midnight_ms = |d: NaiveDate| -> Option<i64> {
        let ndt = d.and_hms_opt(0, 0, 0)?;
        zone.0
            .from_local_datetime(&ndt)
            .earliest()
            .map(|dt| dt.timestamp_millis())
    };
    let (Some(start), Some(win_start), Some(win_end)) = (
        to_naive(start_date_ms),
        to_naive(range_start_ms),
        to_naive(range_end_ms),
    ) else {
        return Vec::new();
    };
    let end = rule
        .end_date
        .and_then(to_naive)
        .map(|e| e.min(win_end))
        .unwrap_or(win_end);
    if end < start {
        return Vec::new();
    }

    let interval = rule.interval.max(1);
    let limit = rule.max_occurrences.unwrap_or(i64::MAX).max(0);
    let mut cur = if rule.max_occurrences.is_none() && win_start > start {
        win_start
    } else {
        start
    };

    let mut count: i64 = 0;
    let mut out = Vec::new();
    while cur <= end {
        let days = (cur - start).num_days();
        let wday = sunday_zero_weekday(cur);
        let start_wday = sunday_zero_weekday(start);
        let epoch_day = i64::from(cur.num_days_from_ce() - 719_163);
        let holiday_flag = if rule.exclude_holidays {
            holidays.and_then(|h| h.get(&epoch_day).copied())
        } else {
            None
        };
        let is_statutory_off = holiday_flag == Some(true);
        let is_makeup_workday = holiday_flag == Some(false);
        let matches = match rule.r#type.as_str() {
            "weekly" => {
                let weeks = (days - wday + start_wday) / 7;
                let allowed = rule
                    .weekdays
                    .as_deref()
                    .filter(|w| !w.is_empty())
                    .map(|w| w.contains(&wday))
                    .unwrap_or(wday == start_wday);
                weeks % interval == 0 && allowed
            }
            "monthly" => {
                let months = ((cur.year() - start.year()) * 12
                    + (cur.month() as i32 - start.month() as i32))
                    as i64;
                let day_ok = match (rule.month_nth, rule.month_weekday) {
                    (Some(nth), Some(mw)) => matches_monthly_nth(cur, nth, mw),
                    _ => {
                        let target =
                            rule.month_day.unwrap_or(start.day() as i64).clamp(1, 31) as u32;
                        cur.day() == target.min(days_in_month(cur.year(), cur.month()))
                    }
                };
                months % interval == 0 && day_ok
            }
            "yearly" => {
                let years = (cur.year() - start.year()) as i64;
                let ym = rule.year_month.unwrap_or(start.month() as i64) as u32;
                let yd = rule.year_day.unwrap_or(start.day() as i64).clamp(1, 31) as u32;
                years % interval == 0
                    && cur.month() == ym
                    && cur.day() == yd.min(days_in_month(cur.year(), cur.month()))
            }
            "weekdays" => {
                let is_workday = if rule.exclude_holidays {
                    !is_statutory_off && (is_makeup_workday || (1..=5).contains(&wday))
                } else {
                    (1..=5).contains(&wday)
                };
                days % interval == 0 && is_workday
            }
            _ => days % interval == 0,
        };
        if matches && !(rule.exclude_holidays && is_statutory_off) {
            count += 1;
            if count > limit {
                break;
            }
            if cur >= win_start {
                if let Some(ts) = to_midnight_ms(cur) {
                    out.push(ts);
                }
            }
        }
        let Some(next) = cur.succ_opt() else { break };
        cur = next;
    }
    out
}

#[cfg(test)]
pub(crate) fn expand_recurring_events_in_tx(
    tx: &Transaction<'_>,
    range_start: i64,
    range_end: i64,
    calendar_ids: Option<&[i64]>,
    zone: CalendarTimeZone,
) -> Result<Vec<CalendarEventDto>, String> {
    expand_recurring_events_in_tx_with_holidays(
        tx,
        range_start,
        range_end,
        calendar_ids,
        zone,
        None,
    )
}

pub(crate) fn expand_recurring_events_in_tx_with_holidays(
    tx: &Transaction<'_>,
    range_start: i64,
    range_end: i64,
    calendar_ids: Option<&[i64]>,
    zone: CalendarTimeZone,
    holidays: Option<&HolidayDays>,
) -> Result<Vec<CalendarEventDto>, String> {
    let groups = load_group_map(tx)?;
    let filter_clause = match calendar_ids {
        None => "1 = 1".to_string(),
        Some([]) => return Ok(Vec::new()),
        Some(ids) => {
            let ph = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            format!("e.calendar_id IN ({ph})")
        }
    };
    let sql = format!(
        "SELECT {EVENT_JOIN_COLUMNS_PUB} FROM calendar_event e \
         JOIN calendar c ON c.id = e.calendar_id \
         JOIN calendar_event_recurrence r ON r.event_id = e.id \
         WHERE c.archived = 0 AND {filter_clause}"
    );
    let mut masters = Vec::new();
    {
        let mut stmt = tx
            .prepare(&sql)
            .map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "prepare masters", e))?;
        let bound: Vec<rusqlite::types::Value> = calendar_ids
            .unwrap_or(&[])
            .iter()
            .map(|id| rusqlite::types::Value::Integer(*id))
            .collect();
        let rows = stmt
            .query_map(rusqlite::params_from_iter(bound.iter()), |row| {
                parse_event_row_pub(row, &groups, zone)
            })
            .map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "query masters", e))?;
        for row in rows {
            masters.push(
                row.map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "parse master", e))?,
            );
        }
    }

    let mut out = Vec::new();
    for master in masters {
        let Some(rule) = get_recurrence_by_event_id(tx, master.id)? else {
            continue;
        };
        let mut skipped = std::collections::HashSet::new();
        {
            let mut ex_stmt = tx
                .prepare("SELECT occurrence_date FROM calendar_event_exception WHERE event_id = ?1")
                .map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "prepare exc", e))?;
            let ex_rows = ex_stmt
                .query_map(params![master.id], |row| row.get::<_, i64>(0))
                .map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "query exc", e))?;
            for r in ex_rows {
                skipped.insert(
                    r.map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "parse exc", e))?,
                );
            }
        }
        let span_days = master
            .end_date
            .map(|ed| (zone.day(ed) - zone.day(master.start_date)).max(0))
            .unwrap_or(0);
        let occs = expand_occurrence_dates_with_holidays(
            &rule,
            master.start_date,
            zone.day_start(zone.day(range_start) - span_days),
            range_end,
            zone,
            holidays,
        );
        for occ_date in occs {
            if skipped.contains(&occ_date) {
                continue;
            }
            let mut inst = master.clone();
            if occ_date != master.start_date {
                let offset = (zone.day(occ_date) - zone.day(master.start_date))
                    .abs()
                    .max(1);
                inst.id = -(master.id * 100_000 + offset);
            }
            inst.start_date = occ_date;
            inst.end_date = if span_days > 0 {
                Some(zone.day_start(zone.day(occ_date) + span_days))
            } else {
                None
            };
            inst.recurrence = Some(rule.clone());
            inst.recurring_master_id = Some(master.id);
            inst.occurrence_date = Some(occ_date);
            inst.is_recurring_override = false;
            out.push(inst);
        }
    }
    Ok(out)
}

pub(crate) fn get_virtual_event(
    conn: &Connection,
    id: i64,
    zone: CalendarTimeZone,
) -> Result<CalendarEventDto, String> {
    let raw = id
        .checked_neg()
        .filter(|v| *v > 0)
        .ok_or("CALENDAR_EVENT_NOT_FOUND: 日程不存在")?;
    let master_id = raw / 100_000;
    let offset = raw % 100_000;
    let mut master = get_event_by_id_with_conn(conn, master_id, zone)?;
    let rule = get_recurrence_by_event_id(conn, master_id)?
        .ok_or("CALENDAR_EVENT_NOT_FOUND: 日程不存在")?;
    let date = zone.day_start(zone.day(master.start_date) + offset);
    validate_occurrence(conn, &master, &rule, date, None, zone)?;
    let span = master
        .end_date
        .map(|end| (zone.day(end) - zone.day(master.start_date)).max(0))
        .unwrap_or(0);
    master.id = id;
    master.start_date = date;
    master.end_date = (span > 0).then(|| zone.day_start(zone.day(date) + span));
    master.recurrence = Some(rule);
    master.recurring_master_id = Some(master_id);
    master.occurrence_date = Some(date);
    Ok(master)
}

fn validate_occurrence(
    conn: &Connection,
    master: &CalendarEventDto,
    rule: &CalendarEventRecurrenceDto,
    date: i64,
    expected: Option<i64>,
    zone: CalendarTimeZone,
) -> Result<(), String> {
    let excepted: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM calendar_event_exception WHERE event_id=?1 AND occurrence_date=?2)",
        params![master.id, date], |row| row.get(0),
    ).map_err(|e| db_err("CALENDAR_RECURRENCE_QUERY_FAILED", "check occurrence", e))?;
    if expected.is_some_and(|value| value != master.update_time)
        || excepted
        || !expand_occurrence_dates(rule, master.start_date, date, date, zone).contains(&date)
    {
        return Err("CALENDAR_EVENT_REVISION_CONFLICT: 日程已变化，请重新打开后操作".into());
    }
    Ok(())
}

pub(crate) fn copy_event_dependencies(
    tx: &Transaction<'_>,
    from: i64,
    to: i64,
    reminders: Option<&Vec<i64>>,
) -> Result<(), String> {
    let links: Vec<(i64, Option<String>, Option<String>, i64)> = {
        let mut stmt = tx.prepare("SELECT content_id,title,type,sort_index FROM calendar_event_note_link WHERE event_id=?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([from], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
    };
    let now = now_millis();
    for (content_id, title, kind, sort) in links {
        tx.execute("INSERT INTO calendar_event_note_link(event_id,content_id,title,type,sort_index,create_time,update_time) VALUES(?1,?2,?3,?4,?5,?6,?6)",
            params![to, content_id, title, kind, sort, now]).map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE contents SET ref_count=ref_count+1 WHERE id=?1",
            [content_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM content_pending_releases WHERE content_id=?1",
            [content_id],
        )
        .map_err(|e| e.to_string())?;
    }
    let offsets = match reminders {
        Some(values) => values.clone(),
        None => {
            let mut stmt = tx
                .prepare(
                    "SELECT offset_ms FROM item_reminder WHERE owner_type='event' AND owner_id=?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([from], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<i64>, _>>()
                .map_err(|e| e.to_string())?
        }
    };
    crate::database::reminders::replace_owner(tx, "event", to, &offsets)
}

pub(crate) fn prune_exceptions(
    tx: &Transaction<'_>,
    master_id: i64,
    from: i64,
) -> Result<(), String> {
    let ids = {
        let mut stmt = tx.prepare("SELECT override_event_id FROM calendar_event_exception WHERE event_id=?1 AND occurrence_date>=?2 AND override_event_id IS NOT NULL").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![master_id, from], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<i64>, _>>()
            .map_err(|e| e.to_string())?
    };
    for id in ids {
        delete_event_in_tx(tx, id, None)?;
    }
    tx.execute(
        "DELETE FROM calendar_event_exception WHERE event_id=?1 AND occurrence_date>=?2",
        params![master_id, from],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn update_recurring_in_tx(
    tx: &Transaction<'_>,
    payload: &UpdateRecurringCalendarEventPayload,
    zone: CalendarTimeZone,
) -> Result<CalendarEventDto, String> {
    let master = get_event_by_id_with_conn(tx, payload.master_id, zone)?;
    let rule = get_recurrence_by_event_id(tx, master.id)?
        .ok_or("CALENDAR_EVENT_REVISION_CONFLICT: 重复规则已变化")?;
    validate_occurrence(
        tx,
        &master,
        &rule,
        payload.occurrence_date,
        payload.event.expected_update_time,
        zone,
    )?;
    let now = now_millis();
    if payload.scope == "this"
        || (payload.scope == "following" && payload.occurrence_date > master.start_date)
    {
        let mut next_rule = if payload.scope == "this" {
            None
        } else {
            relocated_rule(
                &rule,
                payload.recurrence.clone().unwrap_or(Some(rule.clone())),
                payload.occurrence_date,
                payload.event.start_date,
                zone,
            )?
        };
        if payload.scope == "following" {
            let cutoff = zone.day_start(zone.day(payload.occurrence_date) - 1);
            if let Some(next) = &mut next_rule {
                if next.max_occurrences.is_some() && next.max_occurrences == rule.max_occurrences {
                    let consumed = expand_occurrence_dates(
                        &rule,
                        master.start_date,
                        master.start_date,
                        cutoff,
                        zone,
                    )
                    .len() as i64;
                    next.max_occurrences =
                        next.max_occurrences.map(|count| (count - consumed).max(1));
                }
            }
            let mut truncated = rule.clone();
            truncated.end_date = Some(cutoff);
            truncated.max_occurrences = None;
            upsert_recurrence_in_tx(tx, master.id, Some(&truncated))?;
            prune_exceptions(tx, master.id, payload.occurrence_date)?;
        }
        let create = CreateCalendarEventPayload {
            calendar_id: payload.event.calendar_id,
            title: payload.event.title.clone(),
            detail_content_id: payload.event.detail_content_id,
            detail_content: payload.event.detail_content.clone(),
            contracts: payload.event.contracts.clone(),
            detail_content_count: payload.event.detail_content_count,
            start_date: payload.event.start_date,
            end_date: payload.event.end_date,
            start_time: payload.event.start_time,
            end_time: payload.event.end_time,
            color: payload.event.color.clone(),
            all_day: payload.event.all_day,
            location: payload.event.location.clone().flatten(),
            recurrence: next_rule,
        };
        super::calendar_events::assert_user_calendar(tx, create.calendar_id)?;
        insert_event_in_tx(tx, &create, zone)?;
        let id = tx.last_insert_rowid();
        if create.detail_content.is_none() {
            if let Some(content_id) = create.detail_content_id.filter(|id| *id > 0) {
                if tx
                    .execute(
                        "UPDATE contents SET ref_count=ref_count+1 WHERE id=?1",
                        [content_id],
                    )
                    .map_err(|e| e.to_string())?
                    != 1
                {
                    return Err("CONTENT_NOT_FOUND: 日程正文已不存在".into());
                }
                tx.execute(
                    "DELETE FROM content_pending_releases WHERE content_id=?1",
                    [content_id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        if let Some(next) = &create.recurrence {
            upsert_recurrence_in_tx(tx, id, Some(next))?;
        }
        copy_event_dependencies(tx, master.id, id, payload.reminders.as_ref())?;
        if payload.scope == "this" {
            tx.execute("INSERT INTO calendar_event_exception(event_id,occurrence_date,is_deleted,override_event_id,create_time,update_time) VALUES(?1,?2,0,?3,?4,?4)",
                params![master.id, payload.occurrence_date, id, now]).map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE calendar_event SET update_time=MAX(update_time+1,?1) WHERE id=?2",
                params![now, master.id],
            )
            .map_err(|e| e.to_string())?;
        }
        crate::database::common::write_operation(tx, "calendar_event", "insert", id, now)?;
        return get_event_by_id_with_conn(tx, id, zone);
    }
    if payload.scope != "all" && payload.scope != "following" {
        return Err("CALENDAR_RECURRENCE_SCOPE_INVALID: 日程作用域无效".into());
    }
    let mut update = payload.event.clone();
    update.id = master.id;
    let span = update
        .end_date
        .map(|end| (zone.day(end) - zone.day(update.start_date)).max(0))
        .unwrap_or(0);
    update.start_date = zone.day_start(
        zone.day(master.start_date) + zone.day(payload.event.start_date)
            - zone.day(payload.occurrence_date),
    );
    update.end_date = (span > 0).then(|| zone.day_start(zone.day(update.start_date) + span));
    update.recurrence = Some(relocated_rule(
        &rule,
        payload.recurrence.clone().unwrap_or(Some(rule.clone())),
        payload.occurrence_date,
        payload.event.start_date,
        zone,
    )?);
    update_event_in_tx(tx, &update, zone)?;
    if let Some(offsets) = &payload.reminders {
        crate::database::reminders::replace_owner(tx, "event", master.id, offsets)?;
    }
    get_event_by_id_with_conn(tx, master.id, zone)
}

#[tauri::command]
pub fn calendar_update_recurring_event(
    app: AppHandle,
    payload: UpdateRecurringCalendarEventPayload,
    time_zone: CalendarTimeZone,
) -> Result<CalendarEventDto, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let result = update_recurring_in_tx(&tx, &payload, time_zone)?;
    tx.commit()
        .map_err(|e| db_err("CALENDAR_EVENT_UPDATE_FAILED", "commit recurring update", e))?;
    trigger_reconcile(&app);
    Ok(result)
}

pub(crate) fn delete_recurring_in_tx(
    tx: &Transaction<'_>,
    payload: &DeleteRecurringCalendarEventPayload,
    zone: CalendarTimeZone,
) -> Result<i64, String> {
    let master = get_event_by_id_with_conn(tx, payload.master_id, zone)?;
    let rule = get_recurrence_by_event_id(tx, master.id)?
        .ok_or("CALENDAR_EVENT_REVISION_CONFLICT: 重复规则已变化")?;
    validate_occurrence(
        tx,
        &master,
        &rule,
        payload.occurrence_date,
        payload.expected_update_time,
        zone,
    )?;
    let now = now_millis();
    match payload.scope.as_str() {
        "this" => {
            tx.execute("INSERT INTO calendar_event_exception(event_id,occurrence_date,is_deleted,create_time,update_time) VALUES(?1,?2,1,?3,?3)", params![master.id, payload.occurrence_date, now]).map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE calendar_event SET update_time=MAX(update_time+1,?1) WHERE id=?2",
                params![now, master.id],
            )
            .map_err(|e| e.to_string())?;
        }
        "following" if payload.occurrence_date > master.start_date => {
            let mut truncated = rule;
            truncated.end_date = Some(zone.day_start(zone.day(payload.occurrence_date) - 1));
            truncated.max_occurrences = None;
            upsert_recurrence_in_tx(tx, master.id, Some(&truncated))?;
            prune_exceptions(tx, master.id, payload.occurrence_date)?;
        }
        "all" | "following" => {
            prune_exceptions(tx, master.id, i64::MIN)?;
            delete_event_in_tx(tx, master.id, None)?;
        }
        _ => return Err("CALENDAR_RECURRENCE_SCOPE_INVALID: 日程作用域无效".into()),
    }
    Ok(1)
}

#[tauri::command]
pub fn calendar_delete_recurring_event(
    app: AppHandle,
    payload: DeleteRecurringCalendarEventPayload,
    time_zone: CalendarTimeZone,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let changed = delete_recurring_in_tx(&tx, &payload, time_zone)?;
    tx.commit()
        .map_err(|e| db_err("CALENDAR_EVENT_DELETE_FAILED", "commit recurring delete", e))?;
    trigger_reconcile(&app);
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc_day(y: i32, m: u32, d: u32) -> i64 {
        chrono::Utc
            .with_ymd_and_hms(y, m, d, 0, 0, 0)
            .unwrap()
            .timestamp_millis()
    }

    fn fmt_utc(ms: i64) -> String {
        chrono::DateTime::from_timestamp_millis(ms)
            .unwrap()
            .format("%Y-%m-%d")
            .to_string()
    }

    #[test]
    fn date_drag_moves_weekly_monthly_yearly_selectors_and_preserves_remaining_budget() {
        let zone = CalendarTimeZone(chrono_tz::UTC);
        for (kind, fields, from, to, expected) in [
            (
                "weekly",
                serde_json::json!({"weekdays":[1]}),
                utc_day(2026, 6, 1),
                utc_day(2026, 6, 2),
                vec![utc_day(2026, 6, 2), utc_day(2026, 6, 9)],
            ),
            (
                "monthly",
                serde_json::json!({"monthDay":31}),
                utc_day(2026, 1, 31),
                utc_day(2026, 2, 2),
                vec![utc_day(2026, 2, 2), utc_day(2026, 3, 2)],
            ),
            (
                "monthly",
                serde_json::json!({"monthNth":-1,"monthWeekday":5}),
                utc_day(2026, 1, 30),
                utc_day(2026, 1, 31),
                vec![utc_day(2026, 1, 31), utc_day(2026, 2, 28)],
            ),
            (
                "yearly",
                serde_json::json!({"yearMonth":2,"yearDay":29}),
                utc_day(2024, 2, 29),
                utc_day(2024, 3, 1),
                vec![utc_day(2024, 3, 1), utc_day(2025, 3, 1)],
            ),
        ] {
            let mut value = serde_json::json!({"type":kind,"interval":1,"maxOccurrences":2});
            value
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            let rule: CalendarEventRecurrenceDto = serde_json::from_value(value).unwrap();
            let moved = relocated_rule(&rule, Some(rule.clone()), from, to, zone)
                .unwrap()
                .unwrap();
            assert_eq!(
                expand_occurrence_dates(&moved, to, to, utc_day(2028, 12, 31), zone),
                expected
            );
        }
        for scope in ["all", "following"] {
            let mut db = database();
            let id = seed_series(&mut db, utc_day(2026, 6, 1), None, Some(3));
            let tx = db.transaction().unwrap();
            let weekly = serde_json::from_value(
                serde_json::json!({"type":"weekly","interval":1,"weekdays":[1],"maxOccurrences":3}),
            )
            .unwrap();
            upsert_recurrence_in_tx(&tx, id, Some(&weekly)).unwrap();
            let master = get_event_by_id_with_conn(&tx, id, zone).unwrap();
            let mut payload = edit(&master, utc_day(2026, 6, 8), scope, zone);
            payload.event.start_date = utc_day(2026, 6, 9);
            update_recurring_in_tx(&tx, &payload, zone).unwrap();
            let events = expand_recurring_events_in_tx(
                &tx,
                utc_day(2026, 6, 1),
                utc_day(2026, 6, 30),
                None,
                zone,
            )
            .unwrap();
            let mut dates: Vec<_> = events.into_iter().map(|e| e.start_date).collect();
            dates.sort();
            assert_eq!(
                dates,
                if scope == "all" {
                    vec![
                        utc_day(2026, 6, 2),
                        utc_day(2026, 6, 9),
                        utc_day(2026, 6, 16),
                    ]
                } else {
                    vec![
                        utc_day(2026, 6, 1),
                        utc_day(2026, 6, 9),
                        utc_day(2026, 6, 16),
                    ]
                }
            );
        }
    }

    #[test]
    fn monthly_nth_and_last_weekday_matches_shared_ts() {
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let second_tue = CalendarEventRecurrenceDto {
            id: None,
            event_id: None,
            r#type: "monthly".into(),
            interval: 1,
            weekdays: None,
            month_day: None,
            month_nth: Some(2),
            month_weekday: Some(2),
            year_month: None,
            year_day: None,
            end_date: None,
            max_occurrences: None,
            exclude_holidays: false,
        };
        let out: Vec<String> = expand_occurrence_dates(
            &second_tue,
            utc_day(2026, 1, 1),
            utc_day(2026, 1, 1),
            utc_day(2026, 4, 30),
            zone,
        )
        .into_iter()
        .map(fmt_utc)
        .collect();
        assert_eq!(
            out,
            vec!["2026-01-13", "2026-02-10", "2026-03-10", "2026-04-14"]
        );

        let last_fri = CalendarEventRecurrenceDto {
            month_nth: Some(-1),
            month_weekday: Some(5),
            ..second_tue
        };
        let out2: Vec<String> = expand_occurrence_dates(
            &last_fri,
            utc_day(2026, 1, 1),
            utc_day(2026, 1, 1),
            utc_day(2026, 3, 31),
            zone,
        )
        .into_iter()
        .map(fmt_utc)
        .collect();
        assert_eq!(out2, vec!["2026-01-30", "2026-02-27", "2026-03-27"]);
    }

    #[test]
    fn exclude_holidays_skips_off_days_and_includes_makeup_workdays() {
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let mut holidays = HolidayDays::new();
        // 2026-10-01 (Thu) .. 2026-10-07 (Wed) 休; 2026-10-10 (Sat) 班
        for d in 1..=7 {
            let day = NaiveDate::from_ymd_opt(2026, 10, d).unwrap();
            holidays.insert(i64::from(day.num_days_from_ce() - 719_163), true);
        }
        let makeup = NaiveDate::from_ymd_opt(2026, 10, 10).unwrap();
        holidays.insert(i64::from(makeup.num_days_from_ce() - 719_163), false);

        let weekdays_rule = CalendarEventRecurrenceDto {
            id: None,
            event_id: None,
            r#type: "weekdays".into(),
            interval: 1,
            weekdays: None,
            month_day: None,
            month_nth: None,
            month_weekday: None,
            year_month: None,
            year_day: None,
            end_date: None,
            max_occurrences: None,
            exclude_holidays: true,
        };
        let out: Vec<String> = expand_occurrence_dates_with_holidays(
            &weekdays_rule,
            utc_day(2026, 9, 30),
            utc_day(2026, 9, 30),
            utc_day(2026, 10, 12),
            zone,
            Some(&holidays),
        )
        .into_iter()
        .map(fmt_utc)
        .collect();
        // 跳过 10/1–10/7（不顺延堆积），纳入周六补班 10/10，周日 10/11 休息
        assert_eq!(
            out,
            vec![
                "2026-09-30",
                "2026-10-08",
                "2026-10-09",
                "2026-10-10",
                "2026-10-12"
            ]
        );

        let weekly_tue = CalendarEventRecurrenceDto {
            r#type: "weekly".into(),
            weekdays: Some(vec![2]),
            ..weekdays_rule
        };
        let tue_out: Vec<String> = expand_occurrence_dates_with_holidays(
            &weekly_tue,
            utc_day(2026, 9, 29),
            utc_day(2026, 9, 29),
            utc_day(2026, 10, 14),
            zone,
            Some(&holidays),
        )
        .into_iter()
        .map(fmt_utc)
        .collect();
        // 10/06 周二落在国庆假期内直接跳过，不顺延到 10/08
        assert_eq!(tue_out, vec!["2026-09-29", "2026-10-13"]);
    }
    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&db).unwrap();
        db.execute("INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(1,'个人','blue',1,1)", []).unwrap();
        db
    }

    fn seed_series(db: &mut Connection, start: i64, end: Option<i64>, max: Option<i64>) -> i64 {
        let tx = db.transaction().unwrap();
        let event = serde_json::from_value(serde_json::json!({"calendarId":1,"title":"原系列","startDate":start,"endDate":end,"allDay":true})).unwrap();
        insert_event_in_tx(&tx, &event, CalendarTimeZone(chrono_tz::UTC)).unwrap();
        let id = tx.last_insert_rowid();
        let rule = serde_json::from_value(
            serde_json::json!({"type":"daily","interval":1,"maxOccurrences":max}),
        )
        .unwrap();
        upsert_recurrence_in_tx(&tx, id, Some(&rule)).unwrap();
        tx.commit().unwrap();
        id
    }

    fn edit(
        master: &CalendarEventDto,
        date: i64,
        scope: &str,
        zone: CalendarTimeZone,
    ) -> UpdateRecurringCalendarEventPayload {
        let span = master
            .end_date
            .map(|end| zone.day(end) - zone.day(master.start_date))
            .unwrap_or(0);
        let mut event = serde_json::to_value(master).unwrap();
        event["startDate"] = serde_json::json!(date);
        event["endDate"] = if span > 0 {
            serde_json::json!(zone.day_start(zone.day(date) + span))
        } else {
            serde_json::Value::Null
        };
        event["expectedUpdateTime"] = serde_json::json!(master.update_time);
        event["detailContent"] = serde_json::Value::Null;
        serde_json::from_value(serde_json::json!({"masterId":master.id,"occurrenceDate":date,"scope":scope,"event":event})).unwrap()
    }

    #[test]
    fn detached_notes_are_independent_and_deletion_does_not_resurrect_occurrence() {
        let mut db = database();
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let id = seed_series(&mut db, utc_day(2026, 6, 1), None, None);
        db.execute("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,1,'[]',0,1)", []).unwrap();
        db.execute(
            "UPDATE calendar_event SET detail_content_id=1 WHERE id=?1",
            [id],
        )
        .unwrap();
        let master = get_event_by_id_with_conn(&db, id, zone).unwrap();
        let payload = edit(&master, utc_day(2026, 6, 2), "this", zone);
        let tx = db.transaction().unwrap();
        let detached = update_recurring_in_tx(&tx, &payload, zone).unwrap();
        tx.commit().unwrap();
        assert_eq!(
            db.query_row("SELECT ref_count FROM contents WHERE id=1", [], |row| row
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            2
        );
        let tx = db.transaction().unwrap();
        assert!(update_recurring_in_tx(&tx, &payload, zone)
            .unwrap_err()
            .contains("REVISION_CONFLICT"));
        delete_event_in_tx(&tx, detached.id, None).unwrap();
        tx.commit().unwrap();
        assert!(get_virtual_event(&db, -(id * 100_000 + 1), zone).is_err());
        assert_eq!(
            db.query_row("SELECT ref_count FROM contents WHERE id=1", [], |row| row
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            1
        );
    }

    #[test]
    fn following_keeps_remaining_budget_materials_reminders_and_prunes_overrides() {
        let mut db = database();
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let id = seed_series(&mut db, utc_day(2026, 6, 1), None, Some(5));
        db.execute_batch("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(10,1,1,'[]',0,2);
          INSERT INTO calendar_event_note_link(event_id,content_id,sort_index,create_time,update_time) VALUES(1,10,1024,1,1);
          INSERT INTO item_reminder(owner_type,owner_id,offset_ms) VALUES('event',1,0);").unwrap();
        let master = get_event_by_id_with_conn(&db, id, zone).unwrap();
        let tx = db.transaction().unwrap();
        let detached =
            update_recurring_in_tx(&tx, &edit(&master, utc_day(2026, 6, 4), "this", zone), zone)
                .unwrap();
        tx.commit().unwrap();
        let master = get_event_by_id_with_conn(&db, id, zone).unwrap();
        let tx = db.transaction().unwrap();
        let next = update_recurring_in_tx(
            &tx,
            &edit(&master, utc_day(2026, 6, 3), "following", zone),
            zone,
        )
        .unwrap();
        let events = expand_recurring_events_in_tx(
            &tx,
            utc_day(2026, 6, 1),
            utc_day(2026, 6, 10),
            Some(&[1]),
            zone,
        )
        .unwrap();
        assert_eq!(
            events.iter().map(|e| e.start_date).collect::<Vec<_>>(),
            (1..=5).map(|d| utc_day(2026, 6, d)).collect::<Vec<_>>()
        );
        assert!(get_event_by_id_with_conn(&tx, detached.id, zone).is_err());
        assert_eq!(
            tx.query_row(
                "SELECT content_id FROM calendar_event_note_link WHERE event_id=?1",
                [next.id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            10
        );
        assert_eq!(
            crate::database::reminders::list_owner(&tx, "event", next.id).unwrap(),
            vec![0]
        );
        assert_eq!(
            tx.query_row("SELECT ref_count FROM contents WHERE id=10", [], |row| row
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            3
        );
        tx.commit().unwrap();
        let tx = db.transaction().unwrap();
        delete_recurring_in_tx(
            &tx,
            &DeleteRecurringCalendarEventPayload {
                master_id: next.id,
                occurrence_date: utc_day(2026, 6, 4),
                scope: "following".into(),
                expected_update_time: None,
            },
            zone,
        )
        .unwrap();
        let events = expand_recurring_events_in_tx(
            &tx,
            utc_day(2026, 6, 1),
            utc_day(2026, 6, 10),
            Some(&[1]),
            zone,
        )
        .unwrap();
        assert_eq!(
            events.iter().map(|e| e.start_date).collect::<Vec<_>>(),
            vec![
                utc_day(2026, 6, 1),
                utc_day(2026, 6, 2),
                utc_day(2026, 6, 3)
            ]
        );
        tx.commit().unwrap();
    }

    #[test]
    fn later_instance_all_edit_preserves_cross_day_span() {
        let mut db = database();
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let id = seed_series(
            &mut db,
            utc_day(2026, 6, 1),
            Some(utc_day(2026, 6, 2)),
            None,
        );
        let master = get_event_by_id_with_conn(&db, id, zone).unwrap();
        let tx = db.transaction().unwrap();
        let event =
            update_recurring_in_tx(&tx, &edit(&master, utc_day(2026, 6, 4), "all", zone), zone)
                .unwrap();
        assert_eq!(
            (event.start_date, event.end_date),
            (utc_day(2026, 6, 1), Some(utc_day(2026, 6, 2)))
        );
        tx.commit().unwrap();
    }

    #[test]
    fn dst_spans_and_virtual_details_use_calendar_days() {
        let mut db = database();
        let zone = CalendarTimeZone(chrono_tz::America::New_York);
        let date = |day| {
            zone.0
                .with_ymd_and_hms(2026, 3, day, 0, 0, 0)
                .unwrap()
                .timestamp_millis()
        };
        let id = seed_series(&mut db, date(1), Some(date(3)), None);
        let tx = db.transaction().unwrap();
        let events =
            expand_recurring_events_in_tx(&tx, date(9), date(9), Some(&[1]), zone).unwrap();
        assert_eq!(
            events
                .iter()
                .map(|e| (e.start_date, e.end_date))
                .collect::<Vec<_>>(),
            vec![
                (date(7), Some(date(9))),
                (date(8), Some(date(10))),
                (date(9), Some(date(11)))
            ]
        );
        let detail = get_event_by_id_with_conn(&tx, -(id * 100_000 + 8), zone).unwrap();
        assert_eq!(
            (detail.start_date, detail.end_date),
            (date(9), Some(date(11)))
        );
        tx.commit().unwrap();
    }
}
