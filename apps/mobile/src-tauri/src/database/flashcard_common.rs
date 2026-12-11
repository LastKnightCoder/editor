use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

use super::flashcard_types::{
    Flashcard, FlashcardDatabaseContext, FlashcardDeck, FlashcardDeckStats, FlashcardLearningState,
    FlashcardReference, FlashcardReferenceContent, FlashcardScheduleConfig, FlashcardSrsState,
};

pub(crate) fn open_flashcard_database(
    app: &tauri::AppHandle,
    context: Option<&FlashcardDatabaseContext>,
) -> Result<crate::database::schema::ActiveConnection, String> {
    let conn = crate::database::schema::open_active_database(app)?;
    if let Some(context) = context {
        validate_flashcard_context(&conn, conn.database_name(), context)?;
    }
    Ok(conn)
}

fn validate_flashcard_context(
    conn: &rusqlite::Connection,
    database: &str,
    context: &FlashcardDatabaseContext,
) -> Result<(), String> {
    if context.database != database
        || context.generation != crate::database::schema::database_generation(conn)?
    {
        return Err("DATABASE_REPLACED: 闪卡操作所属资料库已变化".into());
    }
    Ok(())
}

pub(crate) const FLASHCARD_SCHEDULE_PREF_KEY: &str = "flashcards.schedule";

pub(crate) fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn format_db_error(code: &str, context: &str, error: impl std::fmt::Display) -> String {
    format!("{code}: {context}: {error}")
}

pub(crate) const DECK_COLUMNS: &str =
    "id, name, description, cover_color, emoji, sort_order, meta, create_time, update_time";

pub(crate) const CARD_COLUMNS: &str = "id, deck_id, type, prompt, detail, data, tags, difficulty, \
     due_time, last_review_time, review_count, memory_stability, memory_difficulty, status, \
     reference_summary, create_time, update_time";

/// 空白 Slate 段落（桌面端 textToDescendants 同构）
pub(crate) fn empty_paragraph_text() -> Value {
    json!([{ "type": "paragraph", "children": [{ "type": "formatted", "text": "" }] }])
}

/// 解析 prompt/detail 列：必须是 JSON 数组，否则降级为纯文本段落（对齐桌面 mapCardRow 的 fallback）
fn parse_rich_text_column(raw: Option<String>) -> Value {
    let Some(text) = raw else {
        return empty_paragraph_text();
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Array(nodes)) => Value::Array(nodes),
        _ => json!([{ "type": "paragraph", "children": [{ "type": "formatted", "text": text }] }]),
    }
}

pub(crate) fn parse_deck_row(row: &rusqlite::Row) -> Result<FlashcardDeck, rusqlite::Error> {
    let meta_raw: Option<String> = row.get(6)?;
    let meta = meta_raw.and_then(|text| serde_json::from_str::<Value>(&text).ok());
    Ok(FlashcardDeck {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        cover_color: row
            .get::<_, Option<String>>(3)?
            .unwrap_or_else(|| "#2563eb".into()),
        emoji: row
            .get::<_, Option<String>>(4)?
            .unwrap_or_else(|| "🧠".into()),
        sort_order: row.get(5)?,
        meta,
        create_time: row.get(7)?,
        update_time: row.get(8)?,
        stats: None,
    })
}

pub(crate) fn parse_card_row(
    row: &rusqlite::Row,
    references: Vec<FlashcardReference>,
) -> Result<Flashcard, rusqlite::Error> {
    let tags: Vec<String> = row
        .get::<_, Option<String>>(6)?
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    // 调度列在 schema 中可空，NULL 行按桌面端口径给默认值，避免单行毒化整个列表
    Ok(Flashcard {
        id: row.get(0)?,
        deck_id: row.get(1)?,
        card_type: row.get(2)?,
        prompt: parse_rich_text_column(row.get(3)?),
        detail: parse_rich_text_column(row.get(4)?),
        data: row
            .get::<_, Option<String>>(5)?
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_else(|| json!({})),
        tags,
        difficulty: row
            .get::<_, Option<String>>(7)?
            .unwrap_or_else(|| "standard".into()),
        due_time: row.get(8)?,
        last_review_time: row.get(9)?,
        review_count: row.get::<_, Option<i64>>(10)?.unwrap_or(0),
        memory_stability: row.get(11)?,
        memory_difficulty: row.get(12)?,
        status: row
            .get::<_, Option<String>>(13)?
            .unwrap_or_else(|| "new".into()),
        reference_summary: row.get(14)?,
        references,
        create_time: row.get(15)?,
        update_time: row.get(16)?,
    })
}

pub(crate) fn query_deck_by_id(
    conn: &Connection,
    id: i64,
) -> Result<Option<FlashcardDeck>, String> {
    conn.query_row(
        &format!("SELECT {DECK_COLUMNS} FROM flashcard_decks WHERE id = ?1"),
        params![id],
        parse_deck_row,
    )
    .optional()
    .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "get deck by id", e))
}

pub(crate) fn query_card_by_id(conn: &Connection, id: i64) -> Result<Option<Flashcard>, String> {
    conn.query_row(
        &format!("SELECT {CARD_COLUMNS} FROM flashcards WHERE id = ?1"),
        params![id],
        |row| parse_card_row(row, vec![]),
    )
    .optional()
    .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "get card by id", e))
    .and_then(|card| match card {
        None => Ok(None),
        Some(mut card) => {
            card.references = query_references_by_card_ids(conn, &[card.id])?
                .remove(&card.id)
                .unwrap_or_default();
            Ok(Some(card))
        }
    })
}

/// 批量取卡片的参考资料（LEFT JOIN content_snapshots 带出完整内容快照）
pub(crate) fn query_references_by_card_ids(
    conn: &Connection,
    card_ids: &[i64],
) -> Result<std::collections::HashMap<i64, Vec<FlashcardReference>>, String> {
    let mut map = std::collections::HashMap::new();
    if card_ids.is_empty() {
        return Ok(map);
    }
    let placeholders = vec!["?"; card_ids.len()].join(", ");
    let sql = format!(
        "SELECT fr.id, fr.card_id, fr.content_id, fr.ref_type, fr.title, fr.create_time, fr.update_time, \
         c.id, c.content, c.create_time, c.update_time, c.count, c.ref_count \
         FROM flashcard_references fr \
         LEFT JOIN content_snapshots c ON fr.content_id = c.id \
         WHERE fr.card_id IN ({placeholders}) \
         ORDER BY fr.update_time ASC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare references query", e))?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(card_ids.iter()), |row| {
            // 列序与上方 SQL 一一对应：7=c.id, 8=c.content, 9/10=c.create_time/update_time, 11/12=c.count/ref_count
            let content_id: Option<i64> = row.get(7)?;
            let content_json: Option<String> = row.get(8)?;
            let content = match (content_id, content_json) {
                (Some(id), Some(text)) => {
                    serde_json::from_str::<Value>(&text).ok().map(|content| {
                        FlashcardReferenceContent {
                            id,
                            content,
                            create_time: row.get(9).unwrap_or(0),
                            update_time: row.get(10).unwrap_or(0),
                            count: row.get(11).unwrap_or(0),
                            ref_count: row.get(12).unwrap_or(0),
                        }
                    })
                }
                _ => None,
            };
            Ok(FlashcardReference {
                id: row.get(0)?,
                card_id: row.get(1)?,
                content_id: row.get(2)?,
                ref_type: row.get(3)?,
                title: row.get(4)?,
                create_time: row.get(5)?,
                update_time: row.get(6)?,
                content,
            })
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query references", e))?;
    for row in rows {
        let reference =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse reference row", e))?;
        map.entry(reference.card_id).or_default().push(reference);
    }
    Ok(map)
}

/// 各卡组统计（一次聚合查询，对齐桌面 getDeckStatsMap）
pub(crate) fn query_deck_stats_map(
    conn: &Connection,
) -> Result<std::collections::HashMap<i64, FlashcardDeckStats>, String> {
    let now = now_millis();
    let mut stmt = conn
        .prepare(
            "SELECT deck_id, COUNT(*), \
             SUM(CASE WHEN review_count = 0 AND status != 'suspended' AND (json_extract(data, '$.srs.buriedUntil') IS NULL OR json_extract(data, '$.srs.buriedUntil') <= ?1) THEN 1 ELSE 0 END), \
             SUM(CASE WHEN due_time <= ?1 AND status != 'suspended' AND (json_extract(data, '$.srs.buriedUntil') IS NULL OR json_extract(data, '$.srs.buriedUntil') <= ?1) THEN 1 ELSE 0 END), \
             SUM(CASE WHEN status = 'learning' THEN 1 ELSE 0 END), \
             MAX(last_review_time) \
             FROM flashcards GROUP BY deck_id",
        )
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare deck stats", e))?;
    let rows = stmt
        .query_map(params![now], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                FlashcardDeckStats {
                    total_cards: row.get(1)?,
                    new_cards: row.get::<_, Option<i64>>(2)?.unwrap_or(0),
                    due_cards: row.get::<_, Option<i64>>(3)?.unwrap_or(0),
                    learning_cards: row.get::<_, Option<i64>>(4)?.unwrap_or(0),
                    last_review_time: row.get(5)?,
                },
            ))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query deck stats", e))?;
    let mut map = std::collections::HashMap::new();
    for row in rows {
        let (deck_id, stats) =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse deck stats", e))?;
        map.insert(deck_id, stats);
    }
    Ok(map)
}

/// 待清理参考资料的卡片范围
pub(crate) enum ReferenceScope {
    Card(i64),
    Deck(i64),
}

/// 删除范围内卡片的全部参考资料行，并逐个释放其 content 引用：
/// 计数减一、归零回收（对齐桌面 FlashcardTable.detachReferences → ContentTable.deleteContent）
pub(crate) fn release_references(conn: &Connection, scope: ReferenceScope) -> Result<(), String> {
    let (filter, id) = match scope {
        ReferenceScope::Card(card_id) => ("card_id = ?1", card_id),
        ReferenceScope::Deck(deck_id) => (
            "card_id IN (SELECT id FROM flashcards WHERE deck_id = ?1)",
            deck_id,
        ),
    };
    let content_ids: Vec<i64> = {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT content_id FROM flashcard_references WHERE {filter}"
            ))
            .map_err(|e| {
                format_db_error("FLASHCARD_DELETE_FAILED", "prepare reference contents", e)
            })?;
        let rows = stmt
            .query_map(params![id], |row| row.get::<_, i64>(0))
            .map_err(|e| {
                format_db_error("FLASHCARD_DELETE_FAILED", "query reference contents", e)
            })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| {
            format_db_error("FLASHCARD_DELETE_FAILED", "parse reference contents", e)
        })?
    };
    conn.execute(
        &format!("DELETE FROM flashcard_references WHERE {filter}"),
        params![id],
    )
    .map_err(|e| format_db_error("FLASHCARD_DELETE_FAILED", "delete references", e))?;
    for content_id in content_ids {
        crate::database::common::release_content_reference(conn, content_id)?;
    }
    Ok(())
}

pub(crate) fn extract_card_srs(data: &Value) -> FlashcardSrsState {
    let Some(srs) = data.get("srs").and_then(Value::as_object) else {
        return FlashcardSrsState::default();
    };
    let lapses = srs
        .get("lapses")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(100_000) as u32;
    let learning = srs
        .get("learning")
        .and_then(Value::as_object)
        .and_then(|lr| {
            let kind = lr.get("kind").and_then(Value::as_str)?;
            if kind != "new" && kind != "relearn" {
                return None;
            }
            let step_index = lr
                .get("stepIndex")
                .and_then(Value::as_u64)
                .unwrap_or(0)
                .min(20) as usize;
            Some(FlashcardLearningState {
                kind: kind.to_string(),
                step_index,
            })
        });
    FlashcardSrsState {
        learning,
        lapses,
        buried_until: srs
            .get("buriedUntil")
            .and_then(Value::as_i64)
            .filter(|&v| v > 0),
        suspended_status: srs
            .get("suspendedStatus")
            .and_then(Value::as_str)
            .filter(|value| matches!(*value, "new" | "learning" | "review"))
            .map(str::to_string),
        suspension_token: srs
            .get("suspensionToken")
            .and_then(Value::as_str)
            .map(str::to_string),
        reset_token: srs
            .get("resetToken")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

pub(crate) fn with_card_srs(data: &Value, srs: &FlashcardSrsState) -> Value {
    let mut map = data.as_object().cloned().unwrap_or_default();
    map.insert(
        "srs".to_string(),
        serde_json::to_value(srs).unwrap_or_else(|_| json!({ "learning": null, "lapses": 0 })),
    );
    Value::Object(map)
}

fn clamp_steps(raw: &Value, fallback: &[i64]) -> Vec<i64> {
    match raw.as_array() {
        Some(arr) => arr
            .iter()
            .filter_map(|v| v.as_f64().map(|n| n.round() as i64))
            .filter(|&m| (1..=1440).contains(&m))
            .take(6)
            .collect(),
        None => fallback.to_vec(),
    }
}

pub(crate) fn normalize_schedule_value(
    raw: &Value,
    base: &FlashcardScheduleConfig,
) -> FlashcardScheduleConfig {
    let Some(obj) = raw.as_object() else {
        return base.clone();
    };
    let daily_new_limit = obj
        .get("dailyNewLimit")
        .and_then(Value::as_f64)
        .map(|n| (n.round() as i64).clamp(0, 500))
        .unwrap_or(base.daily_new_limit);
    let daily_review_limit = obj
        .get("dailyReviewLimit")
        .and_then(Value::as_f64)
        .map(|n| (n.round() as i64).clamp(10, 2000))
        .unwrap_or(base.daily_review_limit);
    let queue_order = obj
        .get("queueOrder")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "review-first" | "mix" | "new-first"))
        .map(str::to_string)
        .unwrap_or_else(|| base.queue_order.clone());
    let day_cutoff_hour = obj
        .get("dayCutoffHour")
        .and_then(Value::as_f64)
        .map(|n| (n.round() as i64).clamp(0, 12))
        .unwrap_or(base.day_cutoff_hour);
    let learning_steps_minutes = obj
        .get("learningStepsMinutes")
        .map(|v| clamp_steps(v, &base.learning_steps_minutes))
        .unwrap_or_else(|| base.learning_steps_minutes.clone());
    let relearn_steps_minutes = obj
        .get("relearnStepsMinutes")
        .map(|v| clamp_steps(v, &base.relearn_steps_minutes))
        .unwrap_or_else(|| base.relearn_steps_minutes.clone());
    let desired_retention = obj
        .get("desiredRetention")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| (n.clamp(0.75, 0.97) * 100.0).round() / 100.0)
        .unwrap_or(base.desired_retention);
    let enable_fuzz = obj
        .get("enableFuzz")
        .and_then(Value::as_bool)
        .unwrap_or(base.enable_fuzz);
    let max_interval_days = obj
        .get("maxIntervalDays")
        .and_then(Value::as_f64)
        .map(|n| (n.round() as i64).clamp(30, 36500))
        .unwrap_or(base.max_interval_days);
    let learn_ahead_minutes = obj
        .get("learnAheadMinutes")
        .and_then(Value::as_f64)
        .map(|n| (n.round() as i64).clamp(0, 60))
        .unwrap_or(base.learn_ahead_minutes);
    let leech_threshold = obj
        .get("leechThreshold")
        .and_then(Value::as_f64)
        .map(|n| (n.round() as i64).clamp(0, 50) as u32)
        .unwrap_or(base.leech_threshold);
    let leech_action = obj
        .get("leechAction")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "tag" | "suspend"))
        .map(str::to_string)
        .unwrap_or_else(|| base.leech_action.clone());
    let bury_siblings = obj
        .get("burySiblings")
        .and_then(Value::as_bool)
        .unwrap_or(base.bury_siblings);
    let tts_auto_play_front = obj
        .get("ttsAutoPlayFront")
        .and_then(Value::as_bool)
        .unwrap_or(base.tts_auto_play_front);
    let tts_auto_play_back = obj
        .get("ttsAutoPlayBack")
        .and_then(Value::as_bool)
        .unwrap_or(base.tts_auto_play_back);
    let tts_rate = obj
        .get("ttsRate")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| (n.clamp(0.7, 1.6) * 100.0).round() / 100.0)
        .unwrap_or(base.tts_rate);
    FlashcardScheduleConfig {
        daily_new_limit,
        daily_review_limit,
        queue_order,
        day_cutoff_hour,
        learning_steps_minutes,
        relearn_steps_minutes,
        desired_retention,
        enable_fuzz,
        max_interval_days,
        learn_ahead_minutes,
        leech_threshold,
        leech_action,
        bury_siblings,
        tts_auto_play_front,
        tts_auto_play_back,
        tts_rate,
    }
}

pub(crate) fn extract_deck_parent_id(meta: Option<&Value>) -> Option<i64> {
    meta.and_then(Value::as_object)
        .and_then(|obj| obj.get("parentId"))
        .and_then(Value::as_i64)
        .filter(|&id| id > 0)
}

pub(crate) fn with_deck_parent_id(meta: Option<&Value>, parent_id: Option<i64>) -> Option<Value> {
    let mut map = meta.and_then(Value::as_object).cloned().unwrap_or_default();
    if let Some(pid) = parent_id.filter(|&id| id > 0) {
        map.insert("parentId".to_string(), Value::from(pid));
    } else {
        map.remove("parentId");
    }
    if map.is_empty() {
        None
    } else {
        Some(Value::Object(map))
    }
}

pub(crate) fn validate_deck_parent(
    conn: &Connection,
    deck_id: Option<i64>,
    next_parent_id: Option<i64>,
) -> Result<(), String> {
    let Some(pid) = next_parent_id else {
        return Ok(());
    };
    if deck_id == Some(pid) {
        return Err("FLASHCARD_INVALID_PARENT: 不能将卡组设为自己的子卡组".into());
    }
    let mut stmt = conn
        .prepare("SELECT id, meta FROM flashcard_decks")
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "load deck parents", e))?;
    let rows = stmt
        .query_map([], |row| {
            let id: i64 = row.get(0)?;
            let meta_raw: Option<String> = row.get(1)?;
            let meta = meta_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok());
            Ok((id, extract_deck_parent_id(meta.as_ref())))
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query deck parents", e))?;
    let mut parent_map = std::collections::HashMap::<i64, Option<i64>>::new();
    let mut children_map = std::collections::HashMap::<i64, Vec<i64>>::new();
    for row in rows {
        let (id, p) =
            row.map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse deck parent", e))?;
        parent_map.insert(id, p);
        if let Some(parent) = p {
            children_map.entry(parent).or_default().push(id);
        }
    }
    if !parent_map.contains_key(&pid) {
        return Err("FLASHCARD_INVALID_PARENT: 上级卡组不存在".into());
    }
    // 检查环与祖先深度
    let mut depth = 0usize;
    let mut cur = Some(pid);
    let mut seen = std::collections::HashSet::new();
    while let Some(id) = cur {
        if !parent_map.contains_key(&id) {
            break;
        }
        if !seen.insert(id) {
            break;
        }
        if deck_id == Some(id) {
            return Err("FLASHCARD_INVALID_PARENT: 不能移动到自身的子卡组下".into());
        }
        depth += 1;
        cur = parent_map.get(&id).copied().flatten();
    }
    let moving_height = if let Some(did) = deck_id {
        fn height(
            id: i64,
            children: &std::collections::HashMap<i64, Vec<i64>>,
            seen: &mut std::collections::HashSet<i64>,
        ) -> usize {
            if !seen.insert(id) {
                return 0;
            }
            let Some(list) = children.get(&id) else {
                return 1;
            };
            1 + list
                .iter()
                .map(|&c| height(c, children, seen))
                .max()
                .unwrap_or(0)
        }
        height(did, &children_map, &mut std::collections::HashSet::new())
    } else {
        1
    };
    if depth + moving_height > 3 {
        return Err("FLASHCARD_INVALID_PARENT: 卡组层级最多支持 3 层".into());
    }
    Ok(())
}

pub(crate) fn read_schedule_config(conn: &Connection) -> Result<FlashcardScheduleConfig, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM workspace_preferences WHERE key = ?1",
            params![FLASHCARD_SCHEDULE_PREF_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "read schedule config", e))?;
    let defaults = FlashcardScheduleConfig::default();
    let Some(text) = raw else {
        return Ok(defaults);
    };
    let parsed = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
    Ok(normalize_schedule_value(&parsed, &defaults))
}

pub(crate) fn resolve_deck_schedule(
    conn: &Connection,
    deck_id: i64,
) -> Result<FlashcardScheduleConfig, String> {
    let global = read_schedule_config(conn)?;
    let meta_raw: Option<String> = conn
        .query_row(
            "SELECT meta FROM flashcard_decks WHERE id = ?1",
            params![deck_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "read deck meta", e))?
        .flatten();
    let Some(meta_text) = meta_raw else {
        return Ok(global);
    };
    let Some(meta) = serde_json::from_str::<Value>(&meta_text).ok() else {
        return Ok(global);
    };
    match meta.get("schedule") {
        Some(override_val) if override_val.is_object() => {
            Ok(normalize_schedule_value(override_val, &global))
        }
        _ => Ok(global),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_note_source_anchors_round_trip_without_losing_item_identity() {
        for kind in ["video-note-item", "audio-note-item"] {
            let data = json!({"sourceAnchor": {
                "kind": "entity", "entityKind": kind, "entityId": 42,
                "block": 0, "title": "听课小结", "excerpt": "要点"
            }});
            assert_eq!(
                extract_source_anchor(&data),
                Some(data["sourceAnchor"].clone())
            );
            let mut invalid = data;
            invalid["sourceAnchor"]["entityId"] = json!(-1);
            assert_eq!(extract_source_anchor(&invalid), None);
        }
    }

    #[test]
    fn flashcard_context_rejects_another_database_or_replaced_generation() {
        let first = Connection::open_in_memory().unwrap();
        let replaced = Connection::open_in_memory().unwrap();
        for conn in [&first, &replaced] {
            crate::database::migrator::ensure_main_schema(conn).unwrap();
        }
        let context = FlashcardDatabaseContext {
            database: "first.db".into(),
            generation: crate::database::schema::database_generation(&first).unwrap(),
        };
        validate_flashcard_context(&first, "first.db", &context).unwrap();
        assert!(validate_flashcard_context(&first, "other.db", &context)
            .unwrap_err()
            .contains("DATABASE_REPLACED"));
        assert!(validate_flashcard_context(&replaced, "first.db", &context)
            .unwrap_err()
            .contains("DATABASE_REPLACED"));
    }

    #[test]
    fn missing_ancestor_does_not_consume_a_level_for_new_children() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        conn.execute_batch(
            r#"
          INSERT INTO flashcard_decks (id,name,meta,create_time,update_time) VALUES
            (1,'orphan','{"parentId":999}',0,0),
            (2,'child','{"parentId":1}',0,0),
            (3,'grandchild','{"parentId":2}',0,0);
        "#,
        )
        .unwrap();
        assert!(validate_deck_parent(&conn, None, Some(2)).is_ok());
        assert!(validate_deck_parent(&conn, None, Some(3)).is_err());
        assert!(validate_deck_parent(&conn, Some(1), Some(2)).is_err());
    }

    /// 回归：references LEFT JOIN content_snapshots 的列索引曾整体错位一位，
    /// 把 c.content(TEXT) 当 c.id(INTEGER) 读，带参考资料的卡组整个列表报
    /// "Invalid column type Text"——此测试钉住列序与解析的对齐
    #[test]
    fn query_references_parses_joined_content_columns() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE flashcard_references (id INTEGER PRIMARY KEY, card_id INTEGER NOT NULL, \
             content_id INTEGER NOT NULL, ref_type TEXT NOT NULL, title TEXT NOT NULL, \
             create_time INTEGER NOT NULL, update_time INTEGER NOT NULL);
             CREATE TABLE contents (id INTEGER PRIMARY KEY, content TEXT, create_time INTEGER, \
             update_time INTEGER, count INTEGER, ref_count INTEGER);
             CREATE VIEW content_snapshots AS SELECT * FROM contents;
             INSERT INTO flashcard_references VALUES (1, 10, 77, 'content', '标题', 1, 1);
             INSERT INTO contents VALUES (77, '{\"type\":\"paragraph\"}', 5, 6, 3, 2);",
        )
        .unwrap();

        let map = query_references_by_card_ids(&conn, &[10]).unwrap();
        let reference = &map[&10][0];
        assert_eq!(reference.id, 1);
        assert_eq!(reference.card_id, 10);
        assert_eq!(reference.content_id, 77);
        assert_eq!(reference.title, "标题");
        let content = reference.content.as_ref().unwrap();
        assert_eq!(content.id, 77);
        assert_eq!(content.create_time, 5);
        assert_eq!(content.update_time, 6);
        assert_eq!(content.count, 3);
        assert_eq!(content.ref_count, 2);
    }

    fn ref_count_of(conn: &Connection, content_id: i64) -> Option<i64> {
        conn.query_row(
            "SELECT ref_count FROM contents WHERE id = ?1",
            params![content_id],
            |row| row.get(0),
        )
        .optional()
        .unwrap()
    }

    /// 两张卡同属卡组 1：卡 10 引用文档 100（文档自身另持一份）+ 自建内容 200；卡 11 引用文档 100
    fn seeded_database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO flashcard_decks (id, name, create_time, update_time) VALUES (1, '卡组', 0, 0);
             INSERT INTO flashcards (id, deck_id, type, prompt, data, due_time, create_time, update_time) VALUES
               (10, 1, 'basic', '[]', '{}', 0, 0, 0), (11, 1, 'basic', '[]', '{}', 0, 0, 0);
             INSERT INTO contents (id, content, create_time, update_time, count, ref_count) VALUES
               (100, '[]', 0, 0, 0, 3), (200, '[]', 0, 0, 0, 1);
             INSERT INTO flashcard_references (card_id, content_id, ref_type, title, create_time, update_time) VALUES
               (10, 100, 'content', '文档', 0, 0), (10, 200, 'custom', '摘录', 0, 0),
               (11, 100, 'content', '文档', 0, 0);",
        )
        .unwrap();
        conn
    }

    #[test]
    fn release_card_references_decrements_and_recycles_contents() {
        let conn = seeded_database();
        release_references(&conn, ReferenceScope::Card(10)).unwrap();
        assert_eq!(ref_count_of(&conn, 100), Some(2));
        assert_eq!(ref_count_of(&conn, 200), Some(0));
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM flashcard_references", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(remaining, 1);
    }

    #[test]
    fn release_deck_references_covers_every_card() {
        let conn = seeded_database();
        release_references(&conn, ReferenceScope::Deck(1)).unwrap();
        assert_eq!(ref_count_of(&conn, 100), Some(1));
        assert_eq!(ref_count_of(&conn, 200), Some(0));
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM flashcard_references", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(remaining, 0);
    }
}

pub(crate) fn extract_source_anchor(data: &Value) -> Option<Value> {
    let anchor = data.get("sourceAnchor")?.as_object()?;
    let kind = anchor.get("kind")?.as_str()?;
    let title = anchor
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let mut result = serde_json::Map::new();
    result.insert("kind".into(), json!(kind));
    let fallback = match kind {
        "web-url" => {
            let raw = anchor.get("url")?.as_str()?.trim();
            let url = url::Url::parse(raw).ok()?;
            if !matches!(url.scheme(), "http" | "https") {
                return None;
            }
            result.insert("url".into(), json!(raw));
            raw.to_string()
        }
        "entity" | "material" => {
            let (kind_key, id_key) = if kind == "entity" {
                ("entityKind", "entityId")
            } else {
                ("materialKind", "materialId")
            };
            let entity_kind = anchor.get(kind_key)?.as_str()?;
            let allowed = if kind == "entity" {
                matches!(
                    entity_kind,
                    "card"
                        | "article"
                        | "project-item"
                        | "diary-moment"
                        | "video-note-item"
                        | "audio-note-item"
                )
            } else {
                matches!(entity_kind, "pdf-annotation" | "web-clip" | "excerpt")
            };
            let id = anchor.get(id_key)?.as_i64()?;
            if !allowed || id <= 0 || id > 9_007_199_254_740_991 {
                return None;
            }
            result.insert(kind_key.into(), json!(entity_kind));
            result.insert(id_key.into(), json!(id));
            for key in if kind == "entity" {
                &["block"][..]
            } else {
                &["pdfId", "page"][..]
            } {
                if let Some(value) = anchor.get(*key).and_then(Value::as_i64).filter(|n| {
                    *n >= if *key == "block" { 0 } else { 1 } && *n <= 9_007_199_254_740_991
                }) {
                    result.insert((*key).into(), json!(value));
                }
            }
            if kind == "entity" {
                if let Some(task) = anchor
                    .get("taskId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    result.insert("taskId".into(), json!(task));
                }
            }
            format!("#{id}")
        }
        _ => return None,
    };
    result.insert(
        "title".into(),
        json!(if title.is_empty() {
            fallback.as_str()
        } else {
            title
        }),
    );
    if let Some(excerpt) = anchor
        .get("excerpt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        result.insert("excerpt".into(), json!(excerpt));
    }
    Some(Value::Object(result))
}
