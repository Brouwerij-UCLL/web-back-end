import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

// Lijst van recepten met ?orderBy, op een tijdelijke database met de mockdata uit de migraties.
process.env.DATABASE_FILE = ':memory:';
const { app } = await import('../../app.ts');

let server: Server;
let baseUrl: string;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/api/recipes`;
});

after(() => {
  server.close();
});

async function namen(path = '') {
  const antwoord = await fetch(baseUrl + path);
  assert.equal(antwoord.status, 200);
  return ((await antwoord.json()) as { name: string }[]).map((recept) => recept.name);
}

async function antwoord(path: string) {
  return fetch(baseUrl + path);
}

const alfabetisch = (lijst: string[]) => [...lijst].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

test('zonder orderBy: van A tot Z', async () => {
  const lijst = await namen();
  assert.ok(lijst.length > 1);
  assert.deepEqual(lijst, alfabetisch(lijst));
  assert.deepEqual(await namen('?orderBy=asc'), lijst);
});

test('orderBy=desc: van Z tot A, dezelfde recepten', async () => {
  const oplopend = await namen();
  assert.deepEqual(await namen('?orderBy=desc'), [...oplopend].reverse());
});

test('een ongeldige orderBy geeft 400', async () => {
  const response = await antwoord('?orderBy=random');
  assert.equal(response.status, 400);
  assert.match((await response.json()).fout, /orderBy/);
});

test('pagina 1 geeft de eerste 8 recepten', async () => {
  const alleRecepten = await namen();
  const eerstePagina = await namen('/page/1');
  assert.equal(eerstePagina.length, 8);
  assert.deepEqual(eerstePagina, alleRecepten.slice(0, 8));
});

test('pagina 2 geeft recepten 9 tot en met 16', async () => {
  const alleRecepten = await namen();
  assert.deepEqual(await namen('/page/2'), alleRecepten.slice(8, 16));
});

test('paginering werkt ook van Z tot A', async () => {
  const omgekeerd = await namen('?orderBy=desc');
  assert.deepEqual(await namen('/page/1?orderBy=desc'), omgekeerd.slice(0, 8));
  assert.deepEqual(await namen('/page/2?orderBy=desc'), omgekeerd.slice(8, 16));
});

test('een ongeldig paginanummer geeft 400', async () => {
  const response = await antwoord('/page/0');
  assert.equal(response.status, 400);
  assert.match((await response.json()).fout, /page/);
});

test('zonder paginanummer in het URL-pad wordt geen pagina opgevraagd', async () => {
  const response = await antwoord('/page');
  assert.notEqual(response.status, 200);
});
