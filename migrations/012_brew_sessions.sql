-- Migration 012: Brouwsessies
-- Een brouwsessie start een recept op een gekozen volume. De sessie bewaart een kopie van het
-- geschaalde recept (recipe_snapshot), zodat ze ongewijzigd blijft als het recept later verandert.
-- Na afloop stuurt de ketel een verslag (report) van wat er effectief gebeurde.
-- Statussen: gestart (recept naar ketel en kast gestuurd), bezig, klaar, mislukt.
-- Per recept worden alleen de 5 recentste sessies bewaard (historiek); dat regelt de code.

CREATE TABLE brew_sessions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    recipe_id       INTEGER REFERENCES recipes(recipe_id) ON DELETE SET NULL, -- leeg als het recept verwijderd of onbekend is
    volume_l        REAL CHECK (volume_l > 0),                          -- leeg als de sessie niet via de API gestart werd
    scale_factor    REAL CHECK (scale_factor > 0),                      -- volume_l / base_volume_l; leeg als het volume onbekend is
    recipe_snapshot TEXT NOT NULL CHECK (json_valid(recipe_snapshot)),   -- het (geschaalde) recept als JSON
    report          TEXT CHECK (report IS NULL OR json_valid(report)),   -- verslag van de ketel (brouwer/<mac>/brouw/verslag)
    status          TEXT NOT NULL DEFAULT 'gestart' CHECK (status IN ('gestart', 'bezig', 'klaar', 'mislukt')),
    started_at      TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at        TEXT
);

CREATE INDEX idx_brew_sessions_status ON brew_sessions(status);
CREATE INDEX idx_brew_sessions_recipe ON brew_sessions(recipe_id, id);
