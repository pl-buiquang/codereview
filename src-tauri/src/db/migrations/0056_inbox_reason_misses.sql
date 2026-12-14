ALTER TABLE item_reasons ADD COLUMN missed_runs INTEGER NOT NULL DEFAULT 0;

UPDATE item_reasons
SET missed_runs = 1
WHERE EXISTS (
    SELECT 1 FROM inbox_search q
    JOIN inbox_entry e ON e.id = item_reasons.item_id
    WHERE q.reason = item_reasons.reason AND q.detail = item_reasons.detail
      AND q.item_type = e.type
      AND (item_reasons.last_seen_at IS NULL OR item_reasons.last_seen_at < q.last_complete_at)
);
