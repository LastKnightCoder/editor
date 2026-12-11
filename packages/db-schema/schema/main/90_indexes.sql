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
