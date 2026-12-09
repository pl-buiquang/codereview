CREATE TABLE review_publication (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    review_id        INTEGER NOT NULL REFERENCES review(id) ON DELETE CASCADE,
    github_review_id INTEGER,
    event            TEXT,
    body             TEXT NOT NULL DEFAULT '',
    base_sha         TEXT,
    head_sha         TEXT,
    published_at     TEXT NOT NULL
);

CREATE INDEX idx_review_publication_review ON review_publication(review_id);

ALTER TABLE comment ADD COLUMN publication_id INTEGER
    REFERENCES review_publication(id) ON DELETE SET NULL;

INSERT INTO review_publication
    (review_id, github_review_id, event, body, base_sha, head_sha, published_at)
SELECT id, github_review_id, event, body, base_sha, head_sha,
       COALESCE(published_at, updated_at)
FROM review WHERE status = 'published';

UPDATE comment
SET publication_id = (SELECT p.id FROM review_publication p WHERE p.review_id = comment.review_id)
WHERE parent_id IS NULL
  AND github_thread_root_id IS NULL
  AND review_id IN (SELECT id FROM review WHERE status = 'published')
  AND CASE
        WHEN tag IS NULL THEN publish IS NOT 0
        WHEN tag = 'local' THEN 0
        ELSE publish = 1
      END;

UPDATE comment
SET publication_id = (SELECT p.publication_id FROM comment p WHERE p.id = comment.parent_id)
WHERE parent_id IS NOT NULL
  AND github_thread_root_id IS NULL
  AND (SELECT p.publication_id FROM comment p WHERE p.id = comment.parent_id) IS NOT NULL
  AND CASE
        WHEN tag IS NULL THEN publish IS NOT 0
        WHEN tag = 'local' THEN 0
        ELSE publish = 1
      END;

UPDATE review
SET status = 'draft', body = '', event = NULL, github_review_id = NULL
WHERE status = 'published';
