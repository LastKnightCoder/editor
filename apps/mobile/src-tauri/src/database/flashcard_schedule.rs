// FSRS-6 双精度计算与桌面 ts-fsrs 使用相同舍入顺序，避免 f32 误差跨越日级决策边界。
// 原始 FSRS crate 保留为测试参考，两端契约由共享 fixture 对账。

use chrono::{Days, Duration, Local, NaiveDate, TimeZone};
#[cfg(test)]
use fsrs::{MemoryState, FSRS};

use super::flashcard_types::{FlashcardLearningState, FlashcardScheduleConfig, FlashcardSrsState};

/// 与 fsrs-rs DEFAULT_PARAMETERS（FSRS-6，21 参数）逐值一致，锁定跨端基线
pub(crate) const FSRS_WEIGHTS: [f64; 21] = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];

#[cfg(test)]
pub(crate) const DESIRED_RETENTION: f32 = 0.9;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const MINUTE_MS: i64 = 60 * 1000;

#[cfg(test)]
pub(crate) struct NextSchedule {
    pub stability: f64,
    pub difficulty: f64,
    pub due_ms: i64,
    pub interval_ms: i64,
    pub status: &'static str,
}

pub(crate) struct PlannedSchedule {
    pub stability: f64,
    pub difficulty: f64,
    pub due_ms: i64,
    pub interval_ms: i64,
    pub status: &'static str,
    pub srs: FlashcardSrsState,
    pub is_in_session_step: bool,
}

/// 评分四档 → FSRS 评分（1=Again 忘记 / 2=Hard 模糊 / 3=Good 记得 / 4=Easy 轻松）
fn rating_grade(rating: &str) -> Option<u32> {
    match rating {
        "hard" => Some(1),
        "struggle" => Some(2),
        "normal" => Some(3),
        "easy" => Some(4),
        _ => None,
    }
}

/// 自上次复习经过的整天数（不足一天按 0，走 FSRS 短期分支）；饱和截断防极端脏数据回绕
pub(crate) fn elapsed_days(last_review_ms: Option<i64>, now_ms: i64) -> u32 {
    match last_review_ms {
        Some(t) => (((now_ms - t).max(0) / DAY_MS).min(u32::MAX as i64)) as u32,
        None => 0,
    }
}

/// 由当前记忆状态推下一次复习安排（纯 FSRS-6 基准，用于 fixture 跨端对拍）。
#[cfg(test)]
pub(crate) fn calculate_schedule(
    memory_stability: Option<f64>,
    memory_difficulty: Option<f64>,
    last_review_ms: Option<i64>,
    rating: &str,
    now_ms: i64,
) -> Option<NextSchedule> {
    let grade = rating_grade(rating)?;
    let current = match (memory_stability, memory_difficulty) {
        // schema 中两列同写同清，只有 stability 单独出现视为脏数据，按新卡重学
        (Some(s), Some(d)) => Some(MemoryState {
            stability: s as f32,
            difficulty: d as f32,
        }),
        _ => None,
    };
    let fsrs = FSRS::new(&FSRS_WEIGHTS.map(|weight| weight as f32)).ok()?;
    let states = fsrs
        .next_states(
            current,
            DESIRED_RETENTION,
            elapsed_days(last_review_ms, now_ms),
        )
        .ok()?;
    let item = match grade {
        1 => &states.again,
        2 => &states.hard,
        3 => &states.good,
        _ => &states.easy,
    };
    // 间隔 ≥1 天为巩固，否则学习中（fsrs-rs 的 interval 为天、可为小数，不取整）；
    // 毫秒换算用 f64，与桌面 ts-fsrs 口径一致避免两端毫秒偏差
    let interval_ms = (item.interval as f64 * DAY_MS as f64).round() as i64;
    let status = if item.interval >= 1.0 {
        "review"
    } else {
        "learning"
    };
    Some(NextSchedule {
        stability: item.memory.stability as f64,
        difficulty: item.memory.difficulty as f64,
        due_ms: now_ms + interval_ms,
        interval_ms,
        status,
    })
}

#[derive(Clone, Copy)]
struct PreciseMemory {
    stability: f64,
    difficulty: f64,
}

fn round_eight(value: f64) -> f64 {
    let scaled = value * 100_000_000.0;
    let floor = scaled.floor();
    (floor + if scaled - floor >= 0.5 { 1.0 } else { 0.0 }) / 100_000_000.0
}

fn normalized_interval_days(days: f64) -> f64 {
    round_eight(days)
}

fn precise_next_state(
    memory: Option<PreciseMemory>,
    elapsed: u32,
    grade: u32,
) -> Option<PreciseMemory> {
    let w = FSRS_WEIGHTS;
    let initial_difficulty = |g: f64| round_eight(w[4] - ((g - 1.0) * w[5]).exp() + 1.0);
    let Some(memory) = memory.filter(|m| m.stability != 0.0 || m.difficulty != 0.0) else {
        return Some(PreciseMemory {
            stability: w[grade as usize - 1].max(0.1),
            difficulty: initial_difficulty(grade as f64).clamp(1.0, 10.0),
        });
    };
    let s = memory.stability;
    let d = memory.difficulty;
    if !s.is_finite() || !d.is_finite() || s < 0.001 || d < 1.0 {
        return None;
    }
    let decay = -w[20];
    let factor = round_eight((decay.powi(-1) * 0.9_f64.ln()).exp() - 1.0);
    let r = round_eight((1.0 + factor * elapsed as f64 / s).powf(decay));
    let stability = if elapsed == 0 {
        let growth = s.powf(-w[19]) * (w[17] * (grade as f64 - 3.0 + w[18])).exp();
        let growth = if grade >= 2 { growth.max(1.0) } else { growth };
        round_eight((s * growth).clamp(0.001, 36500.0))
    } else if grade == 1 {
        let after_fail = round_eight(
            (w[11] * d.powf(-w[12]) * ((s + 1.0).powf(w[13]) - 1.0) * ((1.0 - r) * w[14]).exp())
                .clamp(0.001, 36500.0),
        );
        round_eight(s / (w[17] * w[18]).exp())
            .max(0.001)
            .min(after_fail)
    } else {
        let hard_penalty = if grade == 2 { w[15] } else { 1.0 };
        let easy_bonus = if grade == 4 { w[16] } else { 1.0 };
        round_eight(
            (s * (1.0
                + w[8].exp()
                    * (11.0 - d)
                    * s.powf(-w[9])
                    * (((1.0 - r) * w[10]).exp() - 1.0)
                    * hard_penalty
                    * easy_bonus))
                .clamp(0.001, 36500.0),
        )
    };
    let delta = -w[6] * (grade as f64 - 3.0);
    let next_difficulty = d + round_eight(delta * (10.0 - d) / 9.0);
    let difficulty = round_eight(w[7] * initial_difficulty(4.0) + (1.0 - w[7]) * next_difficulty)
        .clamp(1.0, 10.0);
    Some(PreciseMemory {
        stability,
        difficulty,
    })
}

/// 与 @tau/shared/flashcard-schedule.ts applyDeterministicFuzz 同式（u32 整数哈希）
pub(crate) fn apply_deterministic_fuzz(
    interval_days: f64,
    seed: i32,
    max_interval_days: i64,
) -> f64 {
    let interval_days = normalized_interval_days(interval_days);
    if interval_days < 2.5 {
        return interval_days;
    }
    let max_delta = ((interval_days * 0.05).round() as i64).clamp(1, 7);
    let mut x = (seed as u32) ^ 0x9e37_79b9;
    x = (x ^ (x >> 16)).wrapping_mul(0x85eb_ca6b);
    x = (x ^ (x >> 13)).wrapping_mul(0xc2b2_ae35);
    x ^= x >> 16;
    let span = (max_delta * 2 + 1) as u32;
    let offset = (x % span) as i64 - max_delta;
    let rounded = (interval_days.round() as i64 + offset).max(1);
    rounded.min(max_interval_days) as f64
}

fn fsrs_interval_days(stability: f64, desired_retention: f64) -> f64 {
    if desired_retention == 0.9 {
        return stability;
    }
    let decay = -FSRS_WEIGHTS[20];
    let factor = (0.9_f64.ln() / decay).exp() - 1.0;
    let r = desired_retention.clamp(0.75, 0.97);
    (stability / factor) * (r.powf(1.0 / decay) - 1.0)
}

fn hard_step_minutes(steps: &[i64], step_index: usize) -> i64 {
    let cur = steps
        .get(step_index.min(steps.len().saturating_sub(1)))
        .copied()
        .unwrap_or(10);
    if step_index == 0 && steps.len() == 1 {
        return ((cur as f64) * 1.5).round().max(1.0) as i64;
    }
    if step_index == 0 && steps.len() >= 2 {
        return (((steps[0] + steps[1]) as f64) / 2.0).round().max(1.0) as i64;
    }
    cur
}

fn local_cutoff<Tz: TimeZone>(date: NaiveDate, hour: i64, timezone: &Tz) -> Option<i64> {
    let cutoff = date.and_hms_opt(hour.clamp(0, 12) as u32, 0, 0)?;
    // DST 缺失时刻前移到首个有效分钟；重复时刻取较早一次，与 JS Date 一致。
    (0..=1440).find_map(|minute| {
        timezone
            .from_local_datetime(&(cutoff + Duration::minutes(minute)))
            .earliest()
            .map(|date| date.timestamp_millis())
    })
}

pub(crate) fn study_day_bounds_in<Tz: TimeZone>(
    now_ms: i64,
    hour: i64,
    timezone: &Tz,
) -> Option<(i64, i64)> {
    let date = timezone.timestamp_millis_opt(now_ms).single()?.date_naive();
    let today = local_cutoff(date, hour, timezone)?;
    if now_ms < today {
        Some((
            local_cutoff(date.checked_sub_days(Days::new(1))?, hour, timezone)?,
            today,
        ))
    } else {
        Some((
            today,
            local_cutoff(date.checked_add_days(Days::new(1))?, hour, timezone)?,
        ))
    }
}

pub(crate) fn study_day_bounds(now_ms: i64, hour: i64) -> Option<(i64, i64)> {
    study_day_bounds_in(now_ms, hour, &Local)
}

fn aligned_due_in<Tz: TimeZone>(now_ms: i64, days: u64, hour: i64, timezone: &Tz) -> Option<i64> {
    let (start, _) = study_day_bounds_in(now_ms, hour, timezone)?;
    let date = timezone
        .timestamp_millis_opt(start)
        .single()?
        .date_naive()
        .checked_add_days(Days::new(days))?;
    Some(local_cutoff(date, hour, timezone)?.max(now_ms + MINUTE_MS))
}

pub(crate) fn align_due_to_study_day(now_ms: i64, days: u64, hour: i64) -> i64 {
    aligned_due_in(now_ms, days.max(1), hour, &Local)
        .unwrap_or(now_ms + (days.max(1) as i64) * DAY_MS)
}

fn finalize_day_schedule(
    stability: f64,
    difficulty: f64,
    raw_days: f64,
    now_ms: i64,
    config: &FlashcardScheduleConfig,
    seed: i32,
    lapses: u32,
) -> PlannedSchedule {
    let mut days = normalized_interval_days(raw_days.min(config.max_interval_days as f64));
    if days >= 1.0 {
        if config.enable_fuzz {
            days = apply_deterministic_fuzz(days, seed, config.max_interval_days);
        }
        let whole_days = (days.round() as i64).max(1);
        let interval_ms = (whole_days * DAY_MS).max(DAY_MS);
        let due_ms = aligned_due_in(now_ms, whole_days as u64, config.day_cutoff_hour, &Local)
            .expect("normalized schedule date must be representable");
        return PlannedSchedule {
            stability,
            difficulty,
            due_ms,
            interval_ms,
            status: "review",
            srs: FlashcardSrsState {
                reset_token: None,
                suspended_status: None,
                suspension_token: None,
                buried_until: None,
                learning: None,
                lapses,
            },
            is_in_session_step: false,
        };
    }
    let interval_ms = ((days * DAY_MS as f64).round() as i64).max(MINUTE_MS);
    PlannedSchedule {
        stability,
        difficulty,
        due_ms: now_ms + interval_ms,
        interval_ms,
        status: if days >= 1.0 { "review" } else { "learning" },
        srs: FlashcardSrsState {
            reset_token: None,
            suspended_status: None,
            suspension_token: None,
            buried_until: None,
            learning: None,
            lapses,
        },
        is_in_session_step: false,
    }
}

/// 统一调度（学习步 + FSRS-6 + Fuzz + 日切点对齐），与 @tau/shared/flashcard-schedule.ts 同构
pub(crate) fn calculate_schedule_with_config(
    card_id: i64,
    status: &str,
    review_count: i64,
    memory_stability: Option<f64>,
    memory_difficulty: Option<f64>,
    last_review_ms: Option<i64>,
    srs: &FlashcardSrsState,
    rating: &str,
    now_ms: i64,
    config: &FlashcardScheduleConfig,
) -> Option<PlannedSchedule> {
    let grade = rating_grade(rating)?;
    let current = match (memory_stability, memory_difficulty) {
        (Some(s), Some(d)) => Some(PreciseMemory {
            stability: s,
            difficulty: d,
        }),
        _ => None,
    };
    let elapsed = elapsed_days(last_review_ms, now_ms);
    let seed = ((card_id.wrapping_mul(31))
        .wrapping_add(review_count)
        .wrapping_add(grade as i64)) as i32;

    let is_fresh = status == "new" || current.is_none();
    let active_learning = if is_fresh {
        if !config.learning_steps_minutes.is_empty() {
            Some(FlashcardLearningState {
                kind: "new".into(),
                step_index: 0,
            })
        } else {
            None
        }
    } else {
        srs.learning.clone()
    };

    let pick_item = |mem: Option<PreciseMemory>, delta: u32| -> Option<(f64, f64, f64)> {
        let next = precise_next_state(mem, delta, grade)?;
        Some((
            next.stability,
            next.difficulty,
            fsrs_interval_days(next.stability, config.desired_retention),
        ))
    };

    // 路径 1：新卡学习步
    if let Some(ref lr) = active_learning {
        if lr.kind == "new" && !config.learning_steps_minutes.is_empty() {
            let steps = &config.learning_steps_minutes;
            let (s, d, interval_days) = pick_item(current, elapsed)?;
            if rating == "hard" {
                let interval_ms = steps[0] * MINUTE_MS;
                return Some(PlannedSchedule {
                    stability: s,
                    difficulty: d,
                    due_ms: now_ms + interval_ms,
                    interval_ms,
                    status: "learning",
                    srs: FlashcardSrsState {
                        reset_token: None,
                        suspended_status: None,
                        suspension_token: None,
                        buried_until: None,
                        learning: Some(FlashcardLearningState {
                            kind: "new".into(),
                            step_index: 0,
                        }),
                        lapses: srs.lapses,
                    },
                    is_in_session_step: true,
                });
            }
            if rating == "struggle" {
                let interval_ms = hard_step_minutes(steps, lr.step_index) * MINUTE_MS;
                return Some(PlannedSchedule {
                    stability: s,
                    difficulty: d,
                    due_ms: now_ms + interval_ms,
                    interval_ms,
                    status: "learning",
                    srs: FlashcardSrsState {
                        reset_token: None,
                        suspended_status: None,
                        suspension_token: None,
                        buried_until: None,
                        learning: Some(FlashcardLearningState {
                            kind: "new".into(),
                            step_index: lr.step_index,
                        }),
                        lapses: srs.lapses,
                    },
                    is_in_session_step: true,
                });
            }
            if rating == "normal" {
                let next_step = lr.step_index + 1;
                if next_step < steps.len() {
                    let interval_ms = steps[next_step] * MINUTE_MS;
                    return Some(PlannedSchedule {
                        stability: s,
                        difficulty: d,
                        due_ms: now_ms + interval_ms,
                        interval_ms,
                        status: "learning",
                        srs: FlashcardSrsState {
                            reset_token: None,
                            suspended_status: None,
                            suspension_token: None,
                            buried_until: None,
                            learning: Some(FlashcardLearningState {
                                kind: "new".into(),
                                step_index: next_step,
                            }),
                            lapses: srs.lapses,
                        },
                        is_in_session_step: true,
                    });
                }
                return Some(finalize_day_schedule(
                    s,
                    d,
                    interval_days.max(1.0),
                    now_ms,
                    config,
                    seed,
                    srs.lapses,
                ));
            }
            return Some(finalize_day_schedule(
                s,
                d,
                interval_days.max(1.0),
                now_ms,
                config,
                seed,
                srs.lapses,
            ));
        }

        // 路径 2：遗忘重学步
        if lr.kind == "relearn" && !config.relearn_steps_minutes.is_empty() {
            let steps = &config.relearn_steps_minutes;
            let base = current.unwrap_or(PreciseMemory {
                stability: 1.0,
                difficulty: 5.0,
            });
            let (s, d, _) = pick_item(Some(base), 0)?;
            if rating == "hard" {
                let interval_ms = steps[0] * MINUTE_MS;
                return Some(PlannedSchedule {
                    stability: s,
                    difficulty: d,
                    due_ms: now_ms + interval_ms,
                    interval_ms,
                    status: "learning",
                    srs: FlashcardSrsState {
                        reset_token: None,
                        suspended_status: None,
                        suspension_token: None,
                        buried_until: None,
                        learning: Some(FlashcardLearningState {
                            kind: "relearn".into(),
                            step_index: 0,
                        }),
                        lapses: srs.lapses,
                    },
                    is_in_session_step: true,
                });
            }
            if rating == "struggle" {
                let interval_ms = hard_step_minutes(steps, lr.step_index) * MINUTE_MS;
                return Some(PlannedSchedule {
                    stability: s,
                    difficulty: d,
                    due_ms: now_ms + interval_ms,
                    interval_ms,
                    status: "learning",
                    srs: FlashcardSrsState {
                        reset_token: None,
                        suspended_status: None,
                        suspension_token: None,
                        buried_until: None,
                        learning: Some(FlashcardLearningState {
                            kind: "relearn".into(),
                            step_index: lr.step_index,
                        }),
                        lapses: srs.lapses,
                    },
                    is_in_session_step: true,
                });
            }
            if rating == "normal" {
                let next_step = lr.step_index + 1;
                if next_step < steps.len() {
                    let interval_ms = steps[next_step] * MINUTE_MS;
                    return Some(PlannedSchedule {
                        stability: s,
                        difficulty: d,
                        due_ms: now_ms + interval_ms,
                        interval_ms,
                        status: "learning",
                        srs: FlashcardSrsState {
                            reset_token: None,
                            suspended_status: None,
                            suspension_token: None,
                            buried_until: None,
                            learning: Some(FlashcardLearningState {
                                kind: "relearn".into(),
                                step_index: next_step,
                            }),
                            lapses: srs.lapses,
                        },
                        is_in_session_step: true,
                    });
                }
                let grad_days =
                    fsrs_interval_days(base.stability, config.desired_retention).max(1.0);
                return Some(finalize_day_schedule(
                    base.stability,
                    base.difficulty,
                    grad_days,
                    now_ms,
                    config,
                    seed,
                    srs.lapses,
                ));
            }
            let easy_days = fsrs_interval_days(s, config.desired_retention).max(2.0);
            return Some(finalize_day_schedule(
                s, d, easy_days, now_ms, config, seed, srs.lapses,
            ));
        }
    }

    // 路径 3：巩固卡（或关闭学习步的新卡）常规 FSRS 调度
    let (s, d, interval_days) = pick_item(current, elapsed)?;
    if rating == "hard" && !is_fresh {
        let next_lapses = srs.lapses.saturating_add(1);
        if !config.relearn_steps_minutes.is_empty() {
            let interval_ms = config.relearn_steps_minutes[0] * MINUTE_MS;
            return Some(PlannedSchedule {
                stability: s,
                difficulty: d,
                due_ms: now_ms + interval_ms,
                interval_ms,
                status: "learning",
                srs: FlashcardSrsState {
                    reset_token: None,
                    suspended_status: None,
                    suspension_token: None,
                    buried_until: None,
                    learning: Some(FlashcardLearningState {
                        kind: "relearn".into(),
                        step_index: 0,
                    }),
                    lapses: next_lapses,
                },
                is_in_session_step: true,
            });
        }
        return Some(finalize_day_schedule(
            s,
            d,
            interval_days,
            now_ms,
            config,
            seed,
            next_lapses,
        ));
    }

    Some(finalize_day_schedule(
        s,
        d,
        interval_days,
        now_ms,
        config,
        seed,
        srs.lapses,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn day_alignment_follows_local_calendar_across_dst() {
        let tz = chrono_tz::America::New_York;
        for (month, day, next_month, next_day) in [(3, 7, 3, 8), (10, 31, 11, 1)] {
            let now = tz
                .with_ymd_and_hms(2026, month, day, 10, 0, 0)
                .unwrap()
                .timestamp_millis();
            let expected = tz
                .with_ymd_and_hms(2026, next_month, next_day, 4, 0, 0)
                .unwrap()
                .timestamp_millis();
            assert_eq!(aligned_due_in(now, 1, 4, &tz), Some(expected));
        }
        let now = tz
            .with_ymd_and_hms(2026, 3, 7, 10, 0, 0)
            .unwrap()
            .timestamp_millis();
        let shifted = tz
            .with_ymd_and_hms(2026, 3, 8, 3, 0, 0)
            .unwrap()
            .timestamp_millis();
        assert_eq!(aligned_due_in(now, 1, 2, &tz), Some(shifted));
        let now = tz
            .with_ymd_and_hms(2026, 11, 1, 2, 30, 0)
            .unwrap()
            .timestamp_millis();
        let start = tz
            .with_ymd_and_hms(2026, 10, 31, 4, 0, 0)
            .unwrap()
            .timestamp_millis();
        assert_eq!(study_day_bounds_in(now, 4, &tz).unwrap().0, start);
    }

    #[test]
    fn relearn_graduation_obeys_shared_day_boundaries() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../packages/shared/flashcard-schedule.fixture.json"
        ))
        .unwrap();
        for case in fixture["relearnGraduation"].as_array().unwrap() {
            let result = calculate_schedule_with_config(
                123,
                "learning",
                4,
                case["stability"].as_f64(),
                Some(4.0),
                Some(NOW - 600_000),
                &FlashcardSrsState {
                    learning: Some(FlashcardLearningState {
                        kind: "relearn".into(),
                        step_index: 0,
                    }),
                    lapses: 1,
                    ..Default::default()
                },
                "normal",
                NOW,
                &FlashcardScheduleConfig {
                    enable_fuzz: false,
                    ..Default::default()
                },
            )
            .unwrap();
            let days = case["intervalDays"].as_i64().unwrap();
            assert_eq!(result.status, "review");
            assert_eq!(result.interval_ms, days * DAY_MS);
            assert_eq!(
                result.due_ms,
                aligned_due_in(NOW, days as u64, 4, &Local).unwrap()
            );
        }
    }

    #[test]
    fn production_memory_updates_match_shared_f64_reference() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../packages/shared/flashcard-schedule.fixture.json"
        ))
        .unwrap();
        let cases = fixture["memoryUpdates"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let result = calculate_schedule_with_config(
                123,
                "review",
                4,
                case["memoryStability"].as_f64(),
                case["memoryDifficulty"].as_f64(),
                Some(NOW - case["elapsedDays"].as_i64().unwrap() * DAY_MS),
                &FlashcardSrsState::default(),
                case["rating"].as_str().unwrap(),
                NOW,
                &FlashcardScheduleConfig {
                    learning_steps_minutes: vec![],
                    relearn_steps_minutes: vec![],
                    ..Default::default()
                },
            )
            .unwrap();
            assert!((result.stability - case["stability"].as_f64().unwrap()).abs() < 1e-9);
            assert!((result.difficulty - case["difficulty"].as_f64().unwrap()).abs() < 1e-9);
        }
    }

    #[test]
    fn precise_kernel_preserves_reference_memory_updates() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../../packages/shared/fsrs-schedule.fixture.json"
        ))
        .unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let memory = case["memoryStability"]
                .as_f64()
                .zip(case["memoryDifficulty"].as_f64())
                .map(|(stability, difficulty)| PreciseMemory {
                    stability,
                    difficulty,
                });
            let result = precise_next_state(
                memory,
                case["elapsedDays"].as_u64().unwrap() as u32,
                rating_grade(case["rating"].as_str().unwrap()).unwrap(),
            )
            .unwrap();
            let name = case["name"].as_str().unwrap();
            assert_eq_rel(
                name,
                "stability",
                result.stability,
                case["stability"].as_f64().unwrap(),
            );
            assert_eq_rel(
                name,
                "difficulty",
                result.difficulty,
                case["difficulty"].as_f64().unwrap(),
            );
        }
    }

    const NOW: i64 = 1_700_000_000_000;

    #[test]
    fn new_card_first_rating_initializes_memory() {
        // FSRS-6 默认参数：Good → S=w[2]=2.3065、D=w[4]-e^(2·w[5])+1≈2.118，间隔≈稳定性
        let s = calculate_schedule(None, None, None, "normal", NOW).unwrap();
        assert!((s.stability - 2.3065).abs() < 1e-4);
        assert!((s.difficulty - 2.1181).abs() < 1e-3);
        assert_eq!(s.due_ms, NOW + s.interval_ms);
        assert_eq!(s.status, "review");
    }

    #[test]
    fn unknown_rating_rejected() {
        assert!(calculate_schedule(None, None, None, "good", NOW).is_none());
    }

    #[test]
    fn dirty_memory_row_treated_as_new() {
        let s = calculate_schedule(Some(5.0), None, Some(NOW - DAY_MS), "easy", NOW).unwrap();
        let fresh = calculate_schedule(None, None, None, "easy", NOW).unwrap();
        assert_eq!(s.stability, fresh.stability);
    }

    /// 生成跨端对拍 fixture：cargo test generate_fixture -- --nocapture，
    /// 输出粘回 packages/shared/fsrs-schedule.fixture.json（桌面 vitest 读同一份对拍）。
    /// 用例变更后两端同时重新对拍（verify_fixture / fsrs-schedule.test.ts 守护一致）。
    #[test]
    fn generate_fixture() {
        let mut cases = vec![];
        let memory_sets: [(Option<f64>, Option<f64>, Option<i64>); 4] = [
            (None, None, None),
            (Some(5.0), Some(5.0), Some(NOW - 3 * DAY_MS)),
            (Some(30.0), Some(8.0), Some(NOW - 20 * DAY_MS)),
            // elapsed=0：已学卡当天再评，走 FSRS 短期分支（delta_t==0 覆盖长时公式，两端关键分叉点）
            (Some(5.0), Some(5.0), Some(NOW - DAY_MS / 2)),
        ];
        for (idx, (s, d, last)) in memory_sets.iter().enumerate() {
            for rating in ["hard", "struggle", "normal", "easy"] {
                let sched = calculate_schedule(*s, *d, *last, rating, NOW).unwrap();
                cases.push(json!({
                    "name": format!("case-{idx}-{rating}"),
                    "memoryStability": s,
                    "memoryDifficulty": d,
                    "elapsedDays": elapsed_days(*last, NOW),
                    "rating": rating,
                    "stability": sched.stability,
                    "difficulty": sched.difficulty,
                    "intervalDays": sched.interval_ms as f64 / DAY_MS as f64,
                }));
            }
        }
        println!("===FSRS-FIXTURE===");
        println!(
            "{}",
            serde_json::to_string_pretty(&json!({ "cases": cases })).unwrap()
        );
    }

    /// 对拍 fixture：权威输出（fsrs crate，本文件）与已提交的跨端 fixture 必须逐值一致，
    /// 升级 fsrs crate 或调整参数导致漂移时在此暴露。容差按 f32→f64 序列化往返取 1e-3 相对误差。
    #[test]
    fn verify_fixture() {
        let raw = include_str!("../../../../../packages/shared/fsrs-schedule.fixture.json");
        let fixture: serde_json::Value = serde_json::from_str(raw).expect("fixture json");
        let cases = fixture["cases"].as_array().expect("fixture cases");
        assert!(cases.len() >= 15, "fixture 用例数异常: {}", cases.len());
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let (s, d, elapsed, rating) = (
                case["memoryStability"].as_f64(),
                case["memoryDifficulty"].as_f64(),
                case["elapsedDays"].as_u64().unwrap() as u32,
                case["rating"].as_str().unwrap(),
            );
            let sched = calculate_schedule(s, d, Some(NOW - elapsed as i64 * DAY_MS), rating, NOW)
                .unwrap_or_else(|| panic!("{name}: 调度失败"));
            assert_eq_rel(
                name,
                "stability",
                sched.stability,
                case["stability"].as_f64().unwrap(),
            );
            assert_eq_rel(
                name,
                "difficulty",
                sched.difficulty,
                case["difficulty"].as_f64().unwrap(),
            );
            assert_eq_rel(
                name,
                "intervalDays",
                sched.interval_ms as f64 / DAY_MS as f64,
                case["intervalDays"].as_f64().unwrap(),
            );
        }
    }

    fn assert_eq_rel(name: &str, field: &str, actual: f64, expected: f64) {
        let tolerance = (expected.abs() * 1e-3).max(1e-6);
        assert!(
            (actual - expected).abs() <= tolerance,
            "{name}.{field}: actual={actual}, expected={expected}"
        );
    }
}
