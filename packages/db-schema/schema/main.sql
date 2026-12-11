-- 统一数据库主库 schema（按域拆分后汇总）
-- 请优先修改 schema/main/*.sql

-- 主库基础 PRAGMA
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 两端共用的主库基线；版本与 SQL 指纹由建库事务写入。
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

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
-- 正文释放后保留，连库对账只清理正文已不存在的孤儿行。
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
-- 引用归零只登记待释放，不自动物理删除正文；重新持有时撤销登记。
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
      , img_url TEXT DEFAULT '');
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
            last_page INTEGER,
            title TEXT,
            reading_status TEXT NOT NULL DEFAULT 'unread' CHECK(reading_status IN ('unread','reading','done','archived')),
            author TEXT,
            pub_year INTEGER,
            venue TEXT,
            summary TEXT,
            doi TEXT,
            content_hash TEXT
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
CREATE TABLE IF NOT EXISTS ebooks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        format TEXT NOT NULL DEFAULT 'epub',
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        is_local INTEGER NOT NULL,
        file_name TEXT NOT NULL,
        file_path TEXT NOT NULL DEFAULT '',
        remote_url TEXT NOT NULL DEFAULT '',
        title TEXT,
        author TEXT,
        publisher TEXT,
        pub_year INTEGER,
        isbn TEXT,
        language TEXT,
        summary TEXT,
        tags TEXT NOT NULL DEFAULT '[]',
        reading_status TEXT NOT NULL DEFAULT 'unread' CHECK(reading_status IN ('unread','reading','done','archived')),
        last_open_time INTEGER,
        last_cfi TEXT,
        last_chapter_title TEXT,
        progress REAL NOT NULL DEFAULT 0,
        chapter_count INTEGER,
        cover_path TEXT,
        content_hash TEXT,
        parse_options TEXT
      );
CREATE TABLE IF NOT EXISTS ebook_annotations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        book_id INTEGER NOT NULL,
        cfi TEXT NOT NULL,
        spine_index INTEGER NOT NULL DEFAULT 0,
        chapter_title TEXT NOT NULL DEFAULT '',
        progress REAL NOT NULL DEFAULT 0,
        quote_text TEXT NOT NULL DEFAULT '',
        quote_context TEXT NOT NULL DEFAULT '{}',
        color TEXT NOT NULL DEFAULT 'yellow',
        style TEXT NOT NULL DEFAULT 'highlight',
        notes TEXT NOT NULL DEFAULT '[]'
      );
CREATE TABLE IF NOT EXISTS ebook_bookmarks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        book_id INTEGER NOT NULL,
        cfi TEXT NOT NULL,
        spine_index INTEGER NOT NULL DEFAULT 0,
        chapter_title TEXT NOT NULL DEFAULT '',
        excerpt TEXT NOT NULL DEFAULT '',
        progress REAL NOT NULL DEFAULT 0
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
            operation_action TEXT
        );
CREATE TABLE IF NOT EXISTS operation_daily_counts (
            date TEXT PRIMARY KEY,
            count INTEGER NOT NULL
        );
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
        transcript TEXT DEFAULT '',
        transcript_segments TEXT DEFAULT '',
        transcript_word_segments TEXT DEFAULT '',
        summary TEXT DEFAULT '',
        highlights TEXT DEFAULT '[]',
        insights TEXT DEFAULT '',
        speakers TEXT DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]',
        watch_status TEXT NOT NULL DEFAULT 'unwatched' CHECK(watch_status IN ('unwatched','watching','done','archived')),
        prev_watch_status TEXT NOT NULL DEFAULT 'watching' CHECK(prev_watch_status IN ('unwatched','watching','done')),
        auto_complete_suppressed INTEGER NOT NULL DEFAULT 0 CHECK(auto_complete_suppressed IN (0,1)),
        author TEXT NOT NULL DEFAULT '',
        venue TEXT NOT NULL DEFAULT '',
        memo TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER,
        last_position_ms INTEGER NOT NULL DEFAULT 0,
        last_open_time INTEGER,
        cover_path TEXT NOT NULL DEFAULT '',
        content_hash TEXT NOT NULL DEFAULT ''
      );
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
        insights TEXT DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]',
        watch_status TEXT NOT NULL DEFAULT 'unwatched' CHECK(watch_status IN ('unwatched','watching','done','archived')),
        prev_watch_status TEXT NOT NULL DEFAULT 'watching' CHECK(prev_watch_status IN ('unwatched','watching','done')),
        auto_complete_suppressed INTEGER NOT NULL DEFAULT 0 CHECK(auto_complete_suppressed IN (0,1)),
        author TEXT NOT NULL DEFAULT '',
        venue TEXT NOT NULL DEFAULT '',
        memo TEXT NOT NULL DEFAULT '',
        last_position_ms INTEGER NOT NULL DEFAULT 0,
        last_open_time INTEGER,
        content_hash TEXT NOT NULL DEFAULT ''
      );

CREATE TABLE IF NOT EXISTS content_contract_definitions (
  hash TEXT PRIMARY KEY NOT NULL,
  definition TEXT NOT NULL
);

-- 身份基线随完整库快照传播，不使用本机库名推断同源。
CREATE TABLE IF NOT EXISTS library_identity (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  source_id TEXT NOT NULL UNIQUE,
  baseline_id TEXT NOT NULL,
  confirmed_snapshot TEXT,
  create_time INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS content_documents (
  content_id INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL UNIQUE,
  format_version INTEGER NOT NULL,
  contract_ids TEXT NOT NULL,
  revision TEXT NOT NULL,
  migration_operation_id TEXT,
  migration_receipt TEXT
);
CREATE TABLE IF NOT EXISTS entity_identities (
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  local_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  retired_at INTEGER,
  PRIMARY KEY(entity_kind, entity_id)
);
CREATE TABLE IF NOT EXISTS content_entity_relations (
  document_id TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  source_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  PRIMARY KEY(document_id, node_id, slot)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entity_identities_active
  ON entity_identities(entity_kind, local_id) WHERE retired_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_content_entity_relations_target
  ON content_entity_relations(source_id, entity_kind, entity_id);

-- 正文块是主库中的当前正文，contents.content 仅承载尚未拆块的整篇快照。
CREATE TABLE IF NOT EXISTS content_document_blocks (
  content_id INTEGER NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
  block_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  content TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (content_id, block_id)
);
CREATE TABLE IF NOT EXISTS content_document_node_blocks (
  content_id INTEGER NOT NULL,
  node_id TEXT NOT NULL,
  block_id TEXT NOT NULL,
  PRIMARY KEY (content_id, node_id),
  FOREIGN KEY (content_id, block_id) REFERENCES content_document_blocks(content_id, block_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS content_document_block_counts (
  content_id INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE,
  rules TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS document_history_entries (
  document_id TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  checkpoint INTEGER NOT NULL,
  byte_count INTEGER NOT NULL,
  metadata TEXT NOT NULL,
  PRIMARY KEY (document_id, sequence),
  UNIQUE (document_id, operation_id)
);
CREATE TABLE IF NOT EXISTS document_history_payloads (
  document_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  part INTEGER NOT NULL,
  state BLOB NOT NULL,
  PRIMARY KEY (document_id, sequence, part),
  FOREIGN KEY (document_id, sequence) REFERENCES document_history_entries(document_id, sequence) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_content_document_blocks_position
  ON content_document_blocks(content_id, position);
CREATE INDEX IF NOT EXISTS idx_content_document_node_blocks_block
  ON content_document_node_blocks(content_id, block_id);

CREATE VIEW IF NOT EXISTS content_snapshots AS
SELECT c.id,c.create_time,c.update_time,
  COALESCE(c.content,(
    SELECT '[' || COALESCE(group_concat(block.content,','),'') || ']'
    FROM (
      SELECT content FROM content_document_blocks
      WHERE content_id=c.id ORDER BY position,block_id
    ) block
  )) AS content,
  c.count,c.ref_count
FROM contents c;

-- 整篇替换使旧分块失效，移动端及其他完整快照写入沿用同一规则。
CREATE TRIGGER IF NOT EXISTS content_document_blocks_reset
AFTER UPDATE OF content ON contents WHEN NEW.content IS NOT NULL
BEGIN
  DELETE FROM content_document_blocks WHERE content_id=NEW.id;
  DELETE FROM content_document_block_counts WHERE content_id=NEW.id;
END;

CREATE TABLE IF NOT EXISTS content_history_versions (
  document_id TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  version_key TEXT NOT NULL,
  previous_key TEXT,
  target_key TEXT,
  checkpoint INTEGER NOT NULL CHECK (checkpoint IN (0,1)),
  metadata TEXT NOT NULL,
  payload BLOB CHECK (length(payload) BETWEEN 1 AND 8388608),
  payload_codec TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1') AND (payload_codec='raw' OR length(payload)>=54)),
  retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)),
  PRIMARY KEY (document_id,sequence),
  UNIQUE (document_id,version_key),
  FOREIGN KEY (document_id,previous_key) REFERENCES content_history_versions(document_id,version_key) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (document_id,target_key) REFERENCES content_history_versions(document_id,version_key) DEFERRABLE INITIALLY DEFERRED,
  CHECK (json_extract(metadata,'$.kind')='baseline' OR previous_key IS NOT NULL),
  CHECK (payload IS NOT NULL OR retired=1)
);

CREATE TABLE IF NOT EXISTS content_import_origins (
  content_id INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE,
  importer_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  created_at INTEGER,
  updated_at INTEGER,
  properties TEXT NOT NULL DEFAULT '{}'
);

-- 已建立来源基线的白板文档；页表只存投影，完整二进制用于从库快照恢复同一 CRDT。
CREATE TABLE IF NOT EXISTS whiteboard_documents (
  document_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  baseline_id TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK(epoch >= 0),
  board_id INTEGER UNIQUE REFERENCES white_boards(id) ON DELETE RESTRICT,
  board_created_at INTEGER,
  revision INTEGER NOT NULL CHECK(revision >= 0),
  revision_hash TEXT NOT NULL,
  creation_hash TEXT NOT NULL,
  state BLOB NOT NULL,
  contracts TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS whiteboard_document_pages (
  document_id TEXT NOT NULL REFERENCES whiteboard_documents(document_id) ON DELETE RESTRICT,
  page_id TEXT NOT NULL,
  content_id INTEGER NOT NULL UNIQUE REFERENCES white_board_contents(id) ON DELETE RESTRICT,
  content_created_at INTEGER NOT NULL,
  visible INTEGER NOT NULL CHECK(visible IN (0,1)),
  page_index INTEGER NOT NULL,
  PRIMARY KEY(document_id, page_id)
);
CREATE TABLE IF NOT EXISTS whiteboard_entity_relations (
  document_id TEXT NOT NULL REFERENCES whiteboard_documents(document_id) ON DELETE RESTRICT,
  root_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  source_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  PRIMARY KEY(document_id, root_id, node_id, slot)
);
CREATE INDEX IF NOT EXISTS idx_whiteboard_document_pages_document ON whiteboard_document_pages(document_id, visible, page_index);
CREATE INDEX IF NOT EXISTS idx_whiteboard_entity_relations_target ON whiteboard_entity_relations(source_id, entity_kind, entity_id);

-- 内容组织域表
CREATE TABLE IF NOT EXISTS chat_group (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        parent_id INTEGER,
        order_index INTEGER DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        FOREIGN KEY (parent_id) REFERENCES chat_group(id) ON DELETE CASCADE
      );
-- pi 会话目录表（M4）：会话内容的事实源是 pi JSONL（~/.editor/sessions/<库名>/），
-- 本表只存列表与管理需要的轻量元数据。id 即 pi 会话 id；session_file 是相对会话目录的文件名
-- （不存绝对路径：换机/换库不该带着别人的磁盘布局）。
-- scope 区分五个聊天场景，domain_ref 指向所属对象（PDF/视频笔记/学习项目的 id；主聊天为 NULL）。
CREATE TABLE IF NOT EXISTS chat_session (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        domain_ref TEXT,
        session_file TEXT NOT NULL,
        cwd TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        title_dirty INTEGER NOT NULL DEFAULT 0,
        group_id INTEGER,
        order_num INTEGER,
        archived INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'desktop',
        message_count INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
-- 正文之间的显式连接（无向边，一行一条；content_id 规范化为较小一侧）。
-- 连接绑定 contents.id：共用同一份正文的身份（卡片、文章、项目文档、日记，及从卡片创建
-- 而共用正文的项目文档）共享同一组连接。正文引用归零后仍保留连接。
CREATE TABLE IF NOT EXISTS content_links (
        content_id INTEGER NOT NULL,
        target_content_id INTEGER NOT NULL,
        create_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS data_tables (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          create_time INTEGER NOT NULL,
          update_time INTEGER NOT NULL,
          columns TEXT NOT NULL,
          rows TEXT NOT NULL,
          active_view_id INTEGER
        , ref_count INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS data_table_views (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        table_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        config TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
-- 引用归零的数据表：开库对账实际引用后回收超过宽限期且无引用的表（D-136）
CREATE TABLE IF NOT EXISTS data_table_pending_releases (
        table_id INTEGER PRIMARY KEY,
        released_at INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS data_table_queries (
        table_id INTEGER PRIMARY KEY REFERENCES data_tables(id) ON DELETE CASCADE,
        definition TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        update_time INTEGER NOT NULL
      );

-- 项目域表
CREATE TABLE IF NOT EXISTS project (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            create_time INTEGER NOT NULL,
            update_time INTEGER NOT NULL,
            title TEXT NOT NULL,
            desc TEXT,
            children TEXT
        , archived INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0, project_type TEXT DEFAULT 'document-tree', data_table_id INTEGER DEFAULT 0, last_open_time INTEGER, last_open_item_id INTEGER);
CREATE TABLE IF NOT EXISTS project_item (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            create_time INTEGER NOT NULL,
            update_time INTEGER NOT NULL,
            title TEXT NOT NULL,
            children TEXT,
            parents TEXT,
            projects TEXT,
            ref_type TEXT,
            ref_id INTEGER
        , project_item_type TEXT DEFAULT 'document', content_id INTEGER, white_board_content_id INTEGER, tags TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS migration_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

-- 数据库 / Vibe Learning 独立模块表
-- 这两个模块原先寄生在 project 表上（project_type = 'data-table' / 'vibe-learning'），
-- 拆分后各自拥有列表实体表。id 与 project 共用 migration_meta:'project:id-seq' 序列，
-- 因为 VL 的磁盘索引库、markdown 目录、chat_session.domain_id 均以该 id 命名。
CREATE TABLE IF NOT EXISTS database_item (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        title TEXT NOT NULL,
        desc TEXT,
        archived INTEGER DEFAULT 0,
        pinned INTEGER DEFAULT 0,
        data_table_id INTEGER NOT NULL DEFAULT 0,
        last_open_time INTEGER
      );
CREATE TABLE IF NOT EXISTS vibe_learning_project (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        title TEXT NOT NULL,
        desc TEXT,
        archived INTEGER DEFAULT 0,
        pinned INTEGER DEFAULT 0,
        last_open_time INTEGER,
        last_open_kind TEXT,
        last_open_item_id INTEGER
      );

-- 资源域表
CREATE TABLE IF NOT EXISTS web_link (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        source_type TEXT NOT NULL CHECK(source_type IN ('remote', 'local'))
      );
CREATE TABLE IF NOT EXISTS web_clip (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        content_id INTEGER NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL
      );
CREATE TABLE IF NOT EXISTS web_note (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        project_item_id INTEGER NOT NULL,
        content_id INTEGER NOT NULL,
        title TEXT NOT NULL
      );
CREATE TABLE IF NOT EXISTS web_view_preference (
        project_item_id INTEGER PRIMARY KEY,
        preferred_content_id INTEGER
      );
CREATE TABLE IF NOT EXISTS entity_lineage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        src_kind TEXT NOT NULL,
        src_id TEXT NOT NULL,
        src_anchor TEXT,
        dst_kind TEXT NOT NULL,
        dst_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        create_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS resource_sync_blacklist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name TEXT NOT NULL UNIQUE,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS publish_selections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_type TEXT NOT NULL,
        content_id INTEGER NOT NULL,
        parent_path TEXT DEFAULT '',
        selected INTEGER DEFAULT 1,
        update_time INTEGER NOT NULL,
        UNIQUE(content_type, content_id)
      );
CREATE TABLE IF NOT EXISTS publish_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT NOT NULL UNIQUE,
        content_hash TEXT NOT NULL,
        source_type TEXT,
        source_id INTEGER,
        publish_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS transcriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_type TEXT NOT NULL,
        source_id INTEGER,
        source_path TEXT NOT NULL,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        text TEXT NOT NULL,
        language TEXT NOT NULL,
        language_probability REAL NOT NULL,
        duration REAL NOT NULL,
        processing_time REAL NOT NULL,
        model_size TEXT NOT NULL,
        segments TEXT NOT NULL,
        word_segments TEXT,
        ref_count INTEGER DEFAULT 1
      );

-- 学习与任务域表
CREATE TABLE IF NOT EXISTS todo_group (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        color TEXT,
        sort_index INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1)),
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      , is_system INTEGER NOT NULL DEFAULT 0, system_type TEXT);
CREATE TABLE IF NOT EXISTS todo_item (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          group_id INTEGER NOT NULL,
          parent_id INTEGER,
          title TEXT NOT NULL,
          description_content_id INTEGER,
          is_completed INTEGER NOT NULL DEFAULT 0 CHECK(is_completed IN (0,1)),
          due_at INTEGER,
          completed_at INTEGER,
          sort_index INTEGER NOT NULL DEFAULT 0,
          is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1)),
          create_time INTEGER NOT NULL,
          update_time INTEGER NOT NULL
        , type TEXT NOT NULL DEFAULT 'normal', start_at INTEGER, remind_before INTEGER, priority TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none','low','medium','high')), tags TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS todo_note_link (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        todo_id INTEGER NOT NULL,
        content_id INTEGER NOT NULL,
        title TEXT,
        type TEXT,
        sort_index INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS todo_recurrence (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        todo_item_id INTEGER NOT NULL UNIQUE,
        type TEXT NOT NULL,
        interval INTEGER NOT NULL DEFAULT 1,
        weekdays TEXT,
        month_day INTEGER,
        year_month INTEGER,
        year_day INTEGER,
        exclude_holidays INTEGER NOT NULL DEFAULT 0,
        start_date INTEGER NOT NULL,
        end_date INTEGER,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      , max_occurrences INTEGER);
CREATE TABLE IF NOT EXISTS todo_recurrence_completion (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        recurrence_id INTEGER NOT NULL,
        scheduled_date INTEGER NOT NULL,
        completed_at INTEGER,
        skipped INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        UNIQUE(recurrence_id, scheduled_date)
      );
CREATE TABLE IF NOT EXISTS todo_calendar_mapping (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        todo_item_id INTEGER NOT NULL,
        calendar_event_id INTEGER NOT NULL,
        sync_type TEXT NOT NULL,
        recurrence_date INTEGER,
        create_time INTEGER NOT NULL,
        UNIQUE(todo_item_id, calendar_event_id, recurrence_date)
      );
-- 文档待办的用户设置（镜像本身在索引库 doc_tasks，可重建；这里是不能丢的用户选择）：
-- excluded = 整篇「本文不收集」（task_id 为空）；promoted = 某一项已转为独立待办 todo_item_id
CREATE TABLE IF NOT EXISTS doc_task_settings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content_id INTEGER NOT NULL,
        task_id TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL CHECK(kind IN ('excluded','promoted')),
        todo_item_id INTEGER,
        create_time INTEGER NOT NULL,
        UNIQUE(content_id, task_id, kind)
      );
-- 项目旧名随主库保留，重建镜像与同步下载后仍可完成正文改名。
CREATE TABLE IF NOT EXISTS doc_task_group_names (
        group_id INTEGER NOT NULL,
        group_created_at INTEGER NOT NULL,
        title TEXT NOT NULL,
        PRIMARY KEY(group_id, group_created_at, title)
      );
CREATE TABLE IF NOT EXISTS pomodoro_presets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        mode TEXT NOT NULL,
        duration_min INTEGER NOT NULL DEFAULT 25,
        sort_order INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      , rounds INTEGER NOT NULL DEFAULT 1, break_min INTEGER NOT NULL DEFAULT 5, long_break_min INTEGER NOT NULL DEFAULT 15, auto_advance INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS pomodoro_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        preset_id INTEGER NOT NULL,
        start_time INTEGER NOT NULL,
        end_time INTEGER,
        expected_ms INTEGER,
        focus_ms INTEGER NOT NULL DEFAULT 0,
        pause_total_ms INTEGER NOT NULL DEFAULT 0,
        pause_count INTEGER NOT NULL DEFAULT 0,
        pauses TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        bound_event_id INTEGER,
        bound_todo_id INTEGER,
        bound_title TEXT
      , cycle_id INTEGER, cycle_round INTEGER);
CREATE TABLE IF NOT EXISTS pomodoro_calendar_mapping (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pomodoro_session_id INTEGER NOT NULL,
        calendar_event_id INTEGER NOT NULL,
        create_time INTEGER NOT NULL,
        UNIQUE(pomodoro_session_id, calendar_event_id)
      );
CREATE TABLE IF NOT EXISTS calendar_group (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        is_system INTEGER DEFAULT 0,
        order_index INTEGER DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      , parent_group_id INTEGER DEFAULT NULL);
CREATE TABLE IF NOT EXISTS calendar (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        title TEXT NOT NULL,
        color TEXT NOT NULL,
        description_content_id INTEGER DEFAULT 0,
        archived INTEGER DEFAULT 0,
        pinned INTEGER DEFAULT 0,
        visible INTEGER DEFAULT 1,
        order_index INTEGER DEFAULT 0
      , group_id INTEGER DEFAULT NULL);
CREATE TABLE IF NOT EXISTS calendar_event (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        calendar_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        detail_content_id INTEGER DEFAULT 0,
        start_date INTEGER NOT NULL,
        end_date INTEGER,
        start_time INTEGER,
        end_time INTEGER,
        color TEXT,
        all_day INTEGER DEFAULT 0,
        todo_item_id INTEGER,
        start_utc_ms INTEGER,
        end_utc_ms INTEGER,
        start_time_zone TEXT,
        end_time_zone TEXT,
        location TEXT
      );
CREATE TABLE IF NOT EXISTS weread_notebook (
        book_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT,
        cover TEXT,
        intro TEXT,
        category TEXT,
        publisher TEXT,
        isbn TEXT,
        total_words INTEGER,
        rating TEXT,
        book_type INTEGER,
        publish_time TEXT,
        note_count INTEGER DEFAULT 0,
        review_count INTEGER DEFAULT 0,
        bookmark_count INTEGER DEFAULT 0,
        archive_name TEXT,
        last_read_date TEXT,
        url TEXT,
        pc_url TEXT,
        -- 阅读进度相关
        reading_progress REAL DEFAULT 0,
        reading_time INTEGER DEFAULT 0,
        reading_book_date INTEGER DEFAULT 0,
        finished_date INTEGER DEFAULT 0,
        marked_status INTEGER DEFAULT 0,
        total_read_day INTEGER DEFAULT 0,
        continue_read_days INTEGER DEFAULT 0,
        -- 阅读状态：0=未开始，1=进行中，2=已完成
        reading_status INTEGER DEFAULT 0,
        -- synckey 用于增量同步
        synckey_highlights INTEGER,
        synckey_reviews INTEGER,
        synckey_progress INTEGER,
        -- 笔记内容（存储为 JSON）
        chapter_highlights TEXT,
        book_review TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS weread_config (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at INTEGER NOT NULL
      );
-- 摘录：来源不是主库行的划线，由提供方写入（内置网页划线 web、插件以插件 ID 为来源类型）。源端删除即软删除，保留引文
CREATE TABLE IF NOT EXISTS excerpt (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_type TEXT NOT NULL,            -- 提供方：web 或插件 ID
        source_key TEXT NOT NULL,             -- 来源在提供方内的标识（书 ID、去掉 hash 的 URL…）
        source_title TEXT NOT NULL DEFAULT '',
        external_id TEXT NOT NULL,            -- 条目在提供方内的稳定标识
        quote TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        anchor TEXT,                          -- JSON：提供方私有定位，宿主不解读
        color TEXT,
        source_time INTEGER,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        location TEXT NOT NULL DEFAULT '',    -- 给人看的位置（章节、页码）
        url TEXT                              -- 打开原处的外部链接兜底
      );
-- 摘录提供方：来源名称持久化，插件停用或卸载后、移动端仍可显示
CREATE TABLE IF NOT EXISTS excerpt_provider (
        source_type TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        update_time INTEGER NOT NULL
      );
INSERT INTO excerpt_provider (source_type, label, update_time)
  VALUES ('web', '网页', CAST(strftime('%s', 'now') AS INTEGER) * 1000)
  ON CONFLICT(source_type) DO NOTHING;
-- 网页：浏览器伴读标注或存过笔记的页面索引。显示名 = COALESCE(custom_title, page_title)，同步写进该页 excerpt.source_title
CREATE TABLE IF NOT EXISTS web_page (
        url TEXT PRIMARY KEY,                 -- 页面键，同 excerpt.source_key（去掉 hash 的 URL）
        host TEXT NOT NULL,
        page_title TEXT NOT NULL DEFAULT '',  -- 网页最近一次上报的标题
        custom_title TEXT,                    -- 用户起的名，NULL 为未改名
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS flashcard_decks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        cover_color TEXT DEFAULT '#2563eb',
        emoji TEXT DEFAULT '🧠',
        sort_order INTEGER DEFAULT 0,
        meta TEXT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS flashcards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        deck_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        prompt TEXT NOT NULL,
        detail TEXT DEFAULT '',
        data TEXT NOT NULL,
        tags TEXT DEFAULT '[]',
        difficulty TEXT DEFAULT 'standard',
        due_time INTEGER NOT NULL,
        last_review_time INTEGER,
        review_count INTEGER DEFAULT 0,
        memory_stability REAL,
        memory_difficulty REAL,
        status TEXT DEFAULT 'new',
        reference_summary TEXT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        FOREIGN KEY(deck_id) REFERENCES flashcard_decks(id)
      );
CREATE TABLE IF NOT EXISTS flashcard_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id INTEGER NOT NULL,
        deck_id INTEGER NOT NULL,
        rating TEXT NOT NULL,
        review_time INTEGER NOT NULL,
        interval INTEGER NOT NULL,
        stability REAL NOT NULL DEFAULT 0,
        difficulty REAL NOT NULL DEFAULT 0,
        notes TEXT,
        FOREIGN KEY(card_id) REFERENCES flashcards(id),
        FOREIGN KEY(deck_id) REFERENCES flashcard_decks(id)
      );
CREATE TABLE IF NOT EXISTS flashcard_references (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            card_id INTEGER NOT NULL,
            content_id INTEGER NOT NULL,
            ref_type TEXT NOT NULL,
            title TEXT NOT NULL,
            create_time INTEGER NOT NULL,
            update_time INTEGER NOT NULL
          );
CREATE TABLE IF NOT EXISTS vibe_learning_resources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        sort_index INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        name TEXT NOT NULL,
        original_path TEXT NOT NULL,
        markdown_path TEXT,
        resource_type TEXT NOT NULL,
        file_size INTEGER,
        duration INTEGER, source_type TEXT, source_meta_info TEXT, transcript_segments TEXT,
        FOREIGN KEY(project_id) REFERENCES vibe_learning_project(id)
      );
CREATE TABLE IF NOT EXISTS vl_note (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        content_id INTEGER NOT NULL,
        title TEXT NOT NULL
      , type TEXT NOT NULL DEFAULT 'note');
CREATE TABLE IF NOT EXISTS vl_quiz_set (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        emoji TEXT DEFAULT '📝',
        resource_ids TEXT DEFAULT '[]',
        prompt TEXT,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );
CREATE TABLE IF NOT EXISTS vl_quiz_item (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quiz_set_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        prompt TEXT NOT NULL,
        detail TEXT DEFAULT '[]',
        data TEXT NOT NULL,
        tags TEXT DEFAULT '[]',
        difficulty TEXT DEFAULT 'standard',
        sort_order INTEGER DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        FOREIGN KEY(quiz_set_id) REFERENCES vl_quiz_set(id)
      );
CREATE TABLE IF NOT EXISTS vl_quiz_record (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quiz_set_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        score REAL NOT NULL,
        correct_count INTEGER NOT NULL,
        total_count INTEGER NOT NULL,
        answers TEXT NOT NULL,
        duration INTEGER NOT NULL,
        create_time INTEGER NOT NULL,
        FOREIGN KEY(quiz_set_id) REFERENCES vl_quiz_set(id)
      );
-- 漫步重温记录：按实体地址（kind + entity_id）记录上次被漫步到的时间与屏蔽状态
CREATE TABLE IF NOT EXISTS walk_visits (
        kind TEXT NOT NULL,
        entity_id INTEGER NOT NULL,
        last_seen_time INTEGER NOT NULL,
        seen_count INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL,
        PRIMARY KEY (kind, entity_id)
      );
-- 今日漫步牌堆：按本地日期缓存当天抽出的 5 张（items 为 WalkItem JSON），保证当天重进不换牌；cursor 为已翻过的张数
CREATE TABLE IF NOT EXISTS walk_daily_decks (
        date TEXT PRIMARY KEY NOT NULL,
        items TEXT NOT NULL,
        cursor INTEGER NOT NULL DEFAULT 0,
        create_time INTEGER NOT NULL,
        update_time INTEGER NOT NULL
      );

-- 助理操作回执与撤销材料；请求身份在当前库内唯一。
CREATE TABLE IF NOT EXISTS task_assistant_operation (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  tool_name TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  request_json TEXT,
  conversation_key TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed','undone')),
  phase TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  result_json TEXT,
  error_json TEXT,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  undo_until INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_assistant_batch ON task_assistant_operation(batch_id, create_time);
CREATE INDEX IF NOT EXISTS idx_task_assistant_status ON task_assistant_operation(status, update_time);
CREATE INDEX IF NOT EXISTS idx_task_assistant_expiry ON task_assistant_operation(undo_until);

-- 一份操作对正文只持有一个保留引用，释放时经过内容层。
CREATE TABLE IF NOT EXISTS task_assistant_content_pin (
  operation_id TEXT NOT NULL,
  content_id INTEGER NOT NULL,
  content_created_at INTEGER NOT NULL,
  PRIMARY KEY(operation_id, content_id)
);

CREATE TABLE IF NOT EXISTS doc_task_calendar_link (
  calendar_event_id INTEGER PRIMARY KEY,
  content_id INTEGER NOT NULL,
  content_created_at INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  series_id TEXT,
  occurrence_date TEXT,
  create_time INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_doc_task_calendar_source ON doc_task_calendar_link(content_id, task_id);

CREATE TABLE IF NOT EXISTS todo_recurrence_history (
  series_id TEXT PRIMARY KEY,
  todo_item_id INTEGER NOT NULL,
  todo_created_at INTEGER NOT NULL,
  effective_date TEXT NOT NULL,
  rule_json TEXT,
  create_time INTEGER NOT NULL,
  UNIQUE(todo_item_id, todo_created_at, effective_date)
);
CREATE INDEX IF NOT EXISTS idx_todo_recurrence_history_task ON todo_recurrence_history(todo_item_id, todo_created_at);

CREATE TABLE IF NOT EXISTS todo_occurrence_override (
  todo_item_id INTEGER NOT NULL,
  todo_created_at INTEGER NOT NULL,
  series_id TEXT NOT NULL,
  occurrence_date TEXT NOT NULL,
  state_json TEXT NOT NULL,
  update_time INTEGER NOT NULL,
  PRIMARY KEY(todo_item_id, todo_created_at, series_id, occurrence_date)
);

CREATE TABLE IF NOT EXISTS todo_schedule_occurrence (
  calendar_event_id INTEGER PRIMARY KEY,
  series_id TEXT NOT NULL,
  occurrence_date TEXT NOT NULL
);

-- 提醒：owner_type = 'todo' 时只存首个之外的追加提醒（首个仍在 todo_item.remind_before），
-- 'event' 时存日程的全部提醒；offset_ms = 基准时刻 - 提醒时刻（全天日程基准为当天零点）。
CREATE TABLE IF NOT EXISTS item_reminder (
  owner_type TEXT NOT NULL CHECK(owner_type IN ('todo','event')),
  owner_id INTEGER NOT NULL,
  offset_ms INTEGER NOT NULL,
  PRIMARY KEY(owner_type, owner_id, offset_ms)
) WITHOUT ROWID;
-- 只认 remind_before 的写入方改动首个提醒时，追加提醒随之失效，保持「单值写入 = 只剩一个提醒」。
CREATE TRIGGER IF NOT EXISTS trg_item_reminder_todo_reset
AFTER UPDATE OF remind_before ON todo_item
WHEN OLD.remind_before IS NOT NEW.remind_before
BEGIN
  DELETE FROM item_reminder WHERE owner_type = 'todo' AND owner_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_item_reminder_todo_delete
AFTER DELETE ON todo_item
BEGIN
  DELETE FROM item_reminder WHERE owner_type = 'todo' AND owner_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_item_reminder_event_delete
AFTER DELETE ON calendar_event
BEGIN
  DELETE FROM item_reminder WHERE owner_type = 'event' AND owner_id = OLD.id;
END;

-- 日程原生重复规则（每条主日程最多 1 条规则；weekdays / month_weekday 遵循 0=周日..6=周六）。
CREATE TABLE IF NOT EXISTS calendar_event_recurrence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK(type IN ('daily','weekdays','weekly','monthly','yearly')),
  interval INTEGER NOT NULL DEFAULT 1 CHECK(interval >= 1),
  weekdays TEXT,
  month_day INTEGER,
  month_nth INTEGER,
  month_weekday INTEGER,
  year_month INTEGER,
  year_day INTEGER,
  end_date INTEGER,
  max_occurrences INTEGER,
  exclude_holidays INTEGER NOT NULL DEFAULT 0 CHECK(exclude_holidays IN (0,1)),
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

-- 日程重复单次例外（仅此日程删除，或编辑后拆出独立 override_event_id）。
CREATE TABLE IF NOT EXISTS calendar_event_exception (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  occurrence_date INTEGER NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK(is_deleted IN (0,1)),
  override_event_id INTEGER,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  UNIQUE(event_id, occurrence_date)
);

-- 日程关联多笔记（对称 todo_note_link，业务层经 ContentTable 维护 ref_count）。
CREATE TABLE IF NOT EXISTS calendar_event_note_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  content_id INTEGER NOT NULL,
  title TEXT,
  type TEXT,
  sort_index INTEGER NOT NULL DEFAULT 0,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

-- 提醒投递与推迟状态（持久化去重 + Snooze）。
CREATE TABLE IF NOT EXISTS reminder_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reminder_key TEXT NOT NULL UNIQUE,
  owner_type TEXT NOT NULL CHECK(owner_type IN ('todo','event')),
  owner_id INTEGER NOT NULL,
  occurrence_date INTEGER,
  status TEXT NOT NULL CHECK(status IN ('delivered','snoozed','dismissed')),
  snooze_until INTEGER,
  fired_at INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

DROP TRIGGER IF EXISTS trg_calendar_event_recurrence_cleanup;
CREATE TRIGGER IF NOT EXISTS trg_calendar_event_recurrence_cleanup
AFTER DELETE ON calendar_event
BEGIN
  DELETE FROM calendar_event_recurrence WHERE event_id = OLD.id;
  DELETE FROM calendar_event_exception WHERE event_id = OLD.id;
  UPDATE calendar_event_exception SET is_deleted = 1, override_event_id = NULL,
    update_time = MAX(update_time + 1, OLD.update_time)
    WHERE override_event_id = OLD.id;
  DELETE FROM reminder_delivery WHERE owner_type = 'event' AND owner_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_todo_reminder_delivery_cleanup
AFTER DELETE ON todo_item
BEGIN
  DELETE FROM reminder_delivery WHERE owner_type = 'todo' AND owner_id = OLD.id;
END;

-- 文档待办提醒使用正文身份键，不冒用独立待办的 owner_id。
CREATE TABLE IF NOT EXISTS document_reminder_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reminder_key TEXT NOT NULL UNIQUE,
  owner_type TEXT NOT NULL CHECK(owner_type = 'document'),
  owner_id INTEGER NOT NULL,
  occurrence_date INTEGER,
  status TEXT NOT NULL CHECK(status IN ('delivered','snoozed','dismissed')),
  snooze_until INTEGER,
  fired_at INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

CREATE TRIGGER IF NOT EXISTS trg_document_reminder_delivery_cleanup
AFTER DELETE ON contents
BEGIN
  DELETE FROM document_reminder_delivery WHERE owner_id = OLD.id;
END;

-- 业务变更随领域事务提交；序号不依赖时钟，删除保留原对象身份。
CREATE TABLE IF NOT EXISTS data_change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('upsert','delete')),
  action TEXT CHECK(action IN ('created','updated','deleted'))
);
-- 未指定动作的关联失效记为 updated，删除始终保留删除动作。
CREATE TRIGGER IF NOT EXISTS dc_log_action AFTER INSERT ON data_change_log WHEN NEW.action IS NULL
BEGIN
  UPDATE data_change_log SET action=CASE WHEN NEW.operation='delete' THEN 'deleted' ELSE 'updated' END WHERE seq=NEW.seq;
END;
CREATE INDEX IF NOT EXISTS idx_data_change_domain_seq ON data_change_log(domain,seq);
CREATE TABLE IF NOT EXISTS data_change_state (
  id TEXT PRIMARY KEY CHECK(id='main'),
  protocol_version INTEGER NOT NULL,
  pruned_through INTEGER NOT NULL DEFAULT 0,
  retention INTEGER NOT NULL DEFAULT 100000 CHECK(retention>0)
) WITHOUT ROWID;
INSERT OR IGNORE INTO data_change_state(id,protocol_version,pruned_through) VALUES('main',1,0);
-- 没有插件读取时也有界保留，清理及边界随原业务事务共同提交。
CREATE TRIGGER IF NOT EXISTS dc_log_retention AFTER INSERT ON data_change_log
WHEN NEW.seq > (SELECT retention FROM data_change_state WHERE id='main')
BEGIN
  UPDATE data_change_state SET pruned_through=MAX(pruned_through,NEW.seq-retention) WHERE id='main';
  DELETE FROM data_change_log WHERE seq<=(SELECT pruned_through FROM data_change_state WHERE id='main');
END;


CREATE TRIGGER IF NOT EXISTS dc_todo_item_insert AFTER INSERT ON todo_item
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||NEW.id||':'||NEW.create_time,'upsert','created';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.parent_id WHERE NEW.parent_id IS NOT NULL UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_item_update AFTER UPDATE ON todo_item WHEN OLD.id IS NOT NEW.id OR OLD.group_id IS NOT NEW.group_id OR OLD.parent_id IS NOT NEW.parent_id OR OLD.title IS NOT NEW.title OR OLD.description_content_id IS NOT NEW.description_content_id OR OLD.is_completed IS NOT NEW.is_completed OR OLD.due_at IS NOT NEW.due_at OR OLD.completed_at IS NOT NEW.completed_at OR OLD.is_archived IS NOT NEW.is_archived OR OLD.create_time IS NOT NEW.create_time OR OLD.type IS NOT NEW.type OR OLD.start_at IS NOT NEW.start_at OR OLD.remind_before IS NOT NEW.remind_before
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||OLD.id||':'||OLD.create_time,'delete' WHERE OLD.id IS NOT NEW.id OR OLD.create_time IS NOT NEW.create_time;
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||NEW.id||':'||NEW.create_time,'upsert',CASE WHEN OLD.id IS NOT NEW.id OR OLD.create_time IS NOT NEW.create_time THEN 'created' ELSE 'updated' END;
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.parent_id WHERE OLD.parent_id IS NOT NULL UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.parent_id WHERE NEW.parent_id IS NOT NULL UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

-- 独立捕获仅优先级或标签发生变化的更新。
CREATE TRIGGER IF NOT EXISTS dc_todo_item_meta_update
AFTER UPDATE OF priority,tags ON todo_item
WHEN (OLD.priority,OLD.tags) IS NOT (NEW.priority,NEW.tags)
 AND (OLD.id,OLD.group_id,OLD.parent_id,OLD.title,OLD.description_content_id,OLD.is_completed,OLD.due_at,OLD.completed_at,OLD.is_archived,OLD.create_time,OLD.type,OLD.start_at,OLD.remind_before)
  IS (NEW.id,NEW.group_id,NEW.parent_id,NEW.title,NEW.description_content_id,NEW.is_completed,NEW.due_at,NEW.completed_at,NEW.is_archived,NEW.create_time,NEW.type,NEW.start_at,NEW.remind_before)
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation,action) VALUES('todo','todo:'||NEW.id||':'||NEW.create_time,'upsert','updated');
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_item_delete AFTER DELETE ON todo_item
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||OLD.id||':'||OLD.create_time,'delete';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.parent_id WHERE OLD.parent_id IS NOT NULL UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_insert AFTER INSERT ON calendar_event
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'event',NEW.id||':'||NEW.create_time,'upsert','created';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id WHERE NEW.todo_item_id IS NOT NULL UNION SELECT todo_item_id FROM todo_calendar_mapping WHERE calendar_event_id=NEW.id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_update AFTER UPDATE ON calendar_event WHEN OLD.id IS NOT NEW.id OR OLD.create_time IS NOT NEW.create_time OR OLD.calendar_id IS NOT NEW.calendar_id OR OLD.title IS NOT NEW.title OR OLD.detail_content_id IS NOT NEW.detail_content_id OR OLD.start_date IS NOT NEW.start_date OR OLD.end_date IS NOT NEW.end_date OR OLD.start_time IS NOT NEW.start_time OR OLD.end_time IS NOT NEW.end_time OR OLD.color IS NOT NEW.color OR OLD.all_day IS NOT NEW.all_day OR OLD.todo_item_id IS NOT NEW.todo_item_id OR OLD.location IS NOT NEW.location
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',OLD.id||':'||OLD.create_time,'delete' WHERE OLD.id IS NOT NEW.id OR OLD.create_time IS NOT NEW.create_time;
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'event',NEW.id||':'||NEW.create_time,'upsert',CASE WHEN OLD.id IS NOT NEW.id OR OLD.create_time IS NOT NEW.create_time THEN 'created' ELSE 'updated' END;
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id WHERE OLD.todo_item_id IS NOT NULL UNION SELECT todo_item_id FROM todo_calendar_mapping WHERE calendar_event_id=OLD.id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id WHERE NEW.todo_item_id IS NOT NULL UNION SELECT todo_item_id FROM todo_calendar_mapping WHERE calendar_event_id=NEW.id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

-- 旧端开库会重建普通更新触发器；独立捕获仅新版字段发生变化的更新。
CREATE TRIGGER IF NOT EXISTS dc_calendar_event_zone_update
AFTER UPDATE OF start_utc_ms,end_utc_ms,start_time_zone,end_time_zone ON calendar_event
WHEN (OLD.start_utc_ms,OLD.end_utc_ms,OLD.start_time_zone,OLD.end_time_zone)
  IS NOT (NEW.start_utc_ms,NEW.end_utc_ms,NEW.start_time_zone,NEW.end_time_zone)
 AND (OLD.id,OLD.create_time,OLD.calendar_id,OLD.title,OLD.detail_content_id,OLD.start_date,OLD.end_date,OLD.start_time,OLD.end_time,OLD.color,OLD.all_day,OLD.todo_item_id,OLD.location)
  IS (NEW.id,NEW.create_time,NEW.calendar_id,NEW.title,NEW.detail_content_id,NEW.start_date,NEW.end_date,NEW.start_time,NEW.end_time,NEW.color,NEW.all_day,NEW.todo_item_id,NEW.location)
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation,action) VALUES('event',NEW.id||':'||NEW.create_time,'upsert','updated');
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_delete AFTER DELETE ON calendar_event
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',OLD.id||':'||OLD.create_time,'delete';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id WHERE OLD.todo_item_id IS NOT NULL UNION SELECT todo_item_id FROM todo_calendar_mapping WHERE calendar_event_id=OLD.id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_group_insert AFTER INSERT ON todo_group
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo-list',CAST(NEW.id AS TEXT),'upsert','created';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT id FROM todo_item WHERE group_id=NEW.id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_group_update AFTER UPDATE ON todo_group WHEN OLD.id IS NOT NEW.id OR OLD.title IS NOT NEW.title OR OLD.color IS NOT NEW.color OR OLD.is_archived IS NOT NEW.is_archived OR OLD.create_time IS NOT NEW.create_time OR OLD.is_system IS NOT NEW.is_system OR OLD.system_type IS NOT NEW.system_type
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo-list',CAST(OLD.id AS TEXT),'delete' WHERE OLD.id IS NOT NEW.id;
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo-list',CAST(NEW.id AS TEXT),'upsert',CASE WHEN OLD.id IS NOT NEW.id THEN 'created' ELSE 'updated' END;
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT id FROM todo_item WHERE group_id=NEW.id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_group_delete AFTER DELETE ON todo_group
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo-list',CAST(OLD.id AS TEXT),'delete';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT id FROM todo_item WHERE group_id=OLD.id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_insert AFTER INSERT ON calendar
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'calendar',CAST(NEW.id AS TEXT),'upsert','created';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE calendar_id=NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_update AFTER UPDATE ON calendar WHEN OLD.id IS NOT NEW.id OR OLD.create_time IS NOT NEW.create_time OR OLD.title IS NOT NEW.title OR OLD.color IS NOT NEW.color OR OLD.archived IS NOT NEW.archived OR OLD.visible IS NOT NEW.visible OR OLD.group_id IS NOT NEW.group_id
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'calendar',CAST(OLD.id AS TEXT),'delete' WHERE OLD.id IS NOT NEW.id;
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'calendar',CAST(NEW.id AS TEXT),'upsert',CASE WHEN OLD.id IS NOT NEW.id THEN 'created' ELSE 'updated' END;
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE calendar_id=NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_delete AFTER DELETE ON calendar
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'calendar',CAST(OLD.id AS TEXT),'delete';
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE calendar_id=OLD.id);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_group_insert AFTER INSERT ON calendar_group
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'calendar',CAST(c.id AS TEXT),'upsert' FROM calendar c WHERE c.id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected));
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE calendar_id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected)));
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_group_update AFTER UPDATE ON calendar_group WHEN OLD.is_system IS NOT NEW.is_system OR OLD.parent_group_id IS NOT NEW.parent_group_id OR OLD.id IS NOT NEW.id
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'calendar',CAST(c.id AS TEXT),'upsert' FROM calendar c WHERE c.id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected));
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE calendar_id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected)));
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'calendar',CAST(c.id AS TEXT),'upsert' FROM calendar c WHERE c.id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected));
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE calendar_id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected)));
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_group_delete AFTER DELETE ON calendar_group
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'calendar',CAST(c.id AS TEXT),'upsert' FROM calendar c WHERE c.id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected));
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE calendar_id IN (SELECT id FROM calendar WHERE group_id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.id UNION SELECT g.id FROM calendar_group g JOIN affected a ON g.parent_group_id=a.id) SELECT id FROM affected)));
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_insert AFTER INSERT ON todo_recurrence
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_update AFTER UPDATE ON todo_recurrence WHEN OLD.id IS NOT NEW.id OR OLD.todo_item_id IS NOT NEW.todo_item_id OR OLD.type IS NOT NEW.type OR OLD.interval IS NOT NEW.interval OR OLD.weekdays IS NOT NEW.weekdays OR OLD.month_day IS NOT NEW.month_day OR OLD.year_month IS NOT NEW.year_month OR OLD.year_day IS NOT NEW.year_day OR OLD.exclude_holidays IS NOT NEW.exclude_holidays OR OLD.start_date IS NOT NEW.start_date OR OLD.end_date IS NOT NEW.end_date OR OLD.max_occurrences IS NOT NEW.max_occurrences
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_delete AFTER DELETE ON todo_recurrence
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_history_insert AFTER INSERT ON todo_recurrence_history
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_history_update AFTER UPDATE ON todo_recurrence_history WHEN OLD.series_id IS NOT NEW.series_id OR OLD.todo_item_id IS NOT NEW.todo_item_id OR OLD.todo_created_at IS NOT NEW.todo_created_at OR OLD.effective_date IS NOT NEW.effective_date OR OLD.rule_json IS NOT NEW.rule_json
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_history_delete AFTER DELETE ON todo_recurrence_history
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_completion_insert AFTER INSERT ON todo_recurrence_completion
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM todo_recurrence WHERE id=NEW.recurrence_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_completion_update AFTER UPDATE ON todo_recurrence_completion WHEN OLD.id IS NOT NEW.id OR OLD.recurrence_id IS NOT NEW.recurrence_id OR OLD.scheduled_date IS NOT NEW.scheduled_date OR OLD.completed_at IS NOT NEW.completed_at OR OLD.skipped IS NOT NEW.skipped
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM todo_recurrence WHERE id=OLD.recurrence_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM todo_recurrence WHERE id=NEW.recurrence_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_recurrence_completion_delete AFTER DELETE ON todo_recurrence_completion
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM todo_recurrence WHERE id=OLD.recurrence_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_occurrence_override_insert AFTER INSERT ON todo_occurrence_override
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_occurrence_override_update AFTER UPDATE ON todo_occurrence_override WHEN OLD.todo_item_id IS NOT NEW.todo_item_id OR OLD.todo_created_at IS NOT NEW.todo_created_at OR OLD.series_id IS NOT NEW.series_id OR OLD.occurrence_date IS NOT NEW.occurrence_date OR OLD.state_json IS NOT NEW.state_json
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_occurrence_override_delete AFTER DELETE ON todo_occurrence_override
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_calendar_mapping_insert AFTER INSERT ON todo_calendar_mapping
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_calendar_mapping_update AFTER UPDATE ON todo_calendar_mapping WHEN OLD.id IS NOT NEW.id OR OLD.todo_item_id IS NOT NEW.todo_item_id OR OLD.calendar_event_id IS NOT NEW.calendar_event_id OR OLD.sync_type IS NOT NEW.sync_type OR OLD.recurrence_date IS NOT NEW.recurrence_date
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.calendar_event_id);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_calendar_mapping_delete AFTER DELETE ON todo_calendar_mapping
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_item_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_note_link_insert AFTER INSERT ON todo_note_link
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_note_link_update AFTER UPDATE ON todo_note_link WHEN OLD.id IS NOT NEW.id OR OLD.todo_id IS NOT NEW.todo_id OR OLD.content_id IS NOT NEW.content_id OR OLD.title IS NOT NEW.title OR OLD.type IS NOT NEW.type OR OLD.sort_index IS NOT NEW.sort_index
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.todo_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_note_link_delete AFTER DELETE ON todo_note_link
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.todo_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
END;

CREATE TRIGGER IF NOT EXISTS dc_doc_task_calendar_link_insert AFTER INSERT ON doc_task_calendar_link
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_doc_task_calendar_link_update AFTER UPDATE ON doc_task_calendar_link WHEN OLD.calendar_event_id IS NOT NEW.calendar_event_id OR OLD.content_id IS NOT NEW.content_id OR OLD.content_created_at IS NOT NEW.content_created_at OR OLD.task_id IS NOT NEW.task_id OR OLD.series_id IS NOT NEW.series_id OR OLD.occurrence_date IS NOT NEW.occurrence_date
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.calendar_event_id);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_doc_task_calendar_link_delete AFTER DELETE ON doc_task_calendar_link
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_schedule_occurrence_insert AFTER INSERT ON todo_schedule_occurrence
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM calendar_event WHERE id=NEW.calendar_event_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_schedule_occurrence_update AFTER UPDATE ON todo_schedule_occurrence WHEN OLD.calendar_event_id IS NOT NEW.calendar_event_id OR OLD.series_id IS NOT NEW.series_id OR OLD.occurrence_date IS NOT NEW.occurrence_date
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM calendar_event WHERE id=OLD.calendar_event_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.calendar_event_id);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM calendar_event WHERE id=NEW.calendar_event_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_todo_schedule_occurrence_delete AFTER DELETE ON todo_schedule_occurrence
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT todo_item_id FROM calendar_event WHERE id=OLD.calendar_event_id UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.calendar_event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_item_reminder_insert AFTER INSERT ON item_reminder
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.owner_id WHERE NEW.owner_type='todo' UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.owner_id WHERE NEW.owner_type='event');
END;

CREATE TRIGGER IF NOT EXISTS dc_item_reminder_update AFTER UPDATE ON item_reminder WHEN OLD.owner_type IS NOT NEW.owner_type OR OLD.owner_id IS NOT NEW.owner_id OR OLD.offset_ms IS NOT NEW.offset_ms
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.owner_id WHERE OLD.owner_type='todo' UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.owner_id WHERE OLD.owner_type='event');
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT NEW.owner_id WHERE NEW.owner_type='todo' UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT NEW.owner_id WHERE NEW.owner_type='event');
END;

CREATE TRIGGER IF NOT EXISTS dc_item_reminder_delete AFTER DELETE ON item_reminder
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert' FROM todo_item t WHERE t.id IN (WITH RECURSIVE affected(id) AS (SELECT OLD.owner_id WHERE OLD.owner_type='todo' UNION SELECT p.parent_id FROM todo_item p JOIN affected a ON p.id=a.id WHERE p.parent_id IS NOT NULL) SELECT id FROM affected);
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT OLD.owner_id WHERE OLD.owner_type='event');
END;

CREATE TRIGGER IF NOT EXISTS dc_content_documents_insert AFTER INSERT ON content_documents
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=NEW.content_id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_content_documents_update AFTER UPDATE ON content_documents WHEN OLD.revision IS NOT NEW.revision OR OLD.contract_ids IS NOT NEW.contract_ids OR OLD.format_version IS NOT NEW.format_version
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=NEW.content_id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_content_documents_delete AFTER DELETE ON content_documents
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=OLD.content_id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_contents_update AFTER UPDATE ON contents WHEN OLD.content IS NOT NEW.content
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=NEW.id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS dc_contents_delete AFTER DELETE ON contents
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=OLD.id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS dc_content_document_blocks_insert AFTER INSERT ON content_document_blocks
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=NEW.content_id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_content_document_blocks_update AFTER UPDATE ON content_document_blocks WHEN OLD.content IS NOT NEW.content
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=NEW.content_id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_content_document_blocks_delete AFTER DELETE ON content_document_blocks
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (SELECT id FROM calendar_event WHERE detail_content_id=OLD.content_id);
  INSERT INTO data_change_log(domain,entity_id,operation,action) SELECT 'todo','todo:'||t.id||':'||t.create_time,'upsert','updated' FROM todo_item t WHERE t.description_content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_recurrence_insert AFTER INSERT ON calendar_event_recurrence
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id=NEW.event_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_recurrence_update AFTER UPDATE ON calendar_event_recurrence WHEN OLD.event_id IS NOT NEW.event_id OR OLD.type IS NOT NEW.type OR OLD.interval IS NOT NEW.interval OR OLD.weekdays IS NOT NEW.weekdays OR OLD.month_day IS NOT NEW.month_day OR OLD.month_nth IS NOT NEW.month_nth OR OLD.month_weekday IS NOT NEW.month_weekday OR OLD.year_month IS NOT NEW.year_month OR OLD.year_day IS NOT NEW.year_day OR OLD.end_date IS NOT NEW.end_date OR OLD.max_occurrences IS NOT NEW.max_occurrences
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (OLD.event_id,NEW.event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_recurrence_delete AFTER DELETE ON calendar_event_recurrence
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id=OLD.event_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_exception_insert AFTER INSERT ON calendar_event_exception
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id=NEW.event_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_exception_update AFTER UPDATE ON calendar_event_exception WHEN OLD.event_id IS NOT NEW.event_id OR OLD.occurrence_date IS NOT NEW.occurrence_date OR OLD.is_deleted IS NOT NEW.is_deleted OR OLD.override_event_id IS NOT NEW.override_event_id
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (OLD.event_id,NEW.event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_exception_delete AFTER DELETE ON calendar_event_exception
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id=OLD.event_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_note_link_insert AFTER INSERT ON calendar_event_note_link
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id=NEW.event_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_note_link_update AFTER UPDATE ON calendar_event_note_link WHEN OLD.event_id IS NOT NEW.event_id OR OLD.content_id IS NOT NEW.content_id OR OLD.title IS NOT NEW.title OR OLD.type IS NOT NEW.type OR OLD.sort_index IS NOT NEW.sort_index
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id IN (OLD.event_id,NEW.event_id);
END;

CREATE TRIGGER IF NOT EXISTS dc_calendar_event_note_link_delete AFTER DELETE ON calendar_event_note_link
BEGIN
  INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'event',e.id||':'||e.create_time,'upsert' FROM calendar_event e WHERE e.id=OLD.event_id;
END;

-- 正文任务身份与正文主库投影同事务更新；查询索引不是可靠变化来源。
CREATE TABLE IF NOT EXISTS document_task_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content_id INTEGER NOT NULL,
  content_created_at INTEGER NOT NULL,
  part_key TEXT NOT NULL,
  task_id TEXT NOT NULL,
  UNIQUE(content_id,content_created_at,part_key,task_id)
);
CREATE INDEX IF NOT EXISTS idx_document_task_identity_content ON document_task_identities(content_id,part_key);
CREATE INDEX IF NOT EXISTS idx_document_task_identity_task ON document_task_identities(content_id,content_created_at,task_id);
CREATE TABLE IF NOT EXISTS document_task_projection_state (
  id TEXT PRIMARY KEY CHECK(id='main'),
  version INTEGER NOT NULL,
  after_content_id INTEGER NOT NULL DEFAULT 0,
  ready INTEGER NOT NULL DEFAULT 0,
  epoch TEXT NOT NULL DEFAULT (lower(hex(randomblob(16))))
) WITHOUT ROWID;
INSERT OR IGNORE INTO document_task_projection_state(id,version) VALUES('main',1);
CREATE TABLE IF NOT EXISTS document_task_projection_errors (
  content_id INTEGER NOT NULL,
  part_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY(content_id,part_key)
) WITHOUT ROWID;

CREATE VIEW IF NOT EXISTS document_task_projection_parts AS
SELECT id AS content_id,create_time AS content_created_at,'' AS part_key,content FROM contents WHERE content IS NOT NULL
UNION ALL
SELECT b.content_id,c.create_time,b.block_id,b.content FROM content_document_blocks b JOIN contents c ON c.id=b.content_id WHERE c.content IS NULL;
CREATE VIEW IF NOT EXISTS document_task_projection_candidates AS
SELECT p.content_id,p.content_created_at,p.part_key,CAST(json_extract(j.value,'$.taskId') AS TEXT) AS task_id
FROM document_task_projection_parts p,json_tree(CASE WHEN json_valid(p.content) THEN p.content ELSE '[]' END) j
WHERE j.type='object' AND CASE WHEN j.type='object' THEN json_extract(j.value,'$.type') END='check-list-item'
AND CASE WHEN j.type='object' THEN json_type(j.value,'$.taskId') END='text'
AND CASE WHEN j.type='object' THEN length(json_extract(j.value,'$.taskId')) END>0;
CREATE VIEW IF NOT EXISTS document_task_invalid_parts AS
SELECT content_id,part_key,'invalid task projection' AS reason FROM document_task_projection_parts p
WHERE NOT json_valid(p.content) OR json_type(CASE WHEN json_valid(p.content) THEN p.content ELSE 'null' END) NOT IN ('array','object')
OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(p.content) THEN p.content ELSE '[]' END) j
WHERE j.type='object' AND CASE WHEN j.type='object' THEN json_extract(j.value,'$.type') END='check-list-item'
AND (CASE WHEN j.type='object' THEN json_type(j.value,'$.taskId') END IS NOT 'text' OR CASE WHEN j.type='object' THEN length(json_extract(j.value,'$.taskId')) END=0))
OR EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(p.content) THEN p.content ELSE '[]' END) j
WHERE j.type='object' AND CASE WHEN j.type='object' THEN json_extract(j.value,'$.type') END='check-list-item'
AND CASE WHEN j.type='object' THEN json_type(j.value,'$.taskId') END='text'
AND CASE WHEN j.type='object' THEN length(json_extract(j.value,'$.taskId')) END>0
GROUP BY CAST(json_extract(j.value,'$.taskId') AS TEXT) HAVING COUNT(*)>1);
CREATE VIEW IF NOT EXISTS document_task_source_contents AS
SELECT content_id FROM cards WHERE content_id IS NOT NULL
UNION ALL SELECT content_id FROM articles WHERE is_delete=0 AND content_id IS NOT NULL
UNION ALL SELECT content_id FROM project_item WHERE content_id IS NOT NULL
UNION ALL SELECT s.content_id FROM diary_segments s JOIN diary_entries d ON d.id=s.diary_id
UNION ALL SELECT content_id FROM diary_entries WHERE content_id IS NOT NULL;
CREATE VIEW IF NOT EXISTS document_task_visible_identities AS
SELECT i.* FROM document_task_identities i JOIN contents c ON c.id=i.content_id AND c.create_time=i.content_created_at
WHERE EXISTS(SELECT 1 FROM document_task_source_contents s WHERE s.content_id=i.content_id)
AND NOT EXISTS(SELECT 1 FROM doc_task_settings s WHERE s.content_id=i.content_id AND (s.kind='excluded' OR (s.kind='promoted' AND s.task_id=i.task_id)));

CREATE TRIGGER IF NOT EXISTS dc_document_task_identity_insert AFTER INSERT ON document_task_identities BEGIN
INSERT INTO data_change_log(domain,entity_id,operation,action) VALUES('todo',(CASE WHEN instr(NEW.task_id,'@')>0 OR substr(NEW.task_id,1,1)='~' OR instr(NEW.task_id,char(10))>0 OR instr(NEW.task_id,char(13))>0 OR instr(NEW.task_id,char(8232))>0 OR instr(NEW.task_id,char(8233))>0 THEN 'document:v2:'||NEW.content_id||':'||NEW.content_created_at||':'||hex(CAST(NEW.task_id AS BLOB)) ELSE 'document:'||NEW.content_id||':'||NEW.content_created_at||':'||NEW.task_id END),'upsert','created');
DELETE FROM document_task_projection_errors WHERE content_id=NEW.content_id AND part_key='!duplicate/'||NEW.task_id;
INSERT INTO document_task_projection_errors SELECT NEW.content_id,'!duplicate/'||NEW.task_id,'duplicate task identity'
WHERE (SELECT COUNT(*) FROM document_task_identities WHERE content_id=NEW.content_id AND content_created_at=NEW.content_created_at AND task_id=NEW.task_id)>1;
END;
CREATE TRIGGER IF NOT EXISTS dc_document_task_identity_delete AFTER DELETE ON document_task_identities BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) VALUES('todo',(CASE WHEN instr(OLD.task_id,'@')>0 OR substr(OLD.task_id,1,1)='~' OR instr(OLD.task_id,char(10))>0 OR instr(OLD.task_id,char(13))>0 OR instr(OLD.task_id,char(8232))>0 OR instr(OLD.task_id,char(8233))>0 THEN 'document:v2:'||OLD.content_id||':'||OLD.content_created_at||':'||hex(CAST(OLD.task_id AS BLOB)) ELSE 'document:'||OLD.content_id||':'||OLD.content_created_at||':'||OLD.task_id END),'delete');
DELETE FROM document_task_projection_errors WHERE content_id=OLD.content_id AND part_key='!duplicate/'||OLD.task_id;
INSERT INTO document_task_projection_errors SELECT OLD.content_id,'!duplicate/'||OLD.task_id,'duplicate task identity'
WHERE (SELECT COUNT(*) FROM document_task_identities WHERE content_id=OLD.content_id AND content_created_at=OLD.content_created_at AND task_id=OLD.task_id)>1;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_contents_insert AFTER INSERT ON contents
BEGIN
DELETE FROM document_task_projection_errors WHERE content_id=NEW.id AND part_key='';
INSERT INTO document_task_projection_errors SELECT content_id,part_key,reason FROM document_task_invalid_parts WHERE content_id=NEW.id AND part_key='';
DELETE FROM document_task_identities WHERE content_id=NEW.id AND part_key='' AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.id AND part_key='') AND (content_created_at IS NOT (SELECT create_time FROM contents WHERE id=NEW.id) OR task_id NOT IN (SELECT task_id FROM document_task_projection_candidates WHERE content_id=NEW.id AND part_key=''));
INSERT OR IGNORE INTO document_task_identities(content_id,content_created_at,part_key,task_id)
SELECT content_id,content_created_at,part_key,task_id FROM document_task_projection_candidates WHERE content_id=NEW.id AND part_key='' AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.id AND part_key='');
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_contents_update AFTER UPDATE ON contents WHEN OLD.content IS NOT NEW.content OR OLD.create_time IS NOT NEW.create_time
BEGIN
DELETE FROM document_task_projection_errors WHERE content_id=NEW.id AND part_key='';
INSERT INTO document_task_projection_errors SELECT content_id,part_key,reason FROM document_task_invalid_parts WHERE content_id=NEW.id AND part_key='';
DELETE FROM document_task_identities WHERE content_id=NEW.id AND part_key='' AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.id AND part_key='') AND (content_created_at IS NOT (SELECT create_time FROM contents WHERE id=NEW.id) OR task_id NOT IN (SELECT task_id FROM document_task_projection_candidates WHERE content_id=NEW.id AND part_key=''));
INSERT OR IGNORE INTO document_task_identities(content_id,content_created_at,part_key,task_id)
SELECT content_id,content_created_at,part_key,task_id FROM document_task_projection_candidates WHERE content_id=NEW.id AND part_key='' AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.id AND part_key='');
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_contents_split AFTER UPDATE OF content ON contents WHEN OLD.content IS NOT NULL AND NEW.content IS NULL
BEGIN
INSERT OR IGNORE INTO document_task_projection_errors SELECT content_id,part_key,reason FROM document_task_invalid_parts WHERE content_id=NEW.id;
INSERT OR IGNORE INTO document_task_identities(content_id,content_created_at,part_key,task_id)
SELECT p.content_id,p.content_created_at,p.part_key,p.task_id FROM document_task_projection_candidates p
WHERE p.content_id=NEW.id AND NOT EXISTS(SELECT 1 FROM document_task_projection_errors e WHERE e.content_id=p.content_id AND e.part_key=p.part_key);
END;
CREATE TRIGGER IF NOT EXISTS dc_task_content_document_blocks_insert AFTER INSERT ON content_document_blocks
BEGIN
DELETE FROM document_task_projection_errors WHERE content_id=NEW.content_id AND part_key=NEW.block_id;
INSERT INTO document_task_projection_errors SELECT content_id,part_key,reason FROM document_task_invalid_parts WHERE content_id=NEW.content_id AND part_key=NEW.block_id;
DELETE FROM document_task_identities WHERE content_id=NEW.content_id AND part_key=NEW.block_id AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.content_id AND part_key=NEW.block_id) AND (content_created_at IS NOT (SELECT create_time FROM contents WHERE id=NEW.content_id) OR task_id NOT IN (SELECT task_id FROM document_task_projection_candidates WHERE content_id=NEW.content_id AND part_key=NEW.block_id));
INSERT OR IGNORE INTO document_task_identities(content_id,content_created_at,part_key,task_id)
SELECT content_id,content_created_at,part_key,task_id FROM document_task_projection_candidates WHERE content_id=NEW.content_id AND part_key=NEW.block_id AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.content_id AND part_key=NEW.block_id);
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_content_document_blocks_update AFTER UPDATE ON content_document_blocks WHEN OLD.content IS NOT NEW.content OR OLD.content_id IS NOT NEW.content_id OR OLD.block_id IS NOT NEW.block_id
BEGIN
DELETE FROM document_task_projection_errors WHERE content_id=NEW.content_id AND part_key=NEW.block_id;
INSERT INTO document_task_projection_errors SELECT content_id,part_key,reason FROM document_task_invalid_parts WHERE content_id=NEW.content_id AND part_key=NEW.block_id;
DELETE FROM document_task_identities WHERE content_id=NEW.content_id AND part_key=NEW.block_id AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.content_id AND part_key=NEW.block_id) AND (content_created_at IS NOT (SELECT create_time FROM contents WHERE id=NEW.content_id) OR task_id NOT IN (SELECT task_id FROM document_task_projection_candidates WHERE content_id=NEW.content_id AND part_key=NEW.block_id));
INSERT OR IGNORE INTO document_task_identities(content_id,content_created_at,part_key,task_id)
SELECT content_id,content_created_at,part_key,task_id FROM document_task_projection_candidates WHERE content_id=NEW.content_id AND part_key=NEW.block_id AND NOT EXISTS(SELECT 1 FROM document_task_invalid_parts WHERE content_id=NEW.content_id AND part_key=NEW.block_id);
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_contents_delete AFTER DELETE ON contents BEGIN
DELETE FROM document_task_identities WHERE content_id=OLD.id;
DELETE FROM document_task_projection_errors WHERE content_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS dc_task_block_delete AFTER DELETE ON content_document_blocks BEGIN
DELETE FROM document_task_identities WHERE content_id=OLD.content_id AND part_key=OLD.block_id;
DELETE FROM document_task_projection_errors WHERE content_id=OLD.content_id AND part_key=OLD.block_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_cards_insert AFTER INSERT ON cards BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_cards_update AFTER UPDATE ON cards BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_cards_delete AFTER DELETE ON cards BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_articles_insert AFTER INSERT ON articles BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_articles_update AFTER UPDATE ON articles BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_articles_delete AFTER DELETE ON articles BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_project_item_insert AFTER INSERT ON project_item BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_project_item_update AFTER UPDATE ON project_item BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_project_item_delete AFTER DELETE ON project_item BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_diary_segments_insert AFTER INSERT ON diary_segments BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_diary_segments_update AFTER UPDATE ON diary_segments BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_diary_segments_delete AFTER DELETE ON diary_segments BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_diary_entries_insert AFTER INSERT ON diary_entries BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id OR i.content_id IN (SELECT content_id FROM diary_segments WHERE diary_id IN (NEW.id));
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_diary_entries_update AFTER UPDATE ON diary_entries BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id OR i.content_id IN (SELECT content_id FROM diary_segments WHERE diary_id IN (OLD.id,NEW.id));
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_diary_entries_delete AFTER DELETE ON diary_entries BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id IN (SELECT content_id FROM diary_segments WHERE diary_id IN (OLD.id));
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_collaboration_bindings_insert AFTER INSERT ON collaboration_bindings BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_collaboration_bindings_update AFTER UPDATE ON collaboration_bindings BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_collaboration_bindings_delete AFTER DELETE ON collaboration_bindings BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_content_ai_meta_insert AFTER INSERT ON content_ai_meta BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_content_ai_meta_update AFTER UPDATE ON content_ai_meta BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_content_ai_meta_delete AFTER DELETE ON content_ai_meta BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_doc_task_settings_insert AFTER INSERT ON doc_task_settings BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_doc_task_settings_update AFTER UPDATE ON doc_task_settings BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id OR i.content_id=NEW.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_source_doc_task_settings_delete AFTER DELETE ON doc_task_settings BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_group_insert AFTER INSERT ON todo_group BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE 1=1;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_group_update AFTER UPDATE OF title,is_archived,is_system,system_type,id,create_time ON todo_group
WHEN OLD.title IS NOT NEW.title OR OLD.is_archived IS NOT NEW.is_archived OR OLD.is_system IS NOT NEW.is_system OR OLD.system_type IS NOT NEW.system_type OR OLD.id IS NOT NEW.id OR OLD.create_time IS NOT NEW.create_time BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE 1=1;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_group_delete AFTER DELETE ON todo_group BEGIN
INSERT INTO data_change_log(domain,entity_id,operation) SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END FROM document_task_identities i WHERE 1=1;
END;

CREATE TRIGGER IF NOT EXISTS dc_task_block_move AFTER UPDATE OF content_id,block_id ON content_document_blocks
WHEN OLD.content_id IS NOT NEW.content_id OR OLD.block_id IS NOT NEW.block_id
BEGIN
DELETE FROM document_task_identities WHERE content_id=OLD.content_id AND part_key=OLD.block_id;
DELETE FROM document_task_projection_errors WHERE content_id=OLD.content_id AND part_key=OLD.block_id;
INSERT INTO data_change_log(domain,entity_id,operation)
SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),
CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END
FROM document_task_identities i WHERE i.content_id=OLD.content_id;
END;
CREATE TRIGGER IF NOT EXISTS dc_task_block_position AFTER UPDATE OF position ON content_document_blocks WHEN OLD.position IS NOT NEW.position
BEGIN
INSERT INTO data_change_log(domain,entity_id,operation)
SELECT 'todo',(CASE WHEN instr(i.task_id,'@')>0 OR substr(i.task_id,1,1)='~' OR instr(i.task_id,char(10))>0 OR instr(i.task_id,char(13))>0 OR instr(i.task_id,char(8232))>0 OR instr(i.task_id,char(8233))>0 THEN 'document:v2:'||i.content_id||':'||i.content_created_at||':'||hex(CAST(i.task_id AS BLOB)) ELSE 'document:'||i.content_id||':'||i.content_created_at||':'||i.task_id END),
CASE WHEN EXISTS(SELECT 1 FROM document_task_visible_identities v WHERE v.id=i.id) THEN 'upsert' ELSE 'delete' END
FROM document_task_identities i WHERE i.content_id=NEW.content_id;
END;
CREATE TRIGGER IF NOT EXISTS dc_task_content_identity AFTER UPDATE OF create_time ON contents WHEN OLD.create_time IS NOT NEW.create_time
BEGIN
DELETE FROM document_task_identities WHERE content_id=OLD.id AND content_created_at=OLD.create_time;
INSERT OR IGNORE INTO document_task_identities(content_id,content_created_at,part_key,task_id)
SELECT p.content_id,p.content_created_at,p.part_key,p.task_id FROM document_task_projection_candidates p
WHERE p.content_id=NEW.id AND NOT EXISTS(SELECT 1 FROM document_task_projection_errors e WHERE e.content_id=p.content_id AND e.part_key=p.part_key);
END;

-- 插件对业务数据的可恢复操作：删除前的快照或待办撤销凭据，宽限期内可由用户在插件详情页恢复
CREATE TABLE IF NOT EXISTS plugin_operations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  create_time INTEGER NOT NULL,
  restored_time INTEGER
);
CREATE INDEX IF NOT EXISTS idx_plugin_operations_plugin ON plugin_operations(plugin_id, create_time);

-- 插件自建的业务对象：持有一份正文引用，作为搜索、@ 与反链的实体单位；
-- 卸载默认保留；orphaned_time 仅用于识别旧版本留下的标记
CREATE TABLE IF NOT EXISTS plugin_entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content_id INTEGER NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  orphaned_time INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_entities_key ON plugin_entities(plugin_id, kind, key);
CREATE INDEX IF NOT EXISTS idx_plugin_entities_content ON plugin_entities(content_id);
CREATE INDEX IF NOT EXISTS idx_plugin_entities_created ON plugin_entities(plugin_id, kind, create_time, id);

-- 插件声明的内容类型外观（类型名与图标 SVG）：随库保存，插件停用或卸载时保留数据，仍可显示
CREATE TABLE IF NOT EXISTS plugin_entity_kinds (
  plugin_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '',
  update_time INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, kind)
);

-- 插件节点的资源声明（哪些字段是图片、视频、音频或文件）：随库保存，供协作上传与 CLI 在插件不运行时读取
CREATE TABLE IF NOT EXISTS plugin_element_resources (
  plugin_id TEXT NOT NULL,
  type TEXT NOT NULL,
  resources TEXT NOT NULL,
  update_time INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, type)
);

-- 插件私有存储（context.storage）：按插件与键保存 JSON，随主库云同步
CREATE TABLE IF NOT EXISTS plugin_kv (
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  update_time INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, key)
);

-- 插件记录（context.records）：插件内部的结构化数据，按插件与集合保存 JSON，随主库云同步；
-- 卸载默认保留，用户选择清理时与该插件的实体一并删除
CREATE TABLE IF NOT EXISTS plugin_records (
  id TEXT PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  orphaned_time INTEGER
);
CREATE INDEX IF NOT EXISTS idx_plugin_records_created ON plugin_records(plugin_id, collection, create_time, id);

-- 插件关联（context.links）：从插件实体指向任意可引用内容的有序边，随主库云同步；
-- to_kind / to_id 为插件引用的类型与 ID，to_created_at 为建立时目标的创建时间（编号被复用时判为已删除）。
-- 来源实体删除时一并删除（快照随实体进「最近删除」），目标删除时保留
CREATE TABLE IF NOT EXISTS plugin_links (
  id TEXT PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  from_id INTEGER NOT NULL,
  to_kind TEXT NOT NULL,
  to_id TEXT NOT NULL,
  to_created_at INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  sort_index INTEGER NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  create_time INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_links_unique ON plugin_links(from_id, to_kind, to_id, role);
CREATE INDEX IF NOT EXISTS idx_plugin_links_from ON plugin_links(from_id, role, sort_index);
CREATE INDEX IF NOT EXISTS idx_plugin_links_to ON plugin_links(to_kind, to_id);

-- 用户在插件选择窗口中亲手选过的内容：插件此后读取这些引用的标题不需要读取权限；
-- target_created_at 是选择时目标的创建时间，编号被新内容复用时授权不会落到新内容上
CREATE TABLE IF NOT EXISTS plugin_ref_grants (
  plugin_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  target_created_at INTEGER NOT NULL,
  create_time INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, kind, ref_id)
);

-- 插件业务创建回执独立于撤销保留期；删除结果永久失效，重试不复活。
CREATE TABLE IF NOT EXISTS plugin_create_receipts (
  plugin_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  entity TEXT NOT NULL CHECK(entity IN ('todo','event','todo-list','calendar')),
  entity_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  operation_id TEXT NOT NULL,
  retired INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(plugin_id, request_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_plugin_create_target ON plugin_create_receipts(entity, entity_id, created_at);
CREATE TRIGGER IF NOT EXISTS trg_plugin_create_todo_delete
AFTER DELETE ON todo_item BEGIN
  UPDATE plugin_create_receipts SET retired=1 WHERE entity='todo' AND entity_id=OLD.id AND created_at=OLD.create_time;
END;
CREATE TRIGGER IF NOT EXISTS trg_plugin_create_event_delete
AFTER DELETE ON calendar_event BEGIN
  UPDATE plugin_create_receipts SET retired=1 WHERE entity='event' AND entity_id=OLD.id AND created_at=OLD.create_time;
END;

CREATE TRIGGER IF NOT EXISTS trg_plugin_create_todo_list_delete
AFTER DELETE ON todo_group BEGIN
  UPDATE plugin_create_receipts SET retired=1 WHERE entity='todo-list' AND entity_id=OLD.id AND created_at=OLD.create_time;
END;
CREATE TRIGGER IF NOT EXISTS trg_plugin_create_calendar_delete
AFTER DELETE ON calendar BEGIN
  UPDATE plugin_create_receipts SET retired=1 WHERE entity='calendar' AND entity_id=OLD.id AND created_at=OLD.create_time;
END;

-- 主库索引
CREATE INDEX IF NOT EXISTS idx_contents_update_time ON contents(update_time);
CREATE INDEX IF NOT EXISTS idx_contents_create_time ON contents(create_time);
CREATE INDEX IF NOT EXISTS idx_contents_ref_count ON contents(ref_count);
CREATE INDEX IF NOT EXISTS idx_diary_entries_type ON diary_entries(type);
CREATE INDEX IF NOT EXISTS idx_diary_entries_date ON diary_entries(date);
CREATE INDEX IF NOT EXISTS idx_diary_entries_create_time ON diary_entries(create_time);
CREATE INDEX IF NOT EXISTS idx_diary_segments_diary_id ON diary_segments(diary_id);
CREATE INDEX IF NOT EXISTS idx_diary_segments_create_time ON diary_segments(create_time);
CREATE INDEX IF NOT EXISTS idx_video_note_item_video ON video_note_item(video_note_id);
CREATE INDEX IF NOT EXISTS idx_video_note_item_content ON video_note_item(content_id);
CREATE INDEX IF NOT EXISTS idx_audio_note_entries_source ON audio_note_entries(source_id);
CREATE INDEX IF NOT EXISTS idx_audio_note_entries_content ON audio_note_entries(content_id);
CREATE INDEX IF NOT EXISTS idx_chat_group_parent_id ON chat_group(parent_id);
CREATE INDEX IF NOT EXISTS idx_chat_group_order_index ON chat_group(order_index);
CREATE INDEX IF NOT EXISTS idx_chat_session_scope ON chat_session(scope, domain_ref);
CREATE INDEX IF NOT EXISTS idx_chat_session_update_time ON chat_session(update_time);
CREATE INDEX IF NOT EXISTS idx_chat_session_group_id ON chat_session(group_id);
CREATE INDEX IF NOT EXISTS idx_data_table_views_table_id
      ON data_table_views(table_id);
CREATE INDEX IF NOT EXISTS idx_web_link_source ON web_link(source_type);
CREATE INDEX IF NOT EXISTS idx_web_clip_content_id ON web_clip(content_id);
CREATE INDEX IF NOT EXISTS idx_web_note_project ON web_note(project_item_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_entity_lineage_unique
      ON entity_lineage(src_kind, src_id, dst_kind, dst_id, relation);
CREATE INDEX IF NOT EXISTS idx_entity_lineage_dst ON entity_lineage(dst_kind, dst_id);
CREATE INDEX IF NOT EXISTS idx_resource_sync_blacklist_file_name ON resource_sync_blacklist(file_name);
CREATE INDEX IF NOT EXISTS idx_publish_selections_type
      ON publish_selections(content_type);
CREATE INDEX IF NOT EXISTS idx_publish_selections_selected
      ON publish_selections(selected);
CREATE INDEX IF NOT EXISTS idx_publish_history_path
      ON publish_history(file_path);
CREATE INDEX IF NOT EXISTS idx_publish_history_source
      ON publish_history(source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_transcriptions_source_path ON transcriptions(source_path);
CREATE INDEX IF NOT EXISTS idx_transcriptions_source_type ON transcriptions(source_type);
CREATE INDEX IF NOT EXISTS idx_transcriptions_source_id ON transcriptions(source_id);
CREATE INDEX IF NOT EXISTS idx_transcriptions_language ON transcriptions(language);
CREATE INDEX IF NOT EXISTS idx_todo_group_sort ON todo_group(sort_index);
CREATE INDEX IF NOT EXISTS idx_todo_group_archived ON todo_group(is_archived);
CREATE INDEX IF NOT EXISTS idx_todo_group_system ON todo_group(is_system);
CREATE INDEX IF NOT EXISTS idx_todo_group_system_type ON todo_group(system_type);
CREATE INDEX IF NOT EXISTS idx_todo_item_group ON todo_item(group_id);
CREATE INDEX IF NOT EXISTS idx_todo_item_parent ON todo_item(parent_id);
CREATE INDEX IF NOT EXISTS idx_todo_item_sort ON todo_item(parent_id, sort_index);
CREATE INDEX IF NOT EXISTS idx_todo_item_completed ON todo_item(is_completed);
CREATE INDEX IF NOT EXISTS idx_todo_item_due ON todo_item(due_at);
CREATE INDEX IF NOT EXISTS idx_todo_item_description_content ON todo_item(description_content_id);
CREATE INDEX IF NOT EXISTS idx_todo_item_type ON todo_item(type);
CREATE INDEX IF NOT EXISTS idx_todo_item_start ON todo_item(start_at);
CREATE INDEX IF NOT EXISTS idx_todo_note_todo ON todo_note_link(todo_id);
CREATE INDEX IF NOT EXISTS idx_todo_note_content ON todo_note_link(content_id);
CREATE INDEX IF NOT EXISTS idx_todo_note_sort ON todo_note_link(todo_id, sort_index);
CREATE INDEX IF NOT EXISTS idx_todo_recurrence_todo_item ON todo_recurrence(todo_item_id);
CREATE INDEX IF NOT EXISTS idx_todo_recurrence_type ON todo_recurrence(type);
CREATE INDEX IF NOT EXISTS idx_todo_recurrence_start_date ON todo_recurrence(start_date);
CREATE INDEX IF NOT EXISTS idx_todo_recurrence_end_date ON todo_recurrence(end_date);
CREATE INDEX IF NOT EXISTS idx_recurrence_completion_recurrence ON todo_recurrence_completion(recurrence_id);
CREATE INDEX IF NOT EXISTS idx_recurrence_completion_date ON todo_recurrence_completion(scheduled_date);
CREATE INDEX IF NOT EXISTS idx_recurrence_completion_completed ON todo_recurrence_completion(completed_at);
CREATE INDEX IF NOT EXISTS idx_todo_calendar_mapping_todo ON todo_calendar_mapping(todo_item_id);
CREATE INDEX IF NOT EXISTS idx_todo_calendar_mapping_event ON todo_calendar_mapping(calendar_event_id);
CREATE INDEX IF NOT EXISTS idx_todo_calendar_mapping_type ON todo_calendar_mapping(sync_type);
CREATE INDEX IF NOT EXISTS idx_todo_calendar_mapping_recurrence_date ON todo_calendar_mapping(recurrence_date);
CREATE INDEX IF NOT EXISTS idx_preset_archived ON pomodoro_presets(archived);
CREATE INDEX IF NOT EXISTS idx_session_status ON pomodoro_sessions(status);
CREATE INDEX IF NOT EXISTS idx_session_start ON pomodoro_sessions(start_time);
CREATE INDEX IF NOT EXISTS idx_session_preset ON pomodoro_sessions(preset_id);
CREATE INDEX IF NOT EXISTS idx_mapping_session ON pomodoro_calendar_mapping(pomodoro_session_id);
CREATE INDEX IF NOT EXISTS idx_mapping_event ON pomodoro_calendar_mapping(calendar_event_id);
CREATE INDEX IF NOT EXISTS idx_calendar_group_is_system ON calendar_group(is_system);
CREATE INDEX IF NOT EXISTS idx_calendar_group_order_index ON calendar_group(order_index);
CREATE INDEX IF NOT EXISTS idx_calendar_group_parent ON calendar_group(parent_group_id);
CREATE INDEX IF NOT EXISTS idx_calendar_archived ON calendar(archived);
CREATE INDEX IF NOT EXISTS idx_calendar_visible ON calendar(visible);
CREATE INDEX IF NOT EXISTS idx_calendar_order_index ON calendar(order_index);
CREATE INDEX IF NOT EXISTS idx_calendar_group_id ON calendar(group_id);
CREATE INDEX IF NOT EXISTS idx_calendar_event_calendar_id ON calendar_event(calendar_id);
CREATE INDEX IF NOT EXISTS idx_calendar_event_start_date ON calendar_event(start_date);
CREATE INDEX IF NOT EXISTS idx_calendar_event_end_date ON calendar_event(end_date);
CREATE INDEX IF NOT EXISTS idx_calendar_event_date_range ON calendar_event(start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_calendar_event_range_start ON calendar_event(COALESCE(start_utc_ms,start_date));
CREATE INDEX IF NOT EXISTS idx_calendar_event_range_end ON calendar_event(COALESCE(end_utc_ms,start_utc_ms,end_date,start_date));
CREATE INDEX IF NOT EXISTS idx_calendar_event_todo_item ON calendar_event(todo_item_id);
CREATE INDEX IF NOT EXISTS idx_calendar_event_detail_content ON calendar_event(detail_content_id);
CREATE INDEX IF NOT EXISTS idx_calendar_event_location ON calendar_event(update_time) WHERE location IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_weread_notebook_title ON weread_notebook(title);
CREATE INDEX IF NOT EXISTS idx_weread_notebook_reading_status ON weread_notebook(reading_status);
CREATE INDEX IF NOT EXISTS idx_weread_notebook_last_read_date ON weread_notebook(last_read_date);
CREATE INDEX IF NOT EXISTS idx_weread_notebook_updated_at ON weread_notebook(updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_excerpt_external ON excerpt(source_type, external_id);
CREATE INDEX IF NOT EXISTS idx_excerpt_source ON excerpt(source_type, source_key);
CREATE INDEX IF NOT EXISTS idx_web_page_host ON web_page(host);
CREATE INDEX IF NOT EXISTS idx_flashcards_deck ON flashcards(deck_id);
CREATE INDEX IF NOT EXISTS idx_flashcards_due_time ON flashcards(due_time);
CREATE INDEX IF NOT EXISTS idx_flashcard_reviews_card ON flashcard_reviews(card_id);
CREATE INDEX IF NOT EXISTS idx_flashcard_references_card ON flashcard_references(card_id);
CREATE INDEX IF NOT EXISTS idx_flashcard_references_content ON flashcard_references(content_id);
CREATE INDEX IF NOT EXISTS idx_vlr_project_id
      ON vibe_learning_resources(project_id);
CREATE INDEX IF NOT EXISTS idx_vl_note_project ON vl_note(project_id);
CREATE INDEX IF NOT EXISTS idx_vl_quiz_set_project ON vl_quiz_set(project_id);
CREATE INDEX IF NOT EXISTS idx_vl_quiz_item_set ON vl_quiz_item(quiz_set_id);
CREATE INDEX IF NOT EXISTS idx_vl_quiz_record_set ON vl_quiz_record(quiz_set_id);
CREATE INDEX IF NOT EXISTS idx_vl_quiz_record_project ON vl_quiz_record(project_id);
CREATE INDEX IF NOT EXISTS idx_flashcard_reviews_time ON flashcard_reviews(review_time);
-- 由正文反查所属实体（一份正文可被多个实体共用）
CREATE INDEX IF NOT EXISTS idx_cards_content_id ON cards(content_id);
CREATE INDEX IF NOT EXISTS idx_articles_content_id ON articles(content_id);
CREATE INDEX IF NOT EXISTS idx_project_item_content_id ON project_item(content_id);
CREATE INDEX IF NOT EXISTS idx_project_item_ref ON project_item(ref_type, ref_id);
CREATE INDEX IF NOT EXISTS idx_diary_segments_content_id ON diary_segments(content_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_ai_insights_scope ON knowledge_ai_insights(scope, project_id);
-- 正文显式连接：成对唯一 + 反向查（正向由成对唯一索引前缀覆盖）
CREATE UNIQUE INDEX IF NOT EXISTS idx_content_links_pair ON content_links(content_id, target_content_id);
CREATE INDEX IF NOT EXISTS idx_content_links_target ON content_links(target_content_id);
-- 创作模式素材板：一页画布只属于一份正文
CREATE UNIQUE INDEX IF NOT EXISTS idx_compose_boards_page ON compose_boards(page_id);
-- 首页热力图按年聚合操作流水（get-operation-daily-counts）；带 operation_id 形成覆盖索引，聚合免回表
CREATE INDEX IF NOT EXISTS idx_operation_time ON operation(operation_time, operation_id);

CREATE INDEX IF NOT EXISTS idx_content_history_cold ON content_history_versions(json_extract(metadata,'$.time'),document_id,sequence) WHERE payload_codec='raw' AND payload IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_content_history_recent ON content_history_versions(document_id,json_extract(metadata,'$.time') DESC,version_key DESC) WHERE retired=0 AND json_extract(metadata,'$.kind')!='baseline';

CREATE INDEX IF NOT EXISTS idx_diary_entries_content_id ON diary_entries(content_id);
CREATE INDEX IF NOT EXISTS idx_pdfs_content_hash ON pdfs(content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cal_recur_event ON calendar_event_recurrence(event_id);
CREATE INDEX IF NOT EXISTS idx_cal_exc_event_date ON calendar_event_exception(event_id, occurrence_date);
CREATE INDEX IF NOT EXISTS idx_cal_exc_override ON calendar_event_exception(override_event_id);
CREATE INDEX IF NOT EXISTS idx_cal_note_event ON calendar_event_note_link(event_id, sort_index);
CREATE INDEX IF NOT EXISTS idx_cal_note_content ON calendar_event_note_link(content_id);
CREATE INDEX IF NOT EXISTS idx_reminder_delivery_owner ON reminder_delivery(owner_type, owner_id);
CREATE INDEX IF NOT EXISTS idx_reminder_delivery_snooze ON reminder_delivery(status, snooze_until);
CREATE INDEX IF NOT EXISTS idx_document_reminder_delivery_owner ON document_reminder_delivery(owner_id);
CREATE INDEX IF NOT EXISTS idx_document_reminder_delivery_snooze ON document_reminder_delivery(status, snooze_until);
CREATE INDEX IF NOT EXISTS idx_video_notes_status_open ON video_notes(watch_status, last_open_time);
CREATE INDEX IF NOT EXISTS idx_video_notes_content_hash ON video_notes(content_hash) WHERE content_hash != '';
CREATE INDEX IF NOT EXISTS idx_audio_note_sources_status_open ON audio_note_sources(watch_status, last_open_time);
CREATE INDEX IF NOT EXISTS idx_audio_note_sources_content_hash ON audio_note_sources(content_hash) WHERE content_hash != '';
CREATE INDEX IF NOT EXISTS idx_ebooks_content_hash ON ebooks(content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ebook_annotations_book_id ON ebook_annotations(book_id, spine_index);
CREATE INDEX IF NOT EXISTS idx_ebook_bookmarks_book_id ON ebook_bookmarks(book_id);

-- 物理删除即退役稳定身份，数值主键和创建时间同时复用也不能误读新实体。
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_white_board_contents_delete
AFTER DELETE ON white_board_contents
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'whiteboard-content' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_data_tables_delete
AFTER DELETE ON data_tables
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'data-table' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_project_item_delete
AFTER DELETE ON project_item
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'project-item' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_cards_delete
AFTER DELETE ON cards
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'card' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_articles_delete
AFTER DELETE ON articles
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'article' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_diary_segments_delete
AFTER DELETE ON diary_segments
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'diary-moment' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_white_boards_delete
AFTER DELETE ON white_boards
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'whiteboard' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_contents_delete
AFTER DELETE ON contents
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'content' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_video_notes_delete
AFTER DELETE ON video_notes
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'video-note' AND local_id = OLD.id AND retired_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_entity_identity_audio_note_sources_delete
AFTER DELETE ON audio_note_sources
BEGIN
  UPDATE entity_identities SET retired_at = CAST(strftime('%s','now') AS INTEGER) * 1000
  WHERE entity_kind = 'audio-note' AND local_id = OLD.id AND retired_at IS NULL;
END;

-- 旧端可读旧日期与分钟；只改墙钟字段而留下旧 UTC 时刻会产生矛盾。
CREATE TRIGGER IF NOT EXISTS calendar_time_legacy_edit BEFORE UPDATE ON calendar_event
WHEN OLD.start_utc_ms IS NOT NULL AND NEW.start_utc_ms IS OLD.start_utc_ms AND NEW.end_utc_ms IS OLD.end_utc_ms
 AND (NEW.start_date IS NOT OLD.start_date OR COALESCE(NEW.end_date,NEW.start_date) IS NOT COALESCE(OLD.end_date,OLD.start_date) OR NEW.start_time IS NOT OLD.start_time OR NEW.end_time IS NOT OLD.end_time OR NEW.all_day IS NOT OLD.all_day)
BEGIN
  SELECT RAISE(ABORT,'该日程包含时区，请升级 Tau 后再修改时间。');
END;

-- 依赖表与触发器就绪后，合并旧标签并安装同一正文、同一白板的持续同步规则。
CREATE TEMP TABLE IF NOT EXISTS tau_linked_tag_merge (
  kind TEXT NOT NULL, entity_id INTEGER NOT NULL, tags TEXT NOT NULL,
  PRIMARY KEY(kind, entity_id)
) WITHOUT ROWID;
DELETE FROM tau_linked_tag_merge;
INSERT INTO tau_linked_tag_merge
SELECT 'content', g.content_id, (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM cards o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = g.content_id AND j.type = 'text'
      UNION ALL
      SELECT 1 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM articles o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = g.content_id AND j.type = 'text'
      UNION ALL
      SELECT 2 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM project_item o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = g.content_id AND o.project_item_type = 'document' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  ))
FROM (SELECT content_id FROM (SELECT content_id FROM cards WHERE content_id > 0 UNION ALL SELECT content_id FROM articles WHERE content_id > 0 UNION ALL SELECT content_id FROM project_item WHERE content_id > 0 AND project_item_type = 'document') GROUP BY content_id HAVING COUNT(*) > 1) g
WHERE NOT EXISTS (SELECT 1 FROM migration_meta WHERE key = 'linked_tags_v1');
INSERT INTO tau_linked_tag_merge
SELECT 'whiteboard', b.id, (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, b.id AS owner_id, j.key AS position, j.value AS tag
      FROM white_boards b, json_each(CASE WHEN json_valid(b.tags) THEN CASE WHEN json_type(b.tags) = 'array' THEN b.tags ELSE '[]' END ELSE '[]' END) j WHERE b.id = b.id AND j.type = 'text'
      UNION ALL
      SELECT 1, p.id, j.key, j.value FROM project_item p, json_each(CASE WHEN json_valid(p.tags) THEN CASE WHEN json_type(p.tags) = 'array' THEN p.tags ELSE '[]' END ELSE '[]' END) j
      WHERE p.ref_type = 'white-board' AND p.ref_id = b.id AND p.project_item_type = 'white-board' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) FROM white_boards b
WHERE EXISTS (SELECT 1 FROM project_item p WHERE p.ref_type = 'white-board' AND p.ref_id = b.id AND p.project_item_type = 'white-board')
  AND NOT EXISTS (SELECT 1 FROM migration_meta WHERE key = 'linked_tags_v1');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), id, 'card', 'update' FROM cards
    WHERE content_id > 0 AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = cards.content_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = cards.content_id);
  UPDATE cards SET tags = (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = cards.content_id), update_time = MAX(update_time, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    WHERE content_id > 0 AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = cards.content_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = cards.content_id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), id, 'article', 'update' FROM articles
    WHERE content_id > 0 AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = articles.content_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = articles.content_id);
  UPDATE articles SET tags = (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = articles.content_id), update_time = MAX(update_time, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    WHERE content_id > 0 AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = articles.content_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = articles.content_id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), id, 'project-item', 'update' FROM project_item
    WHERE content_id > 0 AND project_item_type = 'document' AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = project_item.content_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = project_item.content_id);
  UPDATE project_item SET tags = (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = project_item.content_id), update_time = MAX(update_time, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    WHERE content_id > 0 AND project_item_type = 'document' AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = project_item.content_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'content' AND m.entity_id = project_item.content_id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), id, 'whiteboard', 'update' FROM white_boards
    WHERE 1 AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = white_boards.id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = white_boards.id);
  UPDATE white_boards SET tags = (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = white_boards.id), update_time = MAX(update_time, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    WHERE 1 AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = white_boards.id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = white_boards.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), id, 'project-item', 'update' FROM project_item
    WHERE ref_type = 'white-board' AND project_item_type = 'white-board' AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = project_item.ref_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = project_item.ref_id);
  UPDATE project_item SET tags = (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = project_item.ref_id), update_time = MAX(update_time, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    WHERE ref_type = 'white-board' AND project_item_type = 'white-board' AND EXISTS (SELECT 1 FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = project_item.ref_id) AND CASE WHEN json_valid(COALESCE(tags, '[]')) THEN json_type(COALESCE(tags, '[]')) = 'array' ELSE 0 END AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM tau_linked_tag_merge m WHERE m.kind = 'whiteboard' AND m.entity_id = project_item.ref_id);
INSERT OR IGNORE INTO migration_meta(key, value) VALUES ('linked_tags_v1', '1');
DROP TABLE tau_linked_tag_merge;

CREATE TRIGGER IF NOT EXISTS linked_tags_cards_update
AFTER UPDATE OF tags ON cards
WHEN NEW.content_id > 0 AND OLD.content_id IS NEW.content_id
  AND COALESCE(OLD.tags, '[]') IS NOT COALESCE(NEW.tags, '[]')
BEGIN
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE cards SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE articles SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE project_item SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_cards_insert
AFTER INSERT ON cards
WHEN NEW.content_id > 0
  AND (SELECT COUNT(*) FROM (SELECT content_id FROM cards WHERE content_id > 0 UNION ALL SELECT content_id FROM articles WHERE content_id > 0 UNION ALL SELECT content_id FROM project_item WHERE content_id > 0 AND project_item_type = 'document') WHERE content_id = NEW.content_id) > 1
BEGIN
  UPDATE cards SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM cards o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 1 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM articles o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 2 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM project_item o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND o.project_item_type = 'document' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  UPDATE cards SET tags = (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  UPDATE articles SET tags = (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_cards_identity
AFTER UPDATE OF content_id ON cards
WHEN NEW.content_id > 0 AND (OLD.content_id IS NOT NEW.content_id)
  AND (SELECT COUNT(*) FROM (SELECT content_id FROM cards WHERE content_id > 0 UNION ALL SELECT content_id FROM articles WHERE content_id > 0 UNION ALL SELECT content_id FROM project_item WHERE content_id > 0 AND project_item_type = 'document') WHERE content_id = NEW.content_id) > 1
BEGIN
  UPDATE cards SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM cards o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 1 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM articles o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 2 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM project_item o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND o.project_item_type = 'document' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  UPDATE cards SET tags = (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  UPDATE articles SET tags = (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM cards WHERE id = NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_articles_update
AFTER UPDATE OF tags ON articles
WHEN NEW.content_id > 0 AND OLD.content_id IS NEW.content_id
  AND COALESCE(OLD.tags, '[]') IS NOT COALESCE(NEW.tags, '[]')
BEGIN
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE articles SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE cards SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE project_item SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_articles_insert
AFTER INSERT ON articles
WHEN NEW.content_id > 0
  AND (SELECT COUNT(*) FROM (SELECT content_id FROM cards WHERE content_id > 0 UNION ALL SELECT content_id FROM articles WHERE content_id > 0 UNION ALL SELECT content_id FROM project_item WHERE content_id > 0 AND project_item_type = 'document') WHERE content_id = NEW.content_id) > 1
BEGIN
  UPDATE articles SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM cards o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 1 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM articles o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 2 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM project_item o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND o.project_item_type = 'document' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  UPDATE articles SET tags = (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  UPDATE cards SET tags = (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_articles_identity
AFTER UPDATE OF content_id ON articles
WHEN NEW.content_id > 0 AND (OLD.content_id IS NOT NEW.content_id)
  AND (SELECT COUNT(*) FROM (SELECT content_id FROM cards WHERE content_id > 0 UNION ALL SELECT content_id FROM articles WHERE content_id > 0 UNION ALL SELECT content_id FROM project_item WHERE content_id > 0 AND project_item_type = 'document') WHERE content_id = NEW.content_id) > 1
BEGIN
  UPDATE articles SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM cards o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 1 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM articles o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 2 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM project_item o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND o.project_item_type = 'document' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  UPDATE articles SET tags = (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  UPDATE cards SET tags = (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM articles WHERE id = NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_project_item_update
AFTER UPDATE OF tags ON project_item
WHEN NEW.content_id > 0 AND OLD.content_id IS NEW.content_id AND NEW.project_item_type = 'document'
  AND COALESCE(OLD.tags, '[]') IS NOT COALESCE(NEW.tags, '[]')
BEGIN
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE project_item SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE cards SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE articles SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_project_item_insert
AFTER INSERT ON project_item
WHEN NEW.content_id > 0 AND NEW.project_item_type = 'document'
  AND (SELECT COUNT(*) FROM (SELECT content_id FROM cards WHERE content_id > 0 UNION ALL SELECT content_id FROM articles WHERE content_id > 0 UNION ALL SELECT content_id FROM project_item WHERE content_id > 0 AND project_item_type = 'document') WHERE content_id = NEW.content_id) > 1
BEGIN
  UPDATE project_item SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM cards o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 1 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM articles o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 2 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM project_item o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND o.project_item_type = 'document' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  UPDATE cards SET tags = (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  UPDATE articles SET tags = (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_project_item_identity
AFTER UPDATE OF content_id, project_item_type ON project_item
WHEN NEW.content_id > 0 AND NEW.project_item_type = 'document' AND (OLD.content_id IS NOT NEW.content_id OR OLD.project_item_type IS NOT NEW.project_item_type)
  AND (SELECT COUNT(*) FROM (SELECT content_id FROM cards WHERE content_id > 0 UNION ALL SELECT content_id FROM articles WHERE content_id > 0 UNION ALL SELECT content_id FROM project_item WHERE content_id > 0 AND project_item_type = 'document') WHERE content_id = NEW.content_id) > 1
BEGIN
  UPDATE project_item SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM cards o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 1 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM articles o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND j.type = 'text'
      UNION ALL
      SELECT 2 AS owner_kind, o.id AS owner_id, j.key AS position, j.value AS tag
      FROM project_item o, json_each(CASE WHEN json_valid(o.tags) THEN CASE WHEN json_type(o.tags) = 'array' THEN o.tags ELSE '[]' END ELSE '[]' END) j
      WHERE o.content_id = NEW.content_id AND o.project_item_type = 'document' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND project_item_type = 'document' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'card', 'update' FROM cards
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  UPDATE cards SET tags = (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'article', 'update' FROM articles
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
  UPDATE articles SET tags = (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE content_id = NEW.content_id AND COALESCE(tags, '[]') IS NOT (SELECT COALESCE(tags, '[]') FROM project_item WHERE id = NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_white_boards_update
AFTER UPDATE OF tags ON white_boards
WHEN COALESCE(OLD.tags, '[]') IS NOT COALESCE(NEW.tags, '[]')
BEGIN
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE ref_type = 'white-board' AND ref_id = NEW.id AND project_item_type = 'white-board' AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE project_item SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE ref_type = 'white-board' AND ref_id = NEW.id AND project_item_type = 'white-board' AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_board_item_update
AFTER UPDATE OF tags ON project_item
WHEN NEW.ref_type = 'white-board' AND NEW.project_item_type = 'white-board'
  AND OLD.ref_type IS NEW.ref_type AND OLD.ref_id IS NEW.ref_id
  AND COALESCE(OLD.tags, '[]') IS NOT COALESCE(NEW.tags, '[]')
  AND EXISTS (SELECT 1 FROM white_boards WHERE id = NEW.ref_id)
BEGIN
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE ref_type = 'white-board' AND ref_id = NEW.ref_id AND project_item_type = 'white-board' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE project_item SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE ref_type = 'white-board' AND ref_id = NEW.ref_id AND project_item_type = 'white-board' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'whiteboard', 'update' FROM white_boards
    WHERE id = NEW.ref_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
  UPDATE white_boards SET tags = COALESCE(NEW.tags, '[]'), update_time = MAX(update_time, NEW.update_time)
    WHERE id = NEW.ref_id AND COALESCE(tags, '[]') IS NOT COALESCE(NEW.tags, '[]');
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_board_item_insert
AFTER INSERT ON project_item
WHEN NEW.ref_type = 'white-board' AND NEW.project_item_type = 'white-board'
  AND EXISTS (SELECT 1 FROM white_boards WHERE id = NEW.ref_id)
BEGIN
  UPDATE project_item SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, b.id AS owner_id, j.key AS position, j.value AS tag
      FROM white_boards b, json_each(CASE WHEN json_valid(b.tags) THEN CASE WHEN json_type(b.tags) = 'array' THEN b.tags ELSE '[]' END ELSE '[]' END) j WHERE b.id = NEW.ref_id AND j.type = 'text'
      UNION ALL
      SELECT 1, p.id, j.key, j.value FROM project_item p, json_each(CASE WHEN json_valid(p.tags) THEN CASE WHEN json_type(p.tags) = 'array' THEN p.tags ELSE '[]' END ELSE '[]' END) j
      WHERE p.ref_type = 'white-board' AND p.ref_id = NEW.ref_id AND p.project_item_type = 'white-board' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE ref_type = 'white-board' AND ref_id = NEW.ref_id AND project_item_type = 'white-board' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT tags FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE ref_type = 'white-board' AND ref_id = NEW.ref_id AND project_item_type = 'white-board' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'whiteboard', 'update' FROM white_boards
    WHERE id = NEW.ref_id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
  UPDATE white_boards SET tags = (SELECT tags FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE id = NEW.ref_id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS linked_tags_board_item_identity
AFTER UPDATE OF ref_type, ref_id, project_item_type ON project_item
WHEN NEW.ref_type = 'white-board' AND NEW.project_item_type = 'white-board' AND (OLD.ref_type IS NOT NEW.ref_type OR OLD.ref_id IS NOT NEW.ref_id OR OLD.project_item_type IS NOT NEW.project_item_type)
  AND EXISTS (SELECT 1 FROM white_boards WHERE id = NEW.ref_id)
BEGIN
  UPDATE project_item SET tags = (SELECT json_group_array(tag) FROM (
    SELECT tag FROM (
      SELECT 0 AS owner_kind, b.id AS owner_id, j.key AS position, j.value AS tag
      FROM white_boards b, json_each(CASE WHEN json_valid(b.tags) THEN CASE WHEN json_type(b.tags) = 'array' THEN b.tags ELSE '[]' END ELSE '[]' END) j WHERE b.id = NEW.ref_id AND j.type = 'text'
      UNION ALL
      SELECT 1, p.id, j.key, j.value FROM project_item p, json_each(CASE WHEN json_valid(p.tags) THEN CASE WHEN json_type(p.tags) = 'array' THEN p.tags ELSE '[]' END ELSE '[]' END) j
      WHERE p.ref_type = 'white-board' AND p.ref_id = NEW.ref_id AND p.project_item_type = 'white-board' AND j.type = 'text'
    ) GROUP BY tag ORDER BY MIN(owner_kind), MIN(owner_id), MIN(position)
  )) WHERE id = NEW.id;
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'project-item', 'update' FROM project_item
    WHERE ref_type = 'white-board' AND ref_id = NEW.ref_id AND project_item_type = 'white-board' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
  UPDATE project_item SET tags = (SELECT tags FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE ref_type = 'white-board' AND ref_id = NEW.ref_id AND project_item_type = 'white-board' AND id <> NEW.id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
  INSERT INTO operation(operation_time, operation_id, operation_content_type, operation_action)
    SELECT NEW.update_time, id, 'whiteboard', 'update' FROM white_boards
    WHERE id = NEW.ref_id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
  UPDATE white_boards SET tags = (SELECT tags FROM project_item WHERE id = NEW.id), update_time = MAX(update_time, NEW.update_time)
    WHERE id = NEW.ref_id AND COALESCE(tags, '[]') IS NOT (SELECT tags FROM project_item WHERE id = NEW.id);
END;
