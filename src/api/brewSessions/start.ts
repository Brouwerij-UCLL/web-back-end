import { findBrewDevices } from '../../database/brewSessions/devices.ts';
import { createBrewSession, getRunningBrewSession, setBrewSessionStatus, type BrewSession } from '../../database/brewSessions/queries.ts';
import { scaleRecipe, type ScaledRecipe } from '../../database/brewSessions/scale.ts';
import { getRecept } from '../../database/recepten/queries.ts';
import { ACK_TIMEOUT_MS, AckTimeoutFout, GeenBrokerFout, stuurOpdracht, type AckResultaat } from '../../mqtt/opdrachten.ts';
import { HttpFout } from '../openapi/route.ts';

// Een brouwsessie starten: recept schalen, sessie bewaren, de ketel de brouwdag en de kast de vergisting
// sturen (cmd/recept, QoS 2) en wachten tot beide bevestigen. Lukt dat niet, dan is de sessie mislukt.

// Een gestarte sessie heeft altijd een volume en een schaalfactor.
export type StartedBrewSession = BrewSession<ScaledRecipe> & {
  volume_l: number;
  scale_factor: number;
  devices: { ketel: { mac: string; message_id: string }; kast: { mac: string; message_id: string } };
};

// Wat elk toestel krijgt: de ketel alles tot en met koken (ook de kookstap), de kast het vergistingsschema.
function voorKetel(sessieId: number, recept: ScaledRecipe) {
  const { recipe_id, name, volume_l, scale_factor, water, ingredients, hops, extras, mash_schedule, boil_time } = recept;
  return { session_id: sessieId, recipe_id, name, volume_l, scale_factor, water, ingredients, hops, extras, mash_schedule, boil_time };
}

function voorKast(sessieId: number, recept: ScaledRecipe) {
  const { recipe_id, name, volume_l, scale_factor, fermentation_schedule } = recept;
  return { session_id: sessieId, recipe_id, name, volume_l, scale_factor, fermentation_schedule };
}

export async function startBrewSession(
  input: { recipe_id: number; volume_l: number },
  { timeoutMs = ACK_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<StartedBrewSession> {
  const recept = getRecept(input.recipe_id);
  if (!recept) throw new HttpFout(404, `recept ${input.recipe_id} niet gevonden`);

  const lopend = getRunningBrewSession();
  if (lopend) throw new HttpFout(409, `brouwsessie ${lopend.id} loopt nog (status ${lopend.status})`);

  const toestellen = findBrewDevices();
  if (!toestellen.ok) throw new HttpFout(503, `brouwsessie niet gestart: ${toestellen.problemen.join('; ')}`);
  const { ketel, kast } = toestellen;

  // Eerst bewaren (status gestart): zo krijgt een tweede start meteen 409, ook terwijl deze nog op de acks wacht.
  const geschaald = scaleRecipe(recept, input.volume_l);
  const sessie = createBrewSession({
    recipe_id: recept.id,
    volume_l: input.volume_l,
    scale_factor: geschaald.scale_factor,
    recipe_snapshot: geschaald,
  });

  const opties = { qos: 2 as const, timeoutMs };
  const [ketelAck, kastAck] = await Promise.allSettled([
    stuurOpdracht(ketel.mac, 'recept', voorKetel(sessie.id, geschaald), opties),
    stuurOpdracht(kast.mac, 'recept', voorKast(sessie.id, geschaald), opties),
  ]);

  const resultaten = [
    { naam: 'ketel', mac: ketel.mac, uitkomst: ketelAck },
    { naam: 'kast', mac: kast.mac, uitkomst: kastAck },
  ];
  const fout = (status: 502 | 503 | 504, reden: string) => {
    setBrewSessionStatus(sessie.id, 'mislukt');
    return new HttpFout(status, `brouwsessie ${sessie.id} mislukt: ${reden}`);
  };

  // Een toestel dat antwoordde dat het mislukt is, weegt het zwaarst (502); dan een toestel zonder antwoord (504).
  const geweigerd = resultaten.filter(
    (r): r is typeof r & { uitkomst: PromiseFulfilledResult<AckResultaat & { ok: false }> } =>
      r.uitkomst.status === 'fulfilled' && !r.uitkomst.value.ok,
  );
  if (geweigerd.length > 0) {
    throw fout(502, geweigerd.map((r) => `${r.naam} ${r.mac} kon het recept niet laden: ${r.uitkomst.value.fout}`).join('; '));
  }
  const mislukt = resultaten.filter((r): r is typeof r & { uitkomst: PromiseRejectedResult } => r.uitkomst.status === 'rejected');
  const redenen = mislukt.map((r) => `${r.naam}: ${(r.uitkomst.reason as Error).message}`).join('; ');
  if (mislukt.some((r) => r.uitkomst.reason instanceof AckTimeoutFout)) throw fout(504, redenen);
  if (mislukt.some((r) => r.uitkomst.reason instanceof GeenBrokerFout)) throw fout(503, redenen);
  if (mislukt.length > 0) throw mislukt[0]!.uitkomst.reason;

  const ack = (uitkomst: PromiseSettledResult<AckResultaat>) => (uitkomst as PromiseFulfilledResult<AckResultaat>).value.message_id;
  return {
    ...(sessie as BrewSession<ScaledRecipe> & { volume_l: number; scale_factor: number }),
    devices: { ketel: { mac: ketel.mac, message_id: ack(ketelAck) }, kast: { mac: kast.mac, message_id: ack(kastAck) } },
  };
}
