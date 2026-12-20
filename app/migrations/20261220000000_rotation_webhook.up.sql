CREATE TABLE rotation_webhook_outbox (
  id TEXT PRIMARY KEY,
  destination BLOB NOT NULL,
  environment_id TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  key TEXT NOT NULL,
  version INTEGER NOT NULL,
  change_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL DEFAULT (unixepoch() + 86400),
  next_attempt INTEGER NOT NULL DEFAULT (unixepoch()),
  attempts INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX rotation_webhook_due ON rotation_webhook_outbox (destination, next_attempt);
