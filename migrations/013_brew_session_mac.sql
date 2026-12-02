-- Migration 013: De installatie (MAC-adres) van een brouwsessie
-- Bij het pushen van het recept kies je de installatie; het beginnen (cmd/start) gaat naar diezelfde mac.
-- Leeg voor sessies van voor deze migratie en voor sessies uit een verslag zonder lopende sessie.

ALTER TABLE brew_sessions ADD COLUMN mac TEXT CHECK (mac IS NULL OR length(mac) = 12);

CREATE INDEX idx_brew_sessions_mac_status ON brew_sessions(mac, status);
