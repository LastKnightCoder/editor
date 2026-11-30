// 循环番茄的阶段推进，与 packages/shared/pomodoro-cycle.ts 同口径。
// 手机上 WebView 挂起后没有计时器，阶段按真实时间在下一次命令调用时补算（settle）。

use super::pomodoro_common::MIN_FOCUS_MS;
use super::pomodoro_types::{
    PomodoroCycleState, PomodoroCycleWaiting, PomodoroPhase, PomodoroSession,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PhaseStep {
    Phase { phase: PomodoroPhase, round: i64 },
    Done,
}

/// 当前阶段自然结束后的下一步
pub(crate) fn next_phase(cycle: &PomodoroCycleState) -> PhaseStep {
    match cycle.phase {
        PomodoroPhase::Focus if cycle.round < cycle.rounds => PhaseStep::Phase {
            phase: PomodoroPhase::Break,
            round: cycle.round,
        },
        PomodoroPhase::Focus if cycle.long_break_ms > 0 => PhaseStep::Phase {
            phase: PomodoroPhase::LongBreak,
            round: cycle.round,
        },
        PomodoroPhase::Focus | PomodoroPhase::LongBreak => PhaseStep::Done,
        PomodoroPhase::Break => PhaseStep::Phase {
            phase: PomodoroPhase::Focus,
            round: cycle.round + 1,
        },
    }
}

/// 跳过休息：普通休息进下一轮专注，长休息直接收组；专注中不能跳过
pub(crate) fn skip_break(cycle: &PomodoroCycleState) -> Option<PhaseStep> {
    let pending = cycle.waiting.as_ref().map_or(cycle.phase, |w| w.next);
    match pending {
        PomodoroPhase::Focus => None,
        PomodoroPhase::LongBreak => Some(PhaseStep::Done),
        // 等确认停在「休息前」时 round 仍是刚完成的那轮；休息中同样是上一轮
        PomodoroPhase::Break => Some(PhaseStep::Phase {
            phase: PomodoroPhase::Focus,
            round: cycle.round + 1,
        }),
    }
}

pub(crate) fn phase_ms(cycle: &PomodoroCycleState, phase: PomodoroPhase) -> i64 {
    match phase {
        PomodoroPhase::Focus => cycle.focus_ms,
        PomodoroPhase::Break => cycle.break_ms,
        PomodoroPhase::LongBreak => cycle.long_break_ms,
    }
}

/// 进入一个阶段：从 at 开始重新计时，循环信息原样带上
pub(crate) fn enter_phase(
    session: &mut PomodoroSession,
    phase: PomodoroPhase,
    round: i64,
    at: i64,
) {
    let Some(cycle) = session.cycle.as_mut() else {
        return;
    };
    cycle.phase = phase;
    cycle.round = round;
    cycle.waiting = None;
    session.expected_ms = Some(phase_ms(cycle, phase));
    session.id = at;
    session.start_time = at;
    session.focus_ms = 0;
    session.pause_total_ms = 0;
    session.pause_count = 0;
    session.pauses.clear();
    session.status = "running".to_string();
    session.update_time = at;
}

/// 专注阶段收尾成一条待落库记录
pub(crate) fn focus_record(
    session: &PomodoroSession,
    end_time: i64,
    focus_ms: i64,
    status: &str,
) -> PomodoroSession {
    let mut record = session.clone();
    record.end_time = Some(end_time);
    record.focus_ms = focus_ms;
    record.status = status.to_string();
    record.update_time = end_time;
    record.cycle_id = session.cycle.as_ref().map(|c| c.cycle_id);
    record.cycle_round = session.cycle.as_ref().map(|c| c.round);
    record.cycle = None;
    record
}

/// 把已经到点的阶段依次结算到 now：专注阶段产出待落库记录；自动接续时下一阶段从
/// 上一阶段到点那一刻开始算，停住等确认或整组结束时停下。返回 None 表示整组已结束。
pub(crate) fn settle(
    session: &PomodoroSession,
    now: i64,
) -> (Option<PomodoroSession>, Vec<PomodoroSession>) {
    let mut current = session.clone();
    let mut records = vec![];
    loop {
        let Some(cycle) = current.cycle.clone() else {
            break;
        };
        if current.status != "running" || cycle.waiting.is_some() {
            break;
        }
        let Some(expected) = current.expected_ms else {
            break;
        };
        let end = current.start_time + current.pause_total_ms + expected;
        if end > now {
            break;
        }
        if cycle.phase == PomodoroPhase::Focus && expected >= MIN_FOCUS_MS {
            records.push(focus_record(&current, end, expected, "completed"));
        }
        match next_phase(&cycle) {
            PhaseStep::Done => return (None, records),
            PhaseStep::Phase { phase, round } if cycle.auto_advance => {
                enter_phase(&mut current, phase, round, end);
            }
            PhaseStep::Phase { phase, .. } => {
                if let Some(c) = current.cycle.as_mut() {
                    c.waiting = Some(PomodoroCycleWaiting { next: phase });
                }
                current.update_time = end;
                break;
            }
        }
    }
    (Some(current), records)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;

    fn cycle_session(rounds: i64, auto_advance: bool, long_break_min: i64) -> PomodoroSession {
        PomodoroSession {
            id: 0,
            preset_id: 1,
            start_time: 0,
            end_time: None,
            expected_ms: Some(25 * MIN),
            focus_ms: 0,
            pause_total_ms: 0,
            pause_count: 0,
            pauses: vec![],
            status: "running".to_string(),
            create_time: 0,
            update_time: 0,
            cycle_id: None,
            cycle_round: None,
            cycle: Some(PomodoroCycleState {
                cycle_id: 0,
                rounds,
                round: 1,
                phase: PomodoroPhase::Focus,
                focus_ms: 25 * MIN,
                break_ms: 5 * MIN,
                long_break_ms: long_break_min * MIN,
                auto_advance,
                waiting: None,
            }),
        }
    }

    #[test]
    fn 后台错过多个阶段时按到点时刻补记每轮专注() {
        // 25 专注 + 5 休息 + 25 专注后，第 2 轮休息进行到一半
        let (next, records) = settle(&cycle_session(4, true, 15), 57 * MIN);
        let ends: Vec<_> = records
            .iter()
            .map(|r| (r.cycle_round, r.end_time))
            .collect();
        assert_eq!(
            ends,
            vec![(Some(1), Some(25 * MIN)), (Some(2), Some(55 * MIN))]
        );
        let next = next.unwrap();
        let cycle = next.cycle.unwrap();
        assert_eq!((cycle.phase, cycle.round), (PomodoroPhase::Break, 2));
        assert_eq!(next.start_time, 55 * MIN);
    }

    #[test]
    fn 等我确认时到点停住不再往下走() {
        let (next, records) = settle(&cycle_session(4, false, 15), 90 * MIN);
        assert_eq!(records.len(), 1);
        let cycle = next.unwrap().cycle.unwrap();
        assert_eq!(cycle.phase, PomodoroPhase::Focus);
        assert_eq!(
            cycle.waiting,
            Some(PomodoroCycleWaiting {
                next: PomodoroPhase::Break
            })
        );
    }

    #[test]
    fn 最后一轮之后长休息为零时直接收组() {
        let (next, records) = settle(&cycle_session(2, true, 0), 200 * MIN);
        assert!(next.is_none());
        assert_eq!(records.len(), 2);
    }

    #[test]
    fn 暂停中的阶段不会被补算() {
        let mut session = cycle_session(4, true, 15);
        session.status = "paused".to_string();
        let (next, records) = settle(&session, 90 * MIN);
        assert!(records.is_empty());
        assert_eq!(next.unwrap().cycle.unwrap().phase, PomodoroPhase::Focus);
    }
}
