import assert from 'node:assert/strict';
import { get, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

// Live updates via Server-Sent Events op /api/events, op een tijdelijke database.
process.env.DATABASE_FILE = ':memory:';
const { app } = await import('../app.ts');
const { handleMessage } = await import('../mqtt/handlers.ts');
const { gebeurtenissen } = await import('../events.ts');
const { db } = await import('../database/db.ts');
const { createBrewSession, saveBrewReport, setBrewSessionStatus } = await import('../database/brewSessions/queries.ts');

const pick = ({ id, status, paused }: { id: number; status: string; paused: boolean }) => ({ id, status, paused });

type Bericht = { event: string; data: any };

let server: Server;
let baseUrl: string;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.closeAllConnections(); // open live-verbindingen houden de server anders open
  server.close();
});

// Opent /api/events en verzamelt de berichten; volgend() wacht op het volgende bericht.
async function verbind(headers: Record<string, string> = {}) {
  const antwoord = await new Promise<IncomingMessage>((resolve) => get(`${baseUrl}/api/events`, { headers }, resolve));
  const berichten: Bericht[] = [];
  const wachtend: ((b: Bericht) => void)[] = [];
  let buffer = '';
  antwoord.setEncoding('utf8');
  antwoord.on('data', (stuk: string) => {
    buffer += stuk;
    let einde;
    while ((einde = buffer.indexOf('\n\n')) >= 0) {
      const blok = buffer.slice(0, einde);
      buffer = buffer.slice(einde + 2);
      const event = /^event: (.*)$/m.exec(blok)?.[1];
      const data = /^data: (.*)$/m.exec(blok)?.[1];
      if (!event || data === undefined) continue; // retry- en hartslagregels
      const bericht = { event, data: JSON.parse(data) };
      const wachter = wachtend.shift();
      if (wachter) wachter(bericht);
      else berichten.push(bericht);
    }
  });
  const volgend = () =>
    new Promise<Bericht>((resolve) => {
      const klaar = berichten.shift();
      if (klaar) resolve(klaar);
      else wachtend.push(resolve);
    });
  return { antwoord, volgend, sluit: () => antwoord.destroy() };
}

test('bij het verbinden komt eerst een snapshot met alle toestellen', async () => {
  handleMessage('brouwer/a4cf12b3c8e0/info', JSON.stringify({ type: 'ketel', name: 'Brouwketel 1' }));
  handleMessage('brouwer/a4cf12b3c8e0/status', 'online');
  const stroom = await verbind();
  assert.equal(stroom.antwoord.statusCode, 200);
  assert.match(String(stroom.antwoord.headers['content-type']), /text\/event-stream/);
  const eerste = await stroom.volgend();
  assert.equal(eerste.event, 'snapshot');
  const ketel = eerste.data.devices.find((d: { mac: string }) => d.mac === 'a4cf12b3c8e0');
  assert.equal(ketel.online, true);
  assert.equal(ketel.name, 'Brouwketel 1');
  stroom.sluit();
});

test('de snapshot bevat de lopende brouwsessies met de laatste stap van hun ketel', async () => {
  const KETEL = 'b4cf12b3c8e0';
  handleMessage(`brouwer/${KETEL}/info`, JSON.stringify({ type: 'ketel' }));
  handleMessage(`brouwer/${KETEL}/status`, 'online');
  const sessie = (status: string) =>
    Number(db.prepare("INSERT INTO brew_sessions (recipe_snapshot, status, mac) VALUES ('{\"name\":\"Boheems Goud\"}', ?, ?)").run(status, KETEL).lastInsertRowid);
  const afgelopen = sessie('klaar');
  const lopend = sessie('bezig');
  handleMessage(`brouwer/${KETEL}/brouw/melding`, JSON.stringify({ nr: '22', naam: 'Maischen stap 2', stap: 2 }));
  handleMessage(`brouwer/${KETEL}/brouw/status`, JSON.stringify({ fase: 'maischen', stap: 2, doel: 63, rest: 754, pauze: false }));

  const stroom = await verbind();
  const { event, data } = await stroom.volgend();
  stroom.sluit();

  assert.equal(event, 'snapshot');
  assert.ok(Array.isArray(data.devices));
  const ids = data.sessions.map((s: { id: number }) => s.id);
  assert.ok(ids.includes(lopend), 'de lopende sessie staat erin');
  assert.ok(!ids.includes(afgelopen), 'een afgelopen sessie niet');
  const opKetel = data.sessions.find((s: { id: number }) => s.id === lopend);
  assert.equal(opKetel.status, 'bezig');
  assert.equal(opKetel.mac, KETEL);
  assert.equal(opKetel.recipe_snapshot.name, 'Boheems Goud');
  assert.equal(opKetel.last_message.naam, 'Maischen stap 2');
  assert.equal(opKetel.last_message.stap, 2);
  assert.deepEqual({ ...opKetel.live_status, at: undefined }, { fase: 'maischen', stap: 2, doel: 63, rest: 754, pauze: false, at: undefined });
  db.prepare("UPDATE brew_sessions SET status = 'klaar' WHERE id = ?").run(lopend); // niet storen in latere tests
});

test('zonder lopende sessie is de lijst sessions in de snapshot leeg', async () => {
  db.prepare("UPDATE brew_sessions SET status = 'mislukt' WHERE status IN ('gestart', 'bezig')").run();
  const stroom = await verbind();
  const { data } = await stroom.volgend();
  stroom.sluit();
  assert.deepEqual(data.sessions, []);
});

// Wacht op het volgende bericht met deze eventnaam; andere events (bv. brouw.melding) worden overgeslagen.
async function volgendVan(stroom: { volgend: () => Promise<Bericht> }, naam: string): Promise<Bericht> {
  for (;;) {
    const bericht = await stroom.volgend();
    if (bericht.event === naam) return bericht;
  }
}

test('elke statuswijziging en pauze van een brouwsessie komt live binnen als brouwsessie.status', { timeout: 5000 }, async () => {
  const KETEL = 'c4cf12b3c8e0';
  let nr = 100;
  const melding = (naam: string) => handleMessage(`brouwer/${KETEL}/brouw/melding`, JSON.stringify({ nr: String(nr++), naam }));
  const stroom = await verbind();
  await volgendVan(stroom, 'snapshot');

  const sessie = createBrewSession({ recipe_id: null, volume_l: 20, scale_factor: 1, recipe_snapshot: { name: 'Tripel' }, mac: KETEL });
  const gestart = (await volgendVan(stroom, 'brouwsessie.status')).data;
  assert.deepEqual(
    { ...gestart, at: typeof gestart.at, started_at: typeof gestart.started_at },
    { id: sessie.id, mac: KETEL, recipe_id: null, status: 'gestart', paused: false, started_at: 'string', ended_at: null, at: 'string' },
  );

  melding('start');
  assert.deepEqual(pick((await volgendVan(stroom, 'brouwsessie.status')).data), { id: sessie.id, status: 'bezig', paused: false });
  melding('pauze');
  assert.deepEqual(pick((await volgendVan(stroom, 'brouwsessie.status')).data), { id: sessie.id, status: 'bezig', paused: true });
  melding('pauze'); // al gepauzeerd: niets veranderd, dus geen event
  melding('hervat');
  assert.deepEqual(pick((await volgendVan(stroom, 'brouwsessie.status')).data), { id: sessie.id, status: 'bezig', paused: false });
  melding('stop');
  const gestopt = (await volgendVan(stroom, 'brouwsessie.status')).data;
  assert.deepEqual(pick(gestopt), { id: sessie.id, status: 'mislukt', paused: false });
  assert.equal(typeof gestopt.ended_at, 'string', 'een afgelopen sessie heeft een eindtijd');
  stroom.sluit();
});

test('een verslag van de ketel sluit de sessie live af als klaar', { timeout: 5000 }, async () => {
  const KETEL = 'd4cf12b3c8e0';
  const sessie = createBrewSession({ recipe_id: null, volume_l: 20, scale_factor: 1, recipe_snapshot: { name: 'Saison' }, mac: KETEL });
  const stroom = await verbind();
  await volgendVan(stroom, 'snapshot');
  saveBrewReport(null, { name: 'Saison' }, { recept: 'Saison' }, false, KETEL);
  assert.deepEqual(pick((await volgendVan(stroom, 'brouwsessie.status')).data), { id: sessie.id, status: 'klaar', paused: false });
  stroom.sluit();
});

test('online, offline, een nieuw toestel en verwijderen komen live binnen', async () => {
  const stroom = await verbind();
  await stroom.volgend(); // snapshot

  handleMessage('brouwer/a4cf12b3c8e0/status', 'offline');
  const status = await stroom.volgend();
  assert.equal(status.event, 'device.status');
  assert.equal(status.data.mac, 'a4cf12b3c8e0');
  assert.equal(status.data.online, false);
  assert.ok(status.data.last_seen);
  assert.equal((db.prepare('SELECT count(*) AS n FROM brew_session_events').get() as { n: number }).n, 0);

  handleMessage('brouwer/c0ffee000001/info', JSON.stringify({ type: 'kast', name: 'Klimaatkast 1' }));
  const nieuw = await stroom.volgend();
  assert.equal(nieuw.event, 'device.updated');
  assert.equal(nieuw.data.type, 'kast');

  handleMessage('brouwer/c0ffee000001/info', '');
  const weg = await stroom.volgend();
  assert.deepEqual(weg, { event: 'device.removed', data: { mac: 'c0ffee000001' } });
  stroom.sluit();
});

test('metingen, toestanden en fouten komen live binnen', async () => {
  const stroom = await verbind();
  await stroom.volgend(); // snapshot

  handleMessage('brouwer/a4cf12b3c8e0/sensor/temperatuur', '66.8');
  const meting = await stroom.volgend();
  assert.equal(meting.event, 'meting');
  assert.equal(meting.data.mac, 'a4cf12b3c8e0');
  assert.equal(meting.data.sensor, 'temperatuur');
  assert.equal(meting.data.value, 66.8);
  assert.ok(meting.data.at);

  handleMessage('brouwer/a4cf12b3c8e0/actuator/verwarming/state', 'on');
  const toestand = await stroom.volgend();
  assert.equal(toestand.event, 'actuator.state');
  assert.equal(toestand.data.state, 'on');

  handleMessage('brouwer/a4cf12b3c8e0/fout', JSON.stringify({ code: 'DEKSEL', message: 'Deksel staat open' }));
  const fout = await stroom.volgend();
  assert.equal(fout.event, 'fout');
  assert.equal(fout.data.message, 'Deksel staat open');
  assert.ok(fout.data.timestamp);
  stroom.sluit();

  // Wie later verbindt, ziet de laatste waarden meteen in de snapshot.
  const later = await verbind();
  const snapshot = await later.volgend();
  const ketel = snapshot.data.devices.find((d: { mac: string }) => d.mac === 'a4cf12b3c8e0');
  assert.equal(ketel.sensors.find((s: { name: string }) => s.name === 'temperatuur').value, 66.8);
  later.sluit();
});

test('stappen en toestand van de ketel komen live binnen, met de lopende sessie', { timeout: 5000 }, async () => {
  const KETEL = 'e4cf12b3c8e0';
  const sessie = createBrewSession({ recipe_id: null, volume_l: 20, scale_factor: 1, recipe_snapshot: { name: 'Dubbel' }, mac: KETEL });
  const stroom = await verbind();
  await volgendVan(stroom, 'snapshot');

  handleMessage(`brouwer/${KETEL}/brouw/melding`, JSON.stringify({ nr: '31', naam: 'Maischen stap 1', stap: 1, doel: 52 }));
  const stap = (await volgendVan(stroom, 'brouw.melding')).data;
  assert.equal(stap.mac, KETEL);
  assert.equal(stap.session_id, sessie.id);
  assert.equal(stap.nr, '31');
  assert.equal(stap.naam, 'Maischen stap 1');
  assert.equal(stap.stap, 1, 'extra velden van de ketel blijven behouden');
  assert.equal(stap.doel, 52);
  assert.ok(stap.at);

  handleMessage(`brouwer/${KETEL}/brouw/status`, JSON.stringify({ fase: 'maischen', stap: 1, doel: 52, rest: 600, pauze: false }));
  const toestand = (await volgendVan(stroom, 'brouw.status')).data;
  assert.equal(toestand.session_id, sessie.id);
  assert.equal(toestand.fase, 'maischen');
  assert.equal(toestand.rest, 600);
  assert.ok(toestand.at);
  stroom.sluit();
  setBrewSessionStatus(sessie.id, 'klaar'); // niet storen in latere tests
});

test('een stap zonder lopende sessie komt live binnen met session_id null', { timeout: 5000 }, async () => {
  const stroom = await verbind();
  await volgendVan(stroom, 'snapshot');
  handleMessage('brouwer/f4cf12b3c8e0/brouw/melding', JSON.stringify({ nr: '1', naam: 'Klaar om te brouwen' }));
  const stap = (await volgendVan(stroom, 'brouw.melding')).data;
  assert.equal(stap.session_id, null);
  stroom.sluit();
});

test('de stroom vraagt de browser om na een weggevallen verbinding opnieuw te verbinden', async () => {
  const antwoord = await new Promise<IncomingMessage>((resolve) => get(`${baseUrl}/api/events`, resolve));
  antwoord.setEncoding('utf8');
  const begin = await new Promise<string>((resolve) => antwoord.once('data', resolve));
  antwoord.destroy();
  assert.match(begin, /^retry: \d+\n\n/, 'retry staat vooraan, vóór de snapshot');
});

test('na opnieuw verbinden komt een nieuwe snapshot met de huidige toestand en werkt alles weer', { timeout: 5000 }, async () => {
  const KETEL = 'a5cf12b3c8e0';
  handleMessage(`brouwer/${KETEL}/info`, JSON.stringify({ type: 'ketel', name: 'Ketel 2' }));
  handleMessage(`brouwer/${KETEL}/status`, 'online');
  const eerste = await verbind();
  const voor = (await volgendVan(eerste, 'snapshot')).data;
  assert.equal(voor.devices.find((d: { mac: string }) => d.mac === KETEL).online, true);
  const luisteraars = gebeurtenissen.listenerCount('meting');

  // De verbinding valt weg; intussen gebeurt er van alles.
  eerste.sluit();
  await new Promise((resolve) => setTimeout(resolve, 50));
  handleMessage(`brouwer/${KETEL}/status`, 'offline');
  const sessie = createBrewSession({ recipe_id: null, volume_l: 20, scale_factor: 1, recipe_snapshot: { name: 'Blond' }, mac: KETEL });
  handleMessage(`brouwer/${KETEL}/brouw/melding`, JSON.stringify({ nr: '7', naam: 'Opwarmen' }));

  // De browser verbindt opnieuw (zelfde server, geen herstart).
  const tweede = await verbind();
  const na = (await volgendVan(tweede, 'snapshot')).data;
  assert.equal(na.devices.find((d: { mac: string }) => d.mac === KETEL).online, false, 'de snapshot toont wat er intussen veranderde');
  const opKetel = na.sessions.find((s: { id: number }) => s.id === sessie.id);
  assert.equal(opKetel.status, 'gestart');
  assert.equal(opKetel.last_message.naam, 'Opwarmen');
  assert.equal(gebeurtenissen.listenerCount('meting'), luisteraars, 'de oude verbinding luistert niet meer mee');

  // Live updates komen weer binnen.
  handleMessage(`brouwer/${KETEL}/sensor/temperatuur`, '21.5');
  const meting = (await volgendVan(tweede, 'meting')).data;
  assert.equal(meting.mac, KETEL);
  assert.equal(meting.value, 21.5);
  handleMessage(`brouwer/${KETEL}/status`, 'online');
  assert.equal((await volgendVan(tweede, 'device.status')).data.online, true);
  tweede.sluit();
  setBrewSessionStatus(sessie.id, 'klaar');
});

test('fout en statuswijzigingen worden bij de lopende sessie bewaard en fouten live verstuurd', async () => {
  handleMessage('brouwer/a4cf12b3c8e0/status', 'online');
  const sessie = createBrewSession({
    recipe_id: null,
    volume_l: null,
    scale_factor: null,
    recipe_snapshot: {},
    mac: 'a4cf12b3c8e0',
  });
  const stroom = await verbind();
  await stroom.volgend(); // snapshot

  handleMessage('brouwer/a4cf12b3c8e0/status', 'offline');
  await stroom.volgend(); // device.status
  handleMessage('brouwer/a4cf12b3c8e0/status', 'online');
  await stroom.volgend(); // device.status
  handleMessage('brouwer/a4cf12b3c8e0/fout', JSON.stringify({ code: 'DEKSEL', message: 'Deksel staat open' }));
  const fout = await stroom.volgend();

  const opgeslagen = db
    .prepare('SELECT type, mac, code, message, timestamp FROM brew_session_events WHERE session_id = ? ORDER BY id')
    .all(sessie.id) as { type: string; mac: string; code: string | null; message: string | null; timestamp: string }[];
  assert.deepEqual(opgeslagen.map(({ type }) => type), ['offline', 'online', 'fout']);
  assert.deepEqual(
    { mac: opgeslagen[2]!.mac, code: opgeslagen[2]!.code, message: opgeslagen[2]!.message, timestamp: opgeslagen[2]!.timestamp },
    fout.data,
  );
  stroom.sluit();
  setBrewSessionStatus(sessie.id, 'klaar');
});

test('meerdere browsers krijgen allemaal de updates', async () => {
  const a = await verbind();
  const b = await verbind();
  await a.volgend();
  await b.volgend();
  handleMessage('brouwer/a4cf12b3c8e0/status', 'online');
  assert.equal((await a.volgend()).data.online, true);
  assert.equal((await b.volgend()).data.online, true);
  a.sluit();
  b.sluit();
});

test('een gesloten verbinding luistert niet meer mee', async () => {
  await new Promise((resolve) => setTimeout(resolve, 50)); // verbindingen van vorige tests zijn dan gesloten
  const voor = gebeurtenissen.listenerCount('device.status');
  const stroom = await verbind();
  await stroom.volgend();
  assert.equal(gebeurtenissen.listenerCount('device.status'), voor + 1);
  stroom.sluit();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(gebeurtenissen.listenerCount('device.status'), voor);
});

test('de front-end op een andere origin mag meeluisteren (CORS)', async () => {
  const stroom = await verbind({ origin: 'http://localhost:4200' });
  assert.equal(stroom.antwoord.headers['access-control-allow-origin'], 'http://localhost:4200');
  stroom.sluit();
});
