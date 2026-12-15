-- Scoped agent keys let the owner give an AI agent narrow, expiring access to
-- parts of the admin panel. Only a hash of each key is stored; the key itself
-- is shown once to the owner. Keys belong to an ADMIN account so every action
-- is audited under that account.
CREATE TABLE admin_agent_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  scopes TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX admin_agent_keys_user_idx ON admin_agent_keys(user_id);

-- Timed suspensions: NULL means the suspension has no end date (owner only).
ALTER TABLE users ADD COLUMN banned_until TEXT;
CREATE INDEX users_banned_until_idx ON users(banned_until) WHERE banned_until IS NOT NULL;

INSERT INTO schema_meta (key, value) VALUES ('schema_version', '11')
ON CONFLICT(key) DO UPDATE SET value = excluded.value;
