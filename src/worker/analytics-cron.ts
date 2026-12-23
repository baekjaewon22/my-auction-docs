// 종합분석 통계 캐시 갱신 — daily/monthly cron + 백필 공통
// - user_monthly_stats: 직원별 월 집계
// - analytics_snapshots: 조직 단위 집계 (조직 평균, 비율제 평균 등)

import { analyticsSalesBucketSql, confirmedSalesSql, recognizedSalesDateSql, salesPeriodSql } from './lib/sales-recognition';
import { SALES_EVALUATION_EMPLOYEE_FILTER } from './lib/sales-evaluation-eligibility';

const KST_OFFSET = 9 * 60 * 60 * 1000;

function nowKST() {
  return new Date(Date.now() + KST_OFFSET);
}

function ymOf(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function shiftMonths(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return ymOf(d);
}

function monthRange(ym: string): { start: string; end: string } {
  const [y, m] = ym.split('-').map(Number);
  const start = `${ym}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const end = `${ym}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

// 직원 컨설턴트 필터링 — 종합분석에 표시되는 동일 조건
const JEONG_MINHO_ID = '2b6b3606-e425-4361-a115-9283cfef842f';
const CONSULTANT_FILTER = `
  u.role NOT IN ('master', 'ceo', 'cc_ref', 'accountant', 'accountant_asst', 'support', 'resigned')
  AND REPLACE(u.branch, ' ', '') != '본사관리'
  AND (u.department IS NULL OR u.department NOT IN ('명도팀', '지원팀'))
  AND u.id != ?
  AND u.login_type != 'freelancer-old'
`;

// ─────────────────────────────────────────────
// 단일 월 집계 — 모든 컨설턴트의 user_monthly_stats 갱신
// ─────────────────────────────────────────────
export async function aggregateMonth(env: any, ym: string): Promise<{ users: number }> {
  const db = env.DB as D1Database;
  const { start, end } = monthRange(ym);

  // 1) 컨설턴트 목록
  const usersRes = await db.prepare(`
    SELECT u.id FROM users u WHERE ${CONSULTANT_FILTER}
  `).bind(JEONG_MINHO_ID).all<{ id: string }>();
  const userIds = (usersRes.results || []).map((u) => u.id);
  if (userIds.length === 0) return { users: 0 };

  // 2) 매출 집계 (지정 기간 내, 본인 user_id 기준)
  const salesRes = await db.prepare(`
    SELECT user_id,
      ${analyticsSalesBucketSql('sales_records')} as effective_status,
      COUNT(*) as cnt, COALESCE(SUM(amount), 0) as total
    FROM sales_records
    WHERE ${salesPeriodSql('sales_records')}
      AND direction != 'expense'
      AND COALESCE(exclude_from_count, 0) = 0
    GROUP BY 1, 2
  `).bind(start, end, start, end).all<any>();
  const salesMap: Record<string, { confirmed: number; pending: number; refunded: number; sales_count: number; refund_count: number }> = {};
  (salesRes.results || []).forEach((r: any) => {
    const uid = r.user_id;
    if (!salesMap[uid]) salesMap[uid] = { confirmed: 0, pending: 0, refunded: 0, sales_count: 0, refund_count: 0 };
    salesMap[uid].sales_count += r.cnt;
    if (r.effective_status === 'confirmed') salesMap[uid].confirmed += r.total || 0;
    else if (r.effective_status === 'pending') salesMap[uid].pending += r.total || 0;
    else if (r.effective_status === 'refunded') {
      salesMap[uid].refunded += r.total || 0;
      salesMap[uid].refund_count += r.cnt;
    }
  });

  // 3) 활동 집계
  const actRes = await db.prepare(`
    SELECT user_id, activity_type, COUNT(*) as cnt
    FROM journal_entries
    WHERE target_date BETWEEN ? AND ?
      AND COALESCE(json_extract(data, '$.companion'), 0) != 1
    GROUP BY user_id, activity_type
  `).bind(start, end).all<any>();
  const actMap: Record<string, Record<string, number>> = {};
  (actRes.results || []).forEach((r: any) => {
    if (!actMap[r.user_id]) actMap[r.user_id] = {};
    actMap[r.user_id][r.activity_type] = r.cnt;
  });

  // 4) 낙찰 (bidWon=true)
  const winRes = await db.prepare(`
    SELECT user_id, COUNT(*) as cnt
    FROM journal_entries
    WHERE activity_type = '입찰' AND target_date BETWEEN ? AND ?
      AND (data LIKE '%"bidWon":true%' OR data LIKE '%"bidWon":1%')
    GROUP BY user_id
  `).bind(start, end).all<any>();
  const winMap: Record<string, number> = {};
  (winRes.results || []).forEach((r: any) => { winMap[r.user_id] = r.cnt; });

  // 5) 5% 편차
  const devRes = await db.prepare(`
    SELECT user_id, COUNT(*) as cnt
    FROM journal_entries
    WHERE activity_type = '입찰' AND target_date BETWEEN ? AND ?
      AND data LIKE '%deviationReason%'
    GROUP BY user_id
  `).bind(start, end).all<any>();
  const devMap: Record<string, number> = {};
  (devRes.results || []).forEach((r: any) => { devMap[r.user_id] = r.cnt; });

  // 6) DISTINCT 작성 일자 (journal_days)
  const jdRes = await db.prepare(`
    SELECT user_id, COUNT(DISTINCT target_date) as cnt
    FROM journal_entries
    WHERE target_date BETWEEN ? AND ?
      AND COALESCE(json_extract(data, '$.companion'), 0) != 1
    GROUP BY user_id
  `).bind(start, end).all<any>();
  const jdMap: Record<string, number> = {};
  (jdRes.results || []).forEach((r: any) => { jdMap[r.user_id] = r.cnt; });

  // 7) UPSERT (INSERT OR REPLACE)
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO user_monthly_stats
      (user_id, ym, sales_confirmed, sales_pending, sales_refunded, sales_count, refund_count,
       activity_jang, activity_brief, activity_bid, activity_other,
       bid_won_count, deviation_count, journal_days, last_updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);

  const batch = userIds.map((uid) => {
    const s = salesMap[uid] || { confirmed: 0, pending: 0, refunded: 0, sales_count: 0, refund_count: 0 };
    const a = actMap[uid] || {};
    const other = (a['미팅'] || 0) + (a['사무'] || 0) + (a['개인'] || 0);
    return stmt.bind(
      uid, ym,
      s.confirmed, s.pending, s.refunded, s.sales_count, s.refund_count,
      a['임장'] || 0, a['브리핑'] || 0, a['입찰'] || 0, other,
      winMap[uid] || 0, devMap[uid] || 0, jdMap[uid] || 0,
    );
  });
  await db.batch(batch);

  // 8) 조직 단위 스냅샷 — 평균 활동량, 비율제 평균 매출
  await aggregateOrgSnapshot(env, ym);

  return { users: userIds.length };
}

// ─────────────────────────────────────────────
// 조직 단위 스냅샷 (analytics_snapshots) 갱신
// ─────────────────────────────────────────────
export async function aggregateOrgSnapshot(env: any, ym: string): Promise<void> {
  const db = env.DB as D1Database;
  const { start, end } = monthRange(ym);

  // 평균 활동량 (모든 컨설턴트 — 조직 평균)
  const orgActRes = await db.prepare(`
    SELECT AVG(cnt) as avg_cnt FROM (
      SELECT u.id, COALESCE(SUM(
        CASE WHEN je.target_date BETWEEN ? AND ? AND COALESCE(json_extract(je.data, '$.companion'), 0) != 1 THEN 1 ELSE 0 END
      ), 0) as cnt
      FROM users u
      LEFT JOIN journal_entries je ON je.user_id = u.id
      WHERE ${CONSULTANT_FILTER}
      GROUP BY u.id
    )
  `).bind(start, end, JEONG_MINHO_ID).first<{ avg_cnt: number }>();
  const orgActAvg = orgActRes?.avg_cnt || 0;

  // 비율제 평균 매출 (전 지사)
  const flAvgRes = await db.prepare(`
    SELECT AVG(total) as avg_sales FROM (
      SELECT sr.user_id, SUM(sr.amount) as total
      FROM sales_records sr
      JOIN user_accounting ua ON ua.user_id = sr.user_id
      WHERE ${recognizedSalesDateSql('sr')} BETWEEN ? AND ?
        AND ${confirmedSalesSql('sr')}
        AND sr.direction != 'expense'
        AND COALESCE(sr.exclude_from_count, 0) = 0
        AND ua.pay_type = 'commission'
      GROUP BY sr.user_id
    )
  `).bind(start, end).first<{ avg_sales: number }>();
  const flAvg = flAvgRes?.avg_sales || 0;

  // 컨설턴트 수
  const cntRes = await db.prepare(`
    SELECT COUNT(*) as cnt FROM users u WHERE ${CONSULTANT_FILTER}
  `).bind(JEONG_MINHO_ID).first<{ cnt: number }>();
  const memberCount = cntRes?.cnt || 0;

  await db.batch([
    db.prepare(`INSERT OR REPLACE INTO analytics_snapshots (scope, scope_value, ym, metric, value, last_updated) VALUES ('org', '', ?, 'avg_activity', ?, datetime('now'))`).bind(ym, orgActAvg),
    db.prepare(`INSERT OR REPLACE INTO analytics_snapshots (scope, scope_value, ym, metric, value, last_updated) VALUES ('paytype', 'commission', ?, 'avg_sales', ?, datetime('now'))`).bind(ym, flAvg),
    db.prepare(`INSERT OR REPLACE INTO analytics_snapshots (scope, scope_value, ym, metric, value, last_updated) VALUES ('org', '', ?, 'member_count', ?, datetime('now'))`).bind(ym, memberCount),
  ]);
}

// ─────────────────────────────────────────────
// 일일 cron — 진행 중 달 + 직전 7일 영향 받는 달 갱신
// ─────────────────────────────────────────────
export async function runDailyAggregation(env: any): Promise<{ months: string[]; users: number }> {
  const today = nowKST();
  const curYM = ymOf(today);
  const months = new Set<string>([curYM]);

  // 직전 7일 동안 다른 달이 포함되면 그 달도 갱신 (예: 5/2일이면 4월도 갱신)
  for (let i = 1; i <= 7; i++) {
    const d = new Date(today.getTime() - i * 86400000);
    months.add(ymOf(d));
  }

  let totalUsers = 0;
  for (const ym of Array.from(months).sort()) {
    const r = await aggregateMonth(env, ym);
    totalUsers = r.users;
  }
  console.log(`[analytics-daily] aggregated ${months.size} months: ${Array.from(months).sort().join(', ')}`);
  return { months: Array.from(months).sort(), users: totalUsers };
}

// ─────────────────────────────────────────────
// 월간 cron — 직전 달 최종 확정 + sales_evaluations 자동 생성
// ─────────────────────────────────────────────
export async function runMonthlyAggregation(env: any): Promise<{ prevMonth: string; users: number; evaluations: number }> {
  const db = env.DB as D1Database;
  const today = nowKST();
  const curYM = ymOf(today);
  const prevYM = shiftMonths(curYM, -1);
  const prevPrevYM = shiftMonths(curYM, -2);

  // 1) 직전 달 user_monthly_stats 최종 확정
  const r = await aggregateMonth(env, prevYM);
  // 2) 직전 두 달도 한번 더 (back-dated 흡수)
  await aggregateMonth(env, prevPrevYM);

  // 3) sales_evaluations 자동 생성 — 직전 2개월 단위 평가 (예: 5/1 cron이면 3-4월 평가)
  // 평가 구간: prevPrevYM ~ prevYM (2개월)
  const period_start = `${prevPrevYM}-01`;
  const { end: period_end } = monthRange(prevYM);

  const usersRes = await db.prepare(`
    WITH period_sales AS (
      SELECT sr.user_id, COALESCE(SUM(sr.amount), 0) AS total_sales
      FROM sales_records sr
      WHERE ${recognizedSalesDateSql('sr')} BETWEEN ? AND ?
        AND ${confirmedSalesSql('sr')}
        AND sr.direction != 'expense'
        AND COALESCE(sr.exclude_from_count, 0) = 0
      GROUP BY sr.user_id
    ), latest_previous_period AS (
      SELECT user_id, MAX(period_start) AS period_start
      FROM sales_evaluations
      WHERE period_end < ?
      GROUP BY user_id
    ), previous_evaluations AS (
      SELECT evaluation.user_id, evaluation.consecutive_misses
      FROM sales_evaluations evaluation
      JOIN latest_previous_period latest
        ON latest.user_id = evaluation.user_id
       AND latest.period_start = evaluation.period_start
    )
    SELECT u.id,
      COALESCE(ua.standard_sales, 0) AS standard_sales,
      COALESCE(period_sales.total_sales, 0) AS total_sales,
      COALESCE(previous_evaluations.consecutive_misses, 0) AS previous_misses
    FROM users u
    LEFT JOIN user_accounting ua ON ua.user_id = u.id
    LEFT JOIN period_sales ON period_sales.user_id = u.id
    LEFT JOIN previous_evaluations ON previous_evaluations.user_id = u.id
    WHERE ${SALES_EVALUATION_EMPLOYEE_FILTER}
      AND COALESCE(ua.pay_type, 'salary') = 'salary'
      AND COALESCE(ua.standard_sales, 0) > 0
  `).bind(period_start, period_end, period_start, JEONG_MINHO_ID).all<{
    id: string;
    standard_sales: number;
    total_sales: number;
    previous_misses: number;
  }>();
  const fullTimers = usersRes.results || [];

  const evaluationStatements = fullTimers.map((u) => {
    const totalSales = Number(u.total_sales || 0);
    const metTarget = totalSales >= u.standard_sales ? 1 : 0;
    const consecutive = metTarget ? 0 : Number(u.previous_misses || 0) + 1;

    return db.prepare(`
      INSERT OR REPLACE INTO sales_evaluations
        (id, user_id, period_start, period_end, standard_sales, total_sales, met_target, consecutive_misses, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).bind(
      `eval-${u.id}-${period_start}`,
      u.id, period_start, period_end,
      u.standard_sales, totalSales, metTarget, consecutive,
    );
  });
  if (evaluationStatements.length > 0) await db.batch(evaluationStatements);
  const evalCount = evaluationStatements.length;

  console.log(`[analytics-monthly] prev month ${prevYM} aggregated, ${evalCount} evaluations created`);
  return { prevMonth: prevYM, users: r.users, evaluations: evalCount };
}

// ─────────────────────────────────────────────
// 백필 — 과거 N개월 한 번에 집계 (수동 실행)
// ─────────────────────────────────────────────
export async function backfillHistory(env: any, months: number = 24): Promise<{ months: string[]; users: number }> {
  const today = nowKST();
  const list: string[] = [];
  for (let i = 0; i < months; i++) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
    list.push(ymOf(d));
  }
  list.sort();
  let totalUsers = 0;
  for (const ym of list) {
    const r = await aggregateMonth(env, ym);
    totalUsers = r.users;
  }
  return { months: list, users: totalUsers };
}
