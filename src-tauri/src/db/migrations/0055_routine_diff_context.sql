-- Allow the `diff` routine context: PR cards and every review (GitHub PR or local virtual PR).
ALTER TABLE routine ADD COLUMN context_type_new TEXT NOT NULL DEFAULT 'pr'
  CHECK (context_type_new IN ('pr', 'review', 'issue', 'board', 'diff'));
UPDATE routine SET context_type_new = context_type;
ALTER TABLE routine DROP COLUMN context_type;
ALTER TABLE routine RENAME COLUMN context_type_new TO context_type;
