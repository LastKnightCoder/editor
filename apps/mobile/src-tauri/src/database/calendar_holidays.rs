use std::{
    collections::HashMap,
    sync::{OnceLock, RwLock},
    time::Duration,
};

use chrono::{Datelike, Duration as DateDuration, NaiveDate};
use serde::{Deserialize, Serialize};
use tauri::Manager;

use super::{calendar_time::CalendarTimeZone, common::now_millis};

pub type HolidayDays = HashMap<i64, bool>;
const CACHE_MS: i64 = 30 * 86_400_000;
const RETRY_MS: i64 = 300_000;

#[derive(Clone, Serialize, Deserialize)]
struct YearCache {
    fetched_at: i64,
    days: HashMap<String, bool>,
}

#[derive(Deserialize)]
struct HolidayResponse {
    code: i32,
    holiday: HashMap<String, HolidayInfo>,
}

#[derive(Deserialize)]
struct HolidayInfo {
    date: String,
    holiday: bool,
}

fn parse_response(response: HolidayResponse) -> Result<HashMap<String, bool>, String> {
    if response.code != 0 {
        return Err("节假日服务返回失败状态".into());
    }
    let mut days = HashMap::new();
    for info in response.holiday.into_values() {
        NaiveDate::parse_from_str(&info.date, "%Y-%m-%d").map_err(|e| e.to_string())?;
        days.insert(info.date, info.holiday);
    }
    Ok(days)
}

static HOLIDAY_CACHE: OnceLock<RwLock<HashMap<i32, (YearCache, i64)>>> = OnceLock::new();

fn holiday_cache() -> &'static RwLock<HashMap<i32, (YearCache, i64)>> {
    HOLIDAY_CACHE.get_or_init(Default::default)
}

/// 同步读取内存中已缓存的节假日表（供同步事务/校验路径使用，不阻塞不发网）。
pub fn cached_holidays_snapshot() -> HolidayDays {
    let mut result = HolidayDays::new();
    let cache = holiday_cache()
        .read()
        .unwrap_or_else(|error| error.into_inner());
    for (saved, _) in cache.values() {
        for (date, holiday) in &saved.days {
            if let Ok(parsed) = NaiveDate::parse_from_str(date, "%Y-%m-%d") {
                result.insert(i64::from(parsed.num_days_from_ce() - 719_163), *holiday);
            }
        }
    }
    result
}

async fn ensure_year_cached(year: i32, client: &reqwest::Client, dir: &std::path::Path) {
    let file = dir.join(format!("{year}.json"));
    if !holiday_cache()
        .read()
        .unwrap_or_else(|error| error.into_inner())
        .contains_key(&year)
    {
        if let Ok(text) = std::fs::read_to_string(&file) {
            if let Ok(saved) = serde_json::from_str::<YearCache>(&text) {
                holiday_cache()
                    .write()
                    .unwrap_or_else(|error| error.into_inner())
                    .insert(year, (saved, 0));
            }
        }
    }
    let now = now_millis();
    let fresh = holiday_cache()
        .read()
        .unwrap_or_else(|error| error.into_inner())
        .get(&year)
        .is_some_and(|(saved, retry_at)| now - saved.fetched_at < CACHE_MS || now < *retry_at);
    if !fresh {
        let fetched = async {
            let response = client
                .get(format!("https://timor.tech/api/holiday/year/{year}"))
                .send()
                .await
                .map_err(|e| e.to_string())?
                .error_for_status()
                .map_err(|e| e.to_string())?
                .json::<HolidayResponse>()
                .await
                .map_err(|e| e.to_string())?;
            parse_response(response)
        }
        .await;
        match fetched {
            Ok(days) => {
                let saved = YearCache {
                    fetched_at: now,
                    days,
                };
                if let Err(error) = std::fs::create_dir_all(dir)
                    .and_then(|_| std::fs::write(&file, serde_json::to_vec(&saved)?))
                {
                    crate::logger::warn(format!("CALENDAR_HOLIDAY_CACHE_FAILED: {error}"));
                }
                holiday_cache()
                    .write()
                    .unwrap_or_else(|error| error.into_inner())
                    .insert(year, (saved, 0));
            }
            Err(error) => {
                crate::logger::warn(format!(
                    "CALENDAR_HOLIDAY_UNAVAILABLE: {year}: {error}; 使用缓存或周末规则"
                ));
                let mut cache = holiday_cache()
                    .write()
                    .unwrap_or_else(|error| error.into_inner());
                let entry = cache.entry(year).or_insert((
                    YearCache {
                        fetched_at: 0,
                        days: HashMap::new(),
                    },
                    0,
                ));
                entry.1 = now + RETRY_MS;
            }
        }
    }
}

/// 供移动端日历角标读取指定年份法定节假日（"off" = 休，"work" = 班），断网降级为空表。
#[tauri::command]
pub async fn calendar_get_holidays_by_year(
    app: tauri::AppHandle,
    year: i32,
) -> Result<HashMap<String, String>, String> {
    if !(1970..=2100).contains(&year) {
        return Ok(HashMap::new());
    }
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("calendar-holidays");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    ensure_year_cached(year, &client, &dir).await;
    let cache = holiday_cache()
        .read()
        .unwrap_or_else(|error| error.into_inner());
    let mut badges = HashMap::new();
    if let Some((saved, _)) = cache.get(&year) {
        for (date, holiday) in &saved.days {
            badges.insert(
                date.clone(),
                if *holiday { "off" } else { "work" }.to_string(),
            );
        }
    }
    Ok(badges)
}

// 网络请求和缓存读取在数据库事务外执行；失败使用旧缓存，无缓存时按周末降级。
pub async fn load_holidays(
    app: &tauri::AppHandle,
    start: i64,
    end: i64,
    zone: CalendarTimeZone,
) -> Result<HolidayDays, String> {
    load_holidays_impl(app, start, end, zone, false).await
}
pub async fn load_task_holidays(
    app: &tauri::AppHandle,
    start: i64,
    end: i64,
    zone: CalendarTimeZone,
) -> Result<HolidayDays, String> {
    load_holidays_impl(app, start, end, zone, true).await
}
fn counted_calendar_start(conn: &rusqlite::Connection, start: i64) -> Result<i64, String> {
    let earliest: Option<i64> = conn.query_row(
        "SELECT MIN(e.start_date) FROM calendar_event e JOIN calendar_event_recurrence r ON r.event_id=e.id WHERE r.exclude_holidays=1 AND r.max_occurrences IS NOT NULL",
        [], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    Ok(earliest.map_or(start, |anchor| anchor.min(start)))
}

async fn load_holidays_impl(
    app: &tauri::AppHandle,
    start: i64,
    end: i64,
    zone: CalendarTimeZone,
    strict: bool,
) -> Result<HolidayDays, String> {
    let start = {
        let conn = super::schema::open_active_database(app)?;
        counted_calendar_start(&conn, start)?
    };
    let epoch = NaiveDate::from_ymd_opt(1970, 1, 1).unwrap();
    // 顺延最长 365 天，查询窗口之前的候选也可能顺延进当前范围。
    let first = epoch + DateDuration::days(zone.day(start) - 365);
    let last = epoch + DateDuration::days(zone.day(end));
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("calendar-holidays");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| e.to_string())?;
    let mut result = HolidayDays::new();
    for year in first.year()..=last.year() {
        ensure_year_cached(year, &client, &dir).await;
        let cache = holiday_cache()
            .read()
            .unwrap_or_else(|error| error.into_inner());
        if strict
            && cache
                .get(&year)
                .is_none_or(|(saved, _)| saved.fetched_at == 0)
        {
            return Err(format!("{year} 年节假日数据不可用，未按周末替代周期规则"));
        }
        if let Some((saved, _)) = cache.get(&year) {
            for (date, holiday) in &saved.days {
                if let Ok(date) = NaiveDate::parse_from_str(date, "%Y-%m-%d") {
                    result.insert(i64::from(date.num_days_from_ce() - 719_163), *holiday);
                }
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_boolean_and_month_day_key_use_full_date() {
        let response = serde_json::from_str(r#"{"code":0,"holiday":{"10-01":{"date":"2026-10-01","holiday":true},"10-10":{"date":"2026-10-10","holiday":false}}}"#).unwrap();
        let days = parse_response(response).unwrap();
        assert_eq!(days.get("2026-10-01"), Some(&true));
        assert_eq!(days.get("2026-10-10"), Some(&false));
    }
    #[test]
    fn counted_rules_prepare_history_without_extending_unlimited_rules() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE calendar_event(id INTEGER,start_date INTEGER); CREATE TABLE calendar_event_recurrence(event_id INTEGER,exclude_holidays INTEGER,max_occurrences INTEGER); INSERT INTO calendar_event VALUES(1,10),(2,20),(3,30); INSERT INTO calendar_event_recurrence VALUES(1,1,NULL),(2,0,14),(3,1,14);").unwrap();
        assert_eq!(counted_calendar_start(&conn, 100).unwrap(), 30);
        assert_eq!(counted_calendar_start(&conn, 5).unwrap(), 5);
    }

    #[test]
    fn parallel_cache_read_preserves_makeup_workday_occurrences() {
        use super::super::calendar::calendar_recurrence::{
            expand_occurrence_dates, CalendarEventRecurrenceDto,
        };
        let zone = CalendarTimeZone(chrono_tz::UTC);
        let date = NaiveDate::from_ymd_opt(2026, 10, 10).unwrap();
        let day = i64::from(date.num_days_from_ce() - 719_163);
        let saved = YearCache {
            fetched_at: 1,
            days: HashMap::from([("2026-10-10".to_owned(), false)]),
        };
        let previous = holiday_cache().write().unwrap().insert(2026, (saved, 0));
        let reader = holiday_cache().read().unwrap();
        let rule: CalendarEventRecurrenceDto = serde_json::from_value(
            serde_json::json!({"type":"weekdays","interval":1,"excludeHolidays":true}),
        )
        .unwrap();
        let occurrences = expand_occurrence_dates(
            &rule,
            zone.day_start(day),
            zone.day_start(day),
            zone.day_start(day),
            zone,
        );
        drop(reader);
        let mut cache = holiday_cache().write().unwrap();
        cache.remove(&2026);
        if let Some(previous) = previous {
            cache.insert(2026, previous);
        }
        assert_eq!(occurrences, vec![zone.day_start(day)]);
    }
}
