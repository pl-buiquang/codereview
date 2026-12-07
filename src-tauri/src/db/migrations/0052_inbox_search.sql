-- Discovery completeness per search instead of per run: when each attention
-- search last fetched every match. A reason lapses only when its own search
-- completed without it, so a failed or truncated search can't bring archived
-- items back. Replaces the meta key last_complete_discovery_at.
CREATE TABLE inbox_search (
    reason           TEXT NOT NULL,
    detail           TEXT NOT NULL DEFAULT '',
    item_type        TEXT NOT NULL CHECK (item_type IN ('pr', 'issue')),
    last_complete_at TEXT NOT NULL,
    PRIMARY KEY (reason, detail, item_type)
);

DELETE FROM meta WHERE key = 'last_complete_discovery_at';
