ALTER TABLE owner_auth ADD COLUMN google_subject TEXT;

CREATE TABLE owner_google_requests (
  id TEXT PRIMARY KEY NOT NULL,
  browser_hash TEXT NOT NULL,
  approval_hash TEXT,
  workspace TEXT,
  expires INTEGER NOT NULL
);
CREATE INDEX owner_google_requests_expiry ON owner_google_requests (expires);
