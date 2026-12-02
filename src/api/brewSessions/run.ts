import {
  getBrewSession,
  setBrewSessionPaused,
  setBrewSessionStatus,
  type BrewSession,
} from '../../database/brewSessions/queries.ts';
import { getDevice } from '../../database/devices/queries.ts';
import { ACK_TIMEOUT_MS, AckTimeoutFout, GeenBrokerFout, stuurOpdracht } from '../../mqtt/opdrachten.ts';
import { HttpFout } from '../openapi/route.ts';

// Opdrachten voor een brouwsessie die al naar een installatie gepusht is. Elke opdracht gaat naar de installatie
// van de sessie (de mac uit het pushen) op brouwer/<mac>/cmd/<opdracht> als {"message_id", "data": {}},
// QoS 1. Pas na haar ack verandert de sessie; weigert ze of antwoordt ze niet, dan blijft alles zoals het was.
//
//   start   gestart            -> bezig        het gepushte recept laten beginnen
//   next    gestart, of bezig en niet gepauzeerd: volgende stap; op het receptoverzicht hetzelfde als start
//           (de melding "start" van de ketel zet de sessie dan op bezig)
//   pause   bezig, niet gepauzeerd -> gepauzeerd
//   resume  bezig, gepauzeerd  -> niet gepauzeerd
//   stop    gestart of bezig   -> mislukt      stoppen (met verslag) of annuleren op het receptoverzicht
// Het scherm van de ketel beslist; het kan weigeren met een reden (502), bv. "de ketel warmt nog op voor stap 1".

export type SessieOpdracht = 'start' | 'next' | 'pause' | 'resume' | 'stop';

type Regel = {
  mag: (sessie: BrewSession) => boolean; // mag de opdracht in deze toestand?
  waarom: string; // uitleg bij 409 als het niet mag
  verb: string; // voor foutmeldingen, bv. "niet begonnen"
  naAck: (id: number) => void; // wat er na de ack in de database verandert
};

const REGELS: Record<SessieOpdracht, Regel> = {
  start: {
    mag: (s) => s.status === 'gestart',
    waarom: 'alleen een gestarte sessie kan beginnen',
    verb: 'niet begonnen',
    naAck: (id) => setBrewSessionStatus(id, 'bezig'),
  },
  next: {
    mag: (s) => s.status === 'gestart' || (s.status === 'bezig' && !s.paused),
    waarom: 'alleen een gestarte sessie, of een bezige die niet gepauzeerd is, kan naar de volgende stap',
    verb: 'niet naar de volgende stap',
    naAck: () => {},
  },
  pause: {
    mag: (s) => s.status === 'bezig' && !s.paused,
    waarom: 'alleen een bezige sessie die niet gepauzeerd is, kan pauzeren',
    verb: 'niet gepauzeerd',
    naAck: (id) => setBrewSessionPaused(id, true),
  },
  resume: {
    mag: (s) => s.status === 'bezig' && s.paused,
    waarom: 'alleen een gepauzeerde sessie kan verdergaan',
    verb: 'niet verdergegaan',
    naAck: (id) => setBrewSessionPaused(id, false),
  },
  stop: {
    mag: (s) => s.status === 'gestart' || s.status === 'bezig',
    waarom: 'alleen een sessie die gestart of bezig is, kan stoppen',
    verb: 'niet gestopt',
    naAck: (id) => setBrewSessionStatus(id, 'mislukt'),
  },
};

export type SessieOpdrachtResultaat<O extends SessieOpdracht = SessieOpdracht> = {
  id: number;
  command: O;
  status: BrewSession['status'];
  paused: boolean;
  mac: string;
  message_id: string;
};

function toestand(sessie: BrewSession): string {
  return sessie.status === 'bezig' && sessie.paused ? 'bezig (gepauzeerd)' : sessie.status;
}

export async function stuurSessieOpdracht<O extends SessieOpdracht>(
  id: number,
  opdracht: O,
  { timeoutMs = ACK_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<SessieOpdrachtResultaat<O>> {
  const regel = REGELS[opdracht];
  const sessie = getBrewSession(id);
  if (!sessie) throw new HttpFout(404, `brouwsessie ${id} niet gevonden`);
  if (!regel.mag(sessie)) throw new HttpFout(409, `brouwsessie ${id} heeft status ${toestand(sessie)}; ${regel.waarom}`);
  const mac = sessie.mac;
  if (!mac) throw new HttpFout(409, `brouwsessie ${id} hoort bij geen installatie`);

  const toestel = getDevice(mac);
  if (!toestel?.online) throw new HttpFout(503, `brouwsessie ${id} ${regel.verb}: installatie ${mac} is offline of onbekend`);
  if (!toestel.commands.includes(opdracht)) {
    throw new HttpFout(503, `brouwsessie ${id} ${regel.verb}: installatie ${mac} kent de opdracht ${opdracht} niet`);
  }

  let ack;
  try {
    ack = await stuurOpdracht(mac, opdracht, {}, { qos: 1, timeoutMs });
  } catch (error) {
    if (error instanceof GeenBrokerFout) throw new HttpFout(503, `brouwsessie ${id} ${regel.verb}: ${error.message}`);
    if (error instanceof AckTimeoutFout) throw new HttpFout(504, `brouwsessie ${id} ${regel.verb}: ${error.message}`);
    throw error;
  }
  if (!ack.ok) throw new HttpFout(502, `brouwsessie ${id} ${regel.verb}: installatie ${mac} weigerde: ${ack.fout}`);

  regel.naAck(id);
  const na = getBrewSession(id)!;
  return { id, command: opdracht, status: na.status, paused: na.paused, mac, message_id: ack.message_id };
}

// Een gestarte brouwsessie (recept gepusht) laten beginnen: na de ack van de installatie is ze 'bezig'.
export async function runBrewSession(
  id: number,
  opties: { timeoutMs?: number } = {},
): Promise<{ id: number; status: 'bezig'; mac: string; message_id: string }> {
  const { mac, message_id } = await stuurSessieOpdracht(id, 'start', opties);
  return { id, status: 'bezig', mac, message_id };
}
