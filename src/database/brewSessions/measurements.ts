import { db } from '../db.ts';

// Metingen van een brouwsessie: elke sensorwaarde die binnenkwam terwijl de sessie op dat toestel liep.

export type Measurement = {
  id: number;
  session_id: number;
  device_mac: string;
  sensor: string;
  value: number;
  unit: string | null;
  timestamp: string; // "JJJJ-MM-DD uu:mm:ss" (UTC), wanneer de back-end de meting ontving
};

export type NewMeasurement = Omit<Measurement, 'id'>;

// De metingen van een sessie in volgorde van tijd (bij gelijk tijdstip: volgorde van binnenkomen),
// eventueel alleen van één sensor. Gebruikt de index op (session_id, timestamp).
export function getMeasurements(sessionId: number, sensor?: string): Omit<Measurement, 'id' | 'session_id'>[] {
  const filter = sensor === undefined ? '' : 'AND sensor = ?';
  const waarden: (number | string)[] = sensor === undefined ? [sessionId] : [sessionId, sensor];
  return db
    .prepare(`SELECT device_mac, sensor, value, unit, timestamp FROM measurements WHERE session_id = ? ${filter} ORDER BY timestamp, id`)
    .all(...waarden)
    .map((rij) => ({ ...rij })) as Omit<Measurement, 'id' | 'session_id'>[];
}

export function saveMeasurement(meting: NewMeasurement): void {
  db.prepare('INSERT INTO measurements (session_id, device_mac, sensor, value, unit, timestamp) VALUES (?, ?, ?, ?, ?, ?)').run(
    meting.session_id,
    meting.device_mac,
    meting.sensor,
    meting.value,
    meting.unit,
    meting.timestamp,
  );
}
