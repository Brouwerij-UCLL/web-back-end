import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';

// GET /api/brew-sessions, GET /api/brew-sessions/{id} en de besturing tijdens het brouwen
// (POST /{id}/next, /pause, /resume) met een nep-MQTT-client en een nep-ketel die antwoordt op brouwer/<mac>/ack.
process.env.DATABASE_FILE = ':memory:';

const { app } = await import('../../app.ts');
const { db } = await import('../../database/db.ts');
const { handleMessage } = await import('../../mqtt/handlers.ts');
const { setPublisher } = await import('../../mqtt/opdrachten.ts');
const { createBrewSession, getBrewSession, setBrewSessionPaused, setBrewSessionStatus } = await import(
  '../../database/brewSessions/queries.ts'
);
const { stuurSessieOpdracht } = await import('./run.ts');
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
const ALLE_OPDRACHTEN = ['recept', 'start', 'next', 'pause', 'resume'];

function meldKetelAan(online = true, commands = ALLE_OPDRACHTEN, mac = KETEL) {
  handleMessage(`brouwer/${mac}/info`, JSON.stringify({ type: 'ketel', name: 'Brouwketel', commands }));
  handleMessage(`brouwer/${mac}/status`, online ? 'online' : 'offline');
}

type Bericht = { topic: string; payload: { message_id: string; data: unknown }; qos: number };
let verstuurd: Bericht[];
let antwoord: (message_id: string) => object | null;

beforeEach(() => {
  db.prepare('DELETE FROM brew_sessions').run();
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

const nieuweSessie = (mac: string | null = KETEL) =>
  createBrewSession({ recipe_id: 1, volume_l: 20, scale_factor: 1, recipe_snapshot: { name: 'test' }, mac }).id;

function bezigeSessie(): number {
  const id = nieuweSessie();
  setBrewSessionStatus(id, 'bezig');
  return id;
}

async function get(pad = '') {
  const res = await fetch(`${baseUrl}${pad}`);
  return { status: res.status, body: await res.json() };
}

async function opdracht(id: number | string, command: string) {
  const res = await fetch(`${baseUrl}/${id}/${command}`, { method: 'POST' });
  return { status: res.status, body: await res.json() };
}

// ----- GET /api/brew-sessions -----

test('GET /api/brew-sessions: alle sessies, recentste eerst, met paused', async () => {
  const eerste = nieuweSessie();
  setBrewSessionStatus(eerste, 'klaar');
  const tweede = bezigeSessie();
  const { status, body } = await get();
  assert.equal(status, 200);
  assert.deepEqual(
    body.map((s: { id: number }) => s.id),
    [tweede, eerste],
  );
  assert.equal(body[0].status, 'bezig');
  assert.equal(body[0].paused, false);
  assert.equal(body[0].mac, KETEL);
});

test('GET /api/brew-sessions: filteren op status en mac', async () => {
  const andere = 'a4cf12b3c8e0';
  const klaar = nieuweSessie();
  setBrewSessionStatus(klaar, 'klaar');
  const bezig = bezigeSessie();
  const vanAndere = nieuweSessie(andere);

  assert.deepEqual(
    (await get('?status=bezig')).body.map((s: { id: number }) => s.id),
    [bezig],
  );
  assert.deepEqual(
    (await get(`?mac=${andere}`)).body.map((s: { id: number }) => s.id),
    [vanAndere],
  );
  assert.deepEqual(
    (await get(`?mac=${KETEL.toUpperCase()}&status=bezig`)).body.map((s: { id: number }) => s.id),
    [bezig],
  );
  assert.deepEqual((await get('?status=mislukt')).body, []);
});

test('GET /api/brew-sessions: ongeldige status of mac geeft 400', async () => {
  assert.equal((await get('?status=gepauzeerd')).status, 400);
  assert.equal((await get('?mac=xyz')).status, 400);
});

// ----- GET /api/brew-sessions/{id} -----

test('GET /api/brew-sessions/{id}: de sessie met snapshot, status en paused', async () => {
  const id = bezigeSessie();
  setBrewSessionPaused(id, true);
  const { status, body } = await get(`/${id}`);
  assert.equal(status, 200);
  assert.equal(body.id, id);
  assert.equal(body.status, 'bezig');
  assert.equal(body.paused, true);
  assert.deepEqual(body.recipe_snapshot, { name: 'test' });
  assert.equal(body.report, null);
});

test('GET /api/brew-sessions/{id}: onbekend 404, ongeldig id 400', async () => {
  const onbekend = await get('/99999');
  assert.equal(onbekend.status, 404);
  assert.deepEqual(Object.keys(onbekend.body), ['fout']);
  assert.equal((await get('/abc')).status, 400);
});

// ----- pause, resume, next -----

test('pause: cmd/pause naar de installatie, na de ack is de sessie gepauzeerd en nog bezig', async () => {
  const id = bezigeSessie();
  const { status, body } = await opdracht(id, 'pause');
  assert.equal(status, 200);
  assert.equal(verstuurd.length, 1);
  assert.equal(verstuurd[0]!.topic, `brouwer/${KETEL}/cmd/pause`);
  assert.equal(verstuurd[0]!.qos, 1);
  assert.deepEqual(verstuurd[0]!.payload.data, { session_id: id });
  assert.deepEqual(body, {
    id,
    command: 'pause',
    status: 'bezig',
    paused: true,
    mac: KETEL,
    message_id: verstuurd[0]!.payload.message_id,
  });
  assert.equal(getBrewSession(id)!.paused, true);
});

test('pauzeren, verdergaan en volgende stap: de juiste volgorde', async () => {
  const id = bezigeSessie();
  assert.equal((await opdracht(id, 'pause')).status, 200);

  // Gepauzeerd: niet nog eens pauzeren, niet naar de volgende stap.
  assert.equal((await opdracht(id, 'pause')).status, 409);
  const nextTijdensPauze = await opdracht(id, 'next');
  assert.equal(nextTijdensPauze.status, 409);
  assert.match(nextTijdensPauze.body.fout, /gepauzeerd/);
  assert.equal(verstuurd.length, 1);

  const verder = await opdracht(id, 'resume');
  assert.equal(verder.status, 200);
  assert.equal(verder.body.paused, false);
  assert.equal(verstuurd[1]!.topic, `brouwer/${KETEL}/cmd/resume`);

  // Niet gepauzeerd: resume kan niet, next wel.
  assert.equal((await opdracht(id, 'resume')).status, 409);
  const volgende = await opdracht(id, 'next');
  assert.equal(volgende.status, 200);
  assert.deepEqual(
    { command: volgende.body.command, status: volgende.body.status, paused: volgende.body.paused },
    { command: 'next', status: 'bezig', paused: false },
  );
  assert.equal(verstuurd[2]!.topic, `brouwer/${KETEL}/cmd/next`);
  assert.equal(verstuurd.length, 3);
});

test('next, pause en resume kunnen alleen bij een bezige sessie: anders 409 en niets verstuurd', async () => {
  const gestart = nieuweSessie();
  for (const command of ['next', 'pause', 'resume']) {
    const antwoordGestart = await opdracht(gestart, command);
    assert.equal(antwoordGestart.status, 409, command);
  }
  setBrewSessionStatus(gestart, 'klaar');
  for (const command of ['next', 'pause', 'resume']) {
    assert.equal((await opdracht(gestart, command)).status, 409, command);
  }
  assert.equal(verstuurd.length, 0);
});

test('start kan niet meer bij een bezige sessie', async () => {
  const id = bezigeSessie();
  assert.equal((await opdracht(id, 'start')).status, 409);
  assert.equal(verstuurd.length, 0);
});

test('installatie kent de opdracht niet of is offline: 503 en er verandert niets', async () => {
  const id = bezigeSessie();
  meldKetelAan(true, ['recept', 'start']);
  const onbekend = await opdracht(id, 'pause');
  assert.equal(onbekend.status, 503);
  assert.match(onbekend.body.fout, /pause/);

  meldKetelAan(false);
  assert.equal((await opdracht(id, 'next')).status, 503);
  assert.equal(verstuurd.length, 0);
  assert.equal(getBrewSession(id)!.paused, false);
});

test('installatie weigert: 502 met de fout, er verandert niets en het kan opnieuw', async () => {
  const id = bezigeSessie();
  antwoord = (message_id) => ({ message_id, ok: false, fout: 'stap kan niet onderbroken worden' });
  const geweigerd = await opdracht(id, 'pause');
  assert.equal(geweigerd.status, 502);
  assert.match(geweigerd.body.fout, /stap kan niet onderbroken worden/);
  assert.equal(getBrewSession(id)!.paused, false);

  antwoord = (message_id) => ({ message_id, ok: true });
  assert.equal((await opdracht(id, 'pause')).status, 200);
  assert.equal(getBrewSession(id)!.paused, true);
});

test('geen ack op tijd: 504-fout en de sessie blijft zoals ze was', async () => {
  const id = bezigeSessie();
  antwoord = () => null;
  await assert.rejects(
    stuurSessieOpdracht(id, 'pause', { timeoutMs: 50 }),
    (fout: unknown) => fout instanceof HttpFout && fout.status === 504,
  );
  assert.equal(getBrewSession(id)!.paused, false);
});

test('zonder verbinding met de broker: 503', async () => {
  const id = bezigeSessie();
  setPublisher(undefined);
  assert.equal((await opdracht(id, 'next')).status, 503);
});

test('sessie zonder installatie: 409; onbekende sessie: 404', async () => {
  const id = nieuweSessie(null);
  setBrewSessionStatus(id, 'bezig');
  const zonder = await opdracht(id, 'pause');
  assert.equal(zonder.status, 409);
  assert.match(zonder.body.fout, /geen installatie/);
  assert.equal((await opdracht(99999, 'next')).status, 404);
});

test('een gepauzeerde sessie die klaar of mislukt is, is niet meer gepauzeerd', async () => {
  const id = bezigeSessie();
  setBrewSessionPaused(id, true);
  setBrewSessionStatus(id, 'mislukt');
  const sessie = getBrewSession(id)!;
  assert.equal(sessie.status, 'mislukt');
  assert.equal(sessie.paused, false);
  assert.notEqual(sessie.ended_at, null);
});
