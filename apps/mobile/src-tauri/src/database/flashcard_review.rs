use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tauri::AppHandle;

use super::flashcard_common::{
    extract_card_srs, format_db_error, normalize_schedule_value, now_millis, query_card_by_id,
    read_schedule_config, resolve_deck_schedule, with_card_srs, FLASHCARD_SCHEDULE_PREF_KEY,
};
use super::flashcard_schedule::{calculate_schedule_with_config, study_day_bounds};
use super::flashcard_types::{
    Flashcard, FlashcardReviewDayStats, FlashcardReviewResult, FlashcardReviewStatsPayload,
    FlashcardScheduleConfig, FlashcardSrsState, FlashcardTodayUsage, FlashcardTodayUsagePayload,
    FlashcardUndoPrevious, FlashcardUndoReviewPayload, SubmitFlashcardReviewPayload,
};
use crate::database::schema;

// ── 调度配置与今日额度 ──

#[tauri::command]
pub fn flashcard_get_schedule(app: AppHandle) -> Result<FlashcardScheduleConfig, String> {
    let conn = schema::open_active_database(&app)?;
    read_schedule_config(&conn)
}

#[tauri::command]
pub fn flashcard_save_schedule(
    app: AppHandle,
    payload: Value,
) -> Result<FlashcardScheduleConfig, String> {
    let conn = schema::open_active_database(&app)?;
    let current = read_schedule_config(&conn)?;
    let next = normalize_schedule_value(&payload, &current);
    let serialized = serde_json::to_string(&next)
        .map_err(|e| format!("FLASHCARD_SAVE_FAILED: serialize schedule: {e}"))?;
    conn.execute(
        "INSERT INTO workspace_preferences (key, value, update_time) VALUES (?1, ?2, ?3) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, update_time = excluded.update_time",
        params![FLASHCARD_SCHEDULE_PREF_KEY, serialized, now_millis()],
    )
    .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "save schedule config", e))?;
    Ok(next)
}

#[tauri::command]
pub fn flashcard_today_usage(
    app: AppHandle,
    payload: FlashcardTodayUsagePayload,
) -> Result<FlashcardTodayUsage, String> {
    let conn = schema::open_active_database(&app)?;
    today_usage(&conn, payload.now_ms.unwrap_or_else(now_millis))
}

pub(crate) fn today_usage(conn: &Connection, now: i64) -> Result<FlashcardTodayUsage, String> {
    let config = read_schedule_config(conn)?;
    let global = study_day_bounds(now, config.day_cutoff_hour)
        .ok_or("FLASHCARD_QUERY_FAILED: 无效学习日日期")?;
    let mut deck_days = HashMap::new();
    let mut first = global.0;
    let mut last = global.1;
    let mut decks = conn
        .prepare("SELECT id, meta FROM flashcard_decks")
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare deck cutoffs", e))?;
    let deck_rows = decks
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query deck cutoffs", e))?;
    for row in deck_rows {
        let (id, meta) =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse deck cutoff", e))?;
        let meta = meta.and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        let effective = meta
            .as_ref()
            .and_then(|v| v.get("schedule"))
            .map(|raw| normalize_schedule_value(raw, &config))
            .unwrap_or_else(|| config.clone());
        let day = study_day_bounds(now, effective.day_cutoff_hour)
            .ok_or("FLASHCARD_QUERY_FAILED: 无效学习日日期")?;
        first = first.min(day.0);
        last = last.max(day.1);
        deck_days.insert(id, day);
    }
    let mut stmt = conn
        .prepare(include_str!(
            "../../../../../packages/shared/flashcard-review-usage.sql"
        ))
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare usage", e))?;
    let rows = stmt
        .query_map(params![first, last], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query usage", e))?;
    let mut global_new = HashSet::new();
    let mut global_reviews = HashSet::new();
    let mut deck_new: HashMap<i64, HashSet<i64>> = HashMap::new();
    let mut deck_reviews: HashMap<i64, HashSet<i64>> = HashMap::new();
    for row in rows {
        let (card, deck, time, first_review, kind) =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse usage", e))?;
        let kind_in_day = |start: i64| {
            if kind == "legacy" {
                if first_review >= start {
                    "new"
                } else {
                    "review"
                }
            } else {
                kind.as_str()
            }
        };
        if time >= global.0 && time < global.1 {
            match kind_in_day(global.0) {
                "new" => {
                    global_new.insert(card);
                }
                "review" => {
                    global_reviews.insert(card);
                }
                _ => {}
            }
        }
        let day = deck_days.get(&deck).copied().unwrap_or(global);
        if time >= day.0 && time < day.1 {
            match kind_in_day(day.0) {
                "new" => {
                    deck_new.entry(deck).or_default().insert(card);
                }
                "review" => {
                    deck_reviews.entry(deck).or_default().insert(card);
                }
                _ => {}
            }
        }
    }
    Ok(FlashcardTodayUsage {
        day_start_ms: global.0,
        next_day_start_ms: global.1,
        total_new_studied: global_new.len() as i64,
        total_reviewed: global_reviews.len() as i64,
        new_by_deck: deck_new
            .into_iter()
            .map(|(id, cards)| (id, cards.len() as i64))
            .collect(),
        reviewed_by_deck: deck_reviews
            .into_iter()
            .map(|(id, cards)| (id, cards.len() as i64))
            .collect(),
    })
}

// ── 复习链路 ──

/// 提交一次复习：同一事务内完成「读调度配置 → 算学习步/FSRS → 写卡片与 srs → 写历史 → 返回 undo 凭据」。
#[tauri::command]
pub fn flashcard_submit_review(
    app: AppHandle,
    payload: SubmitFlashcardReviewPayload,
) -> Result<FlashcardReviewResult, String> {
    let mut conn = schema::open_active_database(&app)?;
    let now = now_millis();
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_REVIEW_FAILED", "begin transaction", e))?;
    let card = query_card_by_id(&tx, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 卡片不存在".to_string())?;
    let config = resolve_deck_schedule(&tx, card.deck_id)?;
    let previous_srs = extract_card_srs(&card.data);
    let schedule = calculate_schedule_with_config(
        card.id,
        &card.status,
        card.review_count,
        card.memory_stability,
        card.memory_difficulty,
        card.last_review_time,
        &previous_srs,
        &payload.rating,
        now,
        &config,
    )
    .ok_or_else(|| format!("FLASHCARD_INVALID_RATING: 未知评分 {}", payload.rating))?;

    let next_data = serde_json::to_string(&with_card_srs(&card.data, &schedule.srs))
        .map_err(|e| format!("FLASHCARD_REVIEW_FAILED: serialize data: {e}"))?;

    tx.execute(
        "UPDATE flashcards SET \
         due_time = ?1, last_review_time = ?2, review_count = review_count + 1, \
         memory_stability = ?3, memory_difficulty = ?4, status = ?5, data = ?6, update_time = ?2 \
         WHERE id = ?7",
        params![
            schedule.due_ms,
            now,
            schedule.stability,
            schedule.difficulty,
            schedule.status,
            next_data,
            payload.card_id
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_REVIEW_FAILED", "update card schedule", e))?;
    let usage_kind = if card.status == "new" || card.memory_stability.is_none() {
        "new"
    } else if card.status == "learning" || previous_srs.learning.is_some() {
        "learning"
    } else {
        "review"
    };
    let review_notes = serde_json::json!({ "type": "tau.flashcard-review", "usage": usage_kind, "notes": payload.notes }).to_string();
    tx.execute(
        "INSERT INTO flashcard_reviews (card_id, deck_id, rating, review_time, interval, stability, difficulty, notes) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            payload.card_id,
            card.deck_id,
            payload.rating,
            now,
            schedule.interval_ms,
            schedule.stability,
            schedule.difficulty,
            review_notes
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_REVIEW_FAILED", "insert review history", e))?;
    let review_id = tx.last_insert_rowid();
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_REVIEW_FAILED", "commit transaction", e))?;
    let updated = query_card_by_id(&conn, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 复习后读取失败".to_string())?;
    Ok(FlashcardReviewResult {
        card: updated,
        is_in_session_step: schedule.is_in_session_step,
        undo: FlashcardUndoReviewPayload {
            card_id: card.id,
            review_id,
            previous: FlashcardUndoPrevious {
                memory_stability: card.memory_stability,
                memory_difficulty: card.memory_difficulty,
                due_time: card.due_time,
                last_review_time: card.last_review_time,
                review_count: card.review_count,
                status: card.status,
                srs: Some(previous_srs),
            },
        },
    })
}

/// 撤销凭据指向的最新评分（与桌面 FlashcardTable.undoReview 同构）
#[tauri::command]
pub fn flashcard_undo_review(
    app: AppHandle,
    payload: FlashcardUndoReviewPayload,
) -> Result<Flashcard, String> {
    let mut conn = schema::open_active_database(&app)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "begin transaction", e))?;
    let card = query_card_by_id(&tx, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 卡片不存在".to_string())?;
    let latest: Option<(i64, i64, f64, f64)> = tx
        .query_row(
            "SELECT id, review_time, stability, difficulty FROM flashcard_reviews \
             WHERE card_id = ?1 ORDER BY id DESC LIMIT 1",
            params![payload.card_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "query latest review", e))?;
    let Some((latest_id, latest_time, latest_s, latest_d)) = latest else {
        return Err("FLASHCARD_UNDO_STALE: 评分记录已变化，无法撤销".to_string());
    };
    let prev = &payload.previous;
    let stability_match = card
        .memory_stability
        .map(|s| (s - latest_s).abs() < 1e-6)
        .unwrap_or(false);
    let difficulty_match = card
        .memory_difficulty
        .map(|d| (d - latest_d).abs() < 1e-6)
        .unwrap_or(false);
    if latest_id != payload.review_id
        || card.review_count != prev.review_count + 1
        || card.last_review_time != Some(latest_time)
        || !stability_match
        || !difficulty_match
        || card.status == "suspended"
    {
        return Err("FLASHCARD_UNDO_STALE: 评分记录已变化，无法撤销".to_string());
    }

    let restored_srs = prev.srs.clone().unwrap_or_else(FlashcardSrsState::default);
    let next_data = serde_json::to_string(&with_card_srs(&card.data, &restored_srs))
        .map_err(|e| format!("FLASHCARD_UNDO_FAILED: serialize data: {e}"))?;

    tx.execute(
        "DELETE FROM flashcard_reviews WHERE id = ?1 AND card_id = ?2",
        params![payload.review_id, payload.card_id],
    )
    .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "delete review", e))?;
    tx.execute(
        "UPDATE flashcards SET \
         due_time = ?1, last_review_time = ?2, review_count = ?3, \
         memory_stability = ?4, memory_difficulty = ?5, status = ?6, \
         data = ?7, update_time = ?8 \
         WHERE id = ?9",
        params![
            prev.due_time,
            prev.last_review_time,
            prev.review_count,
            prev.memory_stability,
            prev.memory_difficulty,
            prev.status,
            next_data,
            now_millis(),
            payload.card_id
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "restore card", e))?;
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "commit transaction", e))?;
    query_card_by_id(&conn, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 撤销后读取失败".to_string())
}

/// 按天聚合复习历史（day_starts 由前端按本地时区传入，对齐番茄钟 summary_daily 范式）。
#[tauri::command]
pub fn flashcard_review_stats(
    app: AppHandle,
    payload: FlashcardReviewStatsPayload,
) -> Result<Vec<FlashcardReviewDayStats>, String> {
    const DAY_MS: i64 = 24 * 60 * 60 * 1000;
    let conn = schema::open_active_database(&app)?;
    let mut day_starts: Vec<i64> = payload.day_starts.clone();
    day_starts.sort_unstable();
    day_starts.dedup();
    let mut result_map: std::collections::HashMap<i64, FlashcardReviewDayStats> = day_starts
        .iter()
        .map(|&day_start| {
            (
                day_start,
                FlashcardReviewDayStats {
                    day_start,
                    count: 0,
                    easy: 0,
                    normal: 0,
                    struggle: 0,
                    hard: 0,
                },
            )
        })
        .collect();
    if let (Some(&first), Some(&last)) = (day_starts.first(), day_starts.last()) {
        let mut stmt = conn
            .prepare(
                "SELECT rating, review_time FROM flashcard_reviews \
                 WHERE review_time >= ?1 AND review_time < ?2",
            )
            .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare review stats", e))?;
        let rows = stmt
            .query_map(params![first, last + DAY_MS + 3_600_000], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query review stats", e))?;
        for row in rows {
            let (rating, review_time) = row
                .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse review stats", e))?;
            let idx = match day_starts.partition_point(|&day| day <= review_time) {
                0 => continue,
                n => n - 1,
            };
            let Some(stats) = result_map.get_mut(&day_starts[idx]) else {
                continue;
            };
            match rating.as_str() {
                "easy" => stats.easy += 1,
                "normal" => stats.normal += 1,
                "struggle" => stats.struggle += 1,
                "hard" => stats.hard += 1,
                _ => continue,
            };
            stats.count += 1;
        }
    }
    Ok(payload
        .day_starts
        .iter()
        .map(|&day| {
            result_map
                .get(&day)
                .cloned()
                .unwrap_or(FlashcardReviewDayStats {
                    day_start: day,
                    count: 0,
                    easy: 0,
                    normal: 0,
                    struggle: 0,
                    hard: 0,
                })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Local, TimeZone};

    #[test]
    fn reset_study_and_deck_cutoffs_use_review_facts_with_legacy_fallback() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        conn.execute("INSERT INTO flashcard_decks (id,name,meta,create_time,update_time) VALUES (1,'test',?1,0,0)",
            params![r#"{"schedule":{"dayCutoffHour":6}}"#]).unwrap();
        let yesterday = Local
            .with_ymd_and_hms(2026, 12, 9, 10, 0, 0)
            .unwrap()
            .timestamp_millis();
        let now = Local
            .with_ymd_and_hms(2026, 12, 10, 5, 0, 0)
            .unwrap()
            .timestamp_millis();
        conn.execute("INSERT INTO flashcards (id,deck_id,type,prompt,data,due_time,create_time,update_time) VALUES (1,1,'qa','[]','{}',0,0,0)", []).unwrap();
        conn.execute("INSERT INTO flashcard_reviews (id,card_id,deck_id,rating,review_time,interval) VALUES (1,1,1,'easy',?1,86400000)", params![yesterday]).unwrap();
        conn.execute("INSERT INTO flashcard_reviews (id,card_id,deck_id,rating,review_time,interval,notes) VALUES (2,1,1,'normal',?1,600000,?2)",
            params![now, r#"{"type":"tau.flashcard-review","usage":"new","notes":"原备注"}"#]).unwrap();
        let usage = today_usage(&conn, now).unwrap();
        assert_eq!(usage.total_new_studied, 1);
        assert_eq!(usage.total_reviewed, 0);
        assert_eq!(usage.new_by_deck.get(&1), Some(&1));
        conn.execute("DELETE FROM flashcard_reviews WHERE id=2", [])
            .unwrap();
        let undone = today_usage(&conn, now).unwrap();
        assert_eq!(undone.total_new_studied, 0);
        assert_eq!(undone.new_by_deck.get(&1), Some(&1));
        let next_day = Local
            .with_ymd_and_hms(2026, 12, 10, 6, 0, 0)
            .unwrap()
            .timestamp_millis();
        assert_eq!(
            today_usage(&conn, next_day).unwrap().new_by_deck.get(&1),
            None
        );
    }
}
