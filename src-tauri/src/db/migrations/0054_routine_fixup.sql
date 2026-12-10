-- A virtual PR opened by a routine on a GitHub PR: the PR's target (its branch and worktree) and
-- the run that produced the review (its session). Soft ref for the run, like ai_run.
ALTER TABLE target ADD COLUMN source_target_id INTEGER REFERENCES target(id) ON DELETE SET NULL;
ALTER TABLE review ADD COLUMN routine_run_id INTEGER;
