import { z } from 'zod';
import { getRunningBrewSession, setBrewSessionStatus } from '../database/brewSessions/queries.ts';
import { gebeurtenissen } from '../events.ts';

// brouwer/<mac>/brouw/melding: tijdens het brouwen meldt de ketel steeds wat hij nu doet, als {"nr", "naam"},
// bv. {"nr": "22", "naam": "Maischen stap 2"}. De back-end houdt per installatie alleen de laatste melding bij,
// in het geheugen: de ketel stuurt ze constant, dus na een herstart is ze er na de volgende melding weer.
// Een nieuwe melding (ander nr of andere naam) gaat live naar /api/events als brouw.melding; dezelfde melding
// opnieuw werkt alleen het tijdstip bij. Een leeg bericht wist de melding.
//
// Een melding met naam "stop" (hoofdletters en spaties niet meegerekend) stopt ook de sessie: de sessie die op die
// installatie loopt (gestart of bezig), wordt mislukt (met eindtijd). Dat gebeurt bij een nieuwe stop-melding; een
// herhaalde "stop" doet niets meer. Meldt de ketel bij het pushen van een nieuw recept nog "stop", dan sluit
// POST /api/brew-sessions een achtergebleven sessie af in plaats van 409 te geven (zie ketelIsGestopt).

const isStop = (naam: string) => naam.trim().toLowerCase() === 'stop';

// true als de laatste melding van deze installatie "stop" is: de ketel brouwt dan niet.
export function ketelIsGestopt(mac: string): boolean {
  const melding = laatste.get(mac);
  return melding !== undefined && isStop(melding.naam);
}

export const BrouwMelding = z.looseObject({
  nr: z.union([z.string().trim().min(1), z.number()]).transform(String),
  naam: z.string().trim().min(1),
});

export type LaatsteMelding = {
  nr: string;
  naam: string;
  since: string; // sinds wanneer deze melding geldt ("JJJJ-MM-DD uu:mm:ss", UTC)
  at: string; // wanneer ze het laatst binnenkwam
};

const laatste = new Map<string, LaatsteMelding>();

const nu = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// De laatste melding van deze installatie; undefined als er (nog) geen is.
export function getLaatsteMelding(mac: string): LaatsteMelding | undefined {
  return laatste.get(mac);
}

// Verwerkt één melding. Geeft de bewaarde melding terug, of undefined als ze leeg of onleesbaar is.
export function verwerkMelding(mac: string, payload: string): LaatsteMelding | undefined {
  if (payload.trim() === '') {
    laatste.delete(mac);
    return undefined;
  }

  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    console.warn(`[MELDING] ${mac}: geen JSON; genegeerd`);
    return undefined;
  }
  const resultaat = BrouwMelding.safeParse(json);
  if (!resultaat.success) {
    console.warn(`[MELDING] ${mac}: ongeldige melding (nr en naam zijn verplicht); genegeerd`);
    return undefined;
  }

  const { nr, naam } = resultaat.data;
  const tijd = nu();
  const vorige = laatste.get(mac);
  const nieuw = !vorige || vorige.nr !== nr || vorige.naam !== naam;
  const melding: LaatsteMelding = { nr, naam, since: nieuw ? tijd : vorige.since, at: tijd };
  laatste.set(mac, melding);

  if (nieuw) {
    const sessie = getRunningBrewSession(mac);
    gebeurtenissen.emit('brouw.melding', { mac, session_id: sessie?.id ?? null, nr, naam, at: tijd });
    if (sessie && isStop(naam)) {
      setBrewSessionStatus(sessie.id, 'mislukt');
      console.log(`[MELDING] ${mac}: stop gemeld; brouwsessie ${sessie.id} is gestopt (mislukt)`);
    }
  }
  return melding;
}

// Een toestel dat weggehaald wordt, heeft ook geen melding meer.
gebeurtenissen.on('device.removed', ({ mac }) => laatste.delete(mac));

// Voor tests: alle meldingen vergeten.
export function wisMeldingen(): void {
  laatste.clear();
}
