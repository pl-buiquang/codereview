ALTER TABLE chat_message ADD COLUMN skills TEXT;

CREATE TABLE workspace_chat (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    scope               TEXT NOT NULL CHECK (scope IN ('board', 'inbox_new', 'inbox_conversations')),
    title               TEXT,
    snapshot_json       TEXT NOT NULL,
    snapshot_hash       TEXT NOT NULL,
    item_count          INTEGER NOT NULL DEFAULT 0,
    model               TEXT NOT NULL DEFAULT '',
    session_id          TEXT,
    session_harness     TEXT,
    profile_id          INTEGER REFERENCES ai_profile(id) ON DELETE SET NULL,
    total_input_tokens  INTEGER NOT NULL DEFAULT 0,
    total_output_tokens INTEGER NOT NULL DEFAULT 0,
    total_cost_usd      REAL NOT NULL DEFAULT 0,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);

CREATE INDEX idx_workspace_chat_scope ON workspace_chat(scope);

CREATE TABLE workspace_chat_message (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id       INTEGER NOT NULL REFERENCES workspace_chat(id) ON DELETE CASCADE,
    role          TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content       TEXT NOT NULL,
    skills        TEXT,
    input_tokens  INTEGER,
    output_tokens INTEGER,
    cost_usd      REAL,
    created_at    TEXT NOT NULL
);

CREATE INDEX idx_workspace_chat_message_chat ON workspace_chat_message(chat_id);
