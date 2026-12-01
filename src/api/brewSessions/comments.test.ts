import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';

// De 5 laatste brouwsessies over alle recepten heen (GET /api/brew-sessions) en opmerkingen bij een sessie
// (POST en DELETE /api/brew-sessions/{id}/comments). Sessies komen binnen als verslag van de ketel, net als in het echt.
// Op een tijdelijke database in het geheugen met de mockdata uit de migraties.
process.env.DATABASE_FILE = ':memory:';

const { app } = await import('../../app.ts');
const { db } = await import('../../database/db.ts');
const { handleMessage } = await import('../../mqtt/handlers.ts');
const { BREW_SESSION_HISTORY } = await import('../../database/brewSessions/queries.ts');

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

beforeEach(() => {
  db.prepare('DELETE FROM brew_sessions').run();
});

async function vraag(methode: string, pad: string, body?: unknown) {
  const res = await fetch(baseUrl + pad, {
    method: methode,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const tekst = await res.text();
  return { status: res.status, body: tekst ? JSON.parse(tekst) : undefined };
}

// Een brouwsessie laten binnenkomen als verslag van de ketel; geeft het id van de nieuwe sessie terug.
function brouw(recept: string): number {
  handleMessage(
    'brouwer/a4cf12b3c8e0/brouw/verslag',
    JSON.stringify({
      recept,
      modus: 'automatisch',
      afgebroken: false,
      duur_s: 600,
      pauzes: 0,
      sensorfouten: 0,
      stappen: [{ stap: 1, plan_temp: 65, plan_min: 60, temp: 65, min: 60, duur_s: 3600 }],
    }),
  );
  return (db.prepare('SELECT max(id) AS id FROM brew_sessions').get() as { id: number }).id;
}

const receptId = (naam: string) => (db.prepare('SELECT recipe_id FROM recipes WHERE name = ?').get(naam) as { recipe_id: number }).recipe_id;
const opmerkingenInDatabase = (sessie: number) =>
  (db.prepare('SELECT count(*) AS n FROM brew_session_comments WHERE session_id = ?').get(sessie) as { n: number }).n;

describe(`GET /api/brew-sessions: de ${BREW_SESSION_HISTORY} laatste sessies over alle recepten heen`, () => {
  test('zonder sessies is de lijst leeg', async () => {
    assert.deepEqual(await vraag('GET', '/api/brew-sessions'), { status: 200, body: [] });
  });

  test('geeft de 5 recentste sessies, recentste eerst, met de receptnaam', async () => {
    const recepten = ['Boheems Goud', 'Gouden Tripel', 'Limburgs Witje', 'Boheems Goud', 'Citra Breeze IPA', 'Gouden Tripel'];
    const ids = recepten.map(brouw);

    const { status, body } = await vraag('GET', '/api/brew-sessions');

    assert.equal(status, 200);
    assert.equal(body.length, BREW_SESSION_HISTORY);
    assert.deepEqual(body.map((s: { id: number }) => s.id), ids.slice(1).reverse(), 'de oudste sessie valt weg');
    assert.deepEqual(body.map((s: { recipe_name: string }) => s.recipe_name), recepten.slice(1).reverse());
    assert.equal(body[0].recipe_id, receptId('Gouden Tripel'));
    assert.deepEqual(body[0].comments, []);
    assert.equal(body[0].report.recept, 'Gouden Tripel');
  });

  test('de receptnaam komt uit de bewaarde kopie als het recept onbekend is', async () => {
    brouw('Bestaat Niet');
    const { body } = await vraag('GET', '/api/brew-sessions');
    assert.equal(body[0].recipe_id, null);
    assert.equal(body[0].recipe_name, 'Bestaat Niet');
  });

  test('de receptnaam komt uit de bewaarde kopie als het recept intussen verwijderd is', async () => {
    const id = receptId('Limburgs Witje');
    brouw('Limburgs Witje');
    assert.equal((await vraag('DELETE', `/api/recipes/${id}`)).status, 204);

    const { body } = await vraag('GET', '/api/brew-sessions');
    assert.equal(body[0].recipe_id, null);
    assert.equal(body[0].recipe_name, 'Limburgs Witje');
  });
});

describe('POST /api/brew-sessions/{id}/comments: opmerking plaatsen', () => {
  test('geeft 201 met de opmerking, zonder spaties rond de tekst', async () => {
    const sessie = brouw('Boheems Goud');

    const { status, body } = await vraag('POST', `/api/brew-sessions/${sessie}/comments`, { text: '  Iets te bitter  ' });

    assert.equal(status, 201);
    assert.ok(Number.isInteger(body.id));
    assert.equal(body.session_id, sessie);
    assert.equal(body.text, 'Iets te bitter');
    assert.match(body.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  });

  test('meerdere opmerkingen staan oudste eerst, in de lijst en in de historiek van het recept', async () => {
    const sessie = brouw('Boheems Goud');
    await vraag('POST', `/api/brew-sessions/${sessie}/comments`, { text: 'Eerste' });
    await vraag('POST', `/api/brew-sessions/${sessie}/comments`, { text: 'Tweede' });

    const lijst = (await vraag('GET', '/api/brew-sessions')).body;
    assert.deepEqual(lijst[0].comments.map((c: { text: string }) => c.text), ['Eerste', 'Tweede']);
    const historiek = (await vraag('GET', `/api/recipes/${receptId('Boheems Goud')}/brew-sessions`)).body;
    assert.deepEqual(historiek[0].comments.map((c: { text: string }) => c.text), ['Eerste', 'Tweede']);
  });

  test('opmerkingen horen bij hun eigen sessie', async () => {
    const goud = brouw('Boheems Goud');
    const tripel = brouw('Gouden Tripel');
    await vraag('POST', `/api/brew-sessions/${goud}/comments`, { text: 'Alleen bij Goud' });

    const lijst = (await vraag('GET', '/api/brew-sessions')).body as { id: number; comments: unknown[] }[];
    assert.equal(lijst.find((s) => s.id === goud)!.comments.length, 1);
    assert.equal(lijst.find((s) => s.id === tripel)!.comments.length, 0);
  });

  const ongeldig: [string, unknown, RegExp][] = [
    ['een lege tekst', { text: '   ' }, /text: tekst is verplicht/],
    ['zonder tekst', {}, /text: tekst is verplicht/],
    ['een tekst van meer dan 1000 tekens', { text: 'x'.repeat(1001) }, /text: tekst mag maximaal 1000 tekens lang zijn/],
    ['een tekst die geen string is', { text: 42 }, /text/],
    ['een onbekend veld', { text: 'ok', auteur: 'Lander' }, /auteur/],
  ];
  for (const [omschrijving, body, melding] of ongeldig) {
    test(`${omschrijving} geeft 400 en er wordt niets opgeslagen`, async () => {
      const sessie = brouw('Boheems Goud');
      const antwoord = await vraag('POST', `/api/brew-sessions/${sessie}/comments`, body);
      assert.equal(antwoord.status, 400);
      assert.match(antwoord.body.fout, melding);
      assert.equal(opmerkingenInDatabase(sessie), 0);
    });
  }

  test('precies 1000 tekens mag', async () => {
    const sessie = brouw('Boheems Goud');
    assert.equal((await vraag('POST', `/api/brew-sessions/${sessie}/comments`, { text: 'x'.repeat(1000) })).status, 201);
  });

  test('een sessie die niet bestaat, geeft 404 in het gedeelde foutformaat', async () => {
    const { status, body } = await vraag('POST', '/api/brew-sessions/9999/comments', { text: 'Hallo' });
    assert.equal(status, 404);
    assert.deepEqual(body, { fout: 'brouwsessie 9999 niet gevonden' });
  });
});

describe('DELETE /api/brew-sessions/{id}/comments/{commentId}: opmerking verwijderen', () => {
  test('geeft 204 en de opmerking is weg; de andere blijven', async () => {
    const sessie = brouw('Boheems Goud');
    const { body: eerste } = await vraag('POST', `/api/brew-sessions/${sessie}/comments`, { text: 'Weg ermee' });
    await vraag('POST', `/api/brew-sessions/${sessie}/comments`, { text: 'Blijft' });

    const antwoord = await vraag('DELETE', `/api/brew-sessions/${sessie}/comments/${eerste.id}`);

    assert.equal(antwoord.status, 204);
    assert.equal(antwoord.body, undefined);
    const lijst = (await vraag('GET', '/api/brew-sessions')).body;
    assert.deepEqual(lijst[0].comments.map((c: { text: string }) => c.text), ['Blijft']);
  });

  test('een opmerking via een andere sessie verwijderen geeft 404, en ze blijft bestaan', async () => {
    const goud = brouw('Boheems Goud');
    const tripel = brouw('Gouden Tripel');
    const { body: opmerking } = await vraag('POST', `/api/brew-sessions/${goud}/comments`, { text: 'Van Goud' });

    const { status, body } = await vraag('DELETE', `/api/brew-sessions/${tripel}/comments/${opmerking.id}`);

    assert.equal(status, 404);
    assert.match(body.fout, new RegExp(`opmerking ${opmerking.id} hoort niet bij brouwsessie ${tripel}`));
    assert.equal(opmerkingenInDatabase(goud), 1);
  });

  test('een tweede keer verwijderen geeft 404', async () => {
    const sessie = brouw('Boheems Goud');
    const { body: opmerking } = await vraag('POST', `/api/brew-sessions/${sessie}/comments`, { text: 'Eén keer' });
    await vraag('DELETE', `/api/brew-sessions/${sessie}/comments/${opmerking.id}`);
    assert.equal((await vraag('DELETE', `/api/brew-sessions/${sessie}/comments/${opmerking.id}`)).status, 404);
  });

  test('bij een sessie die niet bestaat, geeft 404', async () => {
    assert.equal((await vraag('DELETE', '/api/brew-sessions/9999/comments/1')).status, 404);
  });
});

describe('opmerkingen verdwijnen mee met hun sessie', () => {
  test('valt een sessie uit de historiek van haar recept, dan zijn ook haar opmerkingen weg', async () => {
    const oudste = brouw('Boheems Goud');
    await vraag('POST', `/api/brew-sessions/${oudste}/comments`, { text: 'Verdwijnt mee' });
    await vraag('POST', `/api/brew-sessions/${oudste}/comments`, { text: 'Ook deze' });

    for (let i = 0; i < BREW_SESSION_HISTORY; i++) brouw('Boheems Goud');

    assert.equal(db.prepare('SELECT 1 FROM brew_sessions WHERE id = ?').get(oudste), undefined, 'de sessie is uit de historiek');
    assert.equal(opmerkingenInDatabase(oudste), 0, 'de opmerkingen zijn mee verwijderd');
    assert.equal((await vraag('POST', `/api/brew-sessions/${oudste}/comments`, { text: 'Te laat' })).status, 404);
  });
});
