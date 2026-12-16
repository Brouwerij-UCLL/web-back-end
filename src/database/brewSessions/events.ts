import { db } from '../db.ts';

export type BrewSessionEventType = 'fout' | 'offline' | 'online' | 'brouw.status';

export function saveBrewSessionEvent(
  sessionId: number,
  type: BrewSessionEventType,
  deviceMac: string,
  timestamp: string,
  data: unknown,
): void {
  db.prepare(
    'INSERT INTO brew_session_events (session_id, device_mac, type, data, timestamp) VALUES (?, ?, ?, ?, ?)',
  ).run(sessionId, deviceMac, type, JSON.stringify(data), timestamp);
}
