import { EventEmitter } from 'node:events';
import type { BrewSessionStatus } from './database/brewSessions/queries.ts';
import type { Device } from './database/devices/queries.ts';

// Gebeurtenissen binnen de back-end, bv. van MQTT naar de live updates voor de front-end.
// MQTT-code meldt wat er gebeurt; wie wil (zoals /api/events) luistert mee.

export type Gebeurtenissen = {
  'device.updated': [Device]; // nieuw toestel of nieuw info-bericht
  'device.status': [{ mac: string; online: boolean; last_seen: string }];
  'device.removed': [{ mac: string }];
  meting: [{ mac: string; sensor: string; value: number; unit: string | null; at: string }];
  'actuator.state': [{ mac: string; actuator: string; state: string; at: string }];
  fout: [{ mac: string; code: string | null; message: string; timestamp: string }];
  // Melding van de ketel (brouw/melding), met alle extra velden; session_id is de sessie die op die installatie loopt.
  'brouw.melding': [{ mac: string; session_id: number | null; nr: string; naam: string; at: string; [veld: string]: unknown }];
  // Toestand van de ketel (brouw/status), ongeveer elke seconde.
  'brouw.status': [{ mac: string; session_id: number | null; at: string; [veld: string]: unknown }];
  // Een brouwsessie is nieuw of veranderde van status (gestart, bezig, klaar, mislukt) of pauze.
  'brouwsessie.status': [
    {
      id: number;
      mac: string | null;
      recipe_id: number | null;
      status: BrewSessionStatus;
      paused: boolean;
      started_at: string;
      ended_at: string | null;
      at: string;
    },
  ];
};

export const gebeurtenissen = new EventEmitter<Gebeurtenissen>();
// Elke open live-verbinding luistert mee; geen waarschuwing bij veel tegelijk.
gebeurtenissen.setMaxListeners(0);
