-- Migration 016: gebeurtenissen bij een brouwsessie
-- Fouten en statuswijzigingen van de installatie tijdens een lopende sessie.

CREATE TABLE brew_session_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
    type       TEXT NOT NULL CHECK (type IN ('fout', 'offline', 'online')),
    mac        TEXT NOT NULL CHECK (length(mac) = 12),
    code       TEXT,
    message    TEXT,
    timestamp  TEXT NOT NULL
);

CREATE INDEX idx_brew_session_events_session ON brew_session_events(session_id, id);
