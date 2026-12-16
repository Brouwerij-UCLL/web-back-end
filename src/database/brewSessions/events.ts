import { db } from '../db.ts';

export type BrewSessionEventType = 'fout' | 'offline' | 'online';

export function saveBrewSessionEvent(
  sessionId: number,
  type: BrewSessionEventType,
  mac: string,
  timestamp: string,
  code: string | null = null,
  message: string | null = null,
): void {
  db.prepare(
    'INSERT INTO brew_session_events (session_id, type, mac, code, message, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(sessionId, type, mac, code, message, timestamp);
}
