/** 查询、分页及计数共用同一组存活归档端点。 */
export const liveWebArchives = `
  SELECT wl.url, 'project' AS target, pi.id AS entity_id, p.id AS container_id,
    p.title AS container_title, COALESCE(NULLIF(pi.title, ''), wl.title) AS title,
    pi.create_time, pi.update_time
  FROM web_link wl JOIN project_item pi ON pi.ref_type = 'web-link' AND pi.ref_id = wl.id
    AND pi.project_item_type = 'web-view'
  JOIN json_each(pi.projects) membership JOIN project p ON p.id = membership.value
  UNION ALL
  SELECT l.src_id, 'article', a.id, NULL, NULL, a.title, a.create_time, a.update_time
  FROM entity_lineage l JOIN articles a ON l.dst_kind = 'article' AND l.dst_id = CAST(a.id AS TEXT)
  WHERE l.src_kind = 'web-page' AND l.relation = 'clipped_from' AND COALESCE(a.is_delete, 0) = 0
  UNION ALL
  SELECT l.src_id, 'card', c.id, NULL, NULL, '', c.create_time, c.update_time
  FROM entity_lineage l JOIN cards c ON l.dst_kind = 'card' AND l.dst_id = CAST(c.id AS TEXT)
  WHERE l.src_kind = 'web-page' AND l.relation = 'clipped_from'
  UNION ALL
  SELECT l.src_id, 'notebook', r.id, p.id, p.title, r.name, r.create_time, r.update_time
  FROM entity_lineage l JOIN vibe_learning_resources r
    ON l.dst_kind = 'vl-resource' AND l.dst_id = CAST(r.id AS TEXT)
  JOIN vibe_learning_project p ON p.id = r.project_id
  WHERE l.src_kind = 'web-page' AND l.relation = 'clipped_from'
`;
