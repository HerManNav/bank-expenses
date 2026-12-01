CREATE TABLE vault (name TEXT PRIMARY KEY, payload BLOB NOT NULL);
CREATE TABLE months (month TEXT PRIMARY KEY, payload BLOB NOT NULL);
CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  last_sync TEXT,
  last_day TEXT,
  status TEXT,
  nightly INTEGER NOT NULL DEFAULT 0 CHECK (nightly IN (0, 1))
);
INSERT INTO sync_state (id) VALUES (1);
