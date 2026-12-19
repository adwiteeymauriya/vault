-- The existing environment_id column in the two secret tables now names
-- a collection. Root collections retain their original authenticated ID.
CREATE TABLE secret_folders (
 id TEXT PRIMARY KEY,
 environment_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
 path TEXT NOT NULL,
 env_layout TEXT,
 UNIQUE(environment_id,path),
 CHECK ((path='/' AND id=environment_id) OR
        (path<>'/' AND id<>environment_id AND substr(id,1,4)='fld_'))
) STRICT;
INSERT INTO secret_folders(id,environment_id,path) SELECT id,id,'/' FROM environments;
CREATE TRIGGER secret_root AFTER INSERT ON environments BEGIN
 INSERT INTO secret_folders(id,environment_id,path) VALUES(new.id,new.id,'/');
END;
CREATE TABLE folder_access (
 folder_id TEXT NOT NULL REFERENCES secret_folders(id) ON DELETE CASCADE,
 subject TEXT NOT NULL,
 level TEXT NOT NULL CHECK(level IN ('none','metadata','read','write')),
 PRIMARY KEY(folder_id,subject)
) STRICT;

ALTER TABLE secrets RENAME TO old_secrets;
ALTER TABLE secret_versions RENAME TO old_versions;
CREATE TABLE secrets (
  environment_id TEXT NOT NULL REFERENCES secret_folders(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  current_version INTEGER NOT NULL CHECK (current_version >= 1),
  -- When the key was first created; kept across versions.
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (environment_id, key),
  -- The two tables point at each other, so this side is checked at commit.
  -- Postgres: add it with ALTER TABLE after secret_versions exists.
  FOREIGN KEY (environment_id, key, current_version)
    REFERENCES secret_versions (environment_id, key, version)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE TABLE secret_versions (
  environment_id TEXT NOT NULL,
  key TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  ciphertext BLOB,
  value_nonce BLOB,
  wrapped_key BLOB,
  key_nonce BLOB,
  -- Never read or written by code today; kept for crypto agility.
  encryption_version INTEGER NOT NULL DEFAULT 1,
  change_type TEXT NOT NULL
    CHECK (change_type IN ('legacy', 'created', 'updated', 'imported', 'rolled_back')),
  source_version INTEGER,
  -- Copied, not linked: history outlives the account that wrote it.
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_label TEXT,
  created_at TEXT NOT NULL,
  expired_at TEXT,
  PRIMARY KEY (environment_id, key, version),
  FOREIGN KEY (environment_id, key)
    REFERENCES secrets (environment_id, key) ON DELETE CASCADE,
  CHECK (source_version IS NULL OR source_version < version),
  CHECK (
    (expired_at IS NULL AND ciphertext IS NOT NULL AND value_nonce IS NOT NULL
      AND wrapped_key IS NOT NULL AND key_nonce IS NOT NULL)
    OR (expired_at IS NOT NULL AND ciphertext IS NULL AND value_nonce IS NULL
      AND wrapped_key IS NULL AND key_nonce IS NULL)
  )
) STRICT;

------------------------------------------------------------------------
-- A stored secret version can be a file. These columns keep what the file
-- was: its own name, how the value holds it (`text` as it is, or `base64`
-- for binary), and its size in bytes before any encoding. The value itself
-- stays encrypted text in `ciphertext`.
--
-- The three are set together or all left NULL; the secret store enforces
-- that. Each check names only its own column, so the down migration can drop
-- the columns again. They stay when retention expires a version's value, so
-- history can still say an expired version was a file.
ALTER TABLE secret_versions ADD COLUMN file_name TEXT;
ALTER TABLE secret_versions ADD COLUMN file_encoding TEXT
  CHECK (file_encoding IN ('text', 'base64'));
ALTER TABLE secret_versions ADD COLUMN file_size INTEGER
  CHECK (file_size >= 1);

INSERT INTO secrets SELECT * FROM old_secrets;
INSERT INTO secret_versions SELECT * FROM old_versions;
DELETE FROM old_secrets;
DROP TABLE old_versions;
DROP TABLE old_secrets;
