import { db } from '../db.ts';
import { inTransactie } from '../recepten/saveRecipe.ts';

// Brouwsessies (tabel brew_sessions). Een sessie bewaart een kopie van het geschaalde recept
// (recipe_snapshot), zodat ze ongewijzigd blijft als het recept later verandert of verwijderd wordt.

export const BREW_SESSION_STATUSES = ['gestart', 'bezig', 'klaar', 'mislukt'] as const;
export type BrewSessionStatus = (typeof BREW_SESSION_STATUSES)[number];

// Een sessie met deze status loopt nog: dan mag er geen nieuwe starten.
const LOPEND: BrewSessionStatus[] = ['gestart', 'bezig'];
// Bij deze status is de sessie afgelopen en krijgt ze een eindtijd.
const AFGELOPEN: BrewSessionStatus[] = ['klaar', 'mislukt'];

// Historiek: per recept worden alleen de recentste sessies bewaard; oudere worden verwijderd.
export const BREW_SESSION_HISTORY = 5;

export type BrewSession<Snapshot = unknown> = {
  id: number;
  recipe_id: number | null; // null als het recept verwijderd of onbekend is
  volume_l: number | null; // null als de sessie niet via de API gestart werd
  scale_factor: number | null;
  recipe_snapshot: Snapshot;
  report: Record<string, unknown> | null; // verslag van de ketel na afloop; null zolang er geen is
  status: BrewSessionStatus;
  started_at: string;
  ended_at: string | null;
  mac: string | null; // de installatie waarnaar het recept gepusht werd; null als die onbekend is
  paused: boolean; // true als de installatie gepauzeerd is (status blijft 'bezig')
};

export type NewBrewSession<Snapshot = unknown> = {
  recipe_id: number | null;
  volume_l: number | null;
  scale_factor: number | null;
  recipe_snapshot: Snapshot;
  mac?: string | null;
};

type Rij = Omit<BrewSession, 'recipe_snapshot' | 'report' | 'paused'> & {
  recipe_snapshot: string;
  report: string | null;
  paused: number;
};

const kolommen = 'id, recipe_id, volume_l, scale_factor, recipe_snapshot, report, status, started_at, ended_at, mac, paused';

function naarSessie(rij: Rij): BrewSession {
  return {
    ...rij,
    recipe_snapshot: JSON.parse(rij.recipe_snapshot),
    report: rij.report === null ? null : JSON.parse(rij.report),
    paused: rij.paused === 1,
  };
}

// Slaat een nieuwe sessie op met status 'gestart' en geeft ze terug. In dezelfde transactie worden de oudste
// sessies van dat recept verwijderd, zodat er hoogstens BREW_SESSION_HISTORY overblijven (de nieuwe inbegrepen).
export function createBrewSession<Snapshot>(sessie: NewBrewSession<Snapshot>): BrewSession<Snapshot> {
  return inTransactie(() => {
    const { lastInsertRowid } = db
      .prepare('INSERT INTO brew_sessions (recipe_id, volume_l, scale_factor, recipe_snapshot, mac) VALUES (?, ?, ?, ?, ?)')
      .run(sessie.recipe_id, sessie.volume_l, sessie.scale_factor, JSON.stringify(sessie.recipe_snapshot), sessie.mac ?? null);
    beperkHistoriek(sessie.recipe_id);
    return getBrewSession(Number(lastInsertRowid)) as BrewSession<Snapshot>;
  });
}

// Verwijdert de oudste sessies van een recept, zodat er hoogstens BREW_SESSION_HISTORY overblijven.
// Sessies zonder recept (verwijderd of onbekend) horen bij geen enkel recept en blijven staan.
function beperkHistoriek(recipeId: number | null): void {
  if (recipeId === null) return;
  db.prepare(
    `DELETE FROM brew_sessions
     WHERE recipe_id = ?
       AND id NOT IN (SELECT id FROM brew_sessions WHERE recipe_id = ? ORDER BY id DESC LIMIT ?)`,
  ).run(recipeId, recipeId, BREW_SESSION_HISTORY);
}

export type BrewReportResult = { session: BrewSession; nieuw: boolean };

// Verwerkt het verslag van de ketel na een brouwbeurt. Loopt er een sessie van dat recept, dan krijgt die het
// verslag en wordt ze afgesloten (klaar, of mislukt als de brouwbeurt afgebroken werd). Anders komt er een
// nieuwe, afgesloten sessie met het recept zoals het nu is (recipe_id null als het recept onbekend is).
export function saveBrewReport(
  recipeId: number | null,
  recipeSnapshot: unknown,
  report: unknown,
  afgebroken: boolean,
): BrewReportResult {
  const status: BrewSessionStatus = afgebroken ? 'mislukt' : 'klaar';
  return inTransactie(() => {
    const lopend =
      recipeId === null
        ? undefined
        : (db
            .prepare(
              `SELECT id FROM brew_sessions WHERE recipe_id = ? AND status IN (${LOPEND.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT 1`,
            )
            .get(recipeId, ...LOPEND) as { id: number } | undefined);

    if (lopend) {
      db.prepare("UPDATE brew_sessions SET report = ?, status = ?, paused = 0, ended_at = datetime('now') WHERE id = ?").run(
        JSON.stringify(report),
        status,
        lopend.id,
      );
      return { session: getBrewSession(lopend.id)!, nieuw: false };
    }

    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO brew_sessions (recipe_id, recipe_snapshot, report, status, ended_at) VALUES (?, ?, ?, ?, datetime('now'))",
      )
      .run(recipeId, JSON.stringify(recipeSnapshot), JSON.stringify(report), status);
    beperkHistoriek(recipeId);
    return { session: getBrewSession(Number(lastInsertRowid))!, nieuw: true };
  });
}

// De historiek van een recept: zijn bewaarde sessies, recentste eerst (hoogstens BREW_SESSION_HISTORY).
export function getBrewSessionsForRecipe(recipeId: number): BrewSession<Record<string, unknown>>[] {
  const rijen = db.prepare(`SELECT ${kolommen} FROM brew_sessions WHERE recipe_id = ? ORDER BY id DESC`).all(recipeId) as Rij[];
  return rijen.map((rij) => naarSessie({ ...rij }) as BrewSession<Record<string, unknown>>);
}

export type BrewSessionFilter = { status?: BrewSessionStatus; mac?: string };

// Alle bewaarde sessies, recentste eerst, eventueel alleen met deze status en/of van deze installatie.
export function listBrewSessions(filter: BrewSessionFilter = {}): BrewSession<Record<string, unknown>>[] {
  const voorwaarden: string[] = [];
  const waarden: string[] = [];
  if (filter.status) {
    voorwaarden.push('status = ?');
    waarden.push(filter.status);
  }
  if (filter.mac) {
    voorwaarden.push('mac = ?');
    waarden.push(filter.mac);
  }
  const where = voorwaarden.length ? `WHERE ${voorwaarden.join(' AND ')}` : '';
  const rijen = db.prepare(`SELECT ${kolommen} FROM brew_sessions ${where} ORDER BY id DESC`).all(...waarden) as Rij[];
  return rijen.map((rij) => naarSessie({ ...rij }) as BrewSession<Record<string, unknown>>);
}

export function getBrewSession(id: number): BrewSession | undefined {
  const rij = db.prepare(`SELECT ${kolommen} FROM brew_sessions WHERE id = ?`).get(id) as Rij | undefined;
  return rij ? naarSessie({ ...rij }) : undefined;
}

// De sessie die nog loopt (gestart of bezig) op deze installatie; undefined als er geen is.
export function getRunningBrewSession(mac: string): BrewSession | undefined {
  const rij = db
    .prepare(
      `SELECT ${kolommen} FROM brew_sessions WHERE mac = ? AND status IN (${LOPEND.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT 1`,
    )
    .get(mac, ...LOPEND) as Rij | undefined;
  return rij ? naarSessie({ ...rij }) : undefined;
}

// Zet de status van een sessie. Bij 'klaar' of 'mislukt' wordt ook de eindtijd ingevuld en is ze niet meer
// gepauzeerd. undefined als de sessie niet bestaat.
export function setBrewSessionStatus(id: number, status: BrewSessionStatus): BrewSession | undefined {
  const afgelopen = AFGELOPEN.includes(status);
  const eindtijd = afgelopen ? "datetime('now')" : 'ended_at';
  const pauze = afgelopen ? '0' : 'paused';
  db.prepare(`UPDATE brew_sessions SET status = ?, ended_at = ${eindtijd}, paused = ${pauze} WHERE id = ?`).run(status, id);
  return getBrewSession(id);
}

// Zet of de installatie van een (bezige) sessie gepauzeerd is. undefined als de sessie niet bestaat.
export function setBrewSessionPaused(id: number, paused: boolean): BrewSession | undefined {
  db.prepare('UPDATE brew_sessions SET paused = ? WHERE id = ?').run(paused ? 1 : 0, id);
  return getBrewSession(id);
}
