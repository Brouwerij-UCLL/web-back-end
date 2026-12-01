import { db } from '../db.ts';

// Opmerkingen bij een brouwsessie (tabel brew_session_comments), zoals een logboek: oudste eerst.
// Valt een sessie uit de historiek, dan verdwijnen haar opmerkingen mee (ON DELETE CASCADE).

export type BrewSessionComment = {
  id: number;
  session_id: number;
  text: string;
  created_at: string;
};

const kolommen = 'id, session_id, text, created_at';

export function getComments(sessionId: number): BrewSessionComment[] {
  return db
    .prepare(`SELECT ${kolommen} FROM brew_session_comments WHERE session_id = ? ORDER BY id`)
    .all(sessionId)
    .map((rij) => ({ ...rij }) as BrewSessionComment); // node:sqlite geeft objecten zonder prototype
}

// De opmerkingen van meerdere sessies in één query, per sessie gegroepeerd.
export function getCommentsForSessions(sessionIds: number[]): Map<number, BrewSessionComment[]> {
  const perSessie = new Map<number, BrewSessionComment[]>(sessionIds.map((id) => [id, []]));
  if (sessionIds.length === 0) return perSessie;
  const rijen = db
    .prepare(`SELECT ${kolommen} FROM brew_session_comments WHERE session_id IN (${sessionIds.map(() => '?').join(', ')}) ORDER BY id`)
    .all(...sessionIds) as BrewSessionComment[];
  for (const rij of rijen) perSessie.get(rij.session_id)!.push({ ...rij });
  return perSessie;
}

// Voegt een opmerking toe (de tekst zonder spaties rond) en geeft ze terug.
export function addComment(sessionId: number, text: string): BrewSessionComment {
  const { lastInsertRowid } = db
    .prepare('INSERT INTO brew_session_comments (session_id, text) VALUES (?, ?)')
    .run(sessionId, text.trim());
  return { ...(db.prepare(`SELECT ${kolommen} FROM brew_session_comments WHERE id = ?`).get(lastInsertRowid) as BrewSessionComment) };
}

// Verwijdert de opmerking als ze bij deze sessie hoort; false als dat niet zo is.
export function deleteComment(sessionId: number, commentId: number): boolean {
  const { changes } = db.prepare('DELETE FROM brew_session_comments WHERE id = ? AND session_id = ?').run(commentId, sessionId);
  return changes > 0;
}
