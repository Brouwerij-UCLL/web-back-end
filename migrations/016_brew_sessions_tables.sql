CREATE TABLE IF NOT EXISTS brew_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_id INTEGER REFERENCES recipes(recipe_id) ON DELETE SET NULL,
  recipe_name TEXT NOT NULL,
  target_volume_l REAL NOT NULL CHECK (target_volume_l > 0),
  scale_factor REAL NOT NULL CHECK (scale_factor > 0),
  start_time TEXT NOT NULL DEFAULT (datetime('now')),
  end_time TEXT,
  status TEXT NOT NULL DEFAULT 'aangemaakt'
    CHECK (status IN ('aangemaakt', 'bezig', 'voltooid', 'geannuleerd', 'vergist')),
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_brew_sessions_start_time
  ON brew_sessions(start_time DESC, id DESC);

CREATE TABLE IF NOT EXISTS brew_session_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brew_session_id INTEGER NOT NULL REFERENCES brew_sessions(id) ON DELETE CASCADE,
  step_type TEXT NOT NULL
    CHECK (step_type IN ('schrooten', 'vullen', 'opwarmen', 'maischen', 'spoelen', 'koken', 'overbrengen', 'vergisten')),
  step_order INTEGER NOT NULL,
  name TEXT NOT NULL,
  target_temperature_c REAL,
  target_duration_seconds INTEGER,
  status TEXT NOT NULL DEFAULT 'wachtend'
    CHECK (status IN ('wachtend', 'actief', 'voltooid', 'overgeslagen')),
  started_at TEXT,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_brew_session_steps_order
  ON brew_session_steps(brew_session_id, step_order);
