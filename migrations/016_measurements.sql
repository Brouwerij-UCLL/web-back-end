-- Migration 016: Metingen per brouwsessie
-- Elke meting (brouwer/<mac>/sensor/<naam>) die binnenkomt terwijl er op dat toestel een sessie loopt,
-- wordt bij die sessie bewaard, voor een grafiek achteraf. Zonder lopende sessie wordt niets bewaard.
-- Verdwijnt een sessie uit de historiek, dan verdwijnen haar metingen mee.

CREATE TABLE measurements (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
    device_mac TEXT NOT NULL CHECK (length(device_mac) = 12),
    sensor     TEXT NOT NULL,
    value      REAL NOT NULL,
    unit       TEXT,                                      -- uit het info-bericht van het toestel, bv. '°C'; leeg als onbekend
    timestamp  TEXT NOT NULL DEFAULT (datetime('now'))    -- wanneer de back-end de meting ontving
);

CREATE INDEX idx_measurements_session_time ON measurements(session_id, timestamp);
