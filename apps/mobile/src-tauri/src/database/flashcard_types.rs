use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardDatabaseContext {
    pub database: String,
    pub generation: String,
}

// ── 领域类型（serde camelCase，与前端 types.ts / 桌面端 types/flashcard.ts 一致）──
// prompt/detail/data 均为 Slate JSON，Rust 侧只透传不解析（判分在前端 reviewFlow.ts）。

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardDeckStats {
    pub total_cards: i64,
    pub due_cards: i64,
    pub new_cards: i64,
    pub learning_cards: i64,
    pub last_review_time: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardDeck {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub cover_color: String,
    pub emoji: String,
    pub sort_order: i64,
    pub meta: Option<Value>,
    pub create_time: i64,
    pub update_time: i64,
    pub stats: Option<FlashcardDeckStats>,
}

/// 参考资料行带的 contents 快照（LEFT JOIN，原内容被删则为 None）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardReferenceContent {
    pub id: i64,
    pub content: Value,
    pub create_time: i64,
    pub update_time: i64,
    pub count: i64,
    pub ref_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardReference {
    pub id: i64,
    pub card_id: i64,
    pub content_id: i64,
    pub ref_type: String, // content | custom
    pub title: String,
    pub create_time: i64,
    pub update_time: i64,
    pub content: Option<FlashcardReferenceContent>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Flashcard {
    pub id: i64,
    pub deck_id: i64,
    #[serde(rename = "type")]
    pub card_type: String, // single-choice | multiple-choice | cloze | qa | boolean
    pub prompt: Value,
    pub detail: Value,
    pub data: Value,
    pub tags: Vec<String>,
    pub difficulty: String, // foundation | standard | advanced
    pub due_time: i64,
    pub last_review_time: Option<i64>,
    pub review_count: i64,
    /// FSRS 记忆状态（稳定性/难度），None = 新卡未学
    pub memory_stability: Option<f64>,
    pub memory_difficulty: Option<f64>,
    pub status: String, // new | learning | review | suspended
    pub reference_summary: Option<String>,
    pub references: Vec<FlashcardReference>,
    pub create_time: i64,
    pub update_time: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardLearningState {
    pub kind: String, // "new" | "relearn"
    pub step_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardSrsState {
    pub learning: Option<FlashcardLearningState>,
    #[serde(default)]
    pub lapses: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buried_until: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suspended_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suspension_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardScheduleConfig {
    pub daily_new_limit: i64,
    pub daily_review_limit: i64,
    pub queue_order: String,
    pub day_cutoff_hour: i64,
    pub learning_steps_minutes: Vec<i64>,
    pub relearn_steps_minutes: Vec<i64>,
    pub desired_retention: f64,
    pub enable_fuzz: bool,
    pub max_interval_days: i64,
    pub learn_ahead_minutes: i64,
    #[serde(default = "default_leech_threshold")]
    pub leech_threshold: u32,
    #[serde(default = "default_leech_action")]
    pub leech_action: String,
    #[serde(default = "default_bury_siblings")]
    pub bury_siblings: bool,
    #[serde(default)]
    pub tts_auto_play_front: bool,
    #[serde(default)]
    pub tts_auto_play_back: bool,
    #[serde(default = "default_tts_rate")]
    pub tts_rate: f64,
}

fn default_leech_threshold() -> u32 {
    8
}

fn default_leech_action() -> String {
    "tag".into()
}

fn default_bury_siblings() -> bool {
    true
}

fn default_tts_rate() -> f64 {
    1.0
}

impl Default for FlashcardScheduleConfig {
    fn default() -> Self {
        Self {
            daily_new_limit: 20,
            daily_review_limit: 200,
            queue_order: "review-first".into(),
            day_cutoff_hour: 4,
            learning_steps_minutes: vec![1, 10],
            relearn_steps_minutes: vec![10],
            desired_retention: 0.9,
            enable_fuzz: true,
            max_interval_days: 365,
            learn_ahead_minutes: 20,
            leech_threshold: 8,
            leech_action: "tag".into(),
            bury_siblings: true,
            tts_auto_play_front: false,
            tts_auto_play_back: false,
            tts_rate: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardTodayUsage {
    pub day_start_ms: i64,
    pub next_day_start_ms: i64,
    pub total_new_studied: i64,
    pub total_reviewed: i64,
    pub new_by_deck: std::collections::HashMap<i64, i64>,
    pub reviewed_by_deck: std::collections::HashMap<i64, i64>,
    pub new_by_subtree: std::collections::HashMap<i64, i64>,
    pub reviewed_by_subtree: std::collections::HashMap<i64, i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardUndoPrevious {
    pub memory_stability: Option<f64>,
    pub memory_difficulty: Option<f64>,
    pub due_time: i64,
    pub last_review_time: Option<i64>,
    pub review_count: i64,
    pub status: String,
    pub srs: Option<FlashcardSrsState>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BuriedSiblingUndo {
    pub card_id: i64,
    pub previous_buried_until: Option<i64>,
    #[serde(default)]
    pub applied_buried_until: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardUndoReviewPayload {
    pub card_id: i64,
    pub review_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leech_auto_suspended: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buried_siblings: Option<Vec<BuriedSiblingUndo>>,
    pub previous: FlashcardUndoPrevious,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardReviewResult {
    #[serde(flatten)]
    pub card: Flashcard,
    pub undo: FlashcardUndoReviewPayload,
    pub is_in_session_step: bool,
    pub leech_triggered: bool,
    pub leech_auto_suspended: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub buried_sibling_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardUndoReviewResult {
    pub card: Flashcard,
    pub siblings: Vec<Flashcard>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardBuryResult {
    pub card: Flashcard,
    pub previous_buried_until: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardRescheduleResult {
    pub cards: Vec<Flashcard>,
    pub previous: Vec<FlashcardProgressSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RetentionBucket {
    pub pass: i64,
    pub fail: i64,
    pub total: i64,
    pub rate: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RetentionWindowStats {
    pub young: RetentionBucket,
    pub mature: RetentionBucket,
    pub total: RetentionBucket,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardRetentionStats {
    #[serde(rename = "7d")]
    pub d7: RetentionWindowStats,
    #[serde(rename = "30d")]
    pub d30: RetentionWindowStats,
    pub all: RetentionWindowStats,
    pub recent_wrong_card_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardProgressSnapshot {
    pub reset_token: String,
    pub card_id: i64,
    pub memory_stability: Option<f64>,
    pub memory_difficulty: Option<f64>,
    pub due_time: i64,
    pub last_review_time: Option<i64>,
    pub review_count: i64,
    pub status: String,
    pub srs: FlashcardSrsState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardResetProgressResult {
    pub card: Flashcard,
    pub previous: FlashcardProgressSnapshot,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardPlanCard {
    pub id: i64,
    pub deck_id: i64,
    pub status: String,
    pub due_time: i64,
    pub memory_stability: Option<f64>,
    pub create_time: i64,
    pub tags: Vec<String>,
    pub difficulty: String,
    pub data: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardCardsPayload {
    pub card_ids: Vec<i64>,
}

// ── payload ──

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFlashcardDeckPayload {
    pub name: String,
    pub description: Option<String>,
    pub cover_color: Option<String>,
    pub emoji: Option<String>,
    pub sort_order: Option<i64>,
    pub meta: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFlashcardDeckPayload {
    pub id: i64,
    pub name: Option<String>,
    pub description: Option<String>,
    pub cover_color: Option<String>,
    pub emoji: Option<String>,
    pub sort_order: Option<i64>,
    #[serde(default, deserialize_with = "deserialize_meta_patch")]
    pub meta: Option<Option<Value>>,
}

fn deserialize_meta_patch<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Option<Value>>, D::Error> {
    Option::<Value>::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFlashcardDeckPayload {
    pub id: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListFlashcardsPayload {
    pub deck_id: Option<i64>,
    pub deck_ids: Option<Vec<i64>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetFlashcardPayload {
    pub id: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardReferenceInput {
    pub ref_type: String,
    pub content_id: Option<i64>,
    pub content_created_at: Option<i64>,
    pub custom_content: Option<Value>,
    pub contracts: Option<Value>,
    pub count: Option<i64>,
    pub title: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFlashcardPayload {
    pub deck_id: i64,
    #[serde(rename = "type")]
    pub card_type: String,
    pub prompt: Value,
    pub detail: Option<Value>,
    pub data: Option<Value>,
    pub tags: Option<Vec<String>>,
    pub difficulty: Option<String>,
    pub references: Option<Vec<FlashcardReferenceInput>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFlashcardPayload {
    pub id: i64,
    pub deck_id: Option<i64>,
    #[serde(rename = "type")]
    pub card_type: Option<String>,
    pub prompt: Option<Value>,
    pub detail: Option<Value>,
    pub data: Option<Value>,
    pub tags: Option<Vec<String>>,
    pub difficulty: Option<String>,
    pub status: Option<String>,
    pub suspension_token: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFlashcardPayload {
    pub id: i64,
}

/// 单日复习统计（day_start 由前端按本地时区计算，避免 UTC 切日偏移）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardReviewDayStats {
    pub day_start: i64,
    pub count: i64,
    pub easy: i64,
    pub normal: i64,
    pub struggle: i64,
    pub hard: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardReviewStatsPayload {
    pub day_starts: Vec<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitFlashcardReviewPayload {
    pub card_id: i64,
    #[allow(dead_code)]
    pub deck_id: i64,
    pub rating: String, // easy | normal | struggle | hard
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardTodayUsagePayload {
    pub now_ms: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetFlashcardProgressPayload {
    pub id: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuryFlashcardPayload {
    pub card_id: i64,
    pub buried_until: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnburyFlashcardsPayload {
    pub card_ids: Option<Vec<i64>>,
    pub deck_ids: Option<Vec<i64>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RescheduleFlashcardsPayload {
    pub card_ids: Vec<i64>,
    pub days: i64,
    pub sync_stability: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreRescheduledPayload {
    pub snapshots: Vec<FlashcardProgressSnapshot>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetentionStatsPayload {
    pub deck_ids: Option<Vec<i64>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSiblingsPayload {
    pub sibling_group_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosisPayload {
    pub deck_id: Option<i64>,
    pub window_days: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardDiagnosisLeechItem {
    pub id: i64,
    pub deck_id: i64,
    pub deck_name: String,
    #[serde(rename = "type")]
    pub card_type: String,
    pub prompt_preview: String,
    pub lapses: u32,
    pub review_count: i64,
    pub stability: Option<f64>,
    pub status: String,
    pub tags: Vec<String>,
    pub source_anchor: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardDiagnosisRecentWrongItem {
    pub id: i64,
    pub deck_id: i64,
    pub deck_name: String,
    pub prompt_preview: String,
    pub wrong_count: i64,
    pub lapses: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardDiagnosisWeakTag {
    pub tag: String,
    pub wrong_count: i64,
    pub leech_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlashcardDiagnosisReport {
    pub scope_deck_id: Option<i64>,
    pub scope_deck_name: Option<String>,
    pub window_days: i64,
    pub target_retention: f64,
    pub retention: FlashcardRetentionStats,
    pub leech_threshold: u32,
    pub leeches: Vec<FlashcardDiagnosisLeechItem>,
    pub recent_wrong_card_ids: Vec<i64>,
    pub recent_wrong_cards: Vec<FlashcardDiagnosisRecentWrongItem>,
    pub weak_tags: Vec<FlashcardDiagnosisWeakTag>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn deck_meta_patch_distinguishes_omitted_null_and_value() {
        let omitted: UpdateFlashcardDeckPayload = serde_json::from_value(json!({"id":1})).unwrap();
        let cleared: UpdateFlashcardDeckPayload =
            serde_json::from_value(json!({"id":1,"meta":null})).unwrap();
        let updated: UpdateFlashcardDeckPayload =
            serde_json::from_value(json!({"id":1,"meta":{"schedule":{"dailyNewLimit":0}}}))
                .unwrap();
        assert_eq!(omitted.meta, None);
        assert_eq!(cleared.meta, Some(None));
        assert_eq!(
            updated.meta,
            Some(Some(json!({"schedule":{"dailyNewLimit":0}})))
        );
    }
}
