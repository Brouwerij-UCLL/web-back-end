import { getBrewSession, setBrewSessionStatus } from '../../database/brewSessions/queries.ts';
import { getDevice } from '../../database/devices/queries.ts';
import { ACK_TIMEOUT_MS, AckTimeoutFout, GeenBrokerFout, stuurOpdracht } from '../../mqtt/opdrachten.ts';
import { HttpFout } from '../openapi/route.ts';

// Een gestarte brouwsessie (recept gepusht) laten beginnen: de installatie van de sessie krijgt cmd/start en na
// haar ack is de sessie 'bezig'. Weigert ze of antwoordt ze niet, dan blijft de sessie 'gestart' en kan het opnieuw.

export async function runBrewSession(
  id: number,
  { timeoutMs = ACK_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<{ id: number; status: 'bezig'; mac: string; message_id: string }> {
  const sessie = getBrewSession(id);
  if (!sessie) throw new HttpFout(404, `brouwsessie ${id} niet gevonden`);
  if (sessie.status !== 'gestart') {
    throw new HttpFout(409, `brouwsessie ${id} heeft status ${sessie.status}; alleen een gestarte sessie kan beginnen`);
  }
  const mac = sessie.mac;
  if (!mac) throw new HttpFout(409, `brouwsessie ${id} hoort bij geen installatie`);

  const toestel = getDevice(mac);
  if (!toestel?.online) throw new HttpFout(503, `brouwsessie ${id} niet begonnen: installatie ${mac} is offline of onbekend`);
  if (!toestel.commands.includes('start')) {
    throw new HttpFout(503, `brouwsessie ${id} niet begonnen: installatie ${mac} kent de opdracht start niet`);
  }

  let ack;
  try {
    ack = await stuurOpdracht(mac, 'start', { session_id: id }, { qos: 1, timeoutMs });
  } catch (error) {
    if (error instanceof GeenBrokerFout) throw new HttpFout(503, `brouwsessie ${id} niet begonnen: ${error.message}`);
    if (error instanceof AckTimeoutFout) throw new HttpFout(504, `brouwsessie ${id} niet begonnen: ${error.message}`);
    throw error;
  }
  if (!ack.ok) throw new HttpFout(502, `brouwsessie ${id} niet begonnen: installatie ${mac} weigerde: ${ack.fout}`);

  setBrewSessionStatus(id, 'bezig');
  return { id, status: 'bezig', mac, message_id: ack.message_id };
}
