use super::{
    assistant_tasks,
    calendar::calendar_recurrence::{
        copy_event_dependencies, delete_recurring_in_tx, expand_occurrence_dates,
        get_recurrence_by_event_id, prune_exceptions, relocated_rule, upsert_recurrence_in_tx,
        CalendarEventRecurrenceDto, DeleteRecurringCalendarEventPayload,
    },
    calendar_time::CalendarTimeZone,
    common,
    plugin_data::sql_error,
    plugin_task_dates as dates, plugin_task_snapshots as snapshots, plugin_tasks,
};
use chrono::{Duration, NaiveDate, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};

pub(super) fn parse_event_target(value: &str) -> Result<(i64, i64, Option<String>), String> {
    let (base, occ_date) = if let Some((head, date)) = value.rsplit_once('@') {
        dates::day(date)?;
        (head, Some(date.to_owned()))
    } else {
        (value, None)
    };
    let (id, created) = plugin_tasks::parse_event(base)?;
    Ok((id, created, occ_date))
}

pub(super) fn parse_scope(write: &Value) -> Result<Option<&str>, String> {
    match write.get("scope") {
        None => Ok(None),
        Some(value) => {
            let scope = value
                .as_str()
                .filter(|s| matches!(*s, "this" | "following" | "all"))
                .ok_or("重复日程作用域须为 this、following 或 all")?;
            Ok(Some(scope))
        }
    }
}

pub(super) fn parse_calendar_recurrence_rule(
    value: &Value,
    zone: CalendarTimeZone,
) -> Result<Option<CalendarEventRecurrenceDto>, String> {
    if value.is_null() {
        return Ok(None);
    }
    let obj = value.as_object().ok_or("日程重复规则无效")?;
    for key in obj.keys() {
        if !matches!(
            key.as_str(),
            "type"
                | "interval"
                | "weekdays"
                | "monthDay"
                | "monthNth"
                | "monthWeekday"
                | "yearMonth"
                | "yearDay"
                | "endDate"
                | "maxOccurrences"
        ) {
            return Err(format!("日程重复规则包含未知字段 {key}"));
        }
    }
    let kind = obj
        .get("type")
        .and_then(Value::as_str)
        .filter(|t| matches!(*t, "daily" | "weekdays" | "weekly" | "monthly" | "yearly"))
        .ok_or("日程重复规则类型无效")?;
    let interval = obj
        .get("interval")
        .and_then(Value::as_i64)
        .filter(|v| (1..=1000).contains(v))
        .ok_or("日程重复间隔须为 1–1000 的整数")?;
    let weekdays = match obj.get("weekdays") {
        None => None,
        Some(raw) => {
            let arr = raw.as_array().ok_or("weekdays 必须是数组")?;
            if arr.is_empty() || arr.len() > 7 {
                return Err("weekdays 数量超出范围".into());
            }
            let mut days = arr
                .iter()
                .map(|v| {
                    v.as_i64()
                        .filter(|d| (0..=6).contains(d))
                        .ok_or("weekdays 须为 0–6 的整数")
                })
                .collect::<Result<Vec<_>, _>>()?;
            days.sort_unstable();
            days.dedup();
            Some(days)
        }
    };
    let month_day = match obj.get("monthDay") {
        None => None,
        Some(raw) => Some(
            raw.as_i64()
                .filter(|d| (1..=31).contains(d))
                .ok_or("monthDay 须为 1–31 的整数")?,
        ),
    };
    let month_nth = match obj.get("monthNth") {
        None => None,
        Some(raw) => Some(
            raw.as_i64()
                .filter(|n| matches!(*n, -1 | 1..=4))
                .ok_or("monthNth 须为 1–4 或 -1")?,
        ),
    };
    let month_weekday = match obj.get("monthWeekday") {
        None => None,
        Some(raw) => Some(
            raw.as_i64()
                .filter(|d| (0..=6).contains(d))
                .ok_or("monthWeekday 须为 0–6 的整数")?,
        ),
    };
    if month_nth.is_some() != month_weekday.is_some() {
        return Err("按月第 N 个周几须同时指定 monthNth 与 monthWeekday".into());
    }
    if month_day.is_some() && month_nth.is_some() {
        return Err("monthDay 与 monthNth 不能同时指定".into());
    }
    let year_month = match obj.get("yearMonth") {
        None => None,
        Some(raw) => Some(
            raw.as_i64()
                .filter(|m| (1..=12).contains(m))
                .ok_or("yearMonth 须为 1–12 的整数")?,
        ),
    };
    let year_day = match obj.get("yearDay") {
        None => None,
        Some(raw) => Some(
            raw.as_i64()
                .filter(|d| (1..=31).contains(d))
                .ok_or("yearDay 须为 1–31 的整数")?,
        ),
    };
    let end_date = match obj.get("endDate") {
        None | Some(Value::Null) => None,
        Some(raw) => {
            let text = raw.as_str().ok_or("endDate 须为 YYYY-MM-DD")?;
            Some(zone.day_start(dates::day(text)?))
        }
    };
    let max_occurrences = match obj.get("maxOccurrences") {
        None | Some(Value::Null) => None,
        Some(raw) => Some(
            raw.as_i64()
                .filter(|n| *n >= 1)
                .ok_or("maxOccurrences 须为正整数")?,
        ),
    };
    let exclude_holidays = obj
        .get("excludeHolidays")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(Some(CalendarEventRecurrenceDto {
        id: None,
        event_id: None,
        r#type: kind.to_owned(),
        interval,
        weekdays,
        month_day,
        month_nth,
        month_weekday,
        year_month,
        year_day,
        end_date,
        max_occurrences,
        exclude_holidays,
    }))
}

pub(super) fn recurrence_rule_json(
    rule: &CalendarEventRecurrenceDto,
    zone: CalendarTimeZone,
) -> Value {
    let mut map = serde_json::Map::new();
    map.insert("type".into(), json!(rule.r#type));
    map.insert("interval".into(), json!(rule.interval.max(1)));
    if let Some(days) = &rule.weekdays {
        if !days.is_empty() {
            let mut sorted = days.clone();
            sorted.sort_unstable();
            sorted.dedup();
            map.insert("weekdays".into(), json!(sorted));
        }
    }
    if let Some(v) = rule.month_day {
        map.insert("monthDay".into(), json!(v));
    }
    if let Some(v) = rule.month_nth {
        map.insert("monthNth".into(), json!(v));
    }
    if let Some(v) = rule.month_weekday {
        map.insert("monthWeekday".into(), json!(v));
    }
    if let Some(v) = rule.year_month {
        map.insert("yearMonth".into(), json!(v));
    }
    if let Some(v) = rule.year_day {
        map.insert("yearDay".into(), json!(v));
    }
    if let Some(end_ms) = rule.end_date {
        map.insert("endDate".into(), json!(dates::day_text(zone.day(end_ms))));
    }
    if let Some(v) = rule.max_occurrences {
        map.insert("maxOccurrences".into(), json!(v));
    }
    if rule.exclude_holidays {
        map.insert("excludeHolidays".into(), json!(true));
    }
    Value::Object(map)
}

pub(super) fn event_exceptions_json(
    conn: &Connection,
    master_id: i64,
    zone: CalendarTimeZone,
) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT ex.occurrence_date, ex.is_deleted, ex.override_event_id, ov.create_time
             FROM calendar_event_exception ex
             LEFT JOIN calendar_event ov ON ov.id = ex.override_event_id
             WHERE ex.event_id = ?1
             ORDER BY ex.occurrence_date ASC, ex.id ASC",
        )
        .map_err(sql_error)?;
    let rows = stmt
        .query_map([master_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, Option<i64>>(3)?,
            ))
        })
        .map_err(sql_error)?;
    let mut out = Vec::new();
    for entry in rows {
        let (occ_date, is_deleted, override_id, override_created) = entry.map_err(sql_error)?;
        let original_date = dates::day_text(zone.day(occ_date));
        if is_deleted == 0 {
            if let (Some(ov_id), Some(ov_created)) = (override_id, override_created) {
                out.push(json!({
                    "originalDate": original_date,
                    "status": "override",
                    "eventId": format!("{ov_id}:{ov_created}"),
                }));
                continue;
            }
        }
        out.push(json!({
            "originalDate": original_date,
            "status": "deleted",
        }));
    }
    Ok(out)
}

pub(super) fn override_series_json(
    conn: &Connection,
    event_id: i64,
    zone: CalendarTimeZone,
) -> Result<Option<Value>, String> {
    let found: Option<(i64, i64, i64)> = conn
        .query_row(
            "SELECT ex.event_id, ex.occurrence_date, m.create_time
             FROM calendar_event_exception ex
             JOIN calendar_event m ON m.id = ex.event_id
             WHERE ex.override_event_id = ?1
             LIMIT 1",
            [event_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(sql_error)?;
    Ok(found.map(|(master_id, occ_date, master_created)| {
        json!({
            "masterId": format!("{master_id}:{master_created}"),
            "originalDate": dates::day_text(zone.day(occ_date)),
            "detached": true,
        })
    }))
}

fn master_local_span(row: &Value, zone: CalendarTimeZone) -> Result<(i64, i64, i64, i64), String> {
    if let Some(start_utc) = row["start_utc_ms"].as_i64() {
        let start_day = zone.day(start_utc);
        let start_min = zone.minute(start_utc);
        let (end_day, end_min) = if let Some(end_utc) = row["end_utc_ms"].as_i64() {
            (zone.day(end_utc), zone.minute(end_utc))
        } else {
            (start_day, start_min)
        };
        return Ok((start_day, (end_day - start_day).max(0), start_min, end_min));
    }
    let start_ms = row["start_date"].as_i64().ok_or("日程开始日期无效")?;
    let end_ms = row["end_date"].as_i64().unwrap_or(start_ms);
    let start_day = zone.day(start_ms);
    let end_day = zone.day(end_ms);
    let start_min = row["start_time"].as_i64().unwrap_or(0);
    let end_min = row["end_time"].as_i64().unwrap_or(start_min);
    Ok((start_day, (end_day - start_day).max(0), start_min, end_min))
}

fn local_wall_instant(day: i64, minute: i64, zone: CalendarTimeZone) -> Result<i64, String> {
    let clamped = minute.clamp(0, 1439);
    let date = NaiveDate::from_ymd_opt(1970, 1, 1).unwrap() + Duration::days(day);
    let naive = date
        .and_hms_opt((clamped / 60) as u32, (clamped % 60) as u32, 0)
        .ok_or("日程时间无效")?;
    let dt = zone
        .0
        .from_local_datetime(&naive)
        .earliest()
        .or_else(|| zone.0.from_local_datetime(&naive).latest())
        .ok_or("日程处于无效夏令时时刻")?;
    Ok(dt.timestamp_millis())
}

pub(super) fn event_occurrence_dto(
    master_row: &Value,
    master_dto: &Value,
    occ_date_ms: i64,
    zone: CalendarTimeZone,
) -> Result<Value, String> {
    let (start_day, span_days, start_min, end_min) = master_local_span(master_row, zone)?;
    let occ_day = zone.day(occ_date_ms);
    let occ_date_str = dates::day_text(occ_day);
    let (start, end) = if master_row["all_day"] == 1 {
        (
            occ_date_str.clone(),
            dates::day_text(occ_day + span_days + 1),
        )
    } else if occ_day == start_day && master_row["start_utc_ms"].is_number() {
        (
            master_dto["start"]
                .as_str()
                .ok_or("日程时间无效")?
                .to_owned(),
            master_dto["end"].as_str().ok_or("日程时间无效")?.to_owned(),
        )
    } else {
        let start_ms = local_wall_instant(occ_day, start_min, zone)?;
        let mut end_ms = local_wall_instant(occ_day + span_days, end_min, zone)?;
        if end_ms <= start_ms {
            let master_start = dates::timestamp(master_dto["start"].as_str().unwrap_or(""), zone)?;
            let master_end = dates::timestamp(master_dto["end"].as_str().unwrap_or(""), zone)?;
            end_ms = start_ms + (master_end - master_start).max(60_000);
        }
        (dates::iso(start_ms)?, dates::iso(end_ms)?)
    };
    let master_id = master_dto["id"].as_str().ok_or("日程身份无效")?;
    let mut occ = master_dto.clone();
    if let Some(fields) = occ.as_object_mut() {
        fields.remove("recurrenceExceptions");
        fields.insert("id".into(), json!(format!("{master_id}@{occ_date_str}")));
        fields.insert("start".into(), json!(start));
        fields.insert("end".into(), json!(end));
        fields.insert(
            "series".into(),
            json!({
                "masterId": master_id,
                "originalDate": occ_date_str,
                "detached": false,
            }),
        );
        fields.insert(
            "revision".into(),
            json!(snapshots::digest(&json!({
                "masterRevision": master_dto["revision"],
                "originalDate": occ_date_str,
            }))),
        );
    }
    Ok(occ)
}

pub(super) fn get_event_occurrence(
    conn: &Connection,
    id: i64,
    created: i64,
    occ_date_str: &str,
    zone: CalendarTimeZone,
) -> Result<Value, String> {
    let Some(row) = snapshots::row(conn, "calendar_event", id)? else {
        return Ok(Value::Null);
    };
    if row["create_time"] != created {
        return Ok(Value::Null);
    }
    let Some(rule) = get_recurrence_by_event_id(conn, id)? else {
        return Ok(Value::Null);
    };
    let (start_day, _, _, _) = master_local_span(&row, zone)?;
    let occ_date_ms = zone.day_start(dates::day(occ_date_str)?);
    if !expand_occurrence_dates(
        &rule,
        zone.day_start(start_day),
        occ_date_ms,
        occ_date_ms,
        zone,
    )
    .contains(&occ_date_ms)
    {
        return Ok(Value::Null);
    }
    let excepted: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM calendar_event_exception WHERE event_id=?1 AND occurrence_date=?2)",
            params![id, occ_date_ms],
            |r| r.get(0),
        )
        .map_err(sql_error)?;
    if excepted {
        return Ok(Value::Null);
    }
    let master_dto = plugin_tasks::event_dto(conn, &row, zone)?;
    event_occurrence_dto(&row, &master_dto, occ_date_ms, zone)
}

pub(super) fn expand_plugin_recurring_events(
    conn: &Connection,
    range: (i64, i64),
    calendar_filter: Option<&Vec<Value>>,
    zone: CalendarTimeZone,
) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare("SELECT e.id FROM calendar_event e JOIN calendar_event_recurrence r ON r.event_id = e.id ORDER BY e.id")
        .map_err(sql_error)?;
    let master_ids = stmt
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(sql_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_error)?;
    drop(stmt);

    let range_start_day = zone.day(range.0);
    let range_end_ms = zone.day_start(zone.day(range.1 - 1));
    let mut out = Vec::new();
    for master_id in master_ids {
        let Some(row) = snapshots::row(conn, "calendar_event", master_id)? else {
            continue;
        };
        let cal_id = json!(row["calendar_id"]
            .as_i64()
            .ok_or("日历身份无效")?
            .to_string());
        if calendar_filter.is_some_and(|ids| !ids.contains(&cal_id)) {
            continue;
        }
        let Some(rule) = get_recurrence_by_event_id(conn, master_id)? else {
            continue;
        };
        let mut ex_stmt = conn
            .prepare("SELECT occurrence_date FROM calendar_event_exception WHERE event_id=?1")
            .map_err(sql_error)?;
        let skipped: std::collections::HashSet<i64> = ex_stmt
            .query_map([master_id], |r| r.get(0))
            .map_err(sql_error)?
            .collect::<Result<_, _>>()
            .map_err(sql_error)?;
        drop(ex_stmt);

        let (start_day, span_days, _, _) = master_local_span(&row, zone)?;
        let occ_dates = expand_occurrence_dates(
            &rule,
            zone.day_start(start_day),
            zone.day_start(range_start_day - span_days),
            range_end_ms,
            zone,
        );
        let mut master_dto: Option<Value> = None;
        for occ_date_ms in occ_dates {
            if skipped.contains(&occ_date_ms) {
                continue;
            }
            if master_dto.is_none() {
                master_dto = Some(plugin_tasks::event_dto(conn, &row, zone)?);
            }
            let item = event_occurrence_dto(&row, master_dto.as_ref().unwrap(), occ_date_ms, zone)?;
            let from = dates::timestamp(item["start"].as_str().ok_or("时间无效")?, zone)?;
            let to = dates::timestamp(item["end"].as_str().ok_or("时间无效")?, zone)?;
            if from < range.1 && (to > range.0 || (from == to && from >= range.0)) {
                out.push(item);
            }
        }
    }
    Ok(out)
}

fn clone_detail_content(
    tx: &Transaction<'_>,
    detail_content_id: i64,
    now: i64,
) -> Result<i64, String> {
    if detail_content_id <= 0 {
        return Ok(0);
    }
    let body = super::query::query_content_detail(tx, detail_content_id)?;
    common::insert_content_record(tx, &body.content, body.contracts.as_ref(), body.count, now)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn mutate_occurrence_in_tx(
    tx: &Transaction<'_>,
    plugin: &str,
    action: &str,
    write: &Value,
    id: i64,
    created: i64,
    occ_date_str: &str,
    scope: &str,
    master_row: &Value,
    master_dto: &Value,
    existing_rule: &CalendarEventRecurrenceDto,
    zone: CalendarTimeZone,
) -> Result<Value, String> {
    let current_occ = get_event_occurrence(tx, id, created, occ_date_str, zone)?;
    if current_occ.is_null() {
        return Err("PLUGIN_CONFLICT: 重复日程实例已不存在或已偏离，请重新查询".into());
    }
    let expected = write["expectedRevision"].as_str();
    if expected != current_occ["revision"].as_str() && expected != master_dto["revision"].as_str() {
        return Err("PLUGIN_CONFLICT: 待办或日程已变化，请重新读取".into());
    }
    let occ_date_ms = zone.day_start(dates::day(occ_date_str)?);
    let now = common::now_millis();

    if action == "delete" {
        let before = snapshots::capture_events(tx, &[id])?;
        delete_recurring_in_tx(
            tx,
            &DeleteRecurringCalendarEventPayload {
                master_id: id,
                occurrence_date: occ_date_ms,
                scope: scope.to_owned(),
                expected_update_time: None,
            },
            zone,
        )?;
        let known = snapshots::known(tx, &before)?;
        let current_after = snapshots::capture_events(tx, &[id])?;
        let after = snapshots::merge_snapshots(&known, &current_after)?;
        snapshots::record(
            tx,
            plugin,
            "event",
            write["id"].as_str().ok_or("身份无效")?,
            master_row["title"].as_str().unwrap_or(""),
            &before,
            &after,
        )?;
        return Ok(Value::Null);
    }

    if action != "update" {
        return Err("日程动作无效".into());
    }
    let patch = &write["patch"];
    if patch.as_object().is_none_or(|m| m.is_empty()) {
        return Err("日程修改字段无效".into());
    }
    if scope == "this" && patch.get("recurrence").is_some_and(|v| !v.is_null()) {
        return Err("仅修改单次实例时不能设置重复规则".into());
    }
    let requested_rule = match patch.get("recurrence") {
        None => None,
        Some(value) => Some(parse_calendar_recurrence_rule(value, zone)?),
    };

    let mut merged = current_occ.clone();
    for (key, value) in patch.as_object().ok_or("日程修改字段无效")? {
        merged[key] = value.clone();
    }
    let calendar = super::calendar::find_writable_user_calendar(
        tx,
        merged["calendarId"]
            .as_str()
            .map(str::parse::<i64>)
            .transpose()
            .map_err(|_| "日历身份无效")?,
    )?;
    if merged["allDay"] == true
        && patch.get("startTimeZone").is_none()
        && patch.get("endTimeZone").is_none()
    {
        if let Some(fields) = merged.as_object_mut() {
            fields.remove("startTimeZone");
            fields.remove("endTimeZone");
        }
    }
    let fields = dates::schedule(&merged, zone, true)?;
    let location = if patch.get("location").is_some() {
        super::calendar::normalize_location(patch["location"].as_str())
    } else {
        master_row["location"].as_str().map(str::to_owned)
    };
    let (master_start_day, _, _, _) = master_local_span(master_row, zone)?;
    let master_start_ms = zone.day_start(master_start_day);
    let target_start_ms = fields["start_date"].as_i64().ok_or("日程开始日期无效")?;
    let target_end_ms = fields["end_date"].as_i64();

    if scope == "this" || (scope == "following" && occ_date_ms > master_start_ms) {
        let mut next_rule = if scope == "this" {
            None
        } else {
            relocated_rule(
                existing_rule,
                requested_rule.unwrap_or_else(|| Some(existing_rule.clone())),
                occ_date_ms,
                target_start_ms,
                zone,
            )?
        };
        if scope == "following" {
            let cutoff = zone.day_start(zone.day(occ_date_ms) - 1);
            if let Some(next) = &mut next_rule {
                if next.max_occurrences.is_some()
                    && next.max_occurrences == existing_rule.max_occurrences
                {
                    let consumed = expand_occurrence_dates(
                        existing_rule,
                        master_start_ms,
                        master_start_ms,
                        cutoff,
                        zone,
                    )
                    .len() as i64;
                    next.max_occurrences =
                        next.max_occurrences.map(|count| (count - consumed).max(1));
                }
            }
            let mut truncated = existing_rule.clone();
            truncated.end_date = Some(cutoff);
            truncated.max_occurrences = None;
            upsert_recurrence_in_tx(tx, id, Some(&truncated))?;
            prune_exceptions(tx, id, occ_date_ms)?;
        }
        let cloned_content = clone_detail_content(
            tx,
            master_row["detail_content_id"].as_i64().unwrap_or(0),
            now,
        )?;
        let new_id = assistant_tasks::next_id(tx, "calendar_event")?;
        tx.execute(
            "INSERT INTO calendar_event(id,create_time,update_time,calendar_id,title,detail_content_id,start_date,end_date,start_time,end_time,color,all_day,start_utc_ms,end_utc_ms,start_time_zone,end_time_zone,location)
             VALUES(?1,?2,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![
                new_id,
                now,
                calendar,
                merged["title"].as_str(),
                cloned_content,
                fields["start_date"].as_i64(),
                fields["end_date"].as_i64(),
                fields["start_time"].as_i64(),
                fields["end_time"].as_i64(),
                master_row["color"].as_str(),
                fields["all_day"].as_i64(),
                fields["start_utc_ms"].as_i64(),
                fields["end_utc_ms"].as_i64(),
                fields["start_time_zone"].as_str(),
                fields["end_time_zone"].as_str(),
                location,
            ],
        )
        .map_err(sql_error)?;
        if let Some(next) = &next_rule {
            upsert_recurrence_in_tx(tx, new_id, Some(next))?;
        }
        copy_event_dependencies(tx, id, new_id, None)?;
        if let Some(reminders) = patch.get("reminders") {
            super::plugin_schedule_data::set_reminders(tx, "event", new_id, reminders, true)?;
        }
        if scope == "this" {
            tx.execute(
                "INSERT INTO calendar_event_exception(event_id,occurrence_date,is_deleted,override_event_id,create_time,update_time)
                 VALUES(?1,?2,0,?3,?4,?4)",
                params![id, occ_date_ms, new_id, now],
            )
            .map_err(sql_error)?;
            tx.execute(
                "UPDATE calendar_event SET update_time=MAX(update_time+1,?1) WHERE id=?2",
                params![now, id],
            )
            .map_err(sql_error)?;
        }
        common::write_operation(tx, "calendar_event", "insert", new_id, now)?;
        let created_row = snapshots::row(tx, "calendar_event", new_id)?.ok_or("日程不存在")?;
        return plugin_tasks::event_dto(tx, &created_row, zone);
    }

    // scope == "all" (or following on first day)
    let delta_days = zone.day(target_start_ms) - zone.day(occ_date_ms);
    let shifted_start_day = master_start_day + delta_days;
    let span_days = target_end_ms
        .map(|end| (zone.day(end) - zone.day(target_start_ms)).max(0))
        .unwrap_or(0);
    let next_start_date = zone.day_start(shifted_start_day);
    let next_end_date = if fields["all_day"] == 1 || span_days > 0 {
        Some(zone.day_start(shifted_start_day + span_days))
    } else {
        Some(next_start_date)
    };
    let (start_utc_ms, end_utc_ms, start_tz, end_tz) = if fields["all_day"] == 1 {
        (None, None, None, None)
    } else if occ_date_ms == master_start_ms {
        (
            fields["start_utc_ms"].as_i64(),
            fields["end_utc_ms"].as_i64(),
            fields["start_time_zone"].as_str().map(str::to_owned),
            fields["end_time_zone"].as_str().map(str::to_owned),
        )
    } else {
        let start_min = fields["start_time"].as_i64().unwrap_or(0);
        let end_min = fields["end_time"].as_i64().unwrap_or(start_min);
        let s_utc = local_wall_instant(shifted_start_day, start_min, zone)?;
        let mut e_utc = local_wall_instant(shifted_start_day + span_days, end_min, zone)?;
        if e_utc <= s_utc {
            let dur = fields["end_utc_ms"].as_i64().unwrap_or(s_utc)
                - fields["start_utc_ms"].as_i64().unwrap_or(s_utc);
            e_utc = s_utc + dur.max(60_000);
        }
        (
            Some(s_utc),
            Some(e_utc),
            fields["start_time_zone"].as_str().map(str::to_owned),
            fields["end_time_zone"].as_str().map(str::to_owned),
        )
    };
    let next_rule = relocated_rule(
        existing_rule,
        requested_rule.unwrap_or_else(|| Some(existing_rule.clone())),
        occ_date_ms,
        target_start_ms,
        zone,
    )?;
    tx.execute(
        "UPDATE calendar_event
         SET title=?1, calendar_id=?2, start_date=?3, end_date=?4, start_time=?5, end_time=?6,
             all_day=?7, update_time=MAX(update_time+1,?8), start_utc_ms=?10, end_utc_ms=?11,
             start_time_zone=?12, end_time_zone=?13, location=?14
         WHERE id=?9",
        params![
            merged["title"].as_str(),
            calendar,
            next_start_date,
            next_end_date,
            fields["start_time"].as_i64(),
            fields["end_time"].as_i64(),
            fields["all_day"].as_i64(),
            now,
            id,
            start_utc_ms,
            end_utc_ms,
            start_tz,
            end_tz,
            location,
        ],
    )
    .map_err(sql_error)?;
    upsert_recurrence_in_tx(tx, id, next_rule.as_ref())?;
    if next_rule.is_none() {
        tx.execute(
            "DELETE FROM calendar_event_exception WHERE event_id=?1",
            [id],
        )
        .map_err(sql_error)?;
    }
    if let Some(reminders) = patch.get("reminders") {
        super::plugin_schedule_data::set_reminders(tx, "event", id, reminders, true)?;
    }
    common::write_operation(tx, "calendar_event", "update", id, now)?;
    let updated_row = snapshots::row(tx, "calendar_event", id)?.ok_or("日程不存在")?;
    plugin_tasks::event_dto(tx, &updated_row, zone)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::calendar_holidays::HolidayDays;

    fn test_db() -> (Connection, i64, CalendarTimeZone) {
        let conn = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&conn).unwrap();
        conn.execute(
            "INSERT INTO calendar_group(id,name,is_system,order_index,create_time,update_time) VALUES(1,'我的',0,0,1,1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO calendar(id,group_id,title,color,visible,archived,order_index,create_time,update_time) VALUES(10,1,'工作','blue',1,0,0,1,1)",
            [],
        )
        .unwrap();
        (conn, 10, CalendarTimeZone(chrono_tz::Asia::Shanghai))
    }

    #[test]
    fn inbox_default_and_directory_kind_match_contract() {
        let (mut conn, _, zone) = test_db();
        let created = plugin_tasks::write_todo(
            &mut conn,
            "sync",
            &json!({"action":"create","input":{"title":"收件箱任务"}}),
            zone,
            &HolidayDays::new(),
        )
        .unwrap();
        let dirs = crate::database::plugin_schedule_data::directories(
            &conn,
            "todo-list",
            &json!({"limit":50}),
        )
        .unwrap();
        let items = dirs["items"].as_array().unwrap();
        let inbox = items
            .iter()
            .find(|item| item["kind"] == "inbox")
            .expect("inbox directory");
        assert_eq!(created["listId"], inbox["id"]);
        assert!(items.iter().any(|item| item["kind"] == "system"));
    }

    #[test]
    fn recurring_calendar_expand_strict_scope_and_snapshot_restore_work_end_to_end() {
        let (mut conn, cal_id, zone) = test_db();
        let created = plugin_tasks::write_calendar(
            &mut conn,
            "sync",
            &json!({
                "action": "create",
                "input": {
                    "title": "周会",
                    "calendarId": cal_id.to_string(),
                    "start": "2026-12-01T09:00:00+08:00",
                    "end": "2026-12-01T10:00:00+08:00",
                    "startTimeZone": "Asia/Shanghai",
                    "endTimeZone": "Asia/Shanghai",
                    "allDay": false,
                    "recurrence": { "type": "weekly", "interval": 1, "weekdays": [2] }
                }
            }),
            zone,
        )
        .unwrap();
        let master_id = created["id"].as_str().unwrap().to_owned();
        assert_eq!(
            created["recurrence"],
            json!({"type": "weekly", "interval": 1, "weekdays": [2]})
        );
        assert_eq!(created["recurrenceExceptions"], json!([]));

        // display 展开实例，stored 仅返回主日程
        let display = plugin_tasks::query_calendar(
            &mut conn,
            &json!({"start":"2026-12-01","end":"2026-12-22","calendarIds":[cal_id.to_string()]}),
            zone,
            &HolidayDays::new(),
        )
        .unwrap();
        let dates: Vec<&str> = display["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["series"]["originalDate"].as_str().unwrap())
            .collect();
        assert_eq!(
            dates,
            vec!["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22"]
        );

        // 严格保护：未指定 scope 时拒绝改删主日程
        assert!(plugin_tasks::write_calendar(
            &mut conn,
            "sync",
            &json!({"action":"update","id":master_id,"expectedRevision":created["revision"],"patch":{"title":"无作用域"}}),
            zone,
        )
        .is_err());
        assert!(plugin_tasks::write_calendar(
            &mut conn,
            "sync",
            &json!({"action":"delete","id":master_id,"expectedRevision":created["revision"]}),
            zone,
        )
        .is_err());

        // 关联多笔记并验证删除整条序列后的 7 天快照恢复
        let (numeric_master_id, _) = plugin_tasks::parse_event(&master_id).unwrap();
        conn.execute(
            "INSERT INTO contents(id,content,count,ref_count,create_time,update_time) VALUES(90,'[]',0,2,1,1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO calendar_event_note_link(event_id,content_id,title,type,sort_index,create_time,update_time) VALUES(?1,90,'议程','card',0,1,1)",
            [numeric_master_id],
        )
        .unwrap();

        let occ2 = crate::database::plugin_schedule_data::get(
            &conn,
            "event",
            &format!("{master_id}@2026-12-08"),
            zone,
            &HolidayDays::new(),
        )
        .unwrap();
        let detached = plugin_tasks::write_calendar(
            &mut conn,
            "sync",
            &json!({
                "action": "update",
                "id": format!("{master_id}@2026-12-08"),
                "expectedRevision": occ2["revision"],
                "scope": "this",
                "patch": { "title": "单次改名" }
            }),
            zone,
        )
        .unwrap();
        assert_eq!(detached["series"]["detached"], json!(true));
        assert_eq!(detached["startTimeZone"], json!("Asia/Shanghai"));

        // 删除整条序列（scope=all）并恢复
        let refreshed = crate::database::plugin_schedule_data::get(
            &conn,
            "event",
            &master_id,
            zone,
            &HolidayDays::new(),
        )
        .unwrap();
        assert_eq!(
            refreshed["recurrenceExceptions"],
            json!([{"originalDate":"2026-12-08","status":"override","eventId":detached["id"]}])
        );
        let ref_before: i64 = conn
            .query_row("SELECT ref_count FROM contents WHERE id=90", [], |r| {
                r.get(0)
            })
            .unwrap();
        plugin_tasks::write_calendar(
            &mut conn,
            "sync",
            &json!({
                "action": "delete",
                "id": master_id,
                "expectedRevision": refreshed["revision"],
                "scope": "all"
            }),
            zone,
        )
        .unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM calendar_event", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        let op_id: String = conn
            .query_row(
                "SELECT id FROM task_assistant_operation ORDER BY create_time DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        snapshots::restore(&conn, &op_id).unwrap();
        let restored = crate::database::plugin_schedule_data::get(
            &conn,
            "event",
            &master_id,
            zone,
            &HolidayDays::new(),
        )
        .unwrap();
        assert_eq!(
            restored["recurrence"],
            json!({"type": "weekly", "interval": 1, "weekdays": [2]})
        );
        assert_eq!(
            restored["recurrenceExceptions"],
            json!([{"originalDate":"2026-12-08","status":"override","eventId":detached["id"]}])
        );
        let ref_after: i64 = conn
            .query_row("SELECT ref_count FROM contents WHERE id=90", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(ref_after, ref_before);
    }
}
