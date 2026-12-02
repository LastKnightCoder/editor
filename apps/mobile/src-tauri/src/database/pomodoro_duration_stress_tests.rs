use super::{
    list_notes,
    tests::{database, instant, snapshot, MINUTE},
    update_session_in_transaction, PomodoroNoteRequest,
};
use crate::database::{
    calendar::{create_calendar_events_for_session, materialize_session_plan},
    calendar_time::CalendarTimeZone,
    replica_native,
};
use rusqlite::{params, Connection, OpenFlags};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

const FACTS: &[&str] = &[
    "pomodoro_sessions",
    "pomodoro_calendar_mapping",
    "calendar_event_records",
];
const ZONE: CalendarTimeZone = CalendarTimeZone(chrono_tz::UTC);

#[test]
#[ignore = "只读已验证的实际资料模拟副本，需显式提供 output 下路径"]
fn real_retained_notes_are_discoverable_without_any_write() {
    let path =
        PathBuf::from(std::env::var("TAU_POMODORO_NOTES_EXISTING_COPY").expect("需要隔离副本"));
    assert!(path.canonicalize().unwrap().starts_with(
        std::env::current_dir()
            .unwrap()
            .join("output")
            .canonicalize()
            .unwrap()
    ));
    let connection = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let ids:Vec<i64>=connection.prepare("SELECT DISTINCT m.pomodoro_session_id FROM pomodoro_calendar_mapping m JOIN calendar_event_records e ON e.id=m.calendar_event_id WHERE e.detail_content_id>0 ORDER BY m.pomodoro_session_id").unwrap().query_map([],|row|row.get(0)).unwrap().collect::<Result<_,_>>().unwrap();
    assert_eq!(ids.len(), 3);
    let mut count = 0;
    for id in ids {
        let mut after = None;
        loop {
            let page = list_notes(
                &connection,
                PomodoroNoteRequest {
                    session_id: id,
                    after,
                    limit: Some(1),
                },
            )
            .unwrap();
            assert!(!page.items.is_empty());
            for note in page.items {
                let row=connection.query_row("SELECT title,detail_content_id,NOT EXISTS(SELECT 1 FROM calendar_event e WHERE e.id=r.id) FROM calendar_event_records r WHERE r.id=?1",[note.event_id],|row|Ok((row.get::<_,String>(0)?,row.get::<_,i64>(1)?,row.get::<_,bool>(2)?))).unwrap();
                assert_eq!((note.title, note.content_id, note.hidden), row);
                count += 1;
            }
            after = page.next_after;
            if after.is_none() {
                break;
            }
            assert!(count < 4096);
        }
    }
    assert_eq!(count, 3);
    assert_eq!(
        connection
            .query_row("SELECT total_changes()", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        0
    );
    println!("read-only real notes verified: {count}");
}

fn directory() -> PathBuf {
    let parent =
        PathBuf::from(std::env::var("TAU_POMODORO_DURATION_OUTPUT").expect("需要隔离输出目录"));
    assert!(parent.canonicalize().unwrap().starts_with(
        std::env::current_dir()
            .unwrap()
            .join("output")
            .canonicalize()
            .unwrap()
    ));
    let directory = parent.join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&directory).unwrap();
    directory
}

fn open(path: &std::path::Path) -> Connection {
    let connection = Connection::open(path).unwrap();
    connection
        .pragma_update(None, "foreign_keys", true)
        .unwrap();
    connection
        .pragma_update(None, "journal_mode", "WAL")
        .unwrap();
    connection
        .pragma_update(None, "synchronous", "FULL")
        .unwrap();
    connection
}

fn capture(
    db: &mut Connection,
    id: i64,
    focus: i64,
    sequence: i64,
    fail: bool,
    zone: CalendarTimeZone,
) -> rusqlite::Result<Vec<u8>> {
    replica_native::capture_transaction(
        db,
        FACTS,
        |tx| {
            update_session_in_transaction(tx, id, focus, zone)
                .map_err(|error| rusqlite::Error::InvalidParameterName(error))
        },
        |tx, bytes| {
            tx.execute(
                "INSERT INTO duration_capture_receipts(sequence,payload)VALUES(?1,?2)",
                params![sequence, bytes],
            )?;
            if fail {
                return Err(rusqlite::Error::InvalidParameterName(
                    "injected-capture-persistence-failure".into(),
                ));
            }
            Ok(())
        },
    )
    .map(|(_, bytes)| bytes)
}

fn install(db: &mut Connection, id: i64, bytes: &[u8], fail: bool) -> Result<(), String> {
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let result = replica_native::apply(&tx, bytes)?;
    if result.status != 0 {
        return Err(format!("native apply conflict: {}", result.status));
    }
    materialize_session_plan(&tx, id)?;
    if fail {
        return Err("injected-after-projection-failure".into());
    }
    tx.commit().map_err(|e| e.to_string())
}

fn same_business(peers: &[&Connection]) {
    let source = snapshot(peers[0]);
    for peer in peers {
        assert_eq!(&snapshot(peer)[..6], &source[..6]);
        assert_eq!(
            peer.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert!(!peer
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap());
        assert_eq!(
            peer.query_row("SELECT active FROM replica_install_context", [], |row| row
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }
}

#[test]
#[ignore = "原生时长增量与故障压力必须单独运行，提供 output 下隔离目录"]
fn persistent_duration_capture_and_projection_failure_stress() {
    let directory = directory();
    let start = instant("2026-02-01T23:30:00Z");
    let mut seed = database(start, "[]");
    seed.execute_batch("DELETE FROM pomodoro_sessions;CREATE TABLE duration_capture_receipts(sequence INTEGER PRIMARY KEY,payload BLOB NOT NULL)").unwrap();
    let tx = seed.transaction().unwrap();
    for id in 1..=64i64 {
        let at = start + (id - 1) * 86_400_000;
        let pauses = json!([{"start":at+10*MINUTE,"end":at+20*MINUTE}]).to_string();
        tx.execute("INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,focus_ms,status,pauses,create_time,update_time)VALUES(?1,1,?2,?3,?4,'completed',?5,1,1)",params![id,at,at+60*MINUTE,50*MINUTE,pauses]).unwrap();
        create_calendar_events_for_session(&tx, id, "original title", at, at + 60 * MINUTE, ZONE)
            .unwrap();
        tx.execute(
            "INSERT INTO contents(id,content,ref_count,create_time,update_time)VALUES(?1,?2,1,1,1)",
            params![500 + id, format!("note-{id}")],
        )
        .unwrap();
        tx.execute("UPDATE calendar_event SET detail_content_id=?1 WHERE id=(SELECT max(calendar_event_id) FROM pomodoro_calendar_mapping WHERE pomodoro_session_id=?2)",params![500+id,id]).unwrap();
    }
    tx.commit().unwrap();
    let original_notes = snapshot(&seed)[5].clone();
    let paths: [PathBuf; 3] = ["left.db", "right.db", "third.db"].map(|name| directory.join(name));
    for path in &paths {
        seed.execute("VACUUM INTO ?1", [path.to_str().unwrap()])
            .unwrap();
    }
    drop(seed);
    let mut peers = paths.each_ref().map(|path| open(path));
    let (
        mut capture_failures,
        mut install_failures,
        mut duplicates,
        mut reopenings,
        mut held_count,
    ) = (0, 0, 0, 0, 0);
    let mut sequence = 0i64;
    let mut bytes_total = 0usize;
    for round in 0..4 {
        let source = round % 2;
        let other = 1 - source;
        let mut held = Vec::new();
        for id in 1..=64i64 {
            sequence += 1;
            let focus = [27 * 60 * MINUTE, 5 * MINUTE, 26 * 60 * MINUTE, 75 * MINUTE][round];
            if sequence % 17 == 0 {
                let before = snapshot(&peers[source]);
                let receipts: i64 = peers[source]
                    .query_row(
                        "SELECT count(*) FROM duration_capture_receipts",
                        [],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert!(capture(&mut peers[source], id, focus, sequence, true, ZONE).is_err());
                assert_eq!(snapshot(&peers[source]), before);
                assert_eq!(
                    peers[source]
                        .query_row(
                            "SELECT count(*) FROM duration_capture_receipts",
                            [],
                            |row| row.get::<_, i64>(0)
                        )
                        .unwrap(),
                    receipts
                );
                capture_failures += 1;
            }
            let bytes = capture(&mut peers[source], id, focus, sequence, false, ZONE).unwrap();
            assert!(!replica_native::inspect(&bytes).unwrap().is_empty());
            bytes_total += bytes.len();
            std::fs::write(directory.join(format!("delta-{sequence:04}.bin")), &bytes).unwrap();
            if sequence % 19 == 0 {
                let before = snapshot(&peers[other]);
                assert!(install(&mut peers[other], id, &bytes, true)
                    .unwrap_err()
                    .contains("injected-after-projection-failure"));
                assert_eq!(snapshot(&peers[other]), before);
                install_failures += 1;
            }
            install(&mut peers[other], id, &bytes, false).unwrap();
            if sequence % 16 == 0 {
                let before = snapshot(&peers[other]);
                assert!(install(&mut peers[other], id, &bytes, false).is_err());
                assert_eq!(snapshot(&peers[other]), before);
                duplicates += 1;
            }
            if id % 32 == 0 {
                held.push((id, bytes));
                held_count += 1;
            } else {
                install(&mut peers[2], id, &bytes, false).unwrap();
            }
        }
        for (id, bytes) in held {
            install(&mut peers[2], id, &bytes, false).unwrap();
        }
        same_business(&[&peers[0], &peers[1], &peers[2]]);
        assert_eq!(snapshot(&peers[0])[5], original_notes);
        drop(peers);
        peers = paths.each_ref().map(|path| open(path));
        reopenings += 3;
        same_business(&[&peers[0], &peers[1], &peers[2]]);
    }
    let receipts: i64 = peers
        .iter()
        .map(|peer| {
            peer.query_row(
                "SELECT count(*) FROM duration_capture_receipts",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
        })
        .sum();
    assert_eq!(receipts, sequence);
    let historical: i64 = peers[0]
        .query_row("SELECT count(*) FROM calendar_event_records", [], |row| {
            row.get(0)
        })
        .unwrap();
    let visible: i64 = peers[0]
        .query_row("SELECT count(*) FROM calendar_event", [], |row| row.get(0))
        .unwrap();
    std::fs::write(directory.join("summary.json"),serde_json::to_vec_pretty(&json!({"transactions":sequence,"durableCaptures":receipts,"capturePersistenceRollbacks":capture_failures,"afterProjectionRollbacks":install_failures,"duplicateNativeConflictRollbacks":duplicates,"heldDeltas":held_count,"reopenings":reopenings,"deltaBytes":bytes_total,"historicalEvents":historical,"visibleEvents":visible,"notesPreserved":64,"scope":"Production Rust duration method, SQLite Session capture and native apply/projection; shared local addresses, sequential bidirectional writes. Not the logical replication protocol, concurrent merge, network or actual-phone acceptance."})).unwrap()).unwrap();
    println!("native duration pressure: {}", directory.display());
}

#[test]
#[ignore = "实际资料只读来源复制到 output 后运行，禁止使用原库作为写入目标"]
fn real_backup_duration_changes_preserve_notes_and_raw_history() {
    let directory = directory();
    let source_path =
        PathBuf::from(std::env::var("TAU_POMODORO_DURATION_SOURCE").expect("需要安全只读来源"));
    assert!(source_path.canonicalize().unwrap().starts_with(
        std::env::current_dir()
            .unwrap()
            .join("output")
            .canonicalize()
            .unwrap()
    ));
    let before_hash = format!("{:x}", Sha256::digest(std::fs::read(&source_path).unwrap()));
    assert_eq!(
        before_hash,
        "37a2b2610f9cd326ebaa275ee51cca4d27ac2c6974efd58163d4051feceba034"
    );
    let source =
        Connection::open_with_flags(&source_path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let left_path = directory.join("left.db");
    source
        .execute("VACUUM INTO ?1", [left_path.to_str().unwrap()])
        .unwrap();
    let mut left = open(&left_path);
    crate::database::migrator::ensure_main_schema(&left).unwrap();
    left.execute_batch("CREATE TABLE duration_capture_receipts(sequence INTEGER PRIMARY KEY,payload BLOB NOT NULL)").unwrap();
    let right_path = directory.join("right.db");
    left.execute("VACUUM INTO ?1", [right_path.to_str().unwrap()])
        .unwrap();
    let mut right = open(&right_path);
    let notes = snapshot(&left)[5].clone();
    let original_max: i64 = left
        .query_row("SELECT max(id) FROM calendar_event_records", [], |row| {
            row.get(0)
        })
        .unwrap();
    let historical_rows = |connection: &Connection| {
        let mut statement = connection
            .prepare("SELECT * FROM calendar_event_records WHERE id<=?1 ORDER BY id")
            .unwrap();
        let count = statement.column_count();
        statement
            .query_map([original_max], |row| {
                Ok((0..count)
                    .map(|index| format!("{:?}", row.get_ref(index).unwrap()))
                    .collect::<Vec<_>>()
                    .join("|"))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    let originals = historical_rows(&left);
    let sessions:Vec<(i64,i64)>=left.prepare("SELECT DISTINCT s.id,s.focus_ms FROM pomodoro_sessions s JOIN pomodoro_calendar_mapping m ON m.pomodoro_session_id=s.id JOIN calendar_event_records e ON e.id=m.calendar_event_id WHERE e.detail_content_id>0 ORDER BY s.id").unwrap().query_map([],|row|Ok((row.get(0)?,row.get(1)?))).unwrap().collect::<Result<_,_>>().unwrap();
    assert_eq!(sessions.len(), 3);
    let mut sequence = 0;
    for (id, focus) in &sessions {
        for duration in [5 * MINUTE, *focus] {
            sequence += 1;
            let bytes = capture(
                &mut left,
                *id,
                duration,
                sequence,
                false,
                CalendarTimeZone(chrono_tz::Asia::Shanghai),
            )
            .unwrap();
            std::fs::write(directory.join(format!("delta-{sequence:04}.bin")), &bytes).unwrap();
            install(&mut right, *id, &bytes, false).unwrap();
            same_business(&[&left, &right]);
            assert_eq!(snapshot(&left)[5], notes);
            assert_eq!(historical_rows(&left), originals);
        }
    }
    assert_eq!(
        format!("{:x}", Sha256::digest(std::fs::read(&source_path).unwrap())),
        before_hash
    );
    std::fs::write(directory.join("summary.json"),serde_json::to_vec_pretty(&json!({"source":source_path,"sourceChecksum":before_hash,"sourceUnchanged":true,"noteSessions":sessions.len(),"transactions":sequence,"canonicalSnapshotsUnchanged":true,"notesAndRefCountsUnchanged":true,"scope":"Isolated original backup, production Rust duration and native Session/apply; legacy source classifications retained. Shared addresses, no full-body transfer or logical protocol acceptance."})).unwrap()).unwrap();
    println!("native duration actual business: {}", directory.display());
}
