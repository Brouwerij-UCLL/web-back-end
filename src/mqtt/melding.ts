import { z } from 'zod';
import {
  getRunningBrewSession,
  setBrewSessionPaused,
  setBrewSessionStatus,
} from '../database/brewSessions/queries.ts';
import { gebeurtenissen } from '../events.ts';

// brouwer/<mac>/brouw/melding: de ketel meldt wat er gebeurd is, ook als iemand op het scherm zelf drukt.
// Volgens "Brouwketel – MQTT voor de webapp" komt elke melding één keer (QoS 1, niet retained), als
// {"nr", "naam", ...extra velden}, bv. {"nr": 1234, "naam": "hop_alarm", "hop": "Cascade"}. nr begint na een
// herstart van het scherm op een willekeurige waarde: het dient alleen om dubbele berichten te herkennen.
//
// - Elke melding gaat live naar /api/events als brouw.melding, met alle extra velden (stap, hop, extra, sg, ph,
//   fase, reden, …). Alleen een exact dubbele (hetzelfde nr als de vorige, bv. een QoS 1-herhaling) wordt genegeerd.
// - De laatste melding per installatie blijft in het geheugen (last_message in GET /api/brew-sessions).
// - De melding zet de lopende sessie op die installatie bij, want het scherm beslist:
//     start  -> bezig (ook als er op het scherm gestart werd)
//     pauze  -> paused true,  hervat -> paused false
//     stop   -> mislukt (gestart of bezig; stoppen of annuleren op het receptoverzicht)

export const BrouwMelding = z.looseObject({
  nr: z.union([z.string().trim().min(1), z.number()]).transform(String),
  naam: z.string().trim().min(1),
});

export type LaatsteMelding = {
  nr: string;
  naam: string;
  since: string; // wanneer deze melding binnenkwam ("JJJJ-MM-DD uu:mm:ss", UTC)
  at: string; // wanneer ze het laatst binnenkwam (verschilt alleen bij een herhaling)
  [veld: string]: unknown; // extra velden van de ketel
};

const laatste = new Map<string, LaatsteMelding>();

const nu = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const is = (naam: string, gezocht: string) => naam.trim().toLowerCase() === gezocht;

// De laatste melding van deze installatie; undefined als er (nog) geen is.
export function getLaatsteMelding(mac: string): LaatsteMelding | undefined {
  return laatste.get(mac);
}

// true als de laatste melding van deze installatie "stop" is: de ketel brouwt dan niet.
export function ketelIsGestopt(mac: string): boolean {
  const melding = laatste.get(mac);
  return melding !== undefined && is(melding.naam, 'stop');
}

// Zet de lopende sessie op die installatie bij volgens de melding.
function werkSessieBij(mac: string, naam: string): void {
  const sessie = getRunningBrewSession(mac);
  if (!sessie) return;
  if (is(naam, 'stop')) {
    setBrewSessionStatus(sessie.id, 'mislukt');
    console.log(`[MELDING] ${mac}: stop; brouwsessie ${sessie.id} is gestopt (mislukt)`);
  } else if (is(naam, 'start') && sessie.status === 'gestart') {
    setBrewSessionStatus(sessie.id, 'bezig');
    console.log(`[MELDING] ${mac}: start; brouwsessie ${sessie.id} is bezig`);
  } else if (is(naam, 'pauze') && sessie.status === 'bezig') {
    setBrewSessionPaused(sessie.id, true);
  } else if (is(naam, 'hervat') && sessie.status === 'bezig') {
    setBrewSessionPaused(sessie.id, false);
  }
}

// Verwerkt één melding. Geeft de bewaarde melding terug, of undefined als ze leeg, onleesbaar of dubbel is.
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

  const { nr, naam, ...extra } = resultaat.data;
  const tijd = nu();
  const vorige = laatste.get(mac);
  if (vorige && vorige.nr === nr && vorige.naam === naam) {
    vorige.at = tijd; // herhaling van dezelfde melding (bv. QoS 1): niet opnieuw verwerken
    return undefined;
  }

  const melding: LaatsteMelding = { ...extra, nr, naam, since: tijd, at: tijd };
  laatste.set(mac, melding);

  const sessie = getRunningBrewSession(mac);
  gebeurtenissen.emit('brouw.melding', { ...extra, mac, session_id: sessie?.id ?? null, nr, naam, at: tijd });
  werkSessieBij(mac, naam);
  return melding;
}

// Een toestel dat weggehaald wordt, heeft ook geen melding meer.
gebeurtenissen.on('device.removed', ({ mac }) => laatste.delete(mac));

// Voor tests: alle meldingen vergeten.
export function wisMeldingen(): void {
  laatste.clear();
}
