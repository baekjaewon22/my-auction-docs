import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { buildSync } from 'esbuild';
import { validIntroductionEvent, validViewRange, kstViewDate } from '../src/shared/introduction-views.ts';

const migration = readFileSync(new URL('../d1/migrate-introduction-views.sql', import.meta.url), 'utf8');
const bundle = buildSync({ entryPoints: ['src/worker/routes/introduction-views.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { default: route } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

test('validates pages, UUIDs, real dates, maximum range and Korea midnight', () => {
  assert.ok(validIntroductionEvent({ page: 'company', eventId: crypto.randomUUID() }));
  assert.ok(!validIntroductionEvent({ page: 'dashboard', eventId: crypto.randomUUID() }));
  assert.ok(!validIntroductionEvent({ page: 'services', eventId: 'invalid' }));
  assert.ok(!validViewRange('2026-02-30', '2026-03-01'));
  assert.ok(!validViewRange('2026-12-24', '2026-01-01'));
  assert.ok(!validViewRange('2025-01-01', '2026-12-24'));
  assert.ok(validViewRange('2026-01-01', '2026-12-31'));
  assert.equal(kstViewDate(Date.parse('2026-12-24T15:00:00Z')), '2026-12-25');
});

test('public collection validates requests, deduplicates retries and protects reports', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migration); sqlite.exec(migration); // migration is idempotent
  const db = {
    prepare(sql: string) { return { bind(...args: unknown[]) { return { sql, args }; } }; },
    async batch(statements: { sql: string; args: unknown[] }[]) {
      sqlite.exec('BEGIN');
      try { const result = statements.map(s => sqlite.prepare(s.sql).run(...s.args as any[])); sqlite.exec('COMMIT'); return result; }
      catch (e) { sqlite.exec('ROLLBACK'); throw e; }
    },
  };
  const post = (body: unknown, origin = 'https://my-docs.kr', ua = 'Mozilla/5.0') => route.request('https://my-docs.kr/view', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'User-Agent': ua }, body: JSON.stringify(body) }, { DB: db });
  const event = { page: 'company', eventId: crypto.randomUUID() };
  assert.equal((await post(event)).status, 204);
  assert.equal((await post(event)).status, 204);
  assert.equal((await post({ page: 'company', eventId: crypto.randomUUID() })).status, 204);
  assert.equal((await post({ page: 'services', eventId: crypto.randomUUID() })).status, 204);
  assert.equal((await post(event, 'https://unrelated.example')).status, 403);
  assert.equal((await post({ ...event, page: '/login' })).status, 400);
  assert.equal((await post({ ...event, eventId: 'bad' })).status, 400);
  assert.equal((await post({ ...event, extra: 'x'.repeat(1024) })).status, 413);
  assert.equal((await post({ ...event, eventId: crypto.randomUUID() }, undefined, 'Googlebot')).status, 204);
  assert.deepEqual(sqlite.prepare('SELECT page, views FROM introduction_view_daily ORDER BY page').all().map(r => ({ ...r })), [{ page: 'company', views: 2 }, { page: 'services', views: 1 }]);
  sqlite.exec("DELETE FROM introduction_view_events");
  assert.equal(sqlite.prepare('SELECT SUM(views) AS n FROM introduction_view_daily').get()!.n, 3, 'expiry of retry IDs preserves totals');
  assert.equal((await route.request('https://my-docs.kr/report', {}, { DB: db })).status, 401);
  sqlite.close();
});
