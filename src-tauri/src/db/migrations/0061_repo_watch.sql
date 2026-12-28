-- Repositories whose open PRs discovery searches for the Inbox's unrequested items.
ALTER TABLE repository ADD COLUMN watch_open_prs INTEGER NOT NULL DEFAULT 0;
