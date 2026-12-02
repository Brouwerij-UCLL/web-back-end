import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';

// Historiek van een recept: het verslag van de ketel (brouwer/<mac>/brouw/verslag) sluit een brouwsessie af,
// per recept blijven de 5 recentste sessies bewaard, en GET /api/recipes/{id}/brew-sessions toont ze.
// Op een tijdelijke database in het geheugen met de mockdata uit de migraties.
process.env.DATABASE_FILE = ':memory:';

const { app } = await import('../../app.ts');
const { db } = await import('../../database/db.ts');
const { handleMessage } = await import('../../mqtt/handlers.ts');
const { setPublisher } = await import('../../mqtt/opdrachten.ts');
const { BREW_SESSION_HISTORY, createBrewSession, getBrewSession } = await import('../../database/brewSessions/queries.ts');

let server: Server;
let baseUrl: string;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(() => {
  setPublisher(undefined);
  server.close();
});

const KETEL = 'a4cf12b3c8e0';
const KAST = 'a4cf12b3c8e1';

// Het voorbeeldverslag van de ketel.
const verslag = {
  recept: 'Boheems Goud',
  modus: 'automatisch',
  afgebroken: true,
  duur_s: 629,
  pauzes: 2,
  sensorfouten: 4,
  stappen: [
    { stap: 1, plan_temp: 20, plan_min: 1, temp: 20, min: 1, duur_s: 331, sg: 1.052, ph: 14 },
    { stap: 2, plan_temp: 20, plan_min: 1, temp: 20, min: 1, duur_s: 113, sg: 1.052, ph: 5 },
    { stap: 3, plan_temp: 20, plan_min: 1, temp: 20, min: 1, duur_s: 60 },
    { stap: 4, plan_temp: 20, plan_min: 1, temp: 20, min: 1, duur_s: 60 },
  ],
  spoelen_s: 65,
};

const receptId = (naam: string) => (db.prepare('SELECT recipe_id FROM recipes WHERE name = ?').get(naam) as { recipe_id: number }).recipe_id;
const GOUD = receptId('Boheems Goud');
const TRIPEL = receptId('Gouden Tripel');

const stuurVerslag = (inhoud: unknown) =>
  handleMessage(`brouwer/${KETEL}/brouw/verslag`, typeof inhoud === 'string' ? inhoud : JSON.stringify(inhoud));

const aantalSessies = () => (db.prepare('SELECT count(*) AS n FROM brew_sessions').get() as { n: number }).n;
const sessiesVan = (recipeId: number) =>
  (db.prepare('SELECT id FROM brew_sessions WHERE recipe_id = ? ORDER BY id DESC').all(recipeId) as { id: number }[]).map((r) => r.id);
const nieuweSessie = (recipeId: number | null) =>
  createBrewSession({ recipe_id: recipeId, volume_l: 20, scale_factor: 1, recipe_snapshot: { name: 'test' } });

async function historiek(id: number | string) {
  const res = await fetch(`${baseUrl}/api/recipes/${id}/brew-sessions`);
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  db.prepare('DELETE FROM brew_sessions').run();
  // Nep-ketel en nep-kast die elk recept bevestigen, voor POST /api/brew-sessions.
  for (const [mac, type] of [[KETEL, 'ketel'], [KAST, 'kast']]) {
    handleMessage(`brouwer/${mac}/info`, JSON.stringify({ type, commands: ['recept'] }));
    handleMessage(`brouwer/${mac}/status`, 'online');
  }
  setPublisher(async (topic, payload) => {
    const mac = topic.split('/')[1];
    const { message_id } = JSON.parse(payload);
    setImmediate(() => handleMessage(`brouwer/${mac}/ack`, JSON.stringify({ message_id, ok: true })));
  });
});

describe('verslag van de ketel verwerken', () => {
  test('een lopende sessie van het recept krijgt het verslag en wordt mislukt als de brouwbeurt afgebroken is', () => {
    const lopend = nieuweSessie(GOUD);

    stuurVerslag(verslag);

    const sessie = getBrewSession(lopend.id)!;
    assert.equal(sessie.status, 'mislukt');
    assert.ok(sessie.ended_at, 'de sessie heeft een eindtijd');
    assert.deepEqual(sessie.report, verslag, 'het verslag is ongewijzigd bewaard');
    assert.equal(aantalSessies(), 1, 'er is geen extra sessie bijgekomen');
  });

  test('een lopende sessie wordt klaar als de brouwbeurt niet afgebroken is', () => {
    const lopend = nieuweSessie(GOUD);
    stuurVerslag({ ...verslag, afgebroken: false });
    assert.equal(getBrewSession(lopend.id)!.status, 'klaar');
  });

  test('zonder lopende sessie wordt het verslag een nieuwe, afgesloten sessie met het huidige recept', () => {
    stuurVerslag({ ...verslag, afgebroken: false });

    const [id] = sessiesVan(GOUD);
    const sessie = getBrewSession(id!)!;
    assert.equal(sessie.status, 'klaar');
    assert.ok(sessie.ended_at);
    assert.equal(sessie.volume_l, null, 'het volume is onbekend');
    assert.equal((sessie.recipe_snapshot as { name: string }).name, 'Boheems Goud');
    assert.deepEqual(sessie.report, { ...verslag, afgebroken: false });
  });

  test('een afgesloten sessie van het recept wordt niet opnieuw gebruikt', () => {
    const oud = nieuweSessie(GOUD);
    db.prepare("UPDATE brew_sessions SET status = 'klaar', report = '{}' WHERE id = ?").run(oud.id);

    stuurVerslag(verslag);

    assert.deepEqual(getBrewSession(oud.id)!.report, {}, 'het oude verslag blijft');
    assert.equal(sessiesVan(GOUD).length, 2);
  });

  test('de receptnaam wordt herkend ongeacht hoofdletters en spaties', () => {
    stuurVerslag({ ...verslag, recept: '  boheems GOUD ' });
    assert.equal(sessiesVan(GOUD).length, 1);
  });

  test('een verslag van een onbekend recept wordt bewaard zonder recept', () => {
    stuurVerslag({ ...verslag, recept: 'Bestaat Niet' });

    const rijen = db.prepare('SELECT recipe_id, recipe_snapshot, status FROM brew_sessions').all() as {
      recipe_id: number | null;
      recipe_snapshot: string;
      status: string;
    }[];
    assert.equal(rijen.length, 1);
    assert.equal(rijen[0]!.recipe_id, null);
    assert.deepEqual(JSON.parse(rijen[0]!.recipe_snapshot), { name: 'Bestaat Niet' });
    assert.equal(rijen[0]!.status, 'mislukt');
  });

  const onleesbaar: [string, unknown][] = [
    ['geen JSON', 'geen json'],
    ['zonder recept', { ...verslag, recept: undefined }],
    ['met een lege receptnaam', { ...verslag, recept: '  ' }],
    ['zonder afgebroken', { ...verslag, afgebroken: undefined }],
    ['met een onvolledige stap', { ...verslag, stappen: [{ stap: 1 }] }],
    ['met stappen die geen lijst zijn', { ...verslag, stappen: 'veel' }],
  ];
  for (const [omschrijving, inhoud] of onleesbaar) {
    test(`een verslag ${omschrijving} wordt niet bewaard, en een lopende sessie blijft lopen`, () => {
      const lopend = nieuweSessie(GOUD);
      stuurVerslag(inhoud);
      assert.equal(aantalSessies(), 1);
      assert.equal(getBrewSession(lopend.id)!.status, 'gestart');
      assert.equal(getBrewSession(lopend.id)!.report, null);
    });
  }

  test('extra velden in het verslag blijven bewaard', () => {
    stuurVerslag({ ...verslag, firmware: '1.4.0' });
    const [id] = sessiesVan(GOUD);
    assert.equal((getBrewSession(id!)!.report as { firmware: string }).firmware, '1.4.0');
  });
});

describe(`historiek: per recept de ${BREW_SESSION_HISTORY} recentste sessies`, () => {
  test('bij een 6e verslag verdwijnt de oudste sessie van dat recept', () => {
    for (let i = 0; i < BREW_SESSION_HISTORY; i++) stuurVerslag({ ...verslag, duur_s: 100 + i });
    const eerste = sessiesVan(GOUD).at(-1)!;

    stuurVerslag({ ...verslag, duur_s: 999 });

    assert.equal(sessiesVan(GOUD).length, BREW_SESSION_HISTORY);
    assert.equal(getBrewSession(eerste), undefined, 'de oudste sessie is verwijderd');
  });

  test('bij een 6e gestarte sessie (POST /api/brew-sessions) verdwijnt de oudste', async () => {
    for (let i = 0; i < BREW_SESSION_HISTORY; i++) stuurVerslag({ ...verslag, afgebroken: false });
    const eerste = sessiesVan(GOUD).at(-1)!;

    const res = await fetch(`${baseUrl}/api/brew-sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipe_id: GOUD, volume_l: 25, mac: KETEL }),
    });

    assert.equal(res.status, 201);
    assert.equal(sessiesVan(GOUD).length, BREW_SESSION_HISTORY);
    assert.equal(getBrewSession(eerste), undefined);
  });

  test('de historiek van een ander recept wordt niet aangeraakt', () => {
    const tripel = [nieuweSessie(TRIPEL).id, nieuweSessie(TRIPEL).id];
    db.prepare("UPDATE brew_sessions SET status = 'klaar' WHERE recipe_id = ?").run(TRIPEL);

    for (let i = 0; i < BREW_SESSION_HISTORY + 2; i++) stuurVerslag(verslag);

    assert.deepEqual(sessiesVan(TRIPEL), tripel.reverse());
  });

  test('sessies zonder recept worden niet opgeruimd', () => {
    for (let i = 0; i < BREW_SESSION_HISTORY + 2; i++) stuurVerslag({ ...verslag, recept: 'Bestaat Niet' });
    assert.equal(aantalSessies(), BREW_SESSION_HISTORY + 2);
  });
});

describe('GET /api/recipes/{id}/brew-sessions', () => {
  test('een recept waarmee nog niet gebrouwen werd, geeft een lege lijst', async () => {
    assert.deepEqual(await historiek(GOUD), { status: 200, body: [] });
  });

  test('geeft de sessies recentste eerst, met het geplande recept en het verslag', async () => {
    const res = await fetch(`${baseUrl}/api/brew-sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipe_id: GOUD, volume_l: 25, mac: KETEL }),
    });
    const gestart = await res.json();
    stuurVerslag(verslag); // sluit de gestarte sessie af
    stuurVerslag({ ...verslag, afgebroken: false, duur_s: 700 }); // nieuwe sessie

    const { status, body } = await historiek(GOUD);

    assert.equal(status, 200);
    assert.equal(body.length, 2);
    assert.equal(body[0].report.duur_s, 700, 'recentste eerst');
    assert.equal(body[0].status, 'klaar');
    assert.equal(body[0].volume_l, null);
    const [, eerste] = body;
    assert.equal(eerste.id, gestart.id);
    assert.equal(eerste.status, 'mislukt');
    assert.equal(eerste.volume_l, 25);
    assert.equal(eerste.scale_factor, gestart.scale_factor);
    assert.deepEqual(eerste.recipe_snapshot, gestart.recipe_snapshot, 'het geschaalde recept zoals het gepland was');
    assert.deepEqual(eerste.report, verslag, 'wat de ketel effectief deed');
    for (const sessie of body) {
      assert.deepEqual(Object.keys(sessie).sort(), [
        'comments', 'ended_at', 'id', 'mac', 'paused', 'recipe_id', 'recipe_snapshot', 'report', 'scale_factor', 'started_at', 'status', 'volume_l',
      ]);
    }
  });

  test(`geeft hoogstens ${BREW_SESSION_HISTORY} sessies`, async () => {
    for (let i = 0; i < BREW_SESSION_HISTORY + 3; i++) stuurVerslag(verslag);
    assert.equal((await historiek(GOUD)).body.length, BREW_SESSION_HISTORY);
  });

  test('een recept dat niet bestaat, geeft 404 in het gedeelde foutformaat', async () => {
    const { status, body } = await historiek(9999);
    assert.equal(status, 404);
    assert.deepEqual(body, { fout: 'recept 9999 niet gevonden' });
  });

  test('een id dat geen getal is, geeft 400', async () => {
    assert.equal((await historiek('abc')).status, 400);
  });
});
