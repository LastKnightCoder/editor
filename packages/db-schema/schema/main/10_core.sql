-- 核心内容域表
CREATE TABLE IF NOT EXISTS contents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        content TEXT,
        count INTEGER DEFAULT 0,
        ref_count INTEGER DEFAULT 0
      );
-- 正文的 AI 元信息（卡片 / 文章 / 项目文档，按 content_id，共用正文的投影共用一份）。
-- meta 为 JSON：{ title, summary, concepts[], claims[] }；schema_ver 低于当前的只补缺字段；
-- text_digest 为生成时正文纯文本的 MinHash 指纹，正文大改才重算；model = providerId/modelId。
-- 正文真正删除时同事务删除，连库对账兜底清理孤儿行。
CREATE TABLE IF NOT EXISTS content_ai_meta (
        content_id INTEGER PRIMARY KEY,
        schema_ver INTEGER NOT NULL,
        text_digest TEXT NOT NULL,
        meta TEXT NOT NULL,
        model TEXT NOT NULL,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
-- 正文的 AI 洞见（用户点「AI 洞见」时生成，按 content_id）：result 为 JSON（lead、marks[]、asks[]，
-- 每条带处理状态 open / linked / dismissed）；text_digest 为分析时的正文指纹。
-- 删除与孤儿清理同 content_ai_meta。
CREATE TABLE IF NOT EXISTS content_ai_insights (
        content_id INTEGER PRIMARY KEY,
        schema_ver INTEGER NOT NULL,
        text_digest TEXT NOT NULL,
        result TEXT NOT NULL,
        model TEXT NOT NULL,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
-- 引用计数归零但暂缓删除的正文：开库回收超过宽限期且仍为 0 的条目（D-136）
CREATE TABLE IF NOT EXISTS content_pending_releases (
        content_id INTEGER PRIMARY KEY,
        released_at INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS compose_boards (
        content_id INTEGER PRIMARY KEY,
        page_id INTEGER NOT NULL,
        intent TEXT NOT NULL DEFAULT '',
        dismissed TEXT NOT NULL DEFAULT '[]',
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS knowledge_ai_insights (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope TEXT NOT NULL,
        parent_id INTEGER,
        project_id INTEGER,
        label TEXT NOT NULL,
        members TEXT NOT NULL,
        overview TEXT NOT NULL,
        result TEXT NOT NULL,
        increments INTEGER NOT NULL DEFAULT 0,
        model TEXT NOT NULL,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS white_board_contents (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        name TEXT,
        data TEXT,
        ref_count INTEGER DEFAULT 0
      , img_url TEXT DEFAULT '', page_key TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS idx_whiteboard_page_key ON white_board_contents(page_key) WHERE page_key IS NOT NULL;
-- 引用归零的白板页：登记释放时间，超过宽限期且仍无引用时才删除，期间被重新引用（撤销、恢复）即撤销登记
CREATE TABLE IF NOT EXISTS white_board_content_pending_releases (
  content_id INTEGER PRIMARY KEY,
  released_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS white_boards (
            id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
            create_time INTEGER NOT NULL,
            update_time INTEGER NOT NULL,
            tags TEXT,
            title TEXT,
            description TEXT,
            snapshot TEXT
        , white_board_content_ids TEXT DEFAULT '[]', active_white_board_content_id INTEGER DEFAULT NULL);
CREATE TABLE IF NOT EXISTS cards (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            create_time INTEGER NOT NULL,
            update_time INTEGER NOT NULL,
            tags TEXT,
            content_id INTEGER, is_top INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS articles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            author TEXT,
            create_time INTEGER NOT NULL,
            update_time INTEGER NOT NULL,
            tags TEXT,
            links TEXT, banner_bg TEXT DEFAULT '', is_top INTEGER DEFAULT 0, is_delete INTEGER DEFAULT 0, banner_position TEXT DEFAULT 'center', content_id INTEGER);
CREATE TABLE IF NOT EXISTS collaboration_bindings (
            content_id INTEGER PRIMARY KEY,
            content_created_at INTEGER NOT NULL,
            server_url TEXT NOT NULL,
            document_id TEXT NOT NULL,
            source_type TEXT,
            source_id INTEGER,
            source_title TEXT,
            FOREIGN KEY(content_id) REFERENCES contents(id));
CREATE TABLE IF NOT EXISTS pdfs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            create_time INTEGER NOT NULL,
            update_time INTEGER NOT NULL,
            tags TEXT,
            content TEXT,
            is_local INTEGER NOT NULL,
            category TEXT DEFAULT 'default',
            file_name TEXT,
            file_path TEXT,
            remote_url TEXT,
            page_count INTEGER,
            last_open_time INTEGER,
            last_page INTEGER
        );
CREATE TABLE IF NOT EXISTS pdf_annotations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        pdf_id INTEGER NOT NULL,
        page_num INTEGER NOT NULL,
        annotation_payload TEXT NOT NULL,
        color TEXT,
        notes TEXT NOT NULL,
        type TEXT,
        area_data TEXT
      );
CREATE TABLE IF NOT EXISTS pdf_bookmarks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        pdf_id INTEGER NOT NULL,
        bookmark_payload TEXT NOT NULL
      );
CREATE TABLE IF NOT EXISTS daily_notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            content_id INTEGER);
CREATE TABLE IF NOT EXISTS diary_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('daily', 'weekly', 'monthly')),
        date TEXT NOT NULL UNIQUE,
        content_id INTEGER,
        weather TEXT,
        mood TEXT,
        tags TEXT DEFAULT '[]',
        word_count INTEGER DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        FOREIGN KEY(content_id) REFERENCES contents(id)
      );
CREATE TABLE IF NOT EXISTS diary_segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        diary_id INTEGER NOT NULL,
        content_id INTEGER NOT NULL,
        tags TEXT DEFAULT '[]',
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        FOREIGN KEY(diary_id) REFERENCES diary_entries(id) ON DELETE CASCADE,
        FOREIGN KEY(content_id) REFERENCES contents(id)
      );
CREATE TABLE IF NOT EXISTS diary_tag_settings (
        name TEXT PRIMARY KEY NOT NULL,
        color TEXT NOT NULL,
        sort INTEGER DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
-- 首页面板布局：用户调整过的顺序与隐藏；没有记录的面板按默认顺序排在末尾
CREATE TABLE IF NOT EXISTS home_panel_layout (
        panel_id TEXT PRIMARY KEY NOT NULL,
        sort INTEGER NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0,
        update_time INTEGER NOT NULL
      );
-- 工作区偏好：随工作区保存与同步的界面设置（关掉的功能、首次启动引导状态），整份读写
CREATE TABLE IF NOT EXISTS workspace_preferences (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS operation (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            operation_time INTEGER NOT NULL,
            operation_id INTEGER,
            operation_content_type TEXT,
            operation_action TEXT,
            subject TEXT
        );
CREATE TABLE IF NOT EXISTS operation_daily_counts (
            date TEXT PRIMARY KEY NOT NULL,
            count INTEGER NOT NULL,
            start_ms INTEGER,
            end_ms INTEGER,
            time_zone TEXT
        );
CREATE TRIGGER IF NOT EXISTS trg_operation_subject
AFTER INSERT ON operation
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0 AND NEW.subject IS NULL
BEGIN
  INSERT OR IGNORE INTO schema_meta(key,value,updated_at)
    VALUES('operation_subject_source',lower(hex(randomblob(16))),CAST(strftime('%s','now') AS INTEGER)*1000);
  UPDATE operation SET subject=(
    WITH target(name) AS (
      SELECT CASE NEW.operation_content_type
        WHEN 'content' THEN 'contents' WHEN 'card' THEN 'cards' WHEN 'article' THEN 'articles'
        WHEN 'document' THEN 'project_item' WHEN 'document_item' THEN 'project_item' WHEN 'project-item' THEN 'project_item'
        WHEN 'diary-entry' THEN 'diary_entries' WHEN 'diary-moment' THEN 'diary_segments'
        WHEN 'daily' THEN 'daily_notes' WHEN 'daily-note' THEN 'daily_notes'
        WHEN 'whiteboard' THEN 'white_boards' WHEN 'whiteboard-content' THEN 'white_board_contents'
        WHEN 'data-table' THEN 'data_tables' WHEN 'data-table-view' THEN 'data_table_views'
        WHEN 'database-item' THEN 'database_item' WHEN 'pdf' THEN 'pdfs'
        WHEN 'video-note' THEN 'video_notes' WHEN 'video-note-item' THEN 'video_note_item'
        WHEN 'web-note' THEN 'web_note' WHEN 'web-link' THEN 'web_link' WHEN 'web-clip' THEN 'web_clip'
        WHEN 'todo' THEN 'todo_item' WHEN 'event' THEN 'calendar_event_records' WHEN 'calendar_event' THEN 'calendar_event_records'
        WHEN 'pomodoro-session' THEN 'pomodoro_sessions' WHEN 'pomodoro-preset' THEN 'pomodoro_presets'
        ELSE (SELECT name FROM sqlite_schema s WHERE s.type='table' AND s.name=NEW.operation_content_type
          AND (SELECT count(*) FROM pragma_table_info(s.name) WHERE pk>0)=1) END
    )
    SELECT CASE
      WHEN NEW.operation_id IS NULL OR NEW.operation_id=0 OR NEW.operation_id=''
        THEN json_object('v',1,'kind','scope','key',json_array(typeof(NEW.operation_content_type),hex(CAST(NEW.operation_content_type AS BLOB)),typeof(NEW.operation_id),hex(CAST(NEW.operation_id AS BLOB))))
      WHEN name IS NOT NULL AND typeof(NEW.operation_id) IN ('integer','text')
        THEN json_object('v',1,'kind','entity','table',name,'target',CAST(NEW.operation_id AS TEXT))
      ELSE json_object('v',1,'kind','unresolved','source',(SELECT value FROM schema_meta WHERE key='operation_subject_source'),
        'key',json_array(typeof(NEW.operation_content_type),hex(CAST(NEW.operation_content_type AS BLOB)),typeof(NEW.operation_id),hex(CAST(NEW.operation_id AS BLOB))))
    END FROM target
  ) WHERE id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_operation_daily_insert
AFTER INSERT ON operation
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  DELETE FROM operation_daily_counts WHERE end_ms>NEW.operation_time AND start_ms<=NEW.operation_time;
END;
CREATE TRIGGER IF NOT EXISTS trg_operation_daily_delete
AFTER DELETE ON operation
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0
BEGIN
  DELETE FROM operation_daily_counts WHERE end_ms>OLD.operation_time AND start_ms<=OLD.operation_time;
END;
CREATE TRIGGER IF NOT EXISTS trg_operation_daily_update
AFTER UPDATE OF operation_time,operation_id,operation_content_type,subject ON operation
WHEN (SELECT active FROM replica_install_context WHERE id='main')=0 AND
  (OLD.operation_time IS NOT NEW.operation_time OR OLD.operation_id IS NOT NEW.operation_id OR OLD.operation_content_type IS NOT NEW.operation_content_type OR OLD.subject IS NOT NEW.subject)
BEGIN
  DELETE FROM operation_daily_counts WHERE
    (end_ms>OLD.operation_time AND start_ms<=OLD.operation_time) OR
    (end_ms>NEW.operation_time AND start_ms<=NEW.operation_time);
END;
CREATE TABLE IF NOT EXISTS statistic (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        statistic_type TEXT NOT NULL,
        content TEXT NOT NULL
      );
CREATE TABLE IF NOT EXISTS video_note_item (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        video_note_id INTEGER NOT NULL,
        content_id INTEGER NOT NULL,
        title TEXT NOT NULL DEFAULT ''
      );
CREATE TABLE IF NOT EXISTS video_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        meta_info TEXT NOT NULL,
        description TEXT DEFAULT '',
        transcript TEXT DEFAULT ''
      , transcript_segments TEXT DEFAULT '', transcript_word_segments TEXT DEFAULT '', summary TEXT DEFAULT '', highlights TEXT DEFAULT '[]', insights TEXT DEFAULT '', speakers TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS audio_note_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        source_id INTEGER NOT NULL,
        content_id INTEGER NOT NULL,
        title TEXT NOT NULL DEFAULT ''
      );
CREATE TABLE IF NOT EXISTS audio_note_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        meta_info TEXT NOT NULL,
        duration_ms INTEGER,
        transcript TEXT DEFAULT '',
        transcript_segments TEXT DEFAULT '',
        transcript_word_segments TEXT DEFAULT '',
        speakers TEXT DEFAULT '',
        insights TEXT DEFAULT ''
      );
