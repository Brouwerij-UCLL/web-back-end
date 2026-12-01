import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';

// POST /api/brew-sessions met een nep-MQTT-client: de publisher onthoudt wat er verstuurd wordt, en elk
// nep-toestel antwoordt via handleMessage op brouwer/<mac>/ack, net als een echte ketel of kast.
// Op een tijdelijke database in het geheugen met de mockdata uit de migraties.
process.env.DATABASE_FILE = ':memory:';

const { app } = await import('../../app.ts');
const { db } = await import('../../database/db.ts');
const { config } = await import('../../config.ts');
const { handleMessage } = await import('../../mqtt/handlers.ts');
const { ACK_TIMEOUT_MS, setPublisher } = await import('../../mqtt/opdrachten.ts');
const { createBrewSession, setBrewSessionStatus } = await import('../../database/brewSessions/queries.ts');
const { getRecept } = await import('../../database/recepten/queries.ts');
const { startBrewSession } = await import('./start.ts');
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

const KETEL = 'a4cf12b3c8e0';
const KAST = 'a4cf12b3c8e1';

function meldAan(mac: string, type: string, online = true, commands = ['recept']) {
  handleMessage(`brouwer/${mac}/info`, JSON.stringify({ type, commands }));
  handleMessage(`brouwer/${mac}/status`, online ? 'online' : 'offline');
}

type Bericht = { mac: string; topic: string; payload: { message_id: string; data: any }; qos: number };
let verstuurd: Bericht[];
// Antwoord van elk nep-toestel: een ack-payload, of null voor geen antwoord.
let antwoord: (mac: string, message_id: string) => object | null;

beforeEach(() => {
  // Elke test begint zonder lopende sessie, met een online ketel en kast die het recept bevestigen.
  db.prepare("UPDATE brew_sessions SET status = 'klaar' WHERE status IN ('gestart', 'bezig')").run();
  meldAan(KETEL, 'ketel');
  meldAan(KAST, 'kast');
  verstuurd = [];
  antwoord = (_mac, message_id) => ({ message_id, ok: true });
  setPublisher(async (topic, payload, qos) => {
    const mac = topic.split('/')[1]!;
    const bericht: Bericht = { mac, topic, payload: JSON.parse(payload), qos };
    verstuurd.push(bericht);
    const ack = antwoord(mac, bericht.payload.message_id);
    if (ack) setImmediate(() => handleMessage(`brouwer/${mac}/ack`, JSON.stringify(ack)));
  });
});

// Pusht een recept; zonder mac in de body gaat het naar de nep-ketel.
async function start(body: Record<string, unknown>) {
  const res = await fetch(baseUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mac: KETEL, ...body }),
  });
  return { status: res.status, body: await res.json() };
}

const aantalSessies = () => (db.prepare('SELECT count(*) AS n FROM brew_sessions').get() as { n: number }).n;

// Controleert dat een geweigerde push niets verstuurt en geen sessie aanmaakt.
async function geweigerd(body: Record<string, unknown>, status: number, melding: RegExp) {
  const voor = aantalSessies();
  const antwoord = await start(body);
  assert.equal(antwoord.status, status);
  assert.deepEqual(Object.keys(antwoord.body), ['fout']);
  assert.match(antwoord.body.fout, melding);
  assert.equal(verstuurd.length, 0, 'er is niets naar de installatie gestuurd');
  assert.equal(aantalSessies(), voor, 'er is geen sessie aangemaakt');
}

describe('AC0: sessie aanmaken en het recept pushen naar een installatie', () => {
  // Limburgs Witje (recept 3): basisvolume 20 l, met mout, hop, extra's en water. Op 25 l is de factor 1,25.
  const recept = () => getRecept(3)!;

  test("schaalt mout, hop, extra's en water met volume_l / base_volume_l", async () => {
    const origineel = recept();
    const opTiende = (waarde: number) => Math.round(waarde * 10) / 10; // hoeveelheden op 0,1 g nauwkeurig
    const { status, body } = await start({ recipe_id: 3, volume_l: 25 });

    assert.equal(status, 201);
    const geschaald = body.recipe_snapshot;
    assert.equal(geschaald.base_volume_l, 20);
    assert.equal(geschaald.scale_factor, 1.25);
    assert.equal(body.scale_factor, 1.25);
    assert.deepEqual(geschaald.ingredients.map((i: any) => i.amount_g), origineel.ingredients.map((i) => opTiende(i.amount_g * 1.25)));
    assert.deepEqual(geschaald.hops.map((h: any) => h.amount_g), origineel.hops.map((h) => opTiende(h.amount_g * 1.25)));
    assert.deepEqual(geschaald.extras.map((e: any) => e.amount), origineel.extras.map((e) => opTiende(e.amount * 1.25)));
    assert.deepEqual(geschaald.water, {
      mash_water_l: origineel.water!.mash_water_l * 1.25,
      sparge_water_l: origineel.water!.sparge_water_l * 1.25,
    });
    // Temperaturen en tijden blijven gelijk.
    assert.deepEqual(geschaald.mash_schedule, origineel.mash_schedule);
    assert.deepEqual(geschaald.boil_time, origineel.boil_time);
    assert.deepEqual(geschaald.fermentation_schedule, origineel.fermentation_schedule);
  });

  test('bewaart een kopie van het geschaalde recept en de mac bij de sessie', async () => {
    const { body } = await start({ recipe_id: 3, volume_l: 25 });

    const rij = db
      .prepare('SELECT recipe_id, volume_l, scale_factor, recipe_snapshot, status, mac FROM brew_sessions WHERE id = ?')
      .get(body.id) as { recipe_id: number; volume_l: number; scale_factor: number; recipe_snapshot: string; status: string; mac: string };
    assert.deepEqual(
      { ...rij, recipe_snapshot: JSON.parse(rij.recipe_snapshot) },
      { recipe_id: 3, volume_l: 25, scale_factor: 1.25, recipe_snapshot: body.recipe_snapshot, status: 'gestart', mac: KETEL },
    );

    db.prepare('UPDATE recipe_ingredients SET amount_g = 1 WHERE recipe_id = 3').run();
    const bewaard = db.prepare('SELECT recipe_snapshot FROM brew_sessions WHERE id = ?').get(body.id) as { recipe_snapshot: string };
    assert.deepEqual(JSON.parse(bewaard.recipe_snapshot), body.recipe_snapshot, 'een latere wijziging van het recept verandert de sessie niet');
  });

  test('stuurt het volledige geschaalde recept met de session_id naar die ene mac, op cmd/recept met QoS 2', async () => {
    const { body } = await start({ recipe_id: 1, volume_l: 30 });

    assert.equal(verstuurd.length, 1);
    const [bericht] = verstuurd;
    assert.equal(bericht!.topic, `brouwer/${KETEL}/cmd/recept`);
    assert.equal(bericht!.qos, 2);
    assert.deepEqual(bericht!.payload.data, { session_id: body.id, ...body.recipe_snapshot });
    for (const veld of ['water', 'ingredients', 'hops', 'extras', 'mash_schedule', 'boil_time', 'fermentation_schedule']) {
      assert.ok(veld in bericht!.payload.data, `de installatie krijgt ${veld}`);
    }
  });

  test('de mac in de body bepaalt de installatie, ook in hoofdletters', async () => {
    const { status, body } = await start({ recipe_id: 1, volume_l: 25, mac: KAST.toUpperCase() });
    assert.equal(status, 201);
    assert.equal(body.mac, KAST);
    assert.equal(verstuurd[0]!.topic, `brouwer/${KAST}/cmd/recept`);
  });

  test('antwoordt met 201 en de sessie zodra de installatie een ack met ok stuurt', async () => {
    const { status, body } = await start({ recipe_id: 1, volume_l: 30 });

    assert.equal(status, 201);
    assert.equal(body.status, 'gestart');
    assert.equal(body.recipe_id, 1);
    assert.equal(body.volume_l, 30);
    assert.equal(body.ended_at, null);
    assert.equal(body.mac, KETEL);
    assert.equal(body.message_id, verstuurd[0]!.payload.message_id);
  });
});

describe('AC1: ongeldig volume of mac', () => {
  const gevallen: [string, unknown][] = [
    ['volume 0', 0],
    ['een negatief volume', -5],
    ['een volume boven MAX_VOLUME_LITER', config.maxVolumeLiter + 1],
    ['geen volume', undefined],
    ['een volume dat geen getal is', 'veel'],
  ];
  for (const [omschrijving, volume_l] of gevallen) {
    test(`${omschrijving} geeft 400 met het veld in de melding, en er wordt niets verstuurd`, async () => {
      await geweigerd({ recipe_id: 1, volume_l }, 400, /volume_l/);
    });
  }

  test('het maximum zelf (MAX_VOLUME_LITER) wordt niet geweigerd als ongeldig volume', async () => {
    const { status } = await start({ recipe_id: 1, volume_l: config.maxVolumeLiter });
    assert.notEqual(status, 400);
  });

  test('geen of een ongeldige mac geeft 400, en er wordt niets verstuurd', async () => {
    await geweigerd({ recipe_id: 1, volume_l: 25, mac: undefined }, 400, /mac/);
    await geweigerd({ recipe_id: 1, volume_l: 25, mac: 'a4:cf:12' }, 400, /mac/);
  });
});

describe('AC2: installatie onbekend, offline of zonder recept', () => {
  test('een onbekende mac geeft 404, en er wordt niets verstuurd', async () => {
    await geweigerd({ recipe_id: 1, volume_l: 25, mac: 'ffffffffffff' }, 404, /installatie ffffffffffff niet gevonden/);
  });

  test('een installatie die offline is, geeft 503 met de reden, en er wordt niets verstuurd', async () => {
    meldAan(KETEL, 'ketel', false);
    await geweigerd({ recipe_id: 1, volume_l: 25 }, 503, new RegExp(`installatie ${KETEL} is offline`));
  });

  test('een installatie die de opdracht recept niet kent, geeft 503, en er wordt niets verstuurd', async () => {
    meldAan(KETEL, 'ketel', true, ['setpoint']);
    await geweigerd({ recipe_id: 1, volume_l: 25 }, 503, /kent de opdracht recept niet/);
  });
});

describe('AC3: installatie bevestigt niet of meldt een fout', () => {
  const sessie = (id: number) =>
    db.prepare('SELECT status, ended_at FROM brew_sessions WHERE id = ?').get(id) as { status: string; ended_at: string | null };
  const laatsteSessie = () => (db.prepare('SELECT max(id) AS id FROM brew_sessions').get() as { id: number }).id;

  test('een ack met ok=false geeft 502 met de reden, en de sessie krijgt status mislukt', async () => {
    antwoord = (_mac, message_id) => ({ message_id, ok: false, fout: 'geheugen vol' });

    const { status, body } = await start({ recipe_id: 1, volume_l: 25 });

    assert.equal(status, 502);
    assert.match(body.fout, new RegExp(`installatie ${KETEL} kon het recept niet laden: geheugen vol`));
    assert.equal(sessie(laatsteSessie()).status, 'mislukt');
    assert.ok(sessie(laatsteSessie()).ended_at, 'de sessie heeft een eindtijd');
  });

  test('geen ack binnen de wachttijd geeft 504 met de reden, en de sessie krijgt status mislukt', async () => {
    // Zelfde push als de route, maar met 50 ms wachttijd in plaats van 10 s.
    antwoord = () => null;

    await assert.rejects(startBrewSession({ recipe_id: 1, volume_l: 25, mac: KETEL }, { timeoutMs: 50 }), (fout: unknown) => {
      assert.ok(fout instanceof HttpFout);
      assert.equal(fout.status, 504);
      assert.match(fout.message, new RegExp(`geen bevestiging van toestel ${KETEL}`));
      return true;
    });
    assert.equal(sessie(laatsteSessie()).status, 'mislukt');
  });

  test('de route wacht standaard 10 seconden op een ack', () => {
    assert.equal(ACK_TIMEOUT_MS, 10_000);
  });

  test('na een mislukte sessie kan een nieuwe sessie starten', async () => {
    antwoord = (_mac, message_id) => ({ message_id, ok: false, fout: 'bezig' });
    assert.equal((await start({ recipe_id: 1, volume_l: 25 })).status, 502);
    antwoord = (_mac, message_id) => ({ message_id, ok: true });
    assert.equal((await start({ recipe_id: 1, volume_l: 25 })).status, 201);
  });
});

describe('AC4: er loopt al een sessie op de installatie', () => {
  for (const status of ['gestart', 'bezig'] as const) {
    test(`een sessie met status ${status} op dezelfde mac geeft 409, en er wordt niets verstuurd`, async () => {
      const lopend = createBrewSession({ recipe_id: 1, volume_l: 20, scale_factor: 1, recipe_snapshot: {}, mac: KETEL });
      setBrewSessionStatus(lopend.id, status);
      await geweigerd({ recipe_id: 1, volume_l: 25 }, 409, new RegExp(`brouwsessie ${lopend.id} loopt nog op installatie ${KETEL}`));
    });
  }

  test('een lopende sessie op een andere installatie houdt deze niet tegen', async () => {
    createBrewSession({ recipe_id: 1, volume_l: 20, scale_factor: 1, recipe_snapshot: {}, mac: KAST });
    assert.equal((await start({ recipe_id: 1, volume_l: 25 })).status, 201);
  });
});

describe('andere fouten', () => {
  test('een recept dat niet bestaat, geeft 404, en er wordt niets verstuurd', async () => {
    await geweigerd({ recipe_id: 9999, volume_l: 25 }, 404, /recept 9999/);
  });
});
