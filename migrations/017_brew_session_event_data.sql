-- Migration 017: gebeurtenissen bij een brouwsessie als JSON bewaren.
-- Behoud de bestaande fout- en online/offline-gebeurtenissen bij het omzetten van het schema.

CREATE TABLE brew_session_events_new (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
    device_mac TEXT NOT NULL CHECK (length(device_mac) = 12),
    type       TEXT NOT NULL,
    data       TEXT NOT NULL CHECK (json_valid(data)),
    timestamp  TEXT NOT NULL
);

INSERT INTO brew_session_events_new (id, session_id, device_mac, type, data, timestamp)
SELECT id, session_id, mac, type,
       json_object('code', code, 'message', message),
       timestamp
FROM brew_session_events;

DROP TABLE brew_session_events;
ALTER TABLE brew_session_events_new RENAME TO brew_session_events;

CREATE INDEX idx_brew_session_events_session ON brew_session_events(session_id, id);
