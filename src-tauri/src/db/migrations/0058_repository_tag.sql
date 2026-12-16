CREATE TABLE repository_tag (
    repo_id INTEGER NOT NULL REFERENCES repository(id) ON DELETE CASCADE,
    tag     TEXT    NOT NULL,
    PRIMARY KEY (repo_id, tag)
);
CREATE INDEX idx_repository_tag_tag ON repository_tag (tag);
