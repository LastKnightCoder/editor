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
