import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';

// POST /api/brew-sessions/{id}/start met een nep-MQTT-client en een nep-ketel die antwoordt op brouwer/<mac>/ack.
process.env.DATABASE_FILE = ':memory:';

const { app } = await import('../../app.ts');
const { db } = await import('../../database/db.ts');
const { handleMessage } = await import('../../mqtt/handlers.ts');
const { setPublisher } = await import('../../mqtt/opdrachten.ts');
const { createBrewSession, getBrewSession, setBrewSessionStatus } = await import('../../database/brewSessions/queries.ts');
const { runBrewSession } = await import('./run.ts');
const { HttpFout } = await import('../openapi/route.ts');

let server: Server;
let baseUrl: string;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/api/brew-sessions`;
});

after(() => {
  setPublisher(undefined);
  server.close();
});

const KETEL = '3c0f02d73ff4';

function meldKetelAan(online = true, commands = ['recept', 'start']) {
  handleMessage(`brouwer/${KETEL}/info`, JSON.stringify({ type: 'ketel', name: 'Brouwketel', commands }));
  handleMessage(`brouwer/${KETEL}/status`, online ? 'online' : 'offline');
}

type Bericht = { topic: string; payload: { message_id: string; data: unknown }; qos: number };
let verstuurd: Bericht[];
let antwoord: (message_id: string) => object | null;

beforeEach(() => {
  db.prepare("UPDATE brew_sessions SET status = 'klaar' WHERE status IN ('gestart', 'bezig')").run();
  meldKetelAan();
  verstuurd = [];
  antwoord = (message_id) => ({ message_id, ok: true });
  setPublisher(async (topic, payload, qos) => {
    const bericht = { topic, payload: JSON.parse(payload), qos } as Bericht;
    verstuurd.push(bericht);
    const ack = antwoord(bericht.payload.message_id);
    if (ack) setImmediate(() => handleMessage(`brouwer/${topic.split('/')[1]}/ack`, JSON.stringify(ack)));
  });
});

const nieuweSessie = () =>
  createBrewSession({ recipe_id: 1, volume_l: 20, scale_factor: 1, recipe_snapshot: { name: 'test' }, mac: KETEL }).id;

async function begin(id: number | string) {
  const res = await fetch(`${baseUrl}/${id}/start`, { method: 'POST' });
  return { status: res.status, body: await res.json() };
}

test('de installatie van de sessie krijgt cmd/start, en na de ack is de sessie bezig', async () => {
  const id = nieuweSessie();
  const { status, body } = await begin(id);
  assert.equal(status, 200);
  assert.equal(verstuurd.length, 1);
  assert.equal(verstuurd[0]!.topic, `brouwer/${KETEL}/cmd/start`);
  assert.equal(verstuurd[0]!.qos, 1);
  assert.deepEqual(verstuurd[0]!.payload.data, { session_id: id });
  assert.deepEqual(body, { id, status: 'bezig', mac: KETEL, message_id: verstuurd[0]!.payload.message_id });
  assert.equal(getBrewSession(id)!.status, 'bezig');
});

test('een sessie die niet gestart is, kan niet beginnen: 409, niets verstuurd', async () => {
  const id = nieuweSessie();
  setBrewSessionStatus(id, 'bezig');
  assert.equal((await begin(id)).status, 409);
  setBrewSessionStatus(id, 'klaar');
  assert.equal((await begin(id)).status, 409);
  assert.equal(verstuurd.length, 0);
});

test('start gaat naar de mac van de sessie, niet naar een andere ketel', async () => {
  const andere = 'a4cf12b3c8e0';
  handleMessage(`brouwer/${andere}/info`, JSON.stringify({ type: 'ketel', name: 'Andere', commands: ['recept', 'start'] }));
  handleMessage(`brouwer/${andere}/status`, 'online');
  const id = createBrewSession({ recipe_id: 1, volume_l: 20, scale_factor: 1, recipe_snapshot: {}, mac: andere }).id;
  assert.equal((await begin(id)).status, 200);
  assert.equal(verstuurd[0]!.topic, `brouwer/${andere}/cmd/start`);
});

test('een sessie zonder installatie (bv. uit een verslag) kan niet beginnen: 409', async () => {
  const id = createBrewSession({ recipe_id: 1, volume_l: 20, scale_factor: 1, recipe_snapshot: {} }).id;
  const antwoord = await begin(id);
  assert.equal(antwoord.status, 409);
  assert.match(antwoord.body.fout, /geen installatie/);
  assert.equal(verstuurd.length, 0);
});

test('onbekende sessie: 404; ongeldig id: 400', async () => {
  assert.equal((await begin(99999)).status, 404);
  assert.equal((await begin('abc')).status, 400);
});

test('installatie offline of zonder start: 503 en de sessie blijft gestart', async () => {
  const id = nieuweSessie();
  meldKetelAan(false);
  assert.equal((await begin(id)).status, 503);
  meldKetelAan(true, ['recept']);
  const zonderStart = await begin(id);
  assert.equal(zonderStart.status, 503);
  assert.match(zonderStart.body.fout, /start/);
  assert.equal(verstuurd.length, 0);
  assert.equal(getBrewSession(id)!.status, 'gestart');
});

test('installatie weigert: 502 met de fout, de sessie blijft gestart en kan opnieuw', async () => {
  const id = nieuweSessie();
  antwoord = (message_id) => ({ message_id, ok: false, fout: 'deksel open' });
  const geweigerd = await begin(id);
  assert.equal(geweigerd.status, 502);
  assert.match(geweigerd.body.fout, /deksel open/);
  assert.equal(getBrewSession(id)!.status, 'gestart');

  antwoord = (message_id) => ({ message_id, ok: true });
  assert.equal((await begin(id)).status, 200);
});

test('geen ack op tijd: 504-fout en de sessie blijft gestart', async () => {
  const id = nieuweSessie();
  antwoord = () => null;
  await assert.rejects(runBrewSession(id, { timeoutMs: 50 }), (fout: unknown) => fout instanceof HttpFout && fout.status === 504);
  assert.equal(getBrewSession(id)!.status, 'gestart');
});

test('zonder verbinding met de broker: 503', async () => {
  const id = nieuweSessie();
  setPublisher(undefined);
  assert.equal((await begin(id)).status, 503);
});
