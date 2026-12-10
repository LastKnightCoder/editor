SELECT r.card_id AS cardId, r.deck_id AS deckId, r.review_time AS reviewTime,
       f.first_t AS firstReviewTime,
       CASE WHEN json_valid(r.notes) THEN
         CASE WHEN json_extract(r.notes, '$.type') = 'tau.flashcard-review'
                   AND json_extract(r.notes, '$.usage') IN ('new', 'review', 'learning')
              THEN json_extract(r.notes, '$.usage') ELSE 'legacy' END
         ELSE 'legacy' END AS usageKind
FROM flashcard_reviews r
JOIN (SELECT card_id, MIN(review_time) AS first_t FROM flashcard_reviews GROUP BY card_id) f
  ON f.card_id = r.card_id
WHERE r.review_time >= ? AND r.review_time < ?
