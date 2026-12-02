CREATE TABLE account_workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  last_sync TEXT,
  last_day TEXT,
  status TEXT,
  UNIQUE (user_id, name)
);
