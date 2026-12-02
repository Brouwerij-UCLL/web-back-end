import { z } from 'zod';
import { getRunningBrewSession } from '../database/brewSessions/queries.ts';
import { gebeurtenissen } from '../events.ts';

// brouwer/<mac>/brouw/status: de toestand van de ketel, ongeveer elke seconde en retained, bv.
// {"fase": "maischen", "stap": 2, "doel": 63, "rest": 754, "pauze": false}. fase is geen, maischen, spoelen of
// koken; rest = resterende seconden van de stap of van het koken. De back-end houdt per installatie alleen de
// laatste toestand bij (in het geheugen; retained, dus na een herstart meteen terug) en stuurt elke toestand
// live door als brouw.status. Extra velden van de ketel blijven behouden. Een leeg bericht wist de toestand.

export const BrouwStatus = z.looseObject({
  fase: z.string().trim().min(1),
  stap: z.number().int().nonnegative().nullable().optional(),
  doel: z.number().nullable().optional(),
  rest: z.number().nonnegative().nullable().optional(),
  pauze: z.boolean().optional(),
});

export type LaatsteStatus = z.infer<typeof BrouwStatus> & { at: string };

const laatste = new Map<string, LaatsteStatus>();

const nu = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// De laatste toestand van deze installatie; undefined als er (nog) geen is.
export function getLaatsteStatus(mac: string): LaatsteStatus | undefined {
  return laatste.get(mac);
}

export function verwerkBrouwStatus(mac: string, payload: string): LaatsteStatus | undefined {
  if (payload.trim() === '') {
    laatste.delete(mac);
    return undefined;
  }
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    console.warn(`[STATUS] ${mac}: brouw/status is geen JSON; genegeerd`);
    return undefined;
  }
  const resultaat = BrouwStatus.safeParse(json);
  if (!resultaat.success) {
    console.warn(`[STATUS] ${mac}: ongeldige brouw/status (fase is verplicht); genegeerd`);
    return undefined;
  }

  const status: LaatsteStatus = { ...resultaat.data, at: nu() };
  laatste.set(mac, status);
  const sessie = getRunningBrewSession(mac);
  gebeurtenissen.emit('brouw.status', { ...status, mac, session_id: sessie?.id ?? null });
  return status;
}

gebeurtenissen.on('device.removed', ({ mac }) => laatste.delete(mac));

// Voor tests: alle toestanden vergeten.
export function wisStatussen(): void {
  laatste.clear();
}
