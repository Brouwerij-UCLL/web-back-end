import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';

// Metingen per brouwsessie (SCRUM: metingen-brouwsessie-grafiek). Metingen komen binnen zoals in het echt, als
// MQTT-bericht op brouwer/<mac>/sensor/<naam>. Op een tijdelijke database in het geheugen.
process.env.DATABASE_FILE = ':memory:';

const { app } = await import('../../app.ts');
const { db } = await import('../../database/db.ts');
const { handleMessage } = await import('../../mqtt/handlers.ts');

let server: Server;
let baseUrl: string;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

async function vraag(pad: string) {
  const res = await fetch(baseUrl + pad);
  return { status: res.status, body: await res.json() };
}

const KETEL = 'a4cf12b3c8e0';
const KAST = 'a4cf12b3c8e1';

type Rij = { session_id: number; device_mac: string; sensor: string; value: number; unit: string | null; timestamp: string };
const metingen = () =>
  db.prepare('SELECT session_id, device_mac, sensor, value, unit, timestamp FROM measurements ORDER BY id').all().map((r) => ({ ...r })) as Rij[];

// Een sessie met deze status op dit toestel; geeft haar id terug.
function sessie(mac: string, status: 'gestart' | 'bezig' | 'klaar' | 'mislukt' = 'bezig', paused = 0): number {
  const { lastInsertRowid } = db
    .prepare("INSERT INTO brew_sessions (recipe_snapshot, status, mac, paused) VALUES ('{}', ?, ?, ?)")
    .run(status, mac, paused);
  return Number(lastInsertRowid);
}

const meet = (mac: string, sensor: string, waarde: string) => handleMessage(`brouwer/${mac}/sensor/${sensor}`, waarde);

beforeEach(() => {
  db.prepare('DELETE FROM brew_sessions').run();
  db.prepare('DELETE FROM devices').run();
  // Ketel en kast melden zich aan; alleen de ketel geeft eenheden op.
  handleMessage(`brouwer/${KETEL}/info`, JSON.stringify({ type: 'ketel', sensors: [{ name: 'temperatuur', unit: '°C' }, { name: 'druk' }] }));
  handleMessage(`brouwer/${KETEL}/status`, 'online');
  handleMessage(`brouwer/${KAST}/info`, JSON.stringify({ type: 'kast', sensors: [{ name: 'temperatuur', unit: '°C' }] }));
  handleMessage(`brouwer/${KAST}/status`, 'online');
});

describe('AC0: een meting tijdens een lopende sessie wordt bij die sessie bewaard', () => {
  test('met toestel, sensor, waarde, eenheid uit info en tijdstip', () => {
    const id = sessie(KETEL, 'bezig');
    meet(KETEL, 'temperatuur', '66.8');

    const [meting, ...rest] = metingen();
    assert.equal(rest.length, 0);
    assert.deepEqual({ ...meting!, timestamp: undefined }, {
      session_id: id,
      device_mac: KETEL,
      sensor: 'temperatuur',
      value: 66.8,
      unit: '°C',
      timestamp: undefined,
    });
    assert.match(meting!.timestamp, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  });

  test('ook bij een sessie die gestart is maar nog niet begonnen, en bij een gepauzeerde', () => {
    const gestart = sessie(KETEL, 'gestart');
    meet(KETEL, 'temperatuur', '20');
    db.prepare("UPDATE brew_sessions SET status = 'bezig', paused = 1 WHERE id = ?").run(gestart);
    meet(KETEL, 'temperatuur', '21');
    assert.deepEqual(metingen().map((m) => [m.session_id, m.value]), [[gestart, 20], [gestart, 21]]);
  });

  test('een sensor zonder eenheid in info krijgt geen eenheid', () => {
    sessie(KETEL);
    meet(KETEL, 'druk', '1.2');
    assert.equal(metingen()[0]!.unit, null);
  });

  test('de kast bewaart haar metingen bij de sessie die op de kast loopt', () => {
    sessie(KETEL);
    const opKast = sessie(KAST);
    meet(KAST, 'temperatuur', '18.5');
    assert.deepEqual(metingen().map((m) => [m.session_id, m.device_mac]), [[opKast, KAST]]);
  });

  test('een waarde die geen getal is, wordt niet bewaard', () => {
    sessie(KETEL);
    meet(KETEL, 'temperatuur', 'heet');
    meet(KETEL, 'temperatuur', '');
    assert.equal(metingen().length, 0);
  });
});

describe('AC1: zonder lopende sessie wordt een meting niet bewaard', () => {
  test('als er geen enkele sessie is', () => {
    meet(KETEL, 'temperatuur', '66.8');
    assert.equal(metingen().length, 0);
  });

  test('als de sessie op dat toestel al klaar of mislukt is', () => {
    sessie(KETEL, 'klaar');
    sessie(KETEL, 'mislukt');
    meet(KETEL, 'temperatuur', '66.8');
    assert.equal(metingen().length, 0);
  });

  test('als er alleen op een ander toestel een sessie loopt', () => {
    sessie(KETEL);
    meet(KAST, 'temperatuur', '18.5');
    assert.equal(metingen().length, 0);
  });

  test('de laatste waarde van het toestel wordt wel nog bijgehouden', () => {
    meet(KETEL, 'temperatuur', '66.8');
    const laatste = db.prepare("SELECT value FROM device_readings WHERE mac = ? AND name = 'temperatuur'").get(KETEL) as { value: string };
    assert.equal(laatste.value, '66.8');
  });
});

describe('AC2: GET /api/brew-sessions/{id}/measurements', () => {
  // Een meting met een vast tijdstip, rechtstreeks in de database, om de volgorde te kunnen controleren.
  const bewaar = (sessieId: number, sensor: string, value: number, timestamp: string, unit: string | null = '°C') =>
    db
      .prepare('INSERT INTO measurements (session_id, device_mac, sensor, value, unit, timestamp) VALUES (?, ?, ?, ?, ?, ?)')
      .run(sessieId, KETEL, sensor, value, unit, timestamp);

  test('?sensor=temperatuur geeft de reeks van die sensor in volgorde van tijd', async () => {
    const id = sessie(KETEL);
    // Bewust niet in volgorde van tijd bewaard.
    bewaar(id, 'temperatuur', 65.3, '2026-12-08 09:41:05');
    bewaar(id, 'druk', 1.2, '2026-12-08 09:41:02', null);
    bewaar(id, 'temperatuur', 64.9, '2026-12-08 09:41:00');
    bewaar(id, 'temperatuur', 65.8, '2026-12-08 09:41:10');

    const { status, body } = await vraag(`/api/brew-sessions/${id}/measurements?sensor=temperatuur`);

    assert.equal(status, 200);
    assert.deepEqual(body, [
      { device_mac: KETEL, sensor: 'temperatuur', value: 64.9, unit: '°C', timestamp: '2026-12-08 09:41:00' },
      { device_mac: KETEL, sensor: 'temperatuur', value: 65.3, unit: '°C', timestamp: '2026-12-08 09:41:05' },
      { device_mac: KETEL, sensor: 'temperatuur', value: 65.8, unit: '°C', timestamp: '2026-12-08 09:41:10' },
    ]);
  });

  test('zonder ?sensor komen alle sensoren, ook in volgorde van tijd', async () => {
    const id = sessie(KETEL);
    bewaar(id, 'temperatuur', 65.3, '2026-12-08 09:41:05');
    bewaar(id, 'druk', 1.2, '2026-12-08 09:41:02', null);
    const { body } = await vraag(`/api/brew-sessions/${id}/measurements`);
    assert.deepEqual(body.map((m: { sensor: string }) => m.sensor), ['druk', 'temperatuur']);
    assert.equal(body[0].unit, null);
  });

  test('metingen die via MQTT binnenkwamen, staan in de volgorde van binnenkomen', async () => {
    const id = sessie(KETEL);
    for (const waarde of ['20.1', '20.4', '20.9']) meet(KETEL, 'temperatuur', waarde);
    const { body } = await vraag(`/api/brew-sessions/${id}/measurements?sensor=temperatuur`);
    assert.deepEqual(body.map((m: { value: number }) => m.value), [20.1, 20.4, 20.9]);
  });

  test('alleen de metingen van die sessie', async () => {
    const eerste = sessie(KETEL, 'klaar');
    bewaar(eerste, 'temperatuur', 99, '2026-12-08 08:00:00');
    const tweede = sessie(KETEL);
    bewaar(tweede, 'temperatuur', 20, '2026-12-08 09:00:00');
    const { body } = await vraag(`/api/brew-sessions/${tweede}/measurements?sensor=temperatuur`);
    assert.deepEqual(body.map((m: { value: number }) => m.value), [20]);
  });

  test('een sessie zonder metingen of een onbekende sensor geeft een lege lijst', async () => {
    const id = sessie(KETEL);
    assert.deepEqual(await vraag(`/api/brew-sessions/${id}/measurements`), { status: 200, body: [] });
    bewaar(id, 'temperatuur', 20, '2026-12-08 09:00:00');
    assert.deepEqual(await vraag(`/api/brew-sessions/${id}/measurements?sensor=bestaatniet`), { status: 200, body: [] });
  });

  test('een onbestaande sessie geeft 404 in het gedeelde foutformaat', async () => {
    assert.deepEqual(await vraag('/api/brew-sessions/9999/measurements?sensor=temperatuur'), {
      status: 404,
      body: { fout: 'brouwsessie 9999 niet gevonden' },
    });
  });

  test('een ongeldig id of een lege sensor geeft 400', async () => {
    assert.equal((await vraag('/api/brew-sessions/abc/measurements')).status, 400);
    const id = sessie(KETEL);
    const leeg = await vraag(`/api/brew-sessions/${id}/measurements?sensor=`);
    assert.equal(leeg.status, 400);
    assert.match(leeg.body.fout, /sensor mag niet leeg zijn/);
  });
});

describe('prestaties: 3 uur aan metingen, één per 5 seconden', () => {
  const SENSOREN = ['temperatuur', 'druk', 'niveau', 'ph', 'sg'];
  const PER_SENSOR = (3 * 60 * 60) / 5; // 2160 metingen per sensor
  const tijd = (i: number) => new Date(Date.UTC(2026, 11, 8, 9) + i * 5000).toISOString().replace('T', ' ').slice(0, 19);

  // Hoe lang een GET duurt: de mediaan van 5 keer, na één keer opwarmen.
  async function mediaan(pad: string) {
    await vraag(pad);
    const tijden: number[] = [];
    let aantal = 0;
    for (let k = 0; k < 5; k++) {
      const begin = performance.now();
      aantal = (await vraag(pad)).body.length;
      tijden.push(performance.now() - begin);
    }
    return { ms: tijden.sort((a, b) => a - b)[2]!, aantal };
  }

  test('binnenkomen blijft snel en opvragen gebruikt de index, ook met andere sessies in de tabel', async () => {
    // 10 eerdere sessies van 3 uur met 5 sensoren: samen 108.000 metingen die niet opgevraagd worden.
    const bewaar = db.prepare('INSERT INTO measurements (session_id, device_mac, sensor, value, unit, timestamp) VALUES (?, ?, ?, ?, ?, ?)');
    db.exec('BEGIN');
    for (let s = 0; s < 10; s++) {
      const oud = sessie(KETEL, 'klaar');
      for (let i = 0; i < PER_SENSOR; i++) for (const naam of SENSOREN) bewaar.run(oud, KETEL, naam, 20 + i / 100, '°C', tijd(i));
    }
    db.exec('COMMIT');

    // De lopende sessie: de temperatuur komt binnen via MQTT, zoals in het echt; de andere sensoren rechtstreeks.
    const id = sessie(KETEL);
    const begin = performance.now();
    for (let i = 0; i < PER_SENSOR; i++) meet(KETEL, 'temperatuur', String(20 + i / 100));
    const perMeting = (performance.now() - begin) / PER_SENSOR;
    db.exec('BEGIN');
    for (let i = 0; i < PER_SENSOR; i++) for (const naam of SENSOREN.slice(1)) bewaar.run(id, KETEL, naam, i / 100, null, tijd(i));
    db.exec('COMMIT');

    assert.ok(perMeting < 5, `een meting verwerken duurt ${perMeting.toFixed(2)} ms (moet onder 5 ms; er komt er één per 5 s)`);

    const plan = db
      .prepare('EXPLAIN QUERY PLAN SELECT device_mac, sensor, value, unit, timestamp FROM measurements WHERE session_id = ? AND sensor = ? ORDER BY timestamp, id')
      .all(id, 'temperatuur')
      .map((r) => (r as { detail: string }).detail)
      .join(' | ');
    assert.match(plan, /USING INDEX idx_measurements_session_time/, `queryplan: ${plan}`);

    const temperatuur = await mediaan(`/api/brew-sessions/${id}/measurements?sensor=temperatuur`);
    assert.equal(temperatuur.aantal, PER_SENSOR);
    assert.ok(temperatuur.ms < 250, `?sensor=temperatuur duurt ${temperatuur.ms.toFixed(0)} ms (moet onder 250 ms)`);

    const alles = await mediaan(`/api/brew-sessions/${id}/measurements`);
    assert.equal(alles.aantal, PER_SENSOR * SENSOREN.length);
    assert.ok(alles.ms < 500, `alle sensoren duurt ${alles.ms.toFixed(0)} ms (moet onder 500 ms)`);

    console.log(
      `[PRESTATIES] ${perMeting.toFixed(2)} ms per meting; ${PER_SENSOR} temperaturen in ${temperatuur.ms.toFixed(0)} ms; ` +
        `${alles.aantal} metingen in ${alles.ms.toFixed(0)} ms`,
    );
  });
});
