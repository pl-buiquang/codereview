CREATE TABLE gh_pr_artifact (
    pr_id         TEXT NOT NULL REFERENCES gh_pr(node_id) ON DELETE CASCADE,
    number        INTEGER NOT NULL,
    name          TEXT NOT NULL,
    type          TEXT NOT NULL,
    body          TEXT NOT NULL,
    commit_oid    TEXT,
    author        TEXT,
    updated_by    TEXT,
    created_at    TEXT,
    gh_updated_at TEXT,
    PRIMARY KEY (pr_id, number)
);

CREATE TABLE gh_pr_artifact_state (
    pr_id             TEXT PRIMARY KEY REFERENCES gh_pr(node_id) ON DELETE CASCADE,
    gh_updated_at     TEXT,
    fetched_at        TEXT,
    unavailable_until TEXT
);

ALTER TABLE board_meta ADD COLUMN gh_artifact_name TEXT;
ALTER TABLE board_meta ADD COLUMN gh_artifact_hash TEXT;
ALTER TABLE board_meta ADD COLUMN gh_artifact_pushed_at TEXT;
ALTER TABLE board_meta ADD COLUMN gh_artifact_error TEXT;
