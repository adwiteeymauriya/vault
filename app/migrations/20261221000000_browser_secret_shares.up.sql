CREATE TABLE browser_secret_shares (
  id TEXT PRIMARY KEY,
  token_hash BLOB NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  views INTEGER NOT NULL CHECK (views BETWEEN 1 AND 100),
  remaining INTEGER NOT NULL CHECK (remaining BETWEEN 0 AND views),
  collection_id TEXT,
  secret_key TEXT,
  version INTEGER,
  ciphertext BLOB,
  value_nonce BLOB,
  wrapped_key BLOB,
  key_nonce BLOB,
  FOREIGN KEY (collection_id, secret_key, version)
    REFERENCES secret_versions (environment_id, key, version) ON DELETE CASCADE,
  CHECK (
    (collection_id IS NOT NULL AND secret_key IS NOT NULL AND version IS NOT NULL
      AND ciphertext IS NULL AND value_nonce IS NULL AND wrapped_key IS NULL AND key_nonce IS NULL)
    OR
    (collection_id IS NULL AND secret_key IS NULL AND version IS NULL
      AND ciphertext IS NOT NULL AND value_nonce IS NOT NULL AND wrapped_key IS NOT NULL AND key_nonce IS NOT NULL)
  )
) STRICT;
CREATE INDEX browser_secret_shares_owner ON browser_secret_shares(owner_id);
CREATE INDEX browser_secret_shares_expiry ON browser_secret_shares(expires_at);
CREATE INDEX browser_secret_shares_source ON browser_secret_shares(collection_id, secret_key, version);
