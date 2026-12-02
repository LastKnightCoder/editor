UPDATE white_board_contents AS c SET page_key=(
  SELECT json_array(p.document_id,p.page_id) FROM whiteboard_document_pages p WHERE p.content_id=c.id
) WHERE page_key IS NULL AND EXISTS(SELECT 1 FROM whiteboard_document_pages p WHERE p.content_id=c.id);
