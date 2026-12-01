-- Migration 014: Brouwsessie pauzeren
-- Een sessie die bezig is, kan gepauzeerd worden (POST /api/brew-sessions/{id}/pause) en weer
-- verdergaan (POST /api/brew-sessions/{id}/resume). De status blijft dan 'bezig'; deze kolom zegt
-- of de installatie op dat moment gepauzeerd is. Bij klaar of mislukt wordt hij weer 0.

ALTER TABLE brew_sessions ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1));
