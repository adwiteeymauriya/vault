CREATE TABLE secret_shares (
  id TEXT PRIMARY KEY,
  token_hash BLOB NOT NULL UNIQUE,
  issuer_id TEXT NOT NULL REFERENCES personal_tokens(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL,
  key TEXT NOT NULL,
  version INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (collection_id, key, version)
    REFERENCES secret_versions (environment_id, key, version) ON DELETE CASCADE
) STRICT;
CREATE INDEX secret_shares_expires ON secret_shares (expires_at);
CREATE INDEX secret_shares_issuer ON secret_shares (issuer_id);
CREATE INDEX secret_shares_version ON secret_shares (collection_id, key, version);
