CREATE TABLE shadow_eval (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    primary_run_id      INTEGER NOT NULL,
    shadow_run_id       INTEGER,
    routine_key         TEXT NOT NULL,
    context_label       TEXT NOT NULL DEFAULT '',
    adapter             TEXT NOT NULL,
    status              TEXT NOT NULL CHECK (status IN
                          ('running', 'evaluating', 'merging', 'done', 'failed', 'cancelled')),
    error               TEXT,
    labels_json         TEXT,
    scratch_dir         TEXT NOT NULL,
    base_sha            TEXT,
    shadow_profile_id   INTEGER,
    shadow_model        TEXT NOT NULL DEFAULT '',
    oracle_a_profile_id INTEGER,
    oracle_b_profile_id INTEGER,
    merger              TEXT NOT NULL DEFAULT 'a' CHECK (merger IN ('a', 'b')),
    summary_md          TEXT,
    created_at          TEXT NOT NULL,
    finished_at         TEXT
);
CREATE INDEX idx_shadow_eval_primary ON shadow_eval(primary_run_id);

ALTER TABLE routine_run ADD COLUMN eval_id INTEGER REFERENCES shadow_eval(id) ON DELETE SET NULL;
ALTER TABLE routine_run ADD COLUMN eval_role TEXT
  CHECK (eval_role IS NULL OR eval_role IN ('shadow', 'oracle_a', 'oracle_b', 'merge'));
CREATE INDEX idx_routine_run_eval ON routine_run(eval_id);

DROP INDEX idx_routine_run_active;
CREATE UNIQUE INDEX idx_routine_run_active ON routine_run(routine_id, context_key)
    WHERE status IN ('queued', 'running') AND eval_role IS NULL;

ALTER TABLE routine ADD COLUMN context_type_new TEXT NOT NULL DEFAULT 'pr'
  CHECK (context_type_new IN ('pr', 'review', 'issue', 'board', 'diff', 'eval'));
UPDATE routine SET context_type_new = context_type;
ALTER TABLE routine DROP COLUMN context_type;
ALTER TABLE routine RENAME COLUMN context_type_new TO context_type;
