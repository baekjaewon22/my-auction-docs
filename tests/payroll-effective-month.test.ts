import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { ensurePayTypeHistoryTable, getPayTypeSnapshotForMonth } from '../src/worker/lib/pay-type-history.ts';
import {
  classifyPayrollSavesFromMonth,
  payrollPeriodToYearMonth,
} from '../src/shared/payroll-effective-month.ts';

test('한글 급여정산 기간을 YYYY-MM으로 변환한다', () => {
  assert.equal(payrollPeriodToYearMonth('2026년 7월'), '2026-07');
  assert.equal(payrollPeriodToYearMonth('2026년 12월'), '2026-12');
  assert.equal(payrollPeriodToYearMonth('2026-07'), '2026-07');
  assert.equal(payrollPeriodToYearMonth('2026년 13월'), null);
});

test('적용월 이후 정산을 확정 여부에 따라 분리한다', () => {
  const result = classifyPayrollSavesFromMonth([
    { period: '2026년 6월', locked: 1 },
    { period: '2026년 7월', locked: 0 },
    { period: '2026년 8월', locked: 1 },
  ], '2026-07');

  assert.deepEqual(result.recalculable, ['2026년 7월']);
  assert.deepEqual(result.locked, ['2026년 8월']);
});

test('김성환 사례처럼 과거 확정월은 유지하고 7월 미확정 정산만 재계산한다', () => {
  const result = classifyPayrollSavesFromMonth([
    { period: '2026년 2월', locked: 1 },
    { period: '2026년 3월', locked: 1 },
    { period: '2026년 6월', locked: 0 },
    { period: '2026년 7월', locked: 0 },
  ], '2026-07');

  assert.deepEqual(result.locked, []);
  assert.deepEqual(result.recalculable, ['2026년 7월']);
});

test('세후 설정은 적용월부터 반영되고 후속 세전 설정에서 해제된다', async (t) => {
  const sqlite = new Database(':memory:');
  t.after(() => sqlite.close());
  const db = {
    prepare(sql: string) {
      let parameters: unknown[] = [];
      return {
        bind(...values: unknown[]) { parameters = values; return this; },
        async run() { return sqlite.prepare(sql).run(...parameters); },
        async all() { return { results: sqlite.prepare(sql).all(...parameters) }; },
        async first() { return sqlite.prepare(sql).get(...parameters) ?? null; },
      };
    },
  } as unknown as D1Database;
  await ensurePayTypeHistoryTable(db);
  // 기존 데이터베이스에서 처음 조회할 때 열이 자동 추가되는 경로를 검증한다.
  sqlite.exec('ALTER TABLE user_pay_type_history DROP COLUMN net_salary');
  assert.equal((await getPayTypeSnapshotForMonth(db, 'u1', '2026-10')).net_salary, null);
  sqlite.exec(`
    INSERT INTO user_pay_type_history (id, user_id, effective_month, pay_type, salary, net_salary) VALUES
      ('a', 'u1', '2026-10', 'salary', 3450000, 4000000),
      ('b', 'u1', '2026-11', 'salary', 3450000, NULL),
      ('c', 'u1', '2026-12', 'salary', 3450000, 0)
  `);
  assert.equal((await getPayTypeSnapshotForMonth(db, 'u1', '2026-09')).net_salary, null);
  assert.equal((await getPayTypeSnapshotForMonth(db, 'u1', '2026-11')).net_salary, 4_000_000);
  assert.equal((await getPayTypeSnapshotForMonth(db, 'u1', '2026-12')).net_salary, null);
});
