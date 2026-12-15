-- Migration 010: Brew Sessions and Events
-- Tabel voor het opslaan van brouwsessies en gebeurtenissen.

CREATE TABLE IF NOT EXISTS brew_session_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brew_session_id INTEGER NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('error', 'online', 'offline')),
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_brew_session_events_session ON brew_session_events(brew_session_id, created_at);

