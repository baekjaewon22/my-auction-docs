CREATE TABLE IF NOT EXISTS accounting_session_drafts (
  user_id TEXT PRIMARY KEY,
  session_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
);
