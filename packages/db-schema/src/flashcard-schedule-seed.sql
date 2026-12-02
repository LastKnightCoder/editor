UPDATE flashcards SET schedule_seed=json_object(
  'version',1,'dueTime',due_time,'lastReviewTime',last_review_time,
  'reviewCount',review_count,'stability',memory_stability,'difficulty',memory_difficulty,
  'status',CASE WHEN status='suspended' THEN CASE WHEN review_count=0 THEN 'new' WHEN memory_stability>=1 THEN 'review' ELSE 'learning' END ELSE status END
),suspended=CASE WHEN status='suspended' THEN 1 ELSE 0 END
WHERE id=? AND schedule_seed IS NULL;
