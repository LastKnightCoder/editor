use rusqlite::{params, Transaction};
use tauri::AppHandle;

use super::flashcard_common::{
    empty_paragraph_text, extract_card_srs, format_db_error, now_millis, open_flashcard_database,
    parse_card_row, query_card_by_id, query_references_by_card_ids, release_references,
    resolve_deck_schedule, with_card_srs, ReferenceScope, CARD_COLUMNS,
};
use super::flashcard_schedule::align_due_to_study_day;
use super::flashcard_types::{
    BuryFlashcardPayload, CreateFlashcardPayload, DeleteFlashcardPayload, Flashcard,
    FlashcardBuryResult, FlashcardCardsPayload, FlashcardDatabaseContext, FlashcardPlanCard,
    FlashcardProgressSnapshot, FlashcardReference, FlashcardReferenceInput,
    FlashcardRescheduleResult, FlashcardResetProgressResult, FlashcardSrsState,
    GetFlashcardPayload, ListFlashcardsPayload, ListSiblingsPayload, RescheduleFlashcardsPayload,
    ResetFlashcardProgressPayload, RestoreRescheduledPayload, UnburyFlashcardsPayload,
    UpdateFlashcardPayload,
};
use crate::database::schema;

// 索引一致性：卡片增删改后触发后台 reconcile（异步，不阻塞命令返回）

// ── 卡片命令 ──

#[tauri::command]
pub fn flashcard_plan_candidates(
    app: AppHandle,
    include_suspended: Option<bool>,
) -> Result<Vec<FlashcardPlanCard>, String> {
    let conn = schema::open_active_database(&app)?;
    let mut stmt = conn.prepare(
        "SELECT id, deck_id, COALESCE(status, 'new'), due_time, memory_stability, create_time, tags, COALESCE(difficulty, 'standard'), data FROM flashcards WHERE (?1 OR COALESCE(status, 'new') != 'suspended')"
    ).map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare plan candidates", e))?;
    let rows = stmt
        .query_map(params![include_suspended.unwrap_or(false)], |row| {
            let tags_raw: Option<String> = row.get(6)?;
            let tags: Vec<String> = tags_raw
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let data_raw: Option<String> = row.get(8)?;
            let parsed_data = data_raw
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                .unwrap_or(serde_json::Value::Null);
            let srs = extract_card_srs(&parsed_data);
            Ok(FlashcardPlanCard {
                id: row.get(0)?,
                deck_id: row.get(1)?,
                status: row.get(2)?,
                due_time: row.get(3)?,
                memory_stability: row.get(4)?,
                create_time: row.get(5)?,
                tags,
                difficulty: row.get(7)?,
                data: serde_json::json!({ "srs": srs }),
            })
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query plan candidates", e))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse plan candidates", e))
}

#[tauri::command]
pub fn flashcard_get_cards(
    app: AppHandle,
    payload: FlashcardCardsPayload,
    context: Option<FlashcardDatabaseContext>,
) -> Result<Vec<Flashcard>, String> {
    if payload.card_ids.len() > 500 {
        return Err("FLASHCARD_QUERY_FAILED: 单次最多读取 500 张卡片".into());
    }
    let conn = open_flashcard_database(&app, context.as_ref())?;
    let ids = serde_json::to_string(&payload.card_ids)
        .map_err(|e| format!("FLASHCARD_QUERY_FAILED: {e}"))?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {CARD_COLUMNS} FROM flashcards WHERE id IN (SELECT value FROM json_each(?1))"
        ))
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare selected cards", e))?;
    let mut cards = stmt
        .query_map(params![ids], |row| parse_card_row(row, vec![]))
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query selected cards", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse selected cards", e))?;
    let mut references = query_references_by_card_ids(&conn, &payload.card_ids)?;
    for card in &mut cards {
        card.references = references.remove(&card.id).unwrap_or_default();
    }
    Ok(cards)
}

/// 按同源分组 ID 查询全部关联子卡（供双向卡保存时同步更新反向卡使用）
#[tauri::command]
pub fn flashcard_list_siblings(
    app: AppHandle,
    payload: ListSiblingsPayload,
) -> Result<Vec<Flashcard>, String> {
    let group_id = payload.sibling_group_id.trim();
    if group_id.is_empty() {
        return Ok(vec![]);
    }
    let conn = schema::open_active_database(&app)?;
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {CARD_COLUMNS} FROM flashcards \
             WHERE json_valid(data) AND json_extract(data, '$.siblingGroupId') = ?1 \
             ORDER BY id ASC"
        ))
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare list siblings", e))?;
    let mut cards = stmt
        .query_map(params![group_id], |row| parse_card_row(row, vec![]))
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query siblings", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse siblings", e))?;
    let card_ids: Vec<i64> = cards.iter().map(|c| c.id).collect();
    if !card_ids.is_empty() {
        let mut references = query_references_by_card_ids(&conn, &card_ids)?;
        for card in &mut cards {
            card.references = references.remove(&card.id).unwrap_or_default();
        }
    }
    Ok(cards)
}

/// 卡片列表：按卡组取全量，筛选/搜索由前端在内存中完成（列表本就需要即时过滤）
#[tauri::command]
pub fn flashcard_list_cards(
    app: AppHandle,
    payload: ListFlashcardsPayload,
    context: Option<FlashcardDatabaseContext>,
) -> Result<Vec<Flashcard>, String> {
    let conn = open_flashcard_database(&app, context.as_ref())?;
    let mut ids: Vec<i64> = payload.deck_ids.unwrap_or_default();
    if let Some(single) = payload.deck_id {
        if !ids.contains(&single) {
            ids.push(single);
        }
    }
    ids.retain(|id| *id > 0);
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let placeholders = std::iter::repeat_n("?", ids.len())
        .collect::<Vec<_>>()
        .join(",");
    let sql = format!(
        "SELECT {CARD_COLUMNS} FROM flashcards WHERE deck_id IN ({placeholders}) ORDER BY update_time DESC"
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "prepare list cards", e))?;
    let mut cards: Vec<Flashcard> = stmt
        .query_map(rusqlite::params_from_iter(ids.iter()), |row| {
            parse_card_row(row, vec![])
        })
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "query cards", e))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format_db_error("FLASHCARD_QUERY_FAILED", "parse card row", e))?;
    let mut reference_map =
        query_references_by_card_ids(&conn, &cards.iter().map(|card| card.id).collect::<Vec<_>>())?;
    for card in &mut cards {
        card.references = reference_map.remove(&card.id).unwrap_or_default();
    }
    Ok(cards)
}

#[tauri::command]
pub fn flashcard_get_card(
    app: AppHandle,
    payload: GetFlashcardPayload,
    context: Option<FlashcardDatabaseContext>,
) -> Result<Option<Flashcard>, String> {
    let conn = open_flashcard_database(&app, context.as_ref())?;
    query_card_by_id(&conn, payload.id)
}

fn serialize_value(value: &serde_json::Value) -> Result<String, String> {
    serde_json::to_string(value)
        .map_err(|e| format!("FLASHCARD_SAVE_FAILED: Failed to serialize json: {e}"))
}

/// 新建时在同一事务挂接已有正文或独立参考正文；已有引用可校验创建身份。
/// 目前仅新建卡片时调用，
/// 若将来用于更新，需先挂新引用再 release_references 释放旧引用，避免同一 content 被提前回收。
fn replace_references(
    tx: &Transaction,
    card_id: i64,
    references: &[FlashcardReferenceInput],
) -> Result<Vec<FlashcardReference>, String> {
    let now = now_millis();
    let mut inserted = vec![];
    for reference in references {
        let title = reference.title.trim();
        if title.is_empty() {
            return Err("FLASHCARD_SAVE_FAILED: 参考资料标题不能为空".to_string());
        }
        let content_id = match reference.ref_type.as_str() {
            "content" => {
                let id = reference.content_id.ok_or("参考正文编号无效")?;
                let changed = tx.execute(
                    "UPDATE contents SET ref_count = ref_count + 1 WHERE id = ?1 AND (?2 IS NULL OR create_time = ?2)",
                    params![id, reference.content_created_at],
                ).map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "increment ref count", e))?;
                if changed != 1 {
                    return Err("参考正文已删除或身份已变化".into());
                }
                id
            }
            "custom" => crate::database::common::insert_content_record(
                tx,
                reference.custom_content.as_ref().ok_or("参考正文缺失")?,
                reference.contracts.as_ref(),
                reference.count.unwrap_or(0),
                now,
            )?,
            _ => return Err("参考资料类型无效".into()),
        };
        tx.execute(
            "INSERT INTO flashcard_references (card_id, content_id, ref_type, title, create_time, update_time) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![card_id, content_id, reference.ref_type, title, now],
        )
        .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "insert reference", e))?;
        inserted.push(FlashcardReference {
            id: tx.last_insert_rowid(),
            card_id,
            content_id,
            ref_type: reference.ref_type.clone(),
            title: title.to_string(),
            create_time: now,
            update_time: now,
            content: None,
        });
    }
    Ok(inserted)
}

fn update_reference_summary(tx: &Transaction, card_id: i64) -> Result<(), String> {
    let titles: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT title FROM flashcard_references WHERE card_id = ?1 ORDER BY update_time DESC",
            )
            .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "prepare reference summary", e))?;
        let rows = stmt
            .query_map(params![card_id], |row| row.get::<_, String>(0))
            .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "query reference titles", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "parse reference title", e))?
    };
    let summary = titles
        .iter()
        .take(3)
        .cloned()
        .collect::<Vec<_>>()
        .join(" · ");
    tx.execute(
        "UPDATE flashcards SET reference_summary = ?1 WHERE id = ?2",
        params![
            if summary.is_empty() {
                None
            } else {
                Some(summary)
            },
            card_id
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "update reference summary", e))?;
    Ok(())
}

fn validate_card_type(card_type: &str) -> Result<(), String> {
    match card_type {
        "single-choice" | "multiple-choice" | "cloze" | "qa" | "boolean" => Ok(()),
        other => Err(format!("FLASHCARD_INVALID_TYPE: 未知题型 {other}")),
    }
}

#[tauri::command]
pub fn flashcard_create_card(
    app: AppHandle,
    payload: CreateFlashcardPayload,
) -> Result<Flashcard, String> {
    let mut conn = schema::open_active_database(&app)?;
    let card = create_card(&mut conn, payload)?;
    crate::database::common::trigger_reconcile(&app);
    Ok(card)
}

pub(super) fn create_card(
    conn: &mut rusqlite::Connection,
    payload: CreateFlashcardPayload,
) -> Result<Flashcard, String> {
    create_cards(conn, vec![payload])?
        .pop()
        .ok_or_else(|| "FLASHCARD_SAVE_FAILED: 创建结果为空".into())
}

#[tauri::command]
pub fn flashcard_create_cards(
    app: AppHandle,
    cards: Vec<CreateFlashcardPayload>,
    context: Option<FlashcardDatabaseContext>,
) -> Result<Vec<Flashcard>, String> {
    let mut conn = open_flashcard_database(&app, context.as_ref())?;
    let result = create_cards(&mut conn, cards)?;
    crate::database::common::trigger_reconcile(&app);
    Ok(result)
}

pub(super) fn create_cards(
    conn: &mut rusqlite::Connection,
    cards: Vec<CreateFlashcardPayload>,
) -> Result<Vec<Flashcard>, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "begin transaction", e))?;
    let result = cards
        .into_iter()
        .map(|payload| create_card_in_transaction(&tx, payload))
        .collect::<Result<Vec<_>, _>>()?;
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "commit transaction", e))?;
    Ok(result)
}

fn create_card_in_transaction(
    tx: &Transaction<'_>,
    payload: CreateFlashcardPayload,
) -> Result<Flashcard, String> {
    validate_card_type(&payload.card_type)?;
    if !payload.prompt.is_array() {
        return Err("FLASHCARD_SAVE_FAILED: 题干必须是富文本数组".to_string());
    }
    let now = now_millis();
    let detail = payload.detail.clone().unwrap_or_else(empty_paragraph_text);
    // deck 存在性前置校验：FK 约束报错对用户不友好，这里给出明确的错误码
    let deck_exists: bool = tx
        .query_row(
            "SELECT COUNT(1) FROM flashcard_decks WHERE id = ?1",
            params![payload.deck_id],
            |row| row.get::<_, i64>(0),
        )
        .map(|count| count > 0)
        .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "check deck exists", e))?;
    if !deck_exists {
        return Err("FLASHCARD_NOT_FOUND: 归属卡组不存在".to_string());
    }
    tx.execute(
        "INSERT INTO flashcards (\
         deck_id, type, prompt, detail, data, tags, difficulty, \
         due_time, last_review_time, review_count, memory_stability, memory_difficulty, status, \
         reference_summary, create_time, update_time) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, 0, NULL, NULL, 'new', NULL, ?8, ?8)",
        params![
            payload.deck_id,
            payload.card_type,
            serialize_value(&payload.prompt)?,
            serialize_value(&detail)?,
            serialize_value(
                &payload
                    .data
                    .clone()
                    .unwrap_or_else(|| serde_json::json!({}))
            )?,
            serde_json::to_string(&payload.tags.clone().unwrap_or_default())
                .map_err(|e| format!("FLASHCARD_SAVE_FAILED: Failed to serialize tags: {e}"))?,
            payload
                .difficulty
                .clone()
                .unwrap_or_else(|| "standard".into()),
            now
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_SAVE_FAILED", "insert card", e))?;
    let card_id = tx.last_insert_rowid();
    if let Some(references) = &payload.references {
        replace_references(tx, card_id, references)?;
        update_reference_summary(tx, card_id)?;
    }
    query_card_by_id(tx, card_id)?.ok_or_else(|| "FLASHCARD_SAVE_FAILED: 建后读取失败".to_string())
}

#[tauri::command]
pub fn flashcard_update_card(
    app: AppHandle,
    payload: UpdateFlashcardPayload,
    context: Option<FlashcardDatabaseContext>,
) -> Result<Flashcard, String> {
    let mut conn = open_flashcard_database(&app, context.as_ref())?;
    let card = update_card(&mut conn, payload)?;
    crate::database::common::trigger_reconcile(&app);
    Ok(card)
}

pub(crate) fn update_card(
    conn: &mut rusqlite::Connection,
    payload: UpdateFlashcardPayload,
) -> Result<Flashcard, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "begin transaction", e))?;
    let existing = query_card_by_id(&tx, payload.id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 卡片不存在".to_string())?;
    let card_type = payload.card_type.unwrap_or(existing.card_type);
    validate_card_type(&card_type)?;
    // 与 create 一致：非数组 prompt/detail 直接拒绝，不静默沿用旧值吞掉编辑
    let prompt = match payload.prompt {
        Some(value) if value.is_array() => serialize_value(&value)?,
        Some(_) => return Err("FLASHCARD_SAVE_FAILED: 题干必须是富文本数组".to_string()),
        None => serialize_value(&existing.prompt)?,
    };
    let detail = match payload.detail {
        Some(value) if value.is_array() => serialize_value(&value)?,
        Some(_) => return Err("FLASHCARD_SAVE_FAILED: 背面补充必须是富文本数组".to_string()),
        None => serialize_value(&existing.detail)?,
    };
    // 内容编辑保留库内现有学习步与遗忘次数，防止覆盖并发复习进度
    let mut existing_srs = extract_card_srs(&existing.data);
    let mut next_status = match payload.status {
        Some(ref s) => match s.as_str() {
            "new" | "learning" | "review" | "suspended" => s.clone(),
            other => return Err(format!("FLASHCARD_INVALID_STATUS: 未知状态 {other}")),
        },
        None => existing.status.clone(),
    };
    if next_status == "suspended" && existing.status != "suspended" {
        existing_srs.suspended_status = Some(existing.status.clone());
        existing_srs.suspension_token = Some(uuid::Uuid::new_v4().to_string());
    } else if payload.status.is_some() && next_status != "suspended" {
        if existing.status != "suspended"
            || existing_srs.suspension_token != payload.suspension_token
        {
            return Err("FLASHCARD_UNDO_STALE: 暂停状态已变化，无法恢复".into());
        }
        existing_srs.suspension_token = None;
        if let Some(previous_status) = existing_srs.suspended_status.take() {
            next_status = previous_status;
        }
    }
    if next_status != existing.status {
        existing_srs.reset_token = None;
    }
    let data = serialize_value(&with_card_srs(
        &payload.data.unwrap_or(existing.data),
        &existing_srs,
    ))?;
    let tags = serde_json::to_string(&payload.tags.unwrap_or(existing.tags))
        .map_err(|e| format!("FLASHCARD_SAVE_FAILED: Failed to serialize tags: {e}"))?;
    let next_deck_id = payload.deck_id.unwrap_or(existing.deck_id);
    let now = now_millis();
    // 换组时校验目标卡组存在（对齐 create 的孤儿卡防护）
    if next_deck_id != existing.deck_id {
        let deck_exists: bool = tx
            .query_row(
                "SELECT COUNT(1) FROM flashcard_decks WHERE id = ?1",
                params![next_deck_id],
                |row| row.get::<_, i64>(0),
            )
            .map(|count| count > 0)
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "check deck exists", e))?;
        if !deck_exists {
            return Err("FLASHCARD_NOT_FOUND: 目标卡组不存在".to_string());
        }
    }
    let changed = tx
        .execute(
            // status 仅在显式暂停/恢复时变更；due_time/memory_* 不触碰
            "UPDATE flashcards SET \
             deck_id = ?1, type = ?2, prompt = ?3, detail = ?4, data = ?5, tags = ?6, \
             difficulty = ?7, status = ?8, update_time = ?9 \
             WHERE id = ?10",
            params![
                next_deck_id,
                card_type,
                prompt,
                detail,
                data,
                tags,
                payload.difficulty.unwrap_or(existing.difficulty),
                next_status,
                now,
                payload.id
            ],
        )
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "update card", e))?;
    if changed == 0 {
        return Err("FLASHCARD_NOT_FOUND: 卡片不存在".to_string());
    }
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "commit transaction", e))?;
    query_card_by_id(&conn, payload.id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 更新后读取失败".to_string())
}

#[tauri::command]
pub fn flashcard_delete_card(
    app: AppHandle,
    payload: DeleteFlashcardPayload,
    context: Option<FlashcardDatabaseContext>,
) -> Result<i64, String> {
    let mut conn = open_flashcard_database(&app, context.as_ref())?;
    let tx = conn
        .transaction()
        .map_err(|e| format_db_error("FLASHCARD_DELETE_FAILED", "begin transaction", e))?;
    release_references(&tx, ReferenceScope::Card(payload.id))?;
    tx.execute(
        "DELETE FROM flashcard_reviews WHERE card_id = ?1",
        params![payload.id],
    )
    .map_err(|e| format_db_error("FLASHCARD_DELETE_FAILED", "delete reviews", e))?;
    let changed = tx
        .execute("DELETE FROM flashcards WHERE id = ?1", params![payload.id])
        .map_err(|e| format_db_error("FLASHCARD_DELETE_FAILED", "delete card", e))?;
    if changed == 0 {
        return Err("FLASHCARD_NOT_FOUND: 卡片不存在".to_string());
    }
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_DELETE_FAILED", "commit transaction", e))?;
    crate::database::common::trigger_reconcile(&app);
    Ok(payload.id)
}

#[tauri::command]
pub fn flashcard_reset_card_progress(
    app: AppHandle,
    payload: ResetFlashcardProgressPayload,
) -> Result<FlashcardResetProgressResult, String> {
    let mut conn = schema::open_active_database(&app)?;
    reset_card_progress(&mut conn, payload.id)
}

pub(crate) fn reset_card_progress(
    conn: &mut rusqlite::Connection,
    id: i64,
) -> Result<FlashcardResetProgressResult, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "begin transaction", e))?;
    let existing =
        query_card_by_id(&tx, id)?.ok_or_else(|| "FLASHCARD_NOT_FOUND: 卡片不存在".to_string())?;
    let previous = FlashcardProgressSnapshot {
        reset_token: uuid::Uuid::new_v4().to_string(),
        card_id: existing.id,
        memory_stability: existing.memory_stability,
        memory_difficulty: existing.memory_difficulty,
        due_time: existing.due_time,
        last_review_time: existing.last_review_time,
        review_count: existing.review_count,
        status: existing.status.clone(),
        srs: extract_card_srs(&existing.data),
    };
    let now = now_millis();
    let next_data = serialize_value(&with_card_srs(
        &existing.data,
        &FlashcardSrsState {
            reset_token: Some(previous.reset_token.clone()),
            ..FlashcardSrsState::default()
        },
    ))?;
    tx.execute(
        "UPDATE flashcards SET \
         due_time = ?1, last_review_time = NULL, review_count = 0, \
         memory_stability = NULL, memory_difficulty = NULL, status = 'new', \
         data = ?2, update_time = ?1 \
         WHERE id = ?3",
        params![now, next_data, id],
    )
    .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "reset card progress", e))?;
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "commit transaction", e))?;
    let card = query_card_by_id(&conn, id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 重置后读取失败".to_string())?;
    Ok(FlashcardResetProgressResult { card, previous })
}

#[tauri::command]
pub fn flashcard_restore_card_progress(
    app: AppHandle,
    payload: FlashcardProgressSnapshot,
) -> Result<Flashcard, String> {
    let mut conn = schema::open_active_database(&app)?;
    restore_card_progress(&mut conn, payload)
}

pub(crate) fn restore_card_progress(
    conn: &mut rusqlite::Connection,
    payload: FlashcardProgressSnapshot,
) -> Result<Flashcard, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "begin transaction", e))?;
    let existing = query_card_by_id(&tx, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 卡片不存在".to_string())?;
    if extract_card_srs(&existing.data).reset_token.as_deref() != Some(payload.reset_token.as_str())
        || existing.status != "new"
        || existing.review_count != 0
        || existing.last_review_time.is_some()
    {
        return Err("FLASHCARD_UNDO_STALE: 卡片进度已变化，无法撤销重置".into());
    }
    let next_data = serialize_value(&with_card_srs(&existing.data, &payload.srs))?;
    tx.execute(
        "UPDATE flashcards SET \
         due_time = ?1, last_review_time = ?2, review_count = ?3, \
         memory_stability = ?4, memory_difficulty = ?5, status = ?6, \
         data = ?7, update_time = ?8 \
         WHERE id = ?9",
        params![
            payload.due_time,
            payload.last_review_time,
            payload.review_count,
            payload.memory_stability,
            payload.memory_difficulty,
            payload.status,
            next_data,
            now_millis(),
            payload.card_id
        ],
    )
    .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "restore card progress", e))?;
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "commit transaction", e))?;
    query_card_by_id(&conn, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 恢复后读取失败".to_string())
}

#[tauri::command]
pub fn flashcard_bury_card(
    app: AppHandle,
    payload: BuryFlashcardPayload,
) -> Result<FlashcardBuryResult, String> {
    let mut conn = schema::open_active_database(&app)?;
    bury_card(&mut conn, payload)
}

fn bury_card(
    conn: &mut rusqlite::Connection,
    payload: BuryFlashcardPayload,
) -> Result<FlashcardBuryResult, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "begin transaction", e))?;
    let existing = query_card_by_id(&tx, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 卡片不存在".to_string())?;
    let mut srs = extract_card_srs(&existing.data);
    let previous_buried_until = srs.buried_until;
    srs.buried_until = payload.buried_until.filter(|&v| v > 0);
    srs.reset_token = None;
    let next_data = serialize_value(&with_card_srs(&existing.data, &srs))?;
    tx.execute(
        "UPDATE flashcards SET data = ?1, update_time = ?2 WHERE id = ?3",
        params![next_data, now_millis(), payload.card_id],
    )
    .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "bury card", e))?;
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "commit transaction", e))?;
    let card = query_card_by_id(&conn, payload.card_id)?
        .ok_or_else(|| "FLASHCARD_NOT_FOUND: 搁置后读取失败".to_string())?;
    Ok(FlashcardBuryResult {
        card,
        previous_buried_until,
    })
}

#[tauri::command]
pub fn flashcard_unbury_cards(
    app: AppHandle,
    payload: UnburyFlashcardsPayload,
) -> Result<i64, String> {
    let mut conn = schema::open_active_database(&app)?;
    unbury_cards(&mut conn, payload)
}

fn unbury_cards(
    conn: &mut rusqlite::Connection,
    payload: UnburyFlashcardsPayload,
) -> Result<i64, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "begin transaction", e))?;
    let rows: Vec<(i64, String)> = if let Some(card_ids) = payload.card_ids {
        if card_ids.is_empty() {
            return Ok(0);
        }
        let ids_json = serde_json::to_string(&card_ids)
            .map_err(|e| format!("FLASHCARD_UPDATE_FAILED: {e}"))?;
        let mut stmt = tx
            .prepare(
                "SELECT id, data FROM flashcards WHERE id IN (SELECT value FROM json_each(?1))",
            )
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "prepare unbury", e))?;
        let mapped = stmt
            .query_map(params![ids_json], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "query unbury", e))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "parse unbury", e))?
    } else if let Some(deck_ids) = payload.deck_ids {
        if deck_ids.is_empty() {
            return Ok(0);
        }
        let ids_json = serde_json::to_string(&deck_ids)
            .map_err(|e| format!("FLASHCARD_UPDATE_FAILED: {e}"))?;
        let mut stmt = tx
            .prepare("SELECT id, data FROM flashcards WHERE deck_id IN (SELECT value FROM json_each(?1))")
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "prepare unbury deck", e))?;
        let mapped = stmt
            .query_map(params![ids_json], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "query unbury deck", e))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "parse unbury deck", e))?
    } else {
        let mut stmt = tx
            .prepare("SELECT id, data FROM flashcards WHERE json_extract(data, '$.srs.buriedUntil') IS NOT NULL")
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "prepare unbury all", e))?;
        let mapped = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "query unbury all", e))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "parse unbury all", e))?
    };
    let now = now_millis();
    let mut changed = 0i64;
    for (id, data_raw) in rows {
        let parsed =
            serde_json::from_str::<serde_json::Value>(&data_raw).unwrap_or(serde_json::Value::Null);
        let mut srs = extract_card_srs(&parsed);
        if srs.buried_until.is_none() {
            continue;
        }
        srs.buried_until = None;
        srs.reset_token = None;
        let next_data = serialize_value(&with_card_srs(&parsed, &srs))?;
        tx.execute(
            "UPDATE flashcards SET data = ?1, update_time = ?2 WHERE id = ?3",
            params![next_data, now, id],
        )
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "unbury card", e))?;
        changed += 1;
    }
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "commit transaction", e))?;
    Ok(changed)
}

#[tauri::command]
pub fn flashcard_reschedule_cards(
    app: AppHandle,
    payload: RescheduleFlashcardsPayload,
) -> Result<FlashcardRescheduleResult, String> {
    let mut conn = schema::open_active_database(&app)?;
    reschedule_cards(&mut conn, payload)
}

fn reschedule_cards(
    conn: &mut rusqlite::Connection,
    payload: RescheduleFlashcardsPayload,
) -> Result<FlashcardRescheduleResult, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "begin transaction", e))?;
    let days = payload.days.clamp(0, 3650);
    let sync_stability = payload.sync_stability.unwrap_or(false);
    let now = now_millis();
    let mut seen = std::collections::HashSet::new();
    let mut previous = Vec::new();
    let mut updated_ids = Vec::new();

    for card_id in payload.card_ids {
        if card_id <= 0 || !seen.insert(card_id) {
            continue;
        }
        let Some(existing) = query_card_by_id(&tx, card_id)? else {
            continue;
        };
        let prev_srs = extract_card_srs(&existing.data);
        let token = uuid::Uuid::new_v4().to_string();
        previous.push(FlashcardProgressSnapshot {
            reset_token: token.clone(),
            card_id: existing.id,
            memory_stability: existing.memory_stability,
            memory_difficulty: existing.memory_difficulty,
            due_time: existing.due_time,
            last_review_time: existing.last_review_time,
            review_count: existing.review_count,
            status: existing.status.clone(),
            srs: prev_srs.clone(),
        });

        let config = resolve_deck_schedule(&tx, existing.deck_id)?;
        let (due_time, next_status, next_stability, next_difficulty) = if days == 0 {
            let st = if existing.status == "suspended" {
                "suspended".to_string()
            } else if existing.review_count > 0 || existing.memory_stability.is_some() {
                "review".to_string()
            } else {
                "new".to_string()
            };
            (
                now,
                st,
                existing.memory_stability,
                existing.memory_difficulty,
            )
        } else {
            let due = align_due_to_study_day(now, days as u64, config.day_cutoff_hour);
            let st = if existing.status == "suspended" {
                "suspended".to_string()
            } else {
                "review".to_string()
            };
            let stab = if sync_stability {
                Some(days as f64)
            } else {
                existing.memory_stability
            };
            let diff = if sync_stability && existing.memory_difficulty.is_none() {
                Some(5.0)
            } else {
                existing.memory_difficulty
            };
            (due, st, stab, diff)
        };

        let mut next_srs = prev_srs;
        next_srs.learning = None;
        next_srs.buried_until = None;
        next_srs.reset_token = Some(token);
        let next_data = serialize_value(&with_card_srs(&existing.data, &next_srs))?;
        tx.execute(
            "UPDATE flashcards SET \
             due_time = ?1, memory_stability = ?2, memory_difficulty = ?3, status = ?4, \
             data = ?5, update_time = ?6 WHERE id = ?7",
            params![
                due_time,
                next_stability,
                next_difficulty,
                next_status,
                next_data,
                now,
                card_id
            ],
        )
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "reschedule card", e))?;
        updated_ids.push(card_id);
    }
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "commit transaction", e))?;
    let mut cards = Vec::with_capacity(updated_ids.len());
    for id in updated_ids {
        if let Some(card) = query_card_by_id(&conn, id)? {
            cards.push(card);
        }
    }
    Ok(FlashcardRescheduleResult { cards, previous })
}

#[tauri::command]
pub fn flashcard_restore_rescheduled(
    app: AppHandle,
    payload: RestoreRescheduledPayload,
) -> Result<Vec<Flashcard>, String> {
    let mut conn = schema::open_active_database(&app)?;
    restore_rescheduled(&mut conn, payload)
}

fn restore_rescheduled(
    conn: &mut rusqlite::Connection,
    payload: RestoreRescheduledPayload,
) -> Result<Vec<Flashcard>, String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "begin transaction", e))?;
    let now = now_millis();
    let mut restored_ids = Vec::new();
    for snap in payload.snapshots {
        let Some(existing) = query_card_by_id(&tx, snap.card_id)? else {
            continue;
        };
        if extract_card_srs(&existing.data).reset_token.as_deref()
            != Some(snap.reset_token.as_str())
        {
            continue;
        }
        let next_data = serialize_value(&with_card_srs(&existing.data, &snap.srs))?;
        tx.execute(
            "UPDATE flashcards SET \
             due_time = ?1, last_review_time = ?2, review_count = ?3, \
             memory_stability = ?4, memory_difficulty = ?5, status = ?6, \
             data = ?7, update_time = ?8 WHERE id = ?9",
            params![
                snap.due_time,
                snap.last_review_time,
                snap.review_count,
                snap.memory_stability,
                snap.memory_difficulty,
                snap.status,
                next_data,
                now,
                snap.card_id
            ],
        )
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "restore rescheduled card", e))?;
        restored_ids.push(snap.card_id);
    }
    tx.commit()
        .map_err(|e| format_db_error("FLASHCARD_UPDATE_FAILED", "commit transaction", e))?;
    let mut cards = Vec::with_capacity(restored_ids.len());
    for id in restored_ids {
        if let Some(card) = query_card_by_id(&conn, id)? {
            cards.push(card);
        }
    }
    Ok(cards)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn database() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        conn.execute(
            "INSERT INTO flashcard_decks (id,name,create_time,update_time) VALUES (1,'test',0,0)",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO flashcards (id,deck_id,type,prompt,data,due_time,create_time,update_time,status,review_count) VALUES (1,1,'qa','[]','{}',0,0,0,'review',3)", []).unwrap();
        conn
    }

    #[test]
    fn empty_unbury_scope_keeps_other_cards_buried() {
        let mut conn = database();
        let buried = bury_card(
            &mut conn,
            serde_json::from_value(json!({"cardId":1,"buriedUntil":now_millis()+3600000})).unwrap(),
        )
        .unwrap()
        .card;
        for payload in [json!({"cardIds":[]}), json!({"deckIds":[]})] {
            assert_eq!(
                unbury_cards(&mut conn, serde_json::from_value(payload).unwrap()).unwrap(),
                0
            );
            assert_eq!(query_card_by_id(&conn, 1).unwrap().unwrap(), buried);
        }
        assert_eq!(
            unbury_cards(&mut conn, serde_json::from_value(json!({})).unwrap()).unwrap(),
            1
        );
    }

    #[test]
    fn reschedule_undo_cannot_overwrite_later_suspension_or_bury() {
        let mut conn = database();
        for suspend in [true, false] {
            let changed = reschedule_cards(
                &mut conn,
                serde_json::from_value(json!({"cardIds":[1],"days":7})).unwrap(),
            )
            .unwrap();
            if suspend {
                update_card(
                    &mut conn,
                    serde_json::from_value(json!({"id":1,"status":"suspended"})).unwrap(),
                )
                .unwrap();
            } else {
                bury_card(
                    &mut conn,
                    serde_json::from_value(json!({"cardId":1,"buriedUntil":now_millis()+3600000}))
                        .unwrap(),
                )
                .unwrap();
            }
            let before = query_card_by_id(&conn, 1).unwrap().unwrap();
            let restored = restore_rescheduled(
                &mut conn,
                serde_json::from_value(json!({"snapshots":changed.previous})).unwrap(),
            )
            .unwrap();
            assert!(restored.is_empty());
            assert_eq!(query_card_by_id(&conn, 1).unwrap().unwrap(), before);
        }
    }

    #[test]
    fn reset_receipts_are_single_use_and_cannot_overwrite_newer_progress() {
        let mut conn = database();
        let first = reset_card_progress(&mut conn, 1).unwrap();
        let second = reset_card_progress(&mut conn, 1).unwrap();
        assert!(restore_card_progress(&mut conn, first.previous).is_err());
        let restored = restore_card_progress(&mut conn, second.previous.clone()).unwrap();
        assert_eq!(restored.status, "new");
        assert!(restore_card_progress(&mut conn, second.previous).is_err());
        let reset = reset_card_progress(&mut conn, 1).unwrap();
        conn.execute("UPDATE flashcards SET status='learning',review_count=1,last_review_time=123,data=?1 WHERE id=1",
            params![json!({"srs":{"learning":{"kind":"new","stepIndex":1},"lapses":0}}).to_string()]).unwrap();
        assert!(restore_card_progress(&mut conn, reset.previous).is_err());
        let card = query_card_by_id(&conn, 1).unwrap().unwrap();
        assert_eq!(card.last_review_time, Some(123));
        assert_eq!(card.review_count, 1);
    }

    #[test]
    fn suspend_and_edit_preserve_original_status_and_current_srs() {
        let mut conn = database();
        conn.execute(
            "UPDATE flashcards SET status='learning',memory_stability=2,data=?1 WHERE id=1",
            params![json!({"srs":{"learning":null,"lapses":2}}).to_string()],
        )
        .unwrap();
        let pause = update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"suspended"})).unwrap(),
        )
        .unwrap();
        assert_eq!(pause.data["srs"]["suspendedStatus"], "learning");
        update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"data":{"answer":"edited","srs":{"lapses":0}}}))
                .unwrap(),
        )
        .unwrap();
        let resume = update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"review","suspensionToken":pause.data["srs"]["suspensionToken"]})).unwrap(),
        )
        .unwrap();
        assert_eq!(resume.status, "learning");
        assert_eq!(resume.data["answer"], "edited");
        assert_eq!(resume.data["srs"]["lapses"], 2);
        assert!(resume.data["srs"].get("suspendedStatus").is_none());
        assert_eq!(resume.memory_stability, Some(2.0));
        assert_eq!(resume.review_count, 3);
    }
    #[test]
    fn suspension_receipts_reject_later_progress_and_later_suspensions() {
        let mut conn = database();
        let pause = update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"suspended"})).unwrap(),
        )
        .unwrap();
        let token = pause.data["srs"]["suspensionToken"].clone();
        assert!(update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"review","suspensionToken":"wrong"}))
                .unwrap()
        )
        .is_err());
        assert_eq!(
            query_card_by_id(&conn, 1).unwrap().unwrap().status,
            "suspended"
        );
        update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"review","suspensionToken":token}))
                .unwrap(),
        )
        .unwrap();
        conn.execute("UPDATE flashcards SET status='learning',review_count=4,last_review_time=123 WHERE id=1",[]).unwrap();
        let before = query_card_by_id(&conn, 1).unwrap().unwrap();
        assert!(update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"review","suspensionToken":token}))
                .unwrap()
        )
        .is_err());
        assert_eq!(
            serde_json::to_value(query_card_by_id(&conn, 1).unwrap().unwrap()).unwrap(),
            serde_json::to_value(before).unwrap()
        );
        let second = update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"suspended"})).unwrap(),
        )
        .unwrap();
        assert_ne!(second.data["srs"]["suspensionToken"], token);
        assert!(update_card(
            &mut conn,
            serde_json::from_value(json!({"id":1,"status":"review","suspensionToken":token}))
                .unwrap()
        )
        .is_err());
        let restored = update_card(&mut conn,serde_json::from_value(json!({"id":1,"status":"review","suspensionToken":second.data["srs"]["suspensionToken"]})).unwrap()).unwrap();
        assert_eq!(restored.status, "learning");
        assert_eq!(restored.review_count, 4);
        assert!(update_card(&mut conn,serde_json::from_value(json!({"id":1,"status":"review","suspensionToken":second.data["srs"]["suspensionToken"]})).unwrap()).is_err());
    }
}
