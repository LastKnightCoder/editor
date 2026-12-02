use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::calendar_pomodoro::split_cross_day_session;
use crate::database::calendar_time::CalendarTimeZone;
use crate::database::common::{now_millis, write_operation};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CalendarSpan {
    #[serde(deserialize_with = "read_event_id")]
    event_id: String,
    start_date: i64,
    #[serde(deserialize_with = "Option::<i64>::deserialize")]
    end_date: Option<i64>,
    start_time: i64,
    end_time: i64,
}

fn read_event_id<'de, D: serde::Deserializer<'de>>(input: D) -> Result<String, D::Error> {
    let value = Value::deserialize(input)?;
    let text = match value {
        Value::String(text) => text,
        Value::Number(number) => match number.as_f64() {
            Some(value)
                if value.fract() == 0.0 && (1.0..=9_007_199_254_740_991.0).contains(&value) =>
            {
                (value as i64).to_string()
            }
            _ => return Err(serde::de::Error::custom("番茄钟片段编号无效")),
        },
        _ => return Err(serde::de::Error::custom("番茄钟片段编号无效")),
    };
    if text
        .parse::<i64>()
        .is_ok_and(|id| id > 0 && id.to_string() == text)
    {
        Ok(text)
    } else {
        Err(serde::de::Error::custom("番茄钟片段编号无效"))
    }
}

fn read_plan(text: Option<&str>) -> Result<Option<Vec<CalendarSpan>>, String> {
    let Some(text) = text else { return Ok(None) };
    let spans: Option<Vec<CalendarSpan>> = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let Some(spans) = spans else { return Ok(None) };
    if spans.len() > 4096 {
        return Err("番茄钟显示计划超过片段预算，原资料保留".into());
    }
    let mut seen = BTreeSet::new();
    let mut after = i64::MIN;
    for span in &spans {
        if !seen.insert(&span.event_id)
            || span.start_date <= after
            || span.start_date.abs_diff(0) > 8_640_000_000_000_000
            || span.end_date.is_some_and(|day| day != span.start_date)
            || !(0..1440).contains(&span.start_time)
            || !(span.start_time..1440).contains(&span.end_time)
        {
            return Err("番茄钟片段时间、身份或顺序无效，原资料保留".into());
        }
        after = span.start_date;
    }
    Ok(Some(spans))
}

struct HistoricalEvent {
    id: i64,
    start_date: i64,
    calendar_id: i64,
    title: String,
    color: Option<String>,
}

/// 历史快照继续持有备注；计划只控制当前日程显示和时间。
pub(crate) fn replan_session_calendar(
    tx: &Transaction<'_>,
    session_id: i64,
    start: i64,
    end: i64,
    time_zone: CalendarTimeZone,
) -> Result<(), String> {
    let raw_plan: Option<String> = tx
        .query_row(
            "SELECT calendar_plan FROM pomodoro_sessions WHERE id=?1",
            [session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let previous = read_plan(raw_plan.as_deref())?;
    let mut statement = tx.prepare("SELECT r.id,r.start_date,r.calendar_id,r.title,r.color FROM calendar_event_records r JOIN pomodoro_calendar_mapping m ON m.calendar_event_id=r.id WHERE m.pomodoro_session_id=?1 ORDER BY r.start_date,r.start_time,r.id").map_err(|e|e.to_string())?;
    let originals = statement
        .query_map([session_id], |row| {
            Ok(HistoricalEvent {
                id: row.get(0)?,
                start_date: row.get(1)?,
                calendar_id: row.get(2)?,
                title: row.get(3)?,
                color: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let count: i64 = tx
        .query_row(
            "SELECT count(*) FROM pomodoro_calendar_mapping WHERE pomodoro_session_id=?1",
            [session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if count != originals.len() as i64 {
        return Err("番茄钟历史日程缺失，原资料保留".into());
    }
    let owned: BTreeSet<_> = originals.iter().map(|row| row.id.to_string()).collect();
    let mut by_day = BTreeMap::new();
    for row in &originals {
        by_day.entry(row.start_date).or_insert(row.id);
    }
    for span in previous.into_iter().flatten() {
        if !owned.contains(&span.event_id) {
            return Err("显示片段不属于当前番茄钟会话，原资料保留".into());
        }
        by_day.insert(
            span.start_date,
            span.event_id.parse::<i64>().map_err(|e| e.to_string())?,
        );
    }
    let base = originals.first();
    let calendar_id = match base {
        Some(row) => Some(row.calendar_id),
        None => tx.query_row("SELECT c.id FROM calendar c JOIN calendar_group g ON g.id=c.group_id WHERE c.system_key='pomodoro:calendar' AND g.system_key='calendar:system' ORDER BY c.id LIMIT 1",[],|row|row.get::<_,i64>(0)).optional().map_err(|e|e.to_string())?,
    };
    let mut plan = Vec::new();
    if let Some(calendar_id) = calendar_id {
        let title = match base {
            Some(row) => row.title.clone(),
            None => {
                let name: String = tx.query_row("SELECT coalesce(nullif(s.bound_title,''),p.name,'未知') FROM pomodoro_sessions s LEFT JOIN pomodoro_presets p ON p.id=s.preset_id WHERE s.id=?1",[session_id],|row|row.get(0)).map_err(|e|e.to_string())?;
                format!("🍅 {name}")
            }
        };
        let now = now_millis();
        for segment in split_cross_day_session(start, end, time_zone)? {
            let event_id = if let Some(id) = by_day.get(&segment.start_date) {
                *id
            } else {
                let id = crate::database::assistant_tasks::next_id(tx, "calendar_event")?;
                tx.execute("INSERT INTO calendar_event(id,create_time,update_time,calendar_id,title,detail_content_id,start_date,end_date,start_time,end_time,color,all_day) VALUES(?1,?2,?2,?3,?4,0,?5,?6,?7,?8,?9,0)",params![id,now,calendar_id,title,segment.start_date,segment.end_date,segment.start_time,segment.end_time,base.and_then(|row|row.color.as_deref())]).map_err(|e|e.to_string())?;
                write_operation(tx, "calendar_event", "insert", id, now)?;
                tx.execute("INSERT INTO pomodoro_calendar_mapping(pomodoro_session_id,calendar_event_id,create_time) VALUES(?1,?2,?3)",params![session_id,id,now]).map_err(|e|e.to_string())?;
                id
            };
            plan.push(CalendarSpan {
                event_id: event_id.to_string(),
                start_date: segment.start_date,
                end_date: segment.end_date,
                start_time: segment.start_time,
                end_time: segment.end_time,
            });
        }
    }
    let text = serde_json::to_string(&plan).map_err(|e| e.to_string())?;
    read_plan(Some(&text))?;
    tx.execute(
        "UPDATE pomodoro_sessions SET calendar_plan=?1 WHERE id=?2",
        params![text, session_id],
    )
    .map_err(|e| e.to_string())?;
    materialize_plan(tx, session_id, &plan)?;
    Ok(())
}

#[cfg(test)]
pub(crate) fn materialize_session_plan(
    tx: &Transaction<'_>,
    session_id: i64,
) -> Result<(), String> {
    let text: Option<String> = tx
        .query_row(
            "SELECT calendar_plan FROM pomodoro_sessions WHERE id=?1",
            [session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if let Some(plan) = read_plan(text.as_deref())? {
        materialize_plan(tx, session_id, &plan)?;
    }
    Ok(())
}

fn materialize_plan(
    tx: &Transaction<'_>,
    session_id: i64,
    plan: &[CalendarSpan],
) -> Result<(), String> {
    let active: i64 = tx
        .query_row(
            "SELECT active FROM replica_install_context WHERE id='main'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if active != 0 {
        return Err("番茄钟安装作用域无效，原资料保留".into());
    }
    let mut statement = tx
        .prepare("PRAGMA table_info(calendar_event_records)")
        .map_err(|e| e.to_string())?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if columns.is_empty() {
        return Err("番茄钟历史存储缺失".into());
    }
    let names = columns
        .into_iter()
        .map(|name| format!("\"{}\"", name.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(",");
    tx.execute(
        "UPDATE replica_install_context SET active=1 WHERE id='main'",
        [],
    )
    .map_err(|e| e.to_string())?;
    let result = (|| {
        let mut mappings = tx.prepare("SELECT calendar_event_id FROM pomodoro_calendar_mapping WHERE pomodoro_session_id=?1").map_err(|e|e.to_string())?;
        let ids = mappings
            .query_map([session_id], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let selected: BTreeMap<_, _> = plan
            .iter()
            .map(|span| (span.event_id.as_str(), span))
            .collect();
        for id in ids {
            tx.execute("INSERT OR IGNORE INTO calendar_event_origins(calendar_event_id,kind)VALUES(?1,'pomodoro')",[id]).map_err(|e|e.to_string())?;
            if let Some(span) = selected.get(id.to_string().as_str()) {
                tx.execute(&format!("INSERT OR IGNORE INTO calendar_event({names}) SELECT {names} FROM calendar_event_records WHERE id=?1"),[id]).map_err(|e|e.to_string())?;
                tx.execute("UPDATE calendar_event SET start_date=?1,end_date=?2,start_time=?3,end_time=?4,all_day=0,start_utc_ms=NULL,end_utc_ms=NULL,start_time_zone=NULL,end_time_zone=NULL WHERE id=?5 AND (start_date IS NOT ?1 OR end_date IS NOT ?2 OR start_time IS NOT ?3 OR end_time IS NOT ?4 OR all_day IS NOT 0 OR start_utc_ms IS NOT NULL OR end_utc_ms IS NOT NULL OR start_time_zone IS NOT NULL OR end_time_zone IS NOT NULL)",params![span.start_date,span.end_date,span.start_time,span.end_time,id]).map_err(|e|e.to_string())?;
            } else {
                tx.execute("DELETE FROM calendar_event WHERE id=?1", [id])
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    })();
    tx.execute(
        "UPDATE replica_install_context SET active=0 WHERE id='main'",
        [],
    )
    .map_err(|e| e.to_string())?;
    result
}
