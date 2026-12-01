CREATE TABLE owner_auth (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  credential_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL
);
CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  challenge TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1))
);
CREATE INDEX auth_sessions_expiry ON auth_sessions (expires);
