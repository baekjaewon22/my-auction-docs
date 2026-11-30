import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import Database from 'better-sqlite3';
import { Hono } from 'hono';
import { auctionScheduleSourceId, inspectionProjectionId, isInspectionProjectionId } from '../src/shared/auction-schedule-projection.ts';
import { createToken } from '../src/worker/middleware/auth.ts';
import auctionSchedule from '../src/worker/routes/auction-schedule.ts';
import freelancerBids from '../src/worker/routes/freelancer-bids.ts';
import publicCalendar from '../src/worker/routes/public-calendar.ts';
import { runAuctionBidResultReminders } from '../src/worker/lib/auction-bid-result-reminders.ts';
import { dueInspectionBidProjections, loadInspectionBidProjections } from '../src/worker/lib/auction-schedule-inspection-projections.ts';
import type { AuthEnv } from '../src/worker/types.ts';

function d1FromSqlite(sqlite: Database.Database): D1Database {
  const prepare = (sql: string, params: unknown[] = []) => ({
    bind: (...values: unknown[]) => prepare(sql, values),
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...params) as T[] }),
    first: async <T>() => (sqlite.prepare(sql).get(...params) as T | undefined) || null,
    run: async () => {
      const result = sqlite.prepare(sql).run(...params);
      return { success: true, meta: { changes: result.changes } } as unknown as D1Result;
    },
  });
  return {
    prepare: (sql: string) => prepare(sql),
    batch: async (statements: Array<{ run(): Promise<D1Result> }>) => {
      const results: D1Result[] = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  } as unknown as D1Database;
}

const DATA = {
  caseNo: '2024타경73273', court: '의정부지방법원', itemNo: '', client: '고객',
  propertyCategory: '주거', propertyType: '아파트', bidDate: '2026-12-02',
};

function setup() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL DEFAULT '', name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '', role TEXT NOT NULL, team_id TEXT,
      branch TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '',
      position_title TEXT NOT NULL DEFAULT '', login_type TEXT NOT NULL DEFAULT 'employee',
      approved INTEGER NOT NULL DEFAULT 1, auth_version INTEGER NOT NULL DEFAULT 0,
      alimtalk_branches TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE journal_entries (
      id TEXT PRIMARY KEY, user_id TEXT, target_date TEXT, activity_type TEXT, activity_subtype TEXT,
      data TEXT, branch TEXT, department TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE freelancer_auction_schedules (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, target_date TEXT NOT NULL,
      activity_type TEXT NOT NULL, activity_subtype TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL DEFAULT '{}', branch TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
    );
    CREATE TABLE sales_records (
      id TEXT PRIMARY KEY, user_id TEXT, type TEXT, type_detail TEXT, client_name TEXT, depositor_name TEXT,
      depositor_different INTEGER NOT NULL DEFAULT 0, amount INTEGER NOT NULL DEFAULT 0, contract_date TEXT,
      deposit_date TEXT, status TEXT NOT NULL DEFAULT 'pending', confirmed_at TEXT, confirmed_by TEXT,
      direction TEXT, branch TEXT, department TEXT, payment_type TEXT, winning_price INTEGER NOT NULL DEFAULT 0,
      client_phone TEXT, customer_id TEXT, memo TEXT, external_id TEXT
    );
    CREATE TABLE commissions (
      id TEXT PRIMARY KEY, journal_entry_id TEXT, user_id TEXT, user_name TEXT,
      client_name TEXT, case_no TEXT, status TEXT NOT NULL DEFAULT 'pending', win_price TEXT
    );
    CREATE TABLE lawitgo_winning_outbox (
      id TEXT PRIMARY KEY, sales_record_id TEXT NOT NULL UNIQUE, payload_json TEXT NOT NULL DEFAULT '{}',
      missing_fields TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending',
      attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, claim_token TEXT, last_attempt_at TEXT,
      sent_at TEXT, response_status INTEGER, remote_request_id TEXT, last_error TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO users (id,name,role,branch,department,login_type) VALUES
      ('owner','담당자','member','의정부본사','경매사업부','freelancer'),
      ('master','마스터','master','의정부본사','관리','employee');
  `);
  const insert = (id: string, type: string, date: string, data: unknown, branch = '의정부본사') => sqlite.prepare(`
    INSERT INTO freelancer_auction_schedules (id,user_id,target_date,activity_type,activity_subtype,data,branch,department)
    VALUES (?,'owner',?,?,'2024타경73273',?,?,'경매사업부')
  `).run(id, date, type, JSON.stringify(data), branch);
  const db = d1FromSqlite(sqlite);
  const env = {
    DB: db, JWT_SIGNING_SECRET: 'inspection-projection-test-secret-1234567890', CALENDAR_API_KEY: 'test-key',
  } as unknown as Env;
  const app = new Hono<AuthEnv>()
    .route('/schedule', auctionSchedule)
    .route('/bids', freelancerBids)
    .route('/public', publicCalendar);
  const request = async (userId: string, path: string, body?: unknown) => {
    const row = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
    const token = await createToken({
      sub: row.id, email: row.email, name: row.name, phone: row.phone, role: row.role, team_id: null,
      branch: row.branch, department: row.department, position_title: row.position_title,
      login_type: row.login_type, auth_version: 0,
    } as any, env);
    const response = await app.request(path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'X-API-Key': 'test-key', 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, env);
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return await response.json() as any;
  };
  const week = async (userId = 'owner', branch = '') =>
    (await request(userId, `/schedule?start=2026-11-30&end=2026-12-06${branch ? `&branch=${encodeURIComponent(branch)}` : ''}`)).entries;
  const publicEvents = async () => (await request('owner', '/public?from=2026-12-01&to=2026-12-31')).events;
  return { sqlite, db, env, insert, request, week, publicEvents };
}

test('파생 입찰 id는 원본 임장 id와 구분되고 API 호출용 원본 id로 되돌릴 수 있다', () => {
  const id = inspectionProjectionId('insp');
  assert.equal(isInspectionProjectionId(id), true);
  assert.equal(auctionScheduleSourceId(id), 'insp');
  assert.equal(isInspectionProjectionId('inspection-bid:insp'), false);
  assert.equal(auctionScheduleSourceId('inspection-bid:insp'), 'inspection-bid:insp');
});

test('임장만 등록해도 입찰기일이 스케줄·입찰 내역·제공 API에 같은 대기 상태로 나온다', async () => {
  const { insert, request, week, publicEvents } = setup();
  insert('insp', '임장', '2026-11-18', DATA);

  const entries = await week();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, inspectionProjectionId('insp'));
  assert.equal(entries[0].target_date, '2026-12-02');
  assert.equal(entries[0].activity_type, '입찰');
  assert.equal(entries[0].source_type, 'inspection_projection');

  const { rows } = await request('master', '/bids');
  assert.deepEqual(rows.map((row: any) => [row.bid_date, row.bid_result, row.source_type]),
    [['2026-12-02', '대기', 'inspection_projection']]);

  const events = await publicEvents();
  assert.deepEqual(events.map((event: any) => [event.date, event.activity_type, event.result, event.source]),
    [['2026-12-02', '입찰', 'pending', 'inspection']]);
});

for (const [result, label, flag] of [
  ['cancelled', '취소', 'bidResultCancelled'],
  ['withdrawn', '취하/변경', 'bidCancelled'],
] as const) {
  test(`파생 입찰을 ${label} 처리하면 한 건으로 저장되고 제공 API eventId가 유지된다`, async () => {
    const { insert, request, week, publicEvents, sqlite } = setup();
    insert('insp', '임장', '2026-11-18', DATA);
    const before = (await publicEvents())[0];
    const [projection] = await week();

    const saved = await request('owner', `/schedule/${auctionScheduleSourceId(projection.id)}/bid-result`, { result });
    const entries = await week();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, saved.schedule_id);
    assert.equal(entries[0].source_type, 'auction_schedule');
    assert.equal(JSON.parse(entries[0].data)[flag], true);

    const { rows } = await request('master', '/bids');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source_type, 'auction_schedule');

    const events = await publicEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].eventId, before.eventId);
    assert.equal(events[0].result, result);
    assert.equal(events[0].source, 'bid');
    assert.equal(sqlite.prepare("SELECT target_date FROM freelancer_auction_schedules WHERE id='insp'").pluck().get(), '2026-11-18');
  });
}

test('직접 등록한 입찰이 있으면 지사 이력이 달라도 파생 입찰을 중복 표시하지 않는다', async () => {
  const { insert, request, week } = setup();
  insert('insp', '임장', '2026-11-18', DATA);
  insert('bid', '입찰', '2026-12-02', { ...DATA, bidDate: undefined }, '서초');
  assert.deepEqual((await week('master', 'all')).map((entry: any) => entry.id), ['bid']);
  assert.deepEqual(await week('owner'), []);
  assert.equal((await request('master', '/bids')).rows.length, 1);
});

test('동행 임장은 제외하고 고객명이 없는 임장은 사유와 함께 결과 입력을 막는다', async () => {
  const { insert, week } = setup();
  insert('companion', '임장', '2026-11-18', { ...DATA, companion: true });
  insert('no-client', '임장', '2026-11-18', { ...DATA, caseNo: '2024타경2', client: '', inspEtcReason: '사전조사' });
  const entries = await week();
  assert.deepEqual(entries.map((entry: any) => entry.source_id), ['no-client']);
  assert.match(entries[0].bid_result_block_reason, /고객명/);
});

test('결과 미입력 안내는 입력 기간 안의 파생 입찰만 포함한다', async () => {
  const { db, insert } = setup();
  insert('insp', '임장', '2026-11-18', DATA);
  insert('public', '임장', '2026-11-18', { ...DATA, auctionKind: 'public', court: '', caseNo: '공매1' });
  const load = async (kst: string) => dueInspectionBidProjections(
    await loadInspectionBidProjections(db, '2026-12-01', '2026-12-31', 'owner'), new Date(`${kst}+09:00`),
  ).map(entry => entry.source_id).sort();
  assert.deepEqual(await load('2026-12-02T14:59:00'), []);
  assert.deepEqual(await load('2026-12-02T15:00:00'), ['insp', 'public']);
  assert.deepEqual(await load('2026-12-07T23:59:00'), ['insp', 'public']);
  assert.deepEqual(await load('2026-12-08T00:00:00'), ['public']);
  assert.deepEqual(await load('2026-12-10T00:00:00'), []);
});

test('파생 입찰은 화면을 막는 필수 입력 목록이 아니라 별도 안내 목록으로만 내려간다', async () => {
  const { insert, request } = setup();
  const yesterday = new Date(Date.now() + 9 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
  insert('insp', '임장', '2026-01-01', { ...DATA, bidDate: yesterday });
  const result = await request('owner', '/schedule/my-bid-result-requirements');
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.inspection_entries.map((entry: any) => entry.source_id), ['insp']);
  const gate = readFileSync(new URL('../src/react-app/components/AuctionBidResultGate.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(gate, /inspection_entries/);
});

test('입찰 당일 15시 알림은 파생 입찰에 한 번 발송되고 저장된 입찰과 중복되지 않는다', async () => {
  const { db, env, insert } = setup();
  insert('insp', '임장', '2026-11-18', DATA);
  insert('covered', '임장', '2026-11-18', { ...DATA, caseNo: '2024타경9' });
  insert('bid', '입찰', '2026-12-02', { ...DATA, caseNo: '2024타경9' });
  const sent: Array<{ tag: string; url: string }> = [];
  const run = () => runAuctionBidResultReminders(env, new Date('2026-12-02T15:00:00+09:00'), async (_db, _env, message) => {
    sent.push({ tag: String(message.tag), url: message.url });
    return { sent: 1, failed: 0 };
  });
  await run();
  await run();
  assert.equal(db, env.DB);
  assert.deepEqual(sent.map(item => item.tag).sort(), ['auction-bid-result-bid', 'auction-bid-result-insp']);
  assert.equal(
    sent.find(item => item.tag.endsWith('insp'))?.url,
    '/auction-schedule?date=2026-12-02&schedule=inspection-projection%3Ainsp',
  );
});

test('경매 스케줄 화면은 파생 입찰에 배지를 달고 원본 id로 결과를 저장하며 수정·삭제는 막는다', () => {
  const page = readFileSync(new URL('../src/react-app/pages/AuctionSchedule.tsx', import.meta.url), 'utf8');
  assert.match(page, /임장 연동/);
  assert.equal(page.match(/setBidResult\(auctionScheduleSourceId\(entry\.id\)/g)?.length, 2);
  assert.match(page, /id: auctionScheduleSourceId\(priceEditorEntry\.id\)/);
  assert.match(page, /!isProjectionSelected && canManageAuctionSchedule/);
});
