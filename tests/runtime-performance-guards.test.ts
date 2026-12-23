import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import Database from 'better-sqlite3';
import { ensureDatabaseTask } from '../src/worker/lib/ensure-once.ts';
import { ensureUserProfileSchema } from '../src/worker/lib/user-profile-schema.ts';
import { normalizeSalesBulkDeleteIds } from '../src/shared/sales-bulk-delete.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('DB별 스키마 보정은 동시 요청에도 한 번만 실행되고 실패 후 재시도된다', async () => {
  const db = {} as D1Database;
  let runs = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });

  const first = ensureDatabaseTask(db, 'schema-v1', async () => {
    runs += 1;
    await gate;
  });
  const second = ensureDatabaseTask(db, 'schema-v1', async () => { runs += 1; });
  assert.equal(first, second);
  assert.equal(runs, 1);
  release?.();
  await Promise.all([first, second]);
  await ensureDatabaseTask(db, 'schema-v1', async () => { runs += 1; });
  assert.equal(runs, 1);

  let attempts = 0;
  await assert.rejects(ensureDatabaseTask(db, 'retry-v1', async () => {
    attempts += 1;
    throw new Error('temporary');
  }));
  await ensureDatabaseTask(db, 'retry-v1', async () => { attempts += 1; });
  assert.equal(attempts, 2);
});

test('팝업 스키마 보정은 요청 시 기본 팝업 데이터를 삽입하지 않는다', () => {
  const popupRoute = read('../src/worker/routes/announcement-popups.ts');
  const schemaEnsure = popupRoute.slice(
    popupRoute.indexOf('async function ensurePopupSchema'),
    popupRoute.indexOf('function normalizeDateTime'),
  );
  assert.match(schemaEnsure, /ensureDatabaseTask\(db, 'announcement-popups-schema-v1'/);
  assert.doesNotMatch(schemaEnsure, /INSERT\s+(?:OR\s+IGNORE\s+)?INTO\s+announcement_popups/i);
});

test('캘린더와 영상제작 스키마 보정은 DB별 단일 실행 작업을 공유한다', () => {
  const calendar = read('../src/worker/routes/personal-calendar.ts');
  const videoProduction = read('../src/worker/lib/video-production-requests.ts');
  assert.match(calendar, /ensureDatabaseTask\(db, 'personal-calendar-schema-v1'/);
  assert.doesNotMatch(calendar, /preparedDatabases = new WeakSet/);
  assert.match(videoProduction, /ensureDatabaseTask\(db, 'video-production-request-schema-v1'/);
  assert.doesNotMatch(videoProduction, /preparedVideoProductionDatabases = new WeakSet/);
});

test('사용자 프로필 호환 열은 모든 라우트가 하나의 DB별 보정 작업을 공유한다', () => {
  const schema = read('../src/worker/lib/user-profile-schema.ts');
  assert.match(schema, /ensureDatabaseTask\(db, 'user-profile-schema-v2'/);
  assert.match(schema, /다른 Worker가 동시에 같은 열을 추가한 경우/);
  for (const path of [
    '../src/worker/routes/auth.ts',
    '../src/worker/routes/users.ts',
    '../src/worker/routes/report.ts',
    '../src/worker/routes/payroll.ts',
  ]) {
    const source = read(path);
    assert.match(source, /ensureUserProfileSchema/);
    assert.doesNotMatch(source, /PRAGMA table_info\(users\)/);
  }
});

test('사용자 프로필 스키마 보정은 동시 호출과 외부 Worker 열 추가 경합을 안전하게 처리한다', async () => {
  const names = new Set(['id']);
  let pragmaRuns = 0;
  let alterRuns = 0;
  const db = {
    prepare(sql: string) {
      return {
        async all() {
          pragmaRuns += 1;
          return { results: [...names].map((name) => ({ name })) };
        },
        async run() {
          alterRuns += 1;
          const name = /ADD COLUMN\s+(\w+)/i.exec(sql)?.[1];
          if (name) names.add(name);
          return {};
        },
      };
    },
  } as unknown as D1Database;

  await Promise.all([ensureUserProfileSchema(db), ensureUserProfileSchema(db)]);
  assert.equal(pragmaRuns, 1);
  assert.equal(alterRuns, 4);
  await ensureUserProfileSchema(db);
  assert.equal(pragmaRuns, 1);

  const racedNames = new Set(['id']);
  const racedDb = {
    prepare(sql: string) {
      return {
        async all() { return { results: [...racedNames].map((name) => ({ name })) }; },
        async run() {
          const name = /ADD COLUMN\s+(\w+)/i.exec(sql)?.[1];
          if (name) racedNames.add(name);
          throw new Error('duplicate column from another Worker');
        },
      };
    },
  } as unknown as D1Database;
  await ensureUserProfileSchema(racedDb);
  assert.deepEqual([...racedNames].sort(), ['id', 'myauction_id', 'myauction_pw', 'report_permission', 'resigned_at']);
});

test('개발자 설정·공지 PDF·지사 결재자 스키마도 DB별 단일 실행을 사용한다', () => {
  const expectations = [
    ['../src/worker/routes/developer-settings.ts', 'developer-settings-schema-v1'],
    ['../src/worker/lib/notice-pdfs.ts', 'notice-pdf-schema-v1'],
    ['../src/worker/lib/branch-approval-overrides.ts', 'branch-approval-overrides-schema-v1'],
  ] as const;
  for (const [path, taskKey] of expectations) {
    const source = read(path);
    assert.match(source, new RegExp(`ensureDatabaseTask\\(db, '${taskKey}'`));
  }
});

test('Slack 발송 로그 스키마는 알림 종류별로 DB당 한 번만 초기화한다', () => {
  const expectations = [
    ['../src/worker/lib/accounting-slack-checklist.ts', 'accounting-slack-log-schema-v1'],
    ['../src/worker/lib/expense-receipt-slack.ts', 'expense-receipt-slack-log-schema-v1'],
    ['../src/worker/lib/room-reservation-slack.ts', 'room-reservation-slack-log-schema-v1'],
    ['../src/worker/lib/eviction-quote-slack.ts', 'eviction-quote-slack-log-schema-v1'],
  ] as const;
  for (const [path, taskKey] of expectations) {
    const source = read(path);
    assert.match(source, new RegExp(`ensureDatabaseTask\\(db, '${taskKey}'`));
  }
});

test('웹푸시 설정 및 낙찰결과 알림 스키마는 DB당 한 번만 초기화한다', () => {
  const expectations = [
    ['../src/worker/lib/web-push-setup-reminders.ts', 'web-push-setup-reminder-schema-v1'],
    ['../src/worker/lib/auction-bid-result-reminders.ts', 'auction-bid-result-reminder-schema-v1'],
  ] as const;
  for (const [path, taskKey] of expectations) {
    const source = read(path);
    assert.match(source, new RegExp(`ensureDatabaseTask\\(db, '${taskKey}'`));
  }
});

test('PDF·고용형태·Drive OAuth 스키마도 DB당 한 번만 초기화한다', () => {
  const expectations = [
    ['../src/worker/lib/article-pdfs.ts', 'article-pdf-schema-v1'],
    ['../src/worker/lib/employment-conversion.ts', 'employment-type-history-schema-v1'],
    ['../src/worker/lib/drive-oauth-state.ts', 'drive-oauth-state-schema-v1'],
  ] as const;
  for (const [path, taskKey] of expectations) {
    const source = read(path);
    assert.match(source, new RegExp(`ensureDatabaseTask\\(db, '${taskKey}'`));
  }
});

test('낙찰 일정 조인은 external_id를 분해해 일정 기본키로 조회한다', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sales_records (id TEXT PRIMARY KEY, external_id TEXT);
    CREATE TABLE freelancer_auction_schedules (id TEXT PRIMARY KEY, data TEXT);
    INSERT INTO freelancer_auction_schedules VALUES ('one', 'first'), ('two', 'second');
    INSERT INTO sales_records VALUES
      ('sale-one', 'auction-schedule:one'),
      ('sale-two', 'auction_schedule:two'),
      ('sale-other', 'journal:one');
  `);
  const joinSql = `
    SELECT sr.id, winning_schedule.data
    FROM sales_records sr
    LEFT JOIN freelancer_auction_schedules winning_schedule
      ON winning_schedule.id = substr(sr.external_id, instr(sr.external_id, ':') + 1)
      AND (sr.external_id LIKE 'auction-schedule:%' OR sr.external_id LIKE 'auction_schedule:%')
    ORDER BY sr.id
  `;
  const rows = db.prepare(joinSql).all();
  assert.deepEqual(rows, [
    { id: 'sale-one', data: 'first' },
    { id: 'sale-other', data: null },
    { id: 'sale-two', data: 'second' },
  ]);
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${joinSql}`).all() as Array<{ detail: string }>;
  assert.ok(plan.some(({ detail }) => /SEARCH winning_schedule USING INDEX .*\(id=\?\).*LEFT-JOIN/i.test(detail)), plan.map((row) => row.detail).join('\n'));
  db.close();
});

test('대시보드와 활동 매출 조회는 기간을 제한하고 중복 임장 API는 한 번만 호출한다', () => {
  const dashboard = read('../src/react-app/pages/Dashboard.tsx');
  const salesPage = read('../src/react-app/pages/Sales.tsx');
  const salesRoute = read('../src/worker/routes/sales.ts');
  const migration = read('../d1/migrate-performance-indexes.sql');

  assert.doesNotMatch(dashboard, /api\.sales\.list\(\{\}\)/);
  assert.match(dashboard, /month: dashboardSalesFromMonth, month_end: dashboardSalesToMonth/);
  assert.equal((dashboard.match(/api\.journal\.duplicateInspections\(/g) || []).length, 1);
  assert.match(dashboard, /api\.journal\.dismissedAlerts\(\)\.catch[\s\S]*Promise\.all\(promises\)/);
  assert.match(salesPage, /month: activityFromMonth,[\s\S]*month_end: activityToMonth/);
  assert.match(salesRoute, /winning_schedule\.id = substr\(sr\.external_id, instr\(sr\.external_id, ':'\) \+ 1\)/);
  assert.match(migration, /idx_sales_records_contract_date_created_at/);
  assert.match(migration, /idx_sales_records_deposit_date_created_at/);
  assert.match(migration, /idx_sales_records_card_deposit_date_created_at/);
});

test('지연 로딩과 조회 기간 제한으로 초기 화면 및 일지 스캔 범위를 줄인다', () => {
  const app = read('../src/react-app/App.tsx');
  const vite = read('../vite.config.ts');
  const gate = read('../src/react-app/components/AuctionBidResultGate.tsx');
  const auctionRoute = read('../src/worker/routes/auction-schedule.ts');
  const journalRoute = read('../src/worker/routes/journal.ts');
  const statistics = read('../src/react-app/pages/Statistics.tsx');
  const journalPage = read('../src/react-app/pages/Journal.tsx');
  const salesPage = read('../src/react-app/pages/Sales.tsx');

  assert.match(app, /const Sales = lazy\(\(\) => import\('\.\/pages\/Sales'\)\)/);
  assert.match(app, /const Payroll = lazy\(\(\) => import\('\.\/pages\/Payroll'\)\)/);
  assert.match(app, /<Suspense fallback=/);
  assert.match(vite, /react-vendor/);
  assert.match(gate, /document\.visibilityState === 'visible'/);
  assert.match(gate, /5 \* 60_000/);
  assert.match(auctionRoute, /s\.target_date BETWEEN date\('now', '\+9 hours', '-14 days'\) AND date\('now', '\+9 hours'\)/);
  assert.match(journalRoute, /const from = c\.req\.query\('from'\)/);
  assert.match(journalRoute, /j\.target_date >= \?/);
  assert.doesNotMatch(statistics, /journal\.list\(\{ range: 'all' \}\)/);
  assert.doesNotMatch(journalPage, /params = \{ range: 'all' \}/);
  assert.doesNotMatch(salesPage, /journal\.list\(\{ range: 'all' \}\)/);
});

test('임장 입찰일 표현식 인덱스는 개인 캘린더 기간 조회에 사용된다', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE freelancer_auction_schedules (
      id TEXT PRIMARY KEY,
      activity_type TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE INDEX idx_freelancer_schedules_inspection_bid_date
      ON freelancer_auction_schedules(json_extract(data, '$.bidDate'))
      WHERE activity_type = '임장';
  `);
  const plan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT id
    FROM freelancer_auction_schedules
    WHERE activity_type = '임장'
      AND json_extract(data, '$.bidDate') BETWEEN ? AND ?
  `).all('2026-12-01', '2026-12-31') as Array<{ detail: string }>;
  assert.ok(
    plan.some(({ detail }) => /idx_freelancer_schedules_inspection_bid_date.*<expr>>\? AND <expr><\?/i.test(detail)),
    plan.map((row) => row.detail).join('\n'),
  );
  db.close();
});

test('매출 초기 조회는 병렬 실행하고 소규모 N+1 조회는 일괄 조회한다', () => {
  const salesPage = read('../src/react-app/pages/Sales.tsx');
  const leaveRoute = read('../src/worker/routes/leave.ts');
  const signaturesRoute = read('../src/worker/routes/signatures.ts');
  const reportRoute = read('../src/worker/routes/report.ts');

  assert.match(salesPage, /const \[salesRes, memoRes, depositRes, memberRes, rankingRes\] = await Promise\.all\(/);
  assert.match(salesPage, /useDeferredValue\(searchQuery\)/);
  assert.match(leaveRoute, /WHERE approved = 1 AND id IN \(\$\{chain\.map\(\(\) => '\?'\)\.join\(','\)\}\)/);
  assert.match(signaturesRoute, /WHERE id IN \(\$\{approverIds\.map\(\(\) => '\?'\)\.join\(','\)\}\)/);
  assert.match(signaturesRoute, /await db\.batch\(inserts\)/);
  assert.match(reportRoute, /WHERE job_id IN \(\$\{completedJobs\.map\(\(\) => '\?'\)\.join\(','\)\}\)/);
});

test('매출 일괄 삭제 입력은 빈 값과 중복을 제거하고 최대 건수를 제한한다', () => {
  assert.deepEqual(normalizeSalesBulkDeleteIds([' one ', 'one', '', null, 'two']), ['one', 'two']);
  assert.deepEqual(normalizeSalesBulkDeleteIds(['one', 'two', 'three'], 2), ['one', 'two']);
  assert.deepEqual(normalizeSalesBulkDeleteIds('one'), []);
});

test('월간 매출 평가는 사용자별 반복 조회 대신 집계 CTE와 단일 batch를 사용한다', () => {
  const analyticsCron = read('../src/worker/analytics-cron.ts');
  const monthlyStart = analyticsCron.indexOf('export async function runMonthlyAggregation');
  const monthlyEnd = analyticsCron.indexOf('// ─────────────────────────────────────────────\n// 백필', monthlyStart);
  const monthlySource = analyticsCron.slice(monthlyStart, monthlyEnd);

  assert.match(monthlySource, /WITH period_sales AS/);
  assert.match(monthlySource, /latest_previous_period AS/);
  assert.match(monthlySource, /LEFT JOIN previous_evaluations/);
  assert.match(monthlySource, /await db\.batch\(evaluationStatements\)/);
  assert.doesNotMatch(monthlySource, /for \(const u of fullTimers\)/);
});

test('marketing hero images use optimized WebP assets', () => {
  const dashboard = read('../src/react-app/components/MarketingBriefingDashboard.tsx');
  const styles = read('../src/react-app/index.css');
  const assets = [
    ['../market_header.webp', '../market_header.png'],
    ['../crm+logo.webp', '../crm+logo.png'],
    ['../src/react-app/assets/mentionhead.webp', '../src/react-app/assets/mentionhead.png'],
  ] as const;

  assert.match(dashboard, /market_header\.webp/);
  assert.match(dashboard, /crm\+logo\.webp/);
  assert.match(styles, /mentionhead\.webp/);

  for (const [optimized, original] of assets) {
    const optimizedSize = statSync(new URL(optimized, import.meta.url)).size;
    const originalSize = statSync(new URL(original, import.meta.url)).size;
    assert.ok(optimizedSize < originalSize / 4, `${optimized} should be at least 75% smaller`);
  }
});

test('production build removes the generated dev secret file from deploy artifacts', () => {
  const viteConfig = read('../vite.config.ts');
  assert.match(viteConfig, /name:\s*["']remove-generated-dev-vars["']/);
  assert.match(viteConfig, /resolve\(["']dist\/my_auction_docs\/\.dev\.vars["']\)/);
  assert.match(viteConfig, /existsSync\(generatedDevVars\).*rmSync\(generatedDevVars\)/s);
});

test('알림톡·카드·경매 참조 스키마 보정도 DB별 한 번만 실행한다', () => {
  const expectations = [
    ['../src/worker/alimtalk.ts', 'alimtalk-log-schema-v1'],
    ['../src/worker/routes/card.ts', 'card-transaction-columns-v1'],
    ['../src/worker/routes/auction-reference.ts', 'auction-reference-schema-v1'],
  ] as const;
  for (const [path, taskKey] of expectations) {
    const source = read(path);
    assert.match(source, new RegExp(`ensureDatabaseTask\\(db, '${taskKey}'`));
  }
});

test('past payroll auto-lock skips incomplete draft saves', () => {
  const payroll = read('../src/worker/routes/payroll.ts');
  const start = payroll.indexOf('export async function lockPaidPayrollSaves');
  const end = payroll.indexOf('// GET /api/payroll/internal-memo', start);
  const source = payroll.slice(start, end);
  assert.match(source, /SELECT id, period, data FROM payroll_saves WHERE locked = 0/);
  assert.match(source, /saved\.payroll_snapshot\?\.response/);
});
