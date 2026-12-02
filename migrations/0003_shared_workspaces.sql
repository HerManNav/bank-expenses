CREATE TABLE guest_auth (
  id TEXT PRIMARY KEY NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL
);
CREATE TABLE guest_invites (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL
);
CREATE TABLE guest_sync_state (
  id TEXT PRIMARY KEY NOT NULL REFERENCES guest_auth(id),
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  last_sync TEXT,
  last_day TEXT,
  status TEXT
);
CREATE TABLE sync_grants (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES guest_auth(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL
);
ALTER TABLE auth_sessions ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
