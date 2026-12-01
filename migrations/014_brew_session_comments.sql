-- Migration 014: Opmerkingen bij brouwsessies
-- Een brouwsessie in de historiek kan meerdere opmerkingen krijgen, zoals een logboek.
-- Valt een sessie uit de historiek (meer dan 5 per recept), dan verdwijnen haar opmerkingen mee.

CREATE TABLE brew_session_comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
    text       TEXT NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 1000),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_brew_session_comments_session ON brew_session_comments(session_id, id);
