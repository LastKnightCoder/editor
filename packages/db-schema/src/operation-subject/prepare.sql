UPDATE operation SET subject=json_object('v',1,'kind','legacy','source',?1,
 'key',json_array(typeof(operation_content_type),hex(CAST(operation_content_type AS BLOB)),typeof(operation_id),hex(CAST(operation_id AS BLOB))))
WHERE id=?2 AND subject IS NULL
