use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tauri::AppHandle;

use super::flashcard_common::{
    extract_card_srs, extract_deck_parent_id, format_db_error, normalize_schedule_value,
    now_millis, open_flashcard_database, query_card_by_id, read_schedule_config,
    resolve_deck_schedule, with_card_srs, FLASHCARD_SCHEDULE_PREF_KEY,
};
use super::flashcard_schedule::{calculate_schedule_with_config, study_day_bounds};
use super::flashcard_types::{
    BuriedSiblingUndo, DiagnosisPayload, FlashcardDatabaseContext, FlashcardDiagnosisLeechItem,
    FlashcardDiagnosisRecentWrongItem, FlashcardDiagnosisReport, FlashcardDiagnosisWeakTag,
    FlashcardRetentionStats, FlashcardReviewDayStats, FlashcardReviewResult,
    FlashcardReviewStatsPayload, FlashcardScheduleConfig, FlashcardSrsState, FlashcardTodayUsage,
    FlashcardTodayUsagePayload, FlashcardUndoPrevious, FlashcardUndoReviewPayload,
    FlashcardUndoReviewResult, RetentionBucket, RetentionStatsPayload, RetentionWindowStats,
    SubmitFlashcardReviewPayload,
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
    let mut deck_parents = HashMap::new();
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
        deck_parents.insert(id, extract_deck_parent_id(meta.as_ref()));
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
    let mut subtree_new: HashMap<i64, HashSet<i64>> =
        deck_days.keys().map(|&id| (id, HashSet::new())).collect();
    let mut subtree_reviews: HashMap<i64, HashSet<i64>> =
        deck_days.keys().map(|&id| (id, HashSet::new())).collect();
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
        let mut ancestor = Some(deck);
        let mut seen = HashSet::new();
        while let Some(id) = ancestor {
            if !seen.insert(id) {
                break;
            }
            let Some(day) = deck_days.get(&id) else {
                break;
            };
            if time >= day.0 && time < day.1 {
                match kind_in_day(day.0) {
                    "new" => {
                        subtree_new.entry(id).or_default().insert(card);
                    }
                    "review" => {
                        subtree_reviews.entry(id).or_default().insert(card);
                    }
                    _ => {}
                }
            }
            ancestor = deck_parents.get(&id).copied().flatten();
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
        new_by_subtree: subtree_new
            .into_iter()
            .map(|(id, cards)| (id, cards.len() as i64))
            .collect(),
        reviewed_by_subtree: subtree_reviews
            .into_iter()
            .map(|(id, cards)| (id, cards.len() as i64))
            .collect(),
    })
}

// ── 复习链路 ──

/// 提交一次复习：同一事务内完成「读调度配置 → 算学习步/FSRS → 写卡片与 srs → 同源卡自动搁置 → 写历史 → 返回 undo 凭据」。
#[tauri::command]
pub fn flashcard_submit_review(
    app: AppHandle,
    payload: SubmitFlashcardReviewPayload,
) -> Result<FlashcardReviewResult, String> {
    let mut conn = schema::open_active_database(&app)?;
    submit_review_on_conn(&mut conn, payload, now_millis())
}

fn submit_review_on_conn(
    conn: &mut Connection,
    payload: SubmitFlashcardReviewPayload,
    now: i64,
) -> Result<FlashcardReviewResult, String> {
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

    let mut next_srs = schedule.srs;
    let leech_triggered = payload.rating == "hard"
        && config.leech_threshold > 0
        && next_srs.lapses > previous_srs.lapses
        && next_srs.lapses >= config.leech_threshold
        && (previous_srs.lapses < config.leech_threshold
            || (next_srs.lapses - config.leech_threshold) % 4 == 0);
    let leech_auto_suspended = leech_triggered && config.leech_action == "suspend";
    let final_status = if leech_auto_suspended {
        next_srs.suspended_status = Some(schedule.status.to_string());
        next_srs.suspension_token = Some(uuid::Uuid::new_v4().to_string());
        "suspended".to_string()
    } else {
        schedule.status.to_string()
    };

    let next_data = serde_json::to_string(&with_card_srs(&card.data, &next_srs))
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
            final_status,
            next_data,
            payload.card_id
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_REVIEW_FAILED", "update card schedule", e))?;

    // 同源卡自动搁置（分组 Cloze / 双向联卡共享 siblingGroupId，同日复习只出 1 张）
    let mut buried_siblings: Vec<BuriedSiblingUndo> = Vec::new();
    let mut buried_sibling_ids: Vec<i64> = Vec::new();
    if config.bury_siblings {
        if let Some(group_id) = card
            .data
            .get("siblingGroupId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Some((_, next_start_ms)) = study_day_bounds(now, config.day_cutoff_hour) {
                let siblings: Vec<(i64, String)> = {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id, data FROM flashcards \
                             WHERE id != ?1 AND status != 'suspended' \
                               AND json_valid(data) \
                               AND json_extract(data, '$.siblingGroupId') = ?2",
                        )
                        .map_err(|e| {
                            format_db_error("FLASHCARD_REVIEW_FAILED", "prepare siblings", e)
                        })?;
                    let rows = stmt
                        .query_map(params![card.id, group_id], |row| {
                            Ok((
                                row.get::<_, i64>(0)?,
                                row.get::<_, Option<String>>(1)?
                                    .unwrap_or_else(|| "{}".into()),
                            ))
                        })
                        .map_err(|e| {
                            format_db_error("FLASHCARD_REVIEW_FAILED", "query siblings", e)
                        })?;
                    rows.collect::<Result<Vec<_>, _>>().map_err(|e| {
                        format_db_error("FLASHCARD_REVIEW_FAILED", "collect siblings", e)
                    })?
                };
                for (sib_id, sib_data_raw) in siblings {
                    let sib_data: Value = serde_json::from_str(&sib_data_raw)
                        .unwrap_or_else(|_| serde_json::json!({}));
                    let mut sib_srs = extract_card_srs(&sib_data);
                    if sib_srs
                        .buried_until
                        .map(|v| v >= next_start_ms)
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    let prev_buried = sib_srs.buried_until;
                    sib_srs.buried_until = Some(next_start_ms);
                    let updated_sib_data = serde_json::to_string(&with_card_srs(
                        &sib_data, &sib_srs,
                    ))
                    .map_err(|e| format!("FLASHCARD_REVIEW_FAILED: serialize sibling data: {e}"))?;
                    tx.execute(
                        "UPDATE flashcards SET data = ?1, update_time = ?2 WHERE id = ?3",
                        params![updated_sib_data, now, sib_id],
                    )
                    .map_err(|e| {
                        format_db_error("FLASHCARD_REVIEW_FAILED", "bury sibling card", e)
                    })?;
                    buried_siblings.push(BuriedSiblingUndo {
                        card_id: sib_id,
                        previous_buried_until: prev_buried,
                        applied_buried_until: Some(next_start_ms),
                    });
                    buried_sibling_ids.push(sib_id);
                }
            }
        }
    }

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
    let updated = query_card_by_id(conn, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 复习后读取失败".to_string())?;
    Ok(FlashcardReviewResult {
        card: updated,
        is_in_session_step: if leech_auto_suspended {
            false
        } else {
            schedule.is_in_session_step
        },
        leech_triggered,
        leech_auto_suspended,
        buried_sibling_ids,
        undo: FlashcardUndoReviewPayload {
            card_id: card.id,
            review_id,
            leech_auto_suspended: if leech_auto_suspended {
                Some(true)
            } else {
                None
            },
            buried_siblings: if buried_siblings.is_empty() {
                None
            } else {
                Some(buried_siblings)
            },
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

/// 撤销凭据指向的最新评分（与桌面 FlashcardTable.undoReview 同构，含同源卡搁置状态回滚）
#[tauri::command]
pub fn flashcard_undo_review(
    app: AppHandle,
    payload: FlashcardUndoReviewPayload,
) -> Result<FlashcardUndoReviewResult, String> {
    let mut conn = schema::open_active_database(&app)?;
    undo_review_on_conn(&mut conn, payload, now_millis())
}

fn undo_review_on_conn(
    conn: &mut Connection,
    payload: FlashcardUndoReviewPayload,
    now: i64,
) -> Result<FlashcardUndoReviewResult, String> {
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
        || (card.status == "suspended" && payload.leech_auto_suspended != Some(true))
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
            now,
            payload.card_id
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "restore card", e))?;

    if let Some(ref siblings) = payload.buried_siblings {
        for item in siblings {
            let sib_raw: Option<String> = tx
                .query_row(
                    "SELECT data FROM flashcards WHERE id = ?1",
                    params![item.card_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "query sibling", e))?
                .flatten();
            let Some(raw) = sib_raw else { continue };
            let sib_data: Value =
                serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));
            let mut sib_srs = extract_card_srs(&sib_data);
            if item.applied_buried_until.is_none()
                || sib_srs.buried_until != item.applied_buried_until
            {
                continue;
            }
            sib_srs.buried_until = item.previous_buried_until;
            let restored_sib = serde_json::to_string(&with_card_srs(&sib_data, &sib_srs))
                .map_err(|e| format!("FLASHCARD_UNDO_FAILED: serialize sibling data: {e}"))?;
            tx.execute(
                "UPDATE flashcards SET data = ?1, update_time = ?2 WHERE id = ?3",
                params![restored_sib, now, item.card_id],
            )
            .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "restore sibling bury", e))?;
        }
    }

    let card = query_card_by_id(&tx, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 撤销后读取失败".to_string())?;
    let mut siblings = Vec::new();
    for item in payload.buried_siblings.as_deref().unwrap_or_default() {
        if let Some(sibling) = query_card_by_id(&tx, item.card_id)? {
            siblings.push(sibling);
        }
    }
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UNDO_FAILED", "commit transaction", e))?;
    Ok(FlashcardUndoReviewResult { card, siblings })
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

fn finalize_bucket(pass: i64, fail: i64) -> RetentionBucket {
    let total = pass + fail;
    RetentionBucket {
        pass,
        fail,
        total,
        rate: if total > 0 {
            Some(((pass as f64 / total as f64) * 100.0).round() as i64)
        } else {
            None
        },
    }
}

/// 真实保留率统计（与 @tau/shared/flashcard-analytics.ts 同式）
#[tauri::command]
pub fn flashcard_retention_stats(
    app: AppHandle,
    payload: Option<RetentionStatsPayload>,
) -> Result<FlashcardRetentionStats, String> {
    let conn = schema::open_active_database(&app)?;
    let scope: Option<HashSet<i64>> = payload
        .and_then(|p| p.deck_ids)
        .filter(|ids| !ids.is_empty())
        .map(|ids| ids.into_iter().collect());
    compute_retention_stats(&conn, scope, now_millis())
}

fn compute_retention_stats(
    conn: &Connection,
    scope: Option<HashSet<i64>>,
    now: i64,
) -> Result<FlashcardRetentionStats, String> {
    const DAY_MS: i64 = 24 * 60 * 60 * 1000;
    const MATURE_MS: i64 = 21 * DAY_MS;
    let cutoff_7d = now - 7 * DAY_MS;
    let cutoff_30d = now - 30 * DAY_MS;

    let mut stmt = conn
        .prepare(
            "SELECT card_id, deck_id, rating, review_time, interval, \
             CASE WHEN json_valid(notes) THEN \
               CASE WHEN json_extract(notes, '$.type') = 'tau.flashcard-review' \
                 AND json_extract(notes, '$.usage') IN ('new', 'review', 'learning') \
                 THEN json_extract(notes, '$.usage') ELSE 'legacy' END \
               ELSE 'legacy' END \
             FROM flashcard_reviews ORDER BY card_id ASC, review_time ASC, id ASC",
        )
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare retention stats", e))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query retention stats", e))?;

    #[derive(Default)]
    struct Acc {
        yp: i64,
        yf: i64,
        mp: i64,
        mf: i64,
    }
    impl Acc {
        fn record(&mut self, mature: bool, pass: bool) {
            match (mature, pass) {
                (false, true) => self.yp += 1,
                (false, false) => self.yf += 1,
                (true, true) => self.mp += 1,
                (true, false) => self.mf += 1,
            }
        }
        fn finish(self) -> RetentionWindowStats {
            RetentionWindowStats {
                young: finalize_bucket(self.yp, self.yf),
                mature: finalize_bucket(self.mp, self.mf),
                total: finalize_bucket(self.yp + self.mp, self.yf + self.mf),
            }
        }
    }

    let mut w7 = Acc::default();
    let mut w30 = Acc::default();
    let mut wall = Acc::default();
    let mut recent_wrong = HashSet::<i64>::new();
    let mut prev_card_id: Option<i64> = None;
    let mut prev_interval: Option<i64> = None;

    for row in rows {
        let (card_id, deck_id, rating, review_time, interval, usage_kind) =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse retention row", e))?;
        if prev_card_id != Some(card_id) {
            prev_card_id = Some(card_id);
            prev_interval = None;
        }
        let in_scope = scope.as_ref().map(|s| s.contains(&deck_id)).unwrap_or(true);
        if in_scope && rating == "hard" && review_time >= cutoff_7d {
            recent_wrong.insert(card_id);
        }
        if in_scope && matches!(usage_kind.as_str(), "legacy" | "review") {
            if let Some(prev) = prev_interval {
                if prev >= DAY_MS {
                    let is_pass = matches!(rating.as_str(), "easy" | "normal" | "struggle");
                    let is_fail = rating == "hard";
                    if is_pass || is_fail {
                        let mature = prev >= MATURE_MS;
                        wall.record(mature, is_pass);
                        if review_time >= cutoff_30d {
                            w30.record(mature, is_pass);
                        }
                        if review_time >= cutoff_7d {
                            w7.record(mature, is_pass);
                        }
                    }
                }
            }
        }
        prev_interval = Some(interval);
    }

    Ok(FlashcardRetentionStats {
        d7: w7.finish(),
        d30: w30.finish(),
        all: wall.finish(),
        recent_wrong_card_ids: recent_wrong.into_iter().collect(),
    })
}

fn extract_prompt_preview(raw: &str) -> String {
    fn walk(val: &Value, out: &mut String) {
        if out.chars().count() >= 120 {
            return;
        }
        match val {
            Value::Array(items) => {
                for item in items {
                    walk(item, out);
                }
            }
            Value::Object(map) => {
                if map.get("type").and_then(|v| v.as_str()) == Some("flashcard-blank") {
                    if let Some(ans) = map.get("answer").and_then(|v| v.as_str()) {
                        out.push('[');
                        out.push_str(ans);
                        out.push(']');
                        return;
                    }
                }
                if let Some(text) = map.get("text").and_then(|v| v.as_str()) {
                    out.push_str(text);
                }
                if let Some(children) = map.get("children") {
                    walk(children, out);
                }
            }
            _ => {}
        }
    }
    let parsed: Value = serde_json::from_str(raw).unwrap_or(Value::Null);
    let mut text = String::new();
    walk(&parsed, &mut text);
    let compact: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    compact.chars().take(120).collect()
}

/// 闪卡薄弱点诊断聚合报告（与桌面端 FlashcardTable.getDiagnosis 字段 1:1 对齐）
#[tauri::command]
pub fn flashcard_diagnosis(
    app: AppHandle,
    payload: Option<DiagnosisPayload>,
    context: Option<FlashcardDatabaseContext>,
) -> Result<FlashcardDiagnosisReport, String> {
    let conn = open_flashcard_database(&app, context.as_ref())?;
    let deck_id = payload.as_ref().and_then(|p| p.deck_id);
    let window_days = payload
        .as_ref()
        .and_then(|p| p.window_days)
        .unwrap_or(30)
        .clamp(7, 365);
    compute_diagnosis(&conn, deck_id, window_days, now_millis())
}

fn compute_diagnosis(
    conn: &Connection,
    scope_deck_id: Option<i64>,
    window_days: i64,
    now: i64,
) -> Result<FlashcardDiagnosisReport, String> {
    let global_cfg = read_schedule_config(conn)?;

    let mut deck_stmt = conn
        .prepare("SELECT id, name, meta FROM flashcard_decks")
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare diagnosis decks", e))?;
    let deck_rows: Vec<(i64, String, Option<Value>)> = deck_stmt
        .query_map([], |row| {
            let meta_raw: Option<String> = row.get(2)?;
            let meta = meta_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
            Ok((row.get(0)?, row.get(1)?, meta))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query diagnosis decks", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse diagnosis decks", e))?;

    let mut deck_name_map: HashMap<i64, String> = HashMap::new();
    let mut deck_meta_map: HashMap<i64, Option<Value>> = HashMap::new();
    let mut children_map: HashMap<i64, Vec<i64>> = HashMap::new();
    for (id, name, meta) in deck_rows {
        if let Some(parent_id) = extract_deck_parent_id(meta.as_ref()) {
            children_map.entry(parent_id).or_default().push(id);
        }
        deck_name_map.insert(id, name);
        deck_meta_map.insert(id, meta);
    }

    if scope_deck_id.is_some_and(|id| !deck_name_map.contains_key(&id)) {
        return Err("FLASHCARD_NOT_FOUND: 卡组不存在".into());
    }
    let scope_ids: Option<HashSet<i64>> = scope_deck_id.map(|root| {
        let mut out = HashSet::new();
        let mut stack = vec![root];
        while let Some(curr) = stack.pop() {
            if out.insert(curr) {
                if let Some(kids) = children_map.get(&curr) {
                    stack.extend(kids.iter().copied());
                }
            }
        }
        out
    });
    let scope_deck_name = scope_deck_id.and_then(|id| deck_name_map.get(&id).cloned());
    let scope_cfg = match scope_deck_id {
        Some(id) => resolve_deck_schedule(conn, id)?,
        None => global_cfg.clone(),
    };
    let mut deck_cfg_cache: HashMap<i64, FlashcardScheduleConfig> = HashMap::new();

    let retention = compute_retention_stats(conn, scope_ids.clone(), now)?;

    let mut card_stmt = conn
        .prepare(
            "SELECT id, deck_id, type, prompt, data, tags, review_count, memory_stability, COALESCE(status, 'new') \
             FROM flashcards",
        )
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare diagnosis cards", e))?;
    let card_rows = card_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, Option<f64>>(7)?,
                row.get::<_, String>(8)?,
            ))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query diagnosis cards", e))?;

    struct CardMeta {
        deck_id: i64,
        deck_name: String,
        prompt_preview: String,
        lapses: u32,
        status: String,
        tags: Vec<String>,
    }

    let mut card_meta_map: HashMap<i64, CardMeta> = HashMap::new();
    let mut leeches: Vec<FlashcardDiagnosisLeechItem> = Vec::new();
    let mut tag_stats: HashMap<String, (i64, i64)> = HashMap::new(); // (wrong_count, leech_count)

    for row in card_rows {
        let (
            id,
            deck_id,
            card_type,
            prompt_raw,
            data_raw,
            tags_raw,
            review_count,
            stability,
            status,
        ) =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse diagnosis card", e))?;
        if let Some(ref set) = scope_ids {
            if !set.contains(&deck_id) {
                continue;
            }
        }
        let data: Value = serde_json::from_str(&data_raw).unwrap_or(Value::Null);
        let srs = extract_card_srs(&data);
        let tags: Vec<String> = serde_json::from_str(&tags_raw).unwrap_or_default();
        let deck_name = deck_name_map.get(&deck_id).cloned().unwrap_or_default();
        let prompt_preview = extract_prompt_preview(&prompt_raw);
        let deck_cfg = match deck_cfg_cache.get(&deck_id) {
            Some(cfg) => cfg.clone(),
            None => {
                let resolved = resolve_deck_schedule(conn, deck_id)?;
                deck_cfg_cache.insert(deck_id, resolved.clone());
                resolved
            }
        };

        if deck_cfg.leech_threshold > 0 && srs.lapses >= deck_cfg.leech_threshold {
            leeches.push(FlashcardDiagnosisLeechItem {
                id,
                deck_id,
                deck_name: deck_name.clone(),
                card_type,
                prompt_preview: prompt_preview.clone(),
                lapses: srs.lapses,
                review_count,
                stability,
                status: status.clone(),
                tags: tags.clone(),
                source_anchor: super::flashcard_common::extract_source_anchor(&data),
            });
            for tag in &tags {
                let entry = tag_stats.entry(tag.clone()).or_insert((0, 0));
                entry.1 += 1;
            }
        }

        card_meta_map.insert(
            id,
            CardMeta {
                deck_id,
                deck_name,
                prompt_preview,
                lapses: srs.lapses,
                status,
                tags,
            },
        );
    }

    leeches.sort_by(|a, b| b.lapses.cmp(&a.lapses).then_with(|| a.id.cmp(&b.id)));
    leeches.truncate(15);

    let since_ms = now - window_days.min(14) * 86_400_000;
    let scope_json = scope_ids
        .as_ref()
        .map(|ids| serde_json::to_string(&ids.iter().copied().collect::<Vec<_>>()))
        .transpose()
        .map_err(|e| e.to_string())?;
    let mut wrong_stmt = conn
        .prepare(
            "SELECT card_id, COUNT(*) AS wrong_count FROM flashcard_reviews \
         WHERE rating = 'hard' AND review_time >= ?1 AND card_id IN ( \
           SELECT id FROM flashcards WHERE status != 'suspended' \
           AND (?2 IS NULL OR deck_id IN (SELECT value FROM json_each(?2)))) \
         GROUP BY card_id ORDER BY wrong_count DESC, MAX(review_time) DESC LIMIT 30",
        )
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare diagnosis wrong", e))?;
    let wrong_rows = wrong_stmt
        .query_map(params![since_ms, scope_json], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query diagnosis wrong", e))?;

    let mut recent_wrong_cards: Vec<FlashcardDiagnosisRecentWrongItem> = Vec::new();
    for row in wrong_rows {
        let (card_id, wrong_count) =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse diagnosis wrong", e))?;
        let Some(meta) = card_meta_map.get(&card_id) else {
            continue;
        };
        if meta.status == "suspended" {
            continue;
        }
        recent_wrong_cards.push(FlashcardDiagnosisRecentWrongItem {
            id: card_id,
            deck_id: meta.deck_id,
            deck_name: meta.deck_name.clone(),
            prompt_preview: meta.prompt_preview.clone(),
            wrong_count,
            lapses: meta.lapses,
        });
        for tag in &meta.tags {
            let entry = tag_stats.entry(tag.clone()).or_insert((0, 0));
            entry.0 += wrong_count;
        }
    }

    let recent_wrong_card_ids: Vec<i64> = recent_wrong_cards.iter().map(|c| c.id).collect();
    recent_wrong_cards.truncate(15);

    let mut weak_tags: Vec<FlashcardDiagnosisWeakTag> = tag_stats
        .into_iter()
        .map(
            |(tag, (wrong_count, leech_count))| FlashcardDiagnosisWeakTag {
                tag,
                wrong_count,
                leech_count,
            },
        )
        .collect();
    weak_tags.sort_by(|a, b| {
        (b.wrong_count + b.leech_count * 2)
            .cmp(&(a.wrong_count + a.leech_count * 2))
            .then_with(|| a.tag.cmp(&b.tag))
    });
    weak_tags.truncate(10);

    Ok(FlashcardDiagnosisReport {
        scope_deck_id,
        scope_deck_name,
        window_days,
        target_retention: scope_cfg.desired_retention,
        retention,
        leech_threshold: scope_cfg.leech_threshold,
        leeches,
        recent_wrong_card_ids,
        recent_wrong_cards,
        weak_tags,
    })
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
        assert_eq!(
            compute_retention_stats(&conn, None, now)
                .unwrap()
                .all
                .total
                .total,
            0
        );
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

    #[test]
    fn ancestor_usage_keeps_its_own_study_day_after_child_midnight() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        conn.execute_batch(
            r#"
          INSERT INTO flashcard_decks (id,name,meta,create_time,update_time) VALUES
            (1,'parent','{"schedule":{"dayCutoffHour":4}}',0,0),
            (2,'child','{"parentId":1,"schedule":{"dayCutoffHour":0}}',0,0);
          INSERT INTO flashcards (id,deck_id,type,prompt,data,due_time,create_time,update_time)
            VALUES (1,2,'qa','[]','{}',0,0,0);
        "#,
        )
        .unwrap();
        let time = Local
            .with_ymd_and_hms(2026, 12, 9, 23, 0, 0)
            .unwrap()
            .timestamp_millis();
        conn.execute("INSERT INTO flashcard_reviews (card_id,deck_id,rating,review_time,interval,notes) VALUES (1,2,'easy',?1,86400000,?2)", params![time, r#"{"type":"tau.flashcard-review","usage":"new"}"#]).unwrap();
        let now = Local
            .with_ymd_and_hms(2026, 12, 10, 2, 0, 0)
            .unwrap()
            .timestamp_millis();
        let usage = today_usage(&conn, now).unwrap();
        assert_eq!(usage.new_by_deck.get(&2), None);
        assert_eq!(usage.new_by_subtree.get(&1), Some(&1));
        assert_eq!(usage.new_by_subtree.get(&2), Some(&0));
        let next_day = Local
            .with_ymd_and_hms(2026, 12, 10, 4, 0, 0)
            .unwrap()
            .timestamp_millis();
        assert_eq!(
            today_usage(&conn, next_day).unwrap().new_by_subtree.get(&1),
            Some(&0)
        );
    }

    #[test]
    fn retention_stats_uses_prior_scheduled_interval_and_tracks_recent_wrong() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        let now = Local
            .with_ymd_and_hms(2026, 12, 10, 12, 0, 0)
            .unwrap()
            .timestamp_millis();
        let day = 86_400_000_i64;
        conn.execute(
            "INSERT INTO flashcard_decks (id,name,create_time,update_time) VALUES (1,'d1',0,0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO flashcards (id,deck_id,type,prompt,data,due_time,create_time,update_time) VALUES (1,1,'qa','[]','{}',0,0,0)",
            [],
        )
        .unwrap();
        // 1: 新卡首次复习，写入 5 天间隔（本身不计入 True Retention，但作为第 2 次的 prior interval）
        conn.execute(
            "INSERT INTO flashcard_reviews (id,card_id,deck_id,rating,review_time,interval) VALUES (1,1,1,'normal',?1,?2)",
            params![now - 30 * day, 5 * day],
        )
        .unwrap();
        // 2: prior=5d (young) 记得，写入 25 天间隔（位于 30 天内、7 天外）
        conn.execute(
            "INSERT INTO flashcard_reviews (id,card_id,deck_id,rating,review_time,interval) VALUES (2,1,1,'normal',?1,?2)",
            params![now - 10 * day, 25 * day],
        )
        .unwrap();
        // 3: prior=25d (mature) 忘记，写入 10 分钟重学步（位于 7 天内）
        conn.execute(
            "INSERT INTO flashcard_reviews (id,card_id,deck_id,rating,review_time,interval) VALUES (3,1,1,'hard',?1,?2)",
            params![now - 2 * day, 600_000_i64],
        )
        .unwrap();
        // 4: prior=10 分钟 (<1d)，重学步不计入 True Retention
        conn.execute(
            "INSERT INTO flashcard_reviews (id,card_id,deck_id,rating,review_time,interval) VALUES (4,1,1,'normal',?1,?2)",
            params![now - 2 * day + 600_000, 1 * day],
        )
        .unwrap();

        let stats = compute_retention_stats(&conn, None, now).unwrap();
        assert_eq!(stats.d7.mature.total, 1);
        assert_eq!(stats.d7.mature.pass, 0);
        assert_eq!(stats.d7.young.total, 0);
        assert_eq!(stats.d30.young.total, 1);
        assert_eq!(stats.d30.young.pass, 1);
        assert_eq!(stats.d30.total.total, 2);
        assert_eq!(stats.d30.total.pass, 1);
        assert_eq!(stats.recent_wrong_card_ids, vec![1]);
    }

    #[test]
    fn sibling_auto_bury_and_undo_restore_are_atomic() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        conn.execute_batch(
            r#"
            INSERT INTO flashcard_decks (id,name,create_time,update_time) VALUES (1,'OS',0,0);
            INSERT INTO flashcards (id,deck_id,type,prompt,data,status,due_time,create_time,update_time) VALUES
              (1,1,'cloze','[]','{"siblingGroupId":"g1","clozeGroup":1}','new',0,0,0),
              (2,1,'cloze','[]','{"siblingGroupId":"g1","clozeGroup":2}','new',0,0,0),
              (3,1,'cloze','[]','{"siblingGroupId":"g1","clozeGroup":3}','suspended',0,0,0);
            "#,
        )
        .unwrap();
        let now = Local
            .with_ymd_and_hms(2026, 12, 10, 12, 0, 0)
            .unwrap()
            .timestamp_millis();
        let res = submit_review_on_conn(
            &mut conn,
            SubmitFlashcardReviewPayload {
                card_id: 1,
                deck_id: 1,
                rating: "normal".into(),
                notes: None,
            },
            now,
        )
        .unwrap();
        assert_eq!(res.buried_sibling_ids, vec![2]);
        let c2 = query_card_by_id(&conn, 2).unwrap().unwrap();
        assert!(extract_card_srs(&c2.data).buried_until.is_some());
        let c3 = query_card_by_id(&conn, 3).unwrap().unwrap();
        assert!(extract_card_srs(&c3.data).buried_until.is_none());

        let undo = undo_review_on_conn(&mut conn, res.undo, now + 1000).unwrap();
        assert_eq!(undo.card.id, 1);
        assert_eq!(undo.siblings.len(), 1);
        assert_eq!(undo.siblings[0].id, 2);
        assert!(extract_card_srs(&undo.siblings[0].data)
            .buried_until
            .is_none());
        let c2_restored = query_card_by_id(&conn, 2).unwrap().unwrap();
        assert!(extract_card_srs(&c2_restored.data).buried_until.is_none());
    }

    #[test]
    fn failed_undo_result_read_keeps_receipt_retryable() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&conn).unwrap();
        conn.execute_batch("INSERT INTO flashcard_decks(id,name,create_time,update_time) VALUES(1,'OS',0,0); INSERT INTO flashcards(id,deck_id,type,prompt,data,status,due_time,create_time,update_time) VALUES(1,1,'qa','[]','{}','new',0,0,0);").unwrap();
        let now = now_millis();
        let review = submit_review_on_conn(
            &mut conn,
            SubmitFlashcardReviewPayload {
                card_id: 1,
                deck_id: 1,
                rating: "normal".into(),
                notes: None,
            },
            now,
        )
        .unwrap();
        conn.execute_batch("ALTER TABLE flashcard_references RENAME TO unavailable_references")
            .unwrap();
        assert!(undo_review_on_conn(&mut conn, review.undo.clone(), now + 1).is_err());
        let remaining: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM flashcard_reviews WHERE card_id=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 1);
        conn.execute_batch("ALTER TABLE unavailable_references RENAME TO flashcard_references")
            .unwrap();
        let restored = undo_review_on_conn(&mut conn, review.undo, now + 2).unwrap();
        assert_eq!(restored.card.review_count, 0);
    }

    #[test]
    fn diagnosis_aggregates_leeches_recent_wrong_and_weak_tags() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        let now = Local
            .with_ymd_and_hms(2026, 12, 10, 12, 0, 0)
            .unwrap()
            .timestamp_millis();
        conn.execute_batch(
            r#"
            INSERT INTO flashcard_decks (id,name,create_time,update_time) VALUES (1,'OS',0,0);
            INSERT INTO flashcards (id,deck_id,type,prompt,data,tags,status,due_time,review_count,create_time,update_time) VALUES
              (10,1,'qa','[{"type":"paragraph","children":[{"text":"TLB 缺失处理"}]}]','{"srs":{"lapses":9}}','["内存","OS"]','review',0,12,0,0),
              (11,1,'qa','[{"type":"paragraph","children":[{"text":"暂停水蛭"}]}]','{"srs":{"lapses":10}}','["OS"]','suspended',0,15,0,0);
            "#,
        )
        .unwrap();
        conn.execute(
            "INSERT INTO flashcard_reviews (card_id,deck_id,rating,review_time,interval) VALUES (10,1,'hard',?1,600000)",
            params![now - 86_400_000],
        )
        .unwrap();

        let report = compute_diagnosis(&conn, Some(1), 30, now).unwrap();
        assert!(compute_diagnosis(&conn, Some(999), 30, now)
            .unwrap_err()
            .contains("卡组不存在"));
        assert_eq!(report.scope_deck_id, Some(1));
        assert_eq!(report.leeches.len(), 2);
        assert_eq!(
            report.leeches.iter().map(|c| c.id).collect::<Vec<_>>(),
            vec![11, 10]
        );
        assert_eq!(
            report
                .leeches
                .iter()
                .find(|c| c.id == 10)
                .unwrap()
                .prompt_preview,
            "TLB 缺失处理"
        );
        assert_eq!(report.recent_wrong_card_ids, vec![10]);
        assert!(report
            .weak_tags
            .iter()
            .any(|t| t.tag == "内存" && t.leech_count == 1 && t.wrong_count == 1));
    }
    #[test]
    fn undo_keeps_a_later_manual_sibling_bury() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        conn.execute_batch(r#"INSERT INTO flashcard_decks(id,name,create_time,update_time) VALUES(1,'OS',0,0);
        INSERT INTO flashcards(id,deck_id,type,prompt,data,status,due_time,create_time,update_time) VALUES
        (1,1,'qa','[]','{"siblingGroupId":"pair"}','new',0,0,0),
        (2,1,'qa','[]','{"siblingGroupId":"pair"}','new',0,0,0);"#).unwrap();
        let now = now_millis();
        let review = submit_review_on_conn(
            &mut conn,
            SubmitFlashcardReviewPayload {
                card_id: 1,
                deck_id: 1,
                rating: "normal".into(),
                notes: None,
            },
            now,
        )
        .unwrap();
        let until = now + 7 * 86_400_000;
        let card = query_card_by_id(&conn, 2).unwrap().unwrap();
        let mut srs = extract_card_srs(&card.data);
        srs.buried_until = Some(until);
        conn.execute(
            "UPDATE flashcards SET data=?1 WHERE id=2",
            params![with_card_srs(&card.data, &srs).to_string()],
        )
        .unwrap();
        let restored = undo_review_on_conn(&mut conn, review.undo, now + 1000).unwrap();
        assert_eq!(
            extract_card_srs(&restored.siblings[0].data).buried_until,
            Some(until)
        );
        assert_eq!(
            extract_card_srs(&query_card_by_id(&conn, 2).unwrap().unwrap().data).buried_until,
            Some(until)
        );
    }
}
