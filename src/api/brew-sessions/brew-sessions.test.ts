import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

process.env.DATABASE_FILE = ':memory:';
const { app } = await import('../../app.ts');
const { db } = await import('../../database/db.ts');

let server: Server;
let baseUrl: string;
let sessionId: number;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/api/brew-sessions`;

  const result = db.prepare(`
    INSERT INTO brew_sessions (recipe_id, recipe_name, target_volume_l, scale_factor, status)
    VALUES (?, ?, ?, ?, ?)
  `).run(2, 'Gouden Tripel', 30, 1.5, 'bezig');
  sessionId = Number(result.lastInsertRowid);

  db.prepare(`
    INSERT INTO brew_session_steps (
      brew_session_id, step_type, step_order, name, status, started_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(sessionId, 'maischen', 1, 'Maischen 62°C', 'voltooid', '2026-11-26 10:05:00');
  db.prepare(`
    INSERT INTO brew_session_events (brew_session_id, event_type, message, created_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, 'online', 'Apparaat verbonden', '2026-11-26 10:06:00');
});

after(() => {
  if (sessionId) db.prepare('DELETE FROM brew_sessions WHERE id = ?').run(sessionId);
  server.close();
});

test('brouwsessie routes geven de lijst en gevalideerde detailresponse terug', async () => {
  const listResponse = await fetch(baseUrl);
  assert.equal(listResponse.status, 200);
  const sessions = await listResponse.json() as { id: number }[];
  assert.ok(sessions.some((session) => session.id === sessionId));

  const detailResponse = await fetch(`${baseUrl}/${sessionId}`);
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json() as {
    scaled_recipe: { scale_factor: number; recipe: { base_volume_l: number } };
    events: { type: string }[];
  };
  assert.equal(detail.scaled_recipe.scale_factor, 1.5);
  assert.equal(detail.scaled_recipe.recipe.base_volume_l, 20);
  assert.deepEqual(detail.events.map((event) => event.type), ['step', 'online']);
});
