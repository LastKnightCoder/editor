WITH RECURSIVE chain(id,previous_id,checkpoint,depth,visited) AS (
  SELECT id,previous_id,checkpoint,0,','||hex(id)||',' FROM content_history_versions WHERE document_id=?1 AND sequence=?2
  UNION ALL
  SELECT p.id,p.previous_id,p.checkpoint,c.depth+1,c.visited||hex(p.id)||',' FROM content_history_versions p JOIN chain c
    ON p.id=c.previous_id AND p.document_id=?1
  WHERE c.checkpoint=0 AND instr(c.visited,','||hex(p.id)||',')=0
)
SELECT v.state,v.checkpoint,v.version_key,json_extract(v.previous_id,'$[1]') AS previous_key,v.payload_codec FROM chain JOIN content_history_versions v
  ON v.id=chain.id ORDER BY chain.depth DESC;
