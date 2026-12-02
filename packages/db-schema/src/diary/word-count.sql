UPDATE diary_entries SET word_count=COALESCE((
  SELECT SUM(c.count) FROM diary_segments s JOIN content_snapshots c ON c.id=s.content_id
  WHERE s.diary_id=diary_entries.id
),0)
WHERE (@id IS NULL OR id=@id) AND word_count IS NOT COALESCE((
  SELECT SUM(c.count) FROM diary_segments s JOIN content_snapshots c ON c.id=s.content_id
  WHERE s.diary_id=diary_entries.id
),0);
