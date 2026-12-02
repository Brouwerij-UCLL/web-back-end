import { createBrewSession, getRunningBrewSession, setBrewSessionStatus, type BrewSession } from '../../database/brewSessions/queries.ts';
import { scaleRecipe, type ScaledRecipe } from '../../database/brewSessions/scale.ts';
import { getDevice } from '../../database/devices/queries.ts';
import { getRecept } from '../../database/recepten/queries.ts';
import { ketelIsGestopt } from '../../mqtt/melding.ts';
import { ACK_TIMEOUT_MS, AckTimeoutFout, GeenBrokerFout, stuurOpdracht } from '../../mqtt/opdrachten.ts';
import { HttpFout } from '../openapi/route.ts';

// Een brouwsessie aanmaken en het recept pushen: recept schalen, sessie bewaren met de mac van de installatie,
// het volledige geschaalde recept naar die installatie sturen (cmd/recept, QoS 2) en wachten op de ack.
// Lukt dat niet, dan is de sessie mislukt. Beginnen gebeurt apart, met POST /api/brew-sessions/{id}/start.

export type PushedBrewSession = BrewSession<ScaledRecipe> & { volume_l: number; scale_factor: number; mac: string; message_id: string };

export async function startBrewSession(
  input: { recipe_id: number; volume_l: number; mac: string },
  { timeoutMs = ACK_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<PushedBrewSession> {
  const recept = getRecept(input.recipe_id);
  if (!recept) throw new HttpFout(404, `recept ${input.recipe_id} niet gevonden`);

  const toestel = getDevice(input.mac);
  if (!toestel) throw new HttpFout(404, `installatie ${input.mac} niet gevonden`);
  if (!toestel.online) throw new HttpFout(503, `brouwsessie niet gestart: installatie ${input.mac} is offline`);
  if (!toestel.commands.includes('recept')) {
    throw new HttpFout(503, `brouwsessie niet gestart: installatie ${input.mac} kent de opdracht recept niet`);
  }

  const lopend = getRunningBrewSession(input.mac);
  if (lopend) {
    // Meldt de ketel "stop", dan brouwt hij niet: de oude sessie is achtergebleven (bv. gepusht maar nooit begonnen)
    // en wordt afgesloten, zodat het nieuwe recept wel kan. Anders loopt er echt nog iets: 409.
    if (!ketelIsGestopt(input.mac)) {
      throw new HttpFout(409, `brouwsessie ${lopend.id} loopt nog op installatie ${input.mac} (status ${lopend.status})`);
    }
    setBrewSessionStatus(lopend.id, 'mislukt');
    console.log(`[BROUWSESSIE] ${input.mac} meldt stop; achtergebleven brouwsessie ${lopend.id} afgesloten (mislukt)`);
  }

  // Eerst bewaren (status gestart): zo krijgt een tweede push meteen 409, ook terwijl deze nog op de ack wacht.
  const geschaald = scaleRecipe(recept, input.volume_l);
  const sessie = createBrewSession({
    recipe_id: recept.id,
    volume_l: input.volume_l,
    scale_factor: geschaald.scale_factor,
    recipe_snapshot: geschaald,
    mac: input.mac,
  });

  const mislukt = (status: 502 | 503 | 504, reden: string) => {
    setBrewSessionStatus(sessie.id, 'mislukt');
    return new HttpFout(status, `brouwsessie ${sessie.id} mislukt: ${reden}`);
  };

  let ack;
  try {
    ack = await stuurOpdracht(input.mac, 'recept', { session_id: sessie.id, ...geschaald }, { qos: 2, timeoutMs });
  } catch (error) {
    if (error instanceof AckTimeoutFout) throw mislukt(504, error.message);
    if (error instanceof GeenBrokerFout) throw mislukt(503, error.message);
    throw error;
  }
  if (!ack.ok) throw mislukt(502, `installatie ${input.mac} kon het recept niet laden: ${ack.fout}`);

  return {
    ...(sessie as BrewSession<ScaledRecipe> & { volume_l: number; scale_factor: number; mac: string }),
    message_id: ack.message_id,
  };
}
