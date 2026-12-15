import { getRunningBrewSessions, type BrewSession } from '../../database/brewSessions/queries.ts';
import { getLaatsteStatus } from '../../mqtt/brouwStatus.ts';
import { getLaatsteMelding } from '../../mqtt/melding.ts';

// Wat de ketel nu meldt, bij een brouwsessie. Gedeeld door GET /api/brew-sessions en de snapshot van /api/events.

// Voegt de laatste melding en toestand van de ketel toe, alleen bij een sessie die nog loopt (gestart of bezig).
export function metMelding(sessie: BrewSession) {
  const loopt = (sessie.status === 'gestart' || sessie.status === 'bezig') && sessie.mac !== null;
  const last_message = loopt ? (getLaatsteMelding(sessie.mac!) ?? null) : null;
  const live_status = loopt ? (getLaatsteStatus(sessie.mac!) ?? null) : null;
  return { ...sessie, recipe_snapshot: sessie.recipe_snapshot as Record<string, unknown>, last_message, live_status };
}

// De sessies die nu lopen (gestart of bezig), met de laatste melding en toestand van hun ketel; recentste eerst.
export function lopendeSessies() {
  return getRunningBrewSessions().map(metMelding);
}
