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

async function start(body: unknown) {
  const res = await fetch(baseUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

const aantalSessies = () => (db.prepare('SELECT count(*) AS n FROM brew_sessions').get() as { n: number }).n;

// Controleert dat een geweigerde start niets verstuurt en geen sessie aanmaakt.
async function geweigerd(body: unknown, status: number, melding: RegExp) {
  const voor = aantalSessies();
  const antwoord = await start(body);
  assert.equal(antwoord.status, status);
  assert.deepEqual(Object.keys(antwoord.body), ['fout']);
  assert.match(antwoord.body.fout, melding);
  assert.equal(verstuurd.length, 0, 'er is niets naar de toestellen gestuurd');
  assert.equal(aantalSessies(), voor, 'er is geen sessie aangemaakt');
}

describe('AC0: sessie starten met een recept en een volume', () => {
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

  test('bewaart een kopie van het geschaalde recept bij de sessie, die niet meer verandert met het recept', async () => {
    const { body } = await start({ recipe_id: 3, volume_l: 25 });

    const rij = db
      .prepare('SELECT recipe_id, volume_l, scale_factor, recipe_snapshot, status FROM brew_sessions WHERE id = ?')
      .get(body.id) as { recipe_id: number; volume_l: number; scale_factor: number; recipe_snapshot: string; status: string };
    assert.deepEqual(
      { ...rij, recipe_snapshot: JSON.parse(rij.recipe_snapshot) },
      { recipe_id: 3, volume_l: 25, scale_factor: 1.25, recipe_snapshot: body.recipe_snapshot, status: 'gestart' },
    );

    db.prepare('UPDATE recipe_ingredients SET amount_g = 1 WHERE recipe_id = 3').run();
    const bewaard = db.prepare('SELECT recipe_snapshot FROM brew_sessions WHERE id = ?').get(body.id) as { recipe_snapshot: string };
    assert.deepEqual(JSON.parse(bewaard.recipe_snapshot), body.recipe_snapshot, 'een latere wijziging van het recept verandert de sessie niet');
  });

  test('stuurt de brouwdag naar de ketel en het vergistingsschema naar de kast, op cmd/recept met QoS 2', async () => {
    const { body } = await start({ recipe_id: 1, volume_l: 30 });

    assert.equal(verstuurd.length, 2);
    const naar = (mac: string) => verstuurd.find((b) => b.mac === mac)!;
    for (const mac of [KETEL, KAST]) {
      assert.equal(naar(mac).topic, `brouwer/${mac}/cmd/recept`);
      assert.equal(naar(mac).qos, 2);
      assert.equal(naar(mac).payload.data.session_id, body.id);
      assert.equal(naar(mac).payload.data.volume_l, 30);
    }
    const geschaald = body.recipe_snapshot;
    const ketel = naar(KETEL).payload.data;
    for (const veld of ['water', 'ingredients', 'hops', 'extras', 'mash_schedule', 'boil_time']) {
      assert.deepEqual(ketel[veld], geschaald[veld], `de ketel krijgt ${veld}`);
    }
    assert.equal('fermentation_schedule' in ketel, false, 'de ketel krijgt de vergisting niet');
    const kast = naar(KAST).payload.data;
    assert.deepEqual(kast.fermentation_schedule, geschaald.fermentation_schedule);
    for (const veld of ['water', 'ingredients', 'hops', 'extras', 'mash_schedule', 'boil_time']) {
      assert.equal(veld in kast, false, `de kast krijgt ${veld} niet`);
    }
  });

  test('antwoordt met 201 en de sessie zodra beide toestellen een ack met ok sturen', async () => {
    const { status, body } = await start({ recipe_id: 1, volume_l: 30 });

    assert.equal(status, 201);
    assert.equal(body.status, 'gestart');
    assert.equal(body.recipe_id, 1);
    assert.equal(body.volume_l, 30);
    assert.equal(body.ended_at, null);
    assert.deepEqual(body.devices, {
      ketel: { mac: KETEL, message_id: verstuurd.find((b) => b.mac === KETEL)!.payload.message_id },
      kast: { mac: KAST, message_id: verstuurd.find((b) => b.mac === KAST)!.payload.message_id },
    });
  });
});

describe('AC1: ongeldig volume', () => {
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
});

describe('AC2: ketel of kast offline of onbekend', () => {
  test('een kast die offline is, geeft 503 met de reden, en er wordt niets verstuurd', async () => {
    meldAan(KAST, 'kast', false);
    await geweigerd({ recipe_id: 1, volume_l: 25 }, 503, new RegExp(`kast ${KAST} is offline`));
  });

  test('een ketel die offline is, geeft 503 met de reden, en er wordt niets verstuurd', async () => {
    meldAan(KETEL, 'ketel', false);
    await geweigerd({ recipe_id: 1, volume_l: 25 }, 503, new RegExp(`ketel ${KETEL} is offline`));
  });

  test('een toestel dat de opdracht recept niet kent, geeft 503, en er wordt niets verstuurd', async () => {
    meldAan(KETEL, 'ketel', true, ['setpoint']);
    await geweigerd({ recipe_id: 1, volume_l: 25 }, 503, /ketel .* kent de opdracht recept niet/);
  });

  test('zonder ketel of kast met dat type geeft 503, en er wordt niets verstuurd', async () => {
    db.prepare("UPDATE devices SET type = 'iets anders' WHERE mac IN (?, ?)").run(KETEL, KAST);
    try {
      await geweigerd({ recipe_id: 1, volume_l: 25 }, 503, /geen ketel gevonden.*geen kast gevonden/);
    } finally {
      db.prepare("UPDATE devices SET type = CASE mac WHEN ? THEN 'ketel' ELSE 'kast' END WHERE mac IN (?, ?)").run(KETEL, KETEL, KAST);
    }
  });
});

describe('AC3: toestel bevestigt niet of meldt een fout', () => {
  const sessie = (id: number) =>
    db.prepare('SELECT status, ended_at FROM brew_sessions WHERE id = ?').get(id) as { status: string; ended_at: string | null };
  const laatsteSessie = () => (db.prepare('SELECT max(id) AS id FROM brew_sessions').get() as { id: number }).id;

  for (const toestel of ['ketel', 'kast'] as const) {
    test(`een ack met ok=false van de ${toestel} geeft 502 met de reden, en de sessie krijgt status mislukt`, async () => {
      const mac = toestel === 'ketel' ? KETEL : KAST;
      antwoord = (m, message_id) => (m === mac ? { message_id, ok: false, fout: 'geheugen vol' } : { message_id, ok: true });

      const { status, body } = await start({ recipe_id: 1, volume_l: 25 });

      assert.equal(status, 502);
      assert.match(body.fout, new RegExp(`${toestel} ${mac} kon het recept niet laden: geheugen vol`));
      assert.equal(sessie(laatsteSessie()).status, 'mislukt');
      assert.ok(sessie(laatsteSessie()).ended_at, 'de sessie heeft een eindtijd');
    });
  }

  test('geen ack binnen de wachttijd geeft 504 met de reden, en de sessie krijgt status mislukt', async () => {
    // Zelfde start als de route, maar met 50 ms wachttijd in plaats van 10 s; de kast antwoordt niet.
    antwoord = (mac, message_id) => (mac === KAST ? null : { message_id, ok: true });

    await assert.rejects(startBrewSession({ recipe_id: 1, volume_l: 25 }, { timeoutMs: 50 }), (fout: unknown) => {
      assert.ok(fout instanceof HttpFout);
      assert.equal(fout.status, 504);
      assert.match(fout.message, new RegExp(`kast: geen bevestiging van toestel ${KAST}`));
      return true;
    });
    assert.equal(sessie(laatsteSessie()).status, 'mislukt');
  });

  test('de route wacht standaard 10 seconden op een ack', () => {
    assert.equal(ACK_TIMEOUT_MS, 10_000);
  });

  test('na een mislukte sessie kan een nieuwe sessie starten', async () => {
    antwoord = (mac, message_id) => (mac === KETEL ? { message_id, ok: false, fout: 'bezig' } : { message_id, ok: true });
    assert.equal((await start({ recipe_id: 1, volume_l: 25 })).status, 502);
    antwoord = (_mac, message_id) => ({ message_id, ok: true });
    assert.equal((await start({ recipe_id: 1, volume_l: 25 })).status, 201);
  });
});

describe('AC4: er loopt al een sessie', () => {
  for (const status of ['gestart', 'bezig'] as const) {
    test(`een sessie met status ${status} geeft 409, en er wordt niets verstuurd`, async () => {
      const lopend = createBrewSession({ recipe_id: 1, volume_l: 20, scale_factor: 1, recipe_snapshot: {} });
      setBrewSessionStatus(lopend.id, status);
      await geweigerd({ recipe_id: 1, volume_l: 25 }, 409, new RegExp(`brouwsessie ${lopend.id} loopt nog`));
    });
  }
});

describe('andere fouten', () => {
  test('een recept dat niet bestaat, geeft 404, en er wordt niets verstuurd', async () => {
    await geweigerd({ recipe_id: 9999, volume_l: 25 }, 404, /recept 9999/);
  });
});
