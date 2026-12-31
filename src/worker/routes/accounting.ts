import { Hono } from 'hono';
import type { AuthEnv } from '../types';
import { resolveSalesAttributionBranch } from '../lib/sales-attribution';
import { authMiddleware, requireRole } from '../middleware/auth';
import { branchAliases, isRestrictedAccountingBranch, normalizeBranchName, sameBranchName } from '../lib/branchAliases';
import { confirmedSalesSql, pendingCardSettlementSql, recognizedSalesDateSql } from '../lib/sales-recognition';
import { currentKstMonth, ensureNetSalaryColumn, ensurePayTypeHistoryTable, getPayTypeSnapshotForMonth, normalizeYearMonth } from '../lib/pay-type-history';
import { classifyPayrollSavesFromMonth } from '../../shared/payroll-effective-month';
import { SALES_EVALUATION_EMPLOYEE_FILTER, SALES_EVALUATION_EXCLUDED_USER_ID } from '../lib/sales-evaluation-eligibility';
import { calculateVideoProductionNet, calculateVideoProductionWithholding } from '../../shared/video-production.ts';
import { ensureVideoProductionRequestTable } from '../lib/video-production-requests';
import { ensureDatabaseTask } from '../lib/ensure-once';

const accounting = new Hono<AuthEnv>();
accounting.use('*', authMiddleware);

// 총무 역할 체크 헬퍼
// cc_ref 제외 (회계 열람 제한)
const ACCOUNTING_ROLES = ['master', 'ceo', 'accountant', 'accountant_asst'] as const;
const PROFIT_LOSS_EXTRA_USER_IDS = ['2b6b3606-e425-4361-a115-9283cfef842f'];
const LABOR_COST_EXTRA_USER_IDS = ['2b6b3606-e425-4361-a115-9283cfef842f'];
const ACCOUNTING_ALERT_EXTRA_USER_IDS = ['2b6b3606-e425-4361-a115-9283cfef842f']; // 정민호
const NO_LOCKED_PAYROLL_MONTH_SQL = `NOT EXISTS (
  SELECT 1
  FROM payroll_saves destination_payroll
  WHERE destination_payroll.user_id = ?
    AND destination_payroll.locked = 1
    AND destination_payroll.period IN (?, ?)
)`;

function payrollPeriodLabel(month: string): string {
  const [year, monthText] = month.split('-');
  return `${Number(year)}년 ${Number(monthText)}월`;
}

function dateMonth(value: unknown): string {
  const month = String(value || '').trim().slice(0, 7);
  return /^\d{4}-\d{2}$/.test(month) ? month : '';
}

async function lockedPayrollPeriodForMonth(
  db: D1Database,
  userId: string,
  month: string,
): Promise<string> {
  if (!month) return '';
  const row = await db.prepare(`
    SELECT period
    FROM payroll_saves
    WHERE user_id = ? AND locked = 1 AND period IN (?, ?)
    ORDER BY period
    LIMIT 1
  `).bind(userId, month, payrollPeriodLabel(month)).first<{ period: string }>().catch(() => null);
  return String(row?.period || '');
}

const CARD_SETTLEMENT_KEYWORDS = [
  '카드', '헥토', '파이낸셜', '나이스', 'nice', '토스', 'toss', '이니시스', 'kg', 'kcp',
  '페이', 'pay', '스마트로', 'ksnet', '다날', '페이먼츠', 'pg',
];

// GET /api/accounting/session2/reports - 확정 저장된 session2 원천/분류/원장 출력 조회
function reportBranchPatterns(branch: string) {
  return branchAliases(branch);
}

function pushReportBranchWhere(where: string[], binds: any[], column: string, branch: string) {
  const patterns = reportBranchPatterns(branch);
  if (!patterns.length) return;
  where.push(`(${patterns.map(() => `REPLACE(${column}, ' ', '') LIKE ?`).join(' OR ')})`);
  patterns.forEach((pattern) => binds.push(`%${pattern}%`));
}

function isRestrictedBranchForAsst(branch: unknown): boolean {
  return isRestrictedAccountingBranch(branch);
}

function getScopedAccountingReportBranch(user: any, requestedBranch: string): string | null {
  if (user?.role === 'accountant_asst') {
    const assignedBranch = String(user?.branch || '').trim();
    if (!assignedBranch || isRestrictedBranchForAsst(assignedBranch)) return null;
    return normalizeBranchName(assignedBranch);
  }
  if (PROFIT_LOSS_EXTRA_USER_IDS.includes(String(user?.sub || ''))) return normalizeBranchName(user?.branch);
  return requestedBranch;
}

function getCompletedPreviousMonthKst(): string {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  kst.setUTCDate(1);
  kst.setUTCMonth(kst.getUTCMonth() - 1);
  return `${kst.getUTCFullYear()}-${String(kst.getUTCMonth() + 1).padStart(2, '0')}`;
}

function pickDefaultReportMonth(availableMonths: string[]): string {
  const completedPreviousMonth = getCompletedPreviousMonthKst();
  return availableMonths.find((item) => item <= completedPreviousMonth) || availableMonths[0] || '';
}

function canAccessProfitLossReport(user: any) {
  if (user?.role === 'accountant_asst') {
    return !!String(user?.branch || '').trim() && !isRestrictedBranchForAsst(user?.branch);
  }
  return user?.role === 'master'
    || user?.role === 'ceo'
    || user?.role === 'accountant'
    || PROFIT_LOSS_EXTRA_USER_IDS.includes(String(user?.sub || ''));
}

function canAccessForecastReport(user: any) {
  return user?.role === 'master'
    || user?.role === 'ceo'
    || user?.role === 'accountant'
    || PROFIT_LOSS_EXTRA_USER_IDS.includes(String(user?.sub || ''));
}

function canEditProfitLossForecast(user: any) {
  return user?.role === 'master' || user?.role === 'accountant';
}

function canAccessLaborCostReport(user: any) {
  return user?.role === 'master'
    || user?.role === 'ceo'
    || user?.role === 'accountant'
    || user?.role === 'accountant_asst'
    || LABOR_COST_EXTRA_USER_IDS.includes(String(user?.sub || ''));
}

function compactAccountingText(value: unknown): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function matchAccountingText(row: any): string {
  return [
    row.category,
    row.item,
    row.memo,
    row.description,
    row.merchant_name,
  ].map(compactAccountingText).join(' ');
}

function makeProfitLossLine(label: string) {
  return { label, count: 0, amount: 0, average: 0, corporate: 0, other: 0, note: '' };
}

function addProfitLossLine(map: Map<string, any>, label: string, amount: number, note = '') {
  const line = map.get(label) || makeProfitLossLine(label);
  line.count += 1;
  line.amount += amount;
  line.corporate += amount;
  line.average = line.count ? Math.round(line.amount / line.count) : 0;
  if (note && !line.note.includes(note)) {
    line.note = [line.note, note].filter(Boolean).join(' / ');
  }
  map.set(label, line);
}

function addProfitLossSummaryLine(map: Map<string, any>, label: string, row: any, amount: number) {
  const key = compactAccountingText(label) || '기타';
  const line = map.get(key) || {
    label: key,
    category: compactAccountingText(row.category),
    item: compactAccountingText(row.item),
    count: 0,
    amount: 0,
  };
  line.count += 1;
  line.amount += amount;
  if (!line.category && row.category) line.category = compactAccountingText(row.category);
  if (!line.item && row.item) line.item = compactAccountingText(row.item);
  map.set(key, line);
}

function addProfitLossBranchLine(map: Map<string, any>, row: any, kind: 'income' | 'expense', amount: number) {
  const branch = compactAccountingText(row.branch) || '미지정';
  const line = map.get(branch) || { branch, income: 0, expense: 0, profit: 0 };
  if (kind === 'income') line.income += amount;
  else line.expense += amount;
  line.profit = line.income - line.expense;
  map.set(branch, line);
}

function classifyProfitLossIncome(row: any): string {
  const text = matchAccountingText(row);
  if (/낙찰|수수료/.test(text)) return '낙찰수수료';
  if (/매수.*신청|신청.*대리/.test(text)) return '매수신청대리';
  if (/현장.*분석/.test(text)) return '현장분석계약';
  if (/권리.*의뢰/.test(text)) return '권리분석의뢰';
  if (/권리.*완료/.test(text)) return '권리분석완료';
  if (/중개|NPL/i.test(text)) return '중개 수수료(NPL)';
  if (/컨설|계약/.test(text)) return '컨설팅계약';
  return '기타 수입';
}

function classifyProfitLossExpense(row: any): { section: string; label: string; note?: string } {
  const text = matchAccountingText(row);
  if (/실적|급여|인건비|포상|직원/.test(text)) return { section: 'A. 인건비,세금', label: '컨설턴트 실적급여' };
  if (/부가세|vat/i.test(text)) return { section: 'A. 인건비,세금', label: '부가세', note: '법인매출의 10%' };
  if (/소득세|원천|사업소득/.test(text)) return { section: 'A. 인건비,세금', label: '소득세', note: '사업소득세' };
  if (/매수.*신청|신청.*대리/.test(text)) return { section: 'A. 인건비,세금', label: '매수신청대리' };
  if (/임대|월세|렌트비/.test(text)) return { section: 'B. 사무실관련', label: '임대료' };
  if (/관리비/.test(text)) return { section: 'B. 사무실관련', label: '관리비' };
  if (/통신|인터넷|전화|LG/i.test(text)) return { section: 'C. 통신료', label: 'LG인터넷전화', note: '유선전화, 인터넷' };
  if (/네이버|naver/i.test(text)) return { section: 'E. 영업비', label: '키워드광고 -네이버' };
  if (/다음|카카오|daum|kakao/i.test(text)) return { section: 'E. 영업비', label: '키워드광고 -다음' };
  if (/구글|google/i.test(text)) return { section: 'E. 영업비', label: '키워드광고 -구글' };
  if (/애플|apple/i.test(text)) return { section: 'E. 영업비', label: '키워드광고 -애플' };
  if (/DM|우편요금지원/.test(text)) return { section: 'E. 영업비', label: 'DM 우편요금지원' };
  if (/지지옥션/.test(text)) return { section: 'E. 영업비', label: '지지옥션연장결제' };
  if (/광고|키워드/.test(text)) return { section: 'E. 영업비', label: '키워드광고 -기타' };
  if (/복사|프린터|렌탈/.test(text)) return { section: 'F. 기타 고정비', label: '복사기,프린터렌탈' };
  if (/식대|식비|식사/.test(text)) return { section: 'F. 기타 고정비', label: '식대' };
  if (/정수기/.test(text)) return { section: 'F. 기타 고정비', label: '정수기렌탈' };
  if (/A4|용지/.test(text)) return { section: 'F. 기타 고정비', label: 'A4용지' };
  if (/비품|문구|명함|녹차/.test(text)) return { section: 'G. 기타 잡비', label: '비품', note: '문구류,녹차,비품,명함인쇄 등' };
  if (/우편|등기|반송/.test(text)) return { section: 'G. 기타 잡비', label: '등기우편 등 기타비용', note: '등기우편' };
  if (/사무기기|기기/.test(text)) return { section: 'G. 기타 잡비', label: '사무기기' };
  return { section: 'G. 기타 잡비', label: compactAccountingText(row.item || row.category) || '기타 잡비' };
}

function buildProfitLossStatement(rows: any[], month: string, branch: string | null) {
  const incomeOrder = ['컨설팅계약', '현장분석계약', '권리분석의뢰', '권리분석완료', '낙찰수수료', '매수신청대리', '중개 수수료(NPL)', '기타 수입'];
  const sectionOrder = ['A. 인건비,세금', 'B. 사무실관련', 'C. 통신료', 'E. 영업비', 'F. 기타 고정비', 'G. 기타 잡비'];
  const defaultExpenseLines: Record<string, string[]> = {
    'A. 인건비,세금': ['컨설턴트 실적급여', '부가세', '소득세', '매수신청대리'],
    'B. 사무실관련': ['임대료', '관리비'],
    'C. 통신료': ['LG인터넷전화'],
    'E. 영업비': ['키워드광고 -네이버', '키워드광고 -다음', '키워드광고 -구글', '키워드광고 -애플', 'DM 우편요금지원', '지지옥션연장결제'],
    'F. 기타 고정비': ['복사기,프린터렌탈', '식대', '정수기렌탈', 'A4용지'],
    'G. 기타 잡비': ['비품', '등기우편 등 기타비용', '사무기기'],
  };
  const incomeMap = new Map<string, any>();
  const expenseMaps = new Map<string, Map<string, any>>();
  const expenseCategoryMap = new Map<string, any>();
  const branchSummaryMap = new Map<string, any>();
  incomeOrder.forEach((label) => incomeMap.set(label, makeProfitLossLine(label)));
  sectionOrder.forEach((section) => {
    const map = new Map<string, any>();
    (defaultExpenseLines[section] || []).forEach((label) => map.set(label, makeProfitLossLine(label)));
    expenseMaps.set(section, map);
  });

  for (const row of rows) {
    const amount = Math.abs(Number(row.amount || 0));
    if (!amount) continue;
    if (row.ledger_type === 'expense_refund') {
      const expense = classifyProfitLossExpense(row);
      const map = expenseMaps.get(expense.section) || new Map<string, any>();
      addProfitLossLine(map, expense.label, -amount, expense.note || '');
      expenseMaps.set(expense.section, map);
      addProfitLossSummaryLine(expenseCategoryMap, expense.section.startsWith('G.') ? '기타 잡비' : expense.label, row, -amount);
      addProfitLossBranchLine(branchSummaryMap, row, 'expense', -amount);
      continue;
    }
    const isIncome = row.ledger_type === 'sales' || row.direction === 'income';
    if (isIncome) {
      addProfitLossLine(incomeMap, classifyProfitLossIncome(row), amount, compactAccountingText(row.memo || row.description));
      addProfitLossBranchLine(branchSummaryMap, row, 'income', amount);
    } else {
      const expense = classifyProfitLossExpense(row);
      const map = expenseMaps.get(expense.section) || new Map<string, any>();
      addProfitLossLine(map, expense.label, amount, expense.note || compactAccountingText(row.description || row.memo));
      expenseMaps.set(expense.section, map);
      addProfitLossSummaryLine(expenseCategoryMap, expense.section.startsWith('G.') ? '기타 잡비' : expense.label, row, amount);
      addProfitLossBranchLine(branchSummaryMap, row, 'expense', amount);
    }
  }

  const incomeRows = incomeOrder.map((label) => incomeMap.get(label) || makeProfitLossLine(label));
  const incomeTotal = incomeRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const expenseSections = sectionOrder.map((section) => {
    let lines = Array.from((expenseMaps.get(section) || new Map()).values());
    const total = lines.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    if (section.startsWith('G.')) {
      const miscLine = makeProfitLossLine('기타 잡비');
      miscLine.count = lines.reduce((sum, row) => sum + Number(row.count || 0), 0);
      miscLine.amount = total;
      miscLine.corporate = total;
      miscLine.average = miscLine.count ? Math.round(total / miscLine.count) : 0;
      miscLine.note = '기타 잡비 합계';
      lines = [miscLine];
    }
    return {
      title: section,
      total,
      rows: lines,
    };
  });
  const expenseTotal = expenseSections.reduce((sum, section) => sum + Number(section.total || 0), 0);
  const laborTotal = Number(expenseSections.find((section) => section.title.startsWith('A.'))?.total || 0);
  const profit = incomeTotal - expenseTotal;
  const expenseCategorySummary = Array.from(expenseCategoryMap.values())
    .filter((row) => Number(row.amount || 0) !== 0)
    .sort((a, b) => Math.abs(Number(b.amount || 0)) - Math.abs(Number(a.amount || 0)));
  const branchSummary = Array.from(branchSummaryMap.values())
    .filter((row) => Number(row.income || 0) || Number(row.expense || 0))
    .sort((a, b) => String(a.branch || '').localeCompare(String(b.branch || ''), 'ko'));
  return {
    month,
    branch: branch || '전체',
    title: `${month || '전체'} ${branch || '전체'} 손익결산`,
    incomeRows,
    incomeTotal,
    branchSummary,
    expenseSections,
    expenseCategorySummary,
    expenseTotal,
    nonLaborExpenseTotal: expenseTotal - laborTotal,
    profit,
    finalProfit: profit,
  };
}

function payrollPeriodLabels(month: string): string[] {
  const match = month.match(/^(\d{4})-(\d{2})$/);
  if (!match) return [month];
  const year = match[1];
  const monthNumber = Number(match[2]);
  return Array.from(new Set([
    month,
    `${year}년 ${monthNumber}월`,
    `${year}년 ${String(monthNumber).padStart(2, '0')}월`,
  ]));
}

function payrollMoney(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Number(String(value || '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function payrollSettlementMoney(value: number, month: string): number {
  return /^\d{4}-\d{2}$/.test(month) && month >= '2026-06'
    ? Math.trunc((Number(value) || 0) / 10) * 10
    : Math.round(Number(value) || 0);
}

function payrollSaveAdjustmentAmount(rawData: unknown): number {
  if (!rawData) return 0;
  try {
    const data = typeof rawData === 'string' ? JSON.parse(rawData) : rawData as any;
    const extraPay = payrollMoney(data?.extraPay);
    const extraDeduction = payrollMoney(data?.extraDeduction);
    const commExtras = Array.isArray(data?.commExtras)
      ? data.commExtras.reduce((sum: number, item: any) => sum + payrollMoney(item?.amount), 0)
      : 0;
    const commDeductions = Array.isArray(data?.commDeductions)
      ? data.commDeductions.reduce((sum: number, item: any) => sum + payrollMoney(item?.amount), 0)
      : 0;
    return extraPay + commExtras - extraDeduction - commDeductions;
  } catch {
    return 0;
  }
}

async function payrollLaborRowsForProfitLoss(db: D1Database, month: string, branch: string | null) {
  if (!/^\d{4}-\d{2}$/.test(month)) return [];
  const labels = payrollPeriodLabels(month);
  while (labels.length < 3) labels.push(labels[0] || month);
  const where = [
    `COALESCE(u.approved, 1) = 1`,
    `COALESCE(u.role, '') != 'resigned'`,
    `COALESCE(ua.pay_type, 'salary') = 'salary'`,
    `(COALESCE(ua.salary, 0) > 0 OR COALESCE(ua.position_allowance, 0) > 0 OR ps.data IS NOT NULL)`,
  ];
  const binds: any[] = [...labels.slice(0, 3)];
  if (branch) pushReportBranchWhere(where, binds, 'u.branch', branch);
  const result = await db.prepare(`
    SELECT
      u.id AS user_id,
      u.name AS user_name,
      u.branch,
      COALESCE(ua.salary, 0) AS salary,
      COALESCE(ua.position_allowance, 0) AS position_allowance,
      ps.data AS save_data
    FROM users u
    JOIN user_accounting ua ON ua.user_id = u.id
    LEFT JOIN payroll_saves ps ON ps.user_id = u.id AND ps.period IN (?, ?, ?)
    WHERE ${where.join(' AND ')}
    ORDER BY u.branch ASC, u.name ASC
  `).bind(...binds).all<any>();
  const seen = new Set<string>();
  return (result.results || []).flatMap((row: any) => {
    if (seen.has(row.user_id)) return [];
    seen.add(row.user_id);
    const basePay = Number(row.salary || 0) + Number(row.position_allowance || 0);
    const adjustment = payrollSaveAdjustmentAmount(row.save_data);
    const amount = payrollSettlementMoney(basePay + adjustment, month);
    if (!amount) return [];
    return [{
      id: `payroll:${month}:${row.user_id}`,
      ledger_type: 'expense',
      entry_date: `${month}-01`,
      branch: compactAccountingText(row.branch) || '미지정',
      owner_name: compactAccountingText(row.user_name),
      category: '인건비',
      item: '직원급여',
      amount,
      direction: 'expense',
      memo: adjustment ? `급여정산 조정 ${adjustment.toLocaleString('ko-KR')}원 포함` : '급여정산 기본급/직급수당',
      source_type: 'payroll',
      transaction_at: `${month}-01`,
      merchant_name: compactAccountingText(row.user_name),
      description: `급여정산 ${month}`,
      card_last4: '',
      ledger_policy: '급여정산',
      duplicate_status: 'unique',
    }];
  });
}

function accountingMonthEndDate(month: string): string {
  const match = month.match(/^(\d{4})-(\d{2})$/);
  if (!match) return month;
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  const lastDay = new Date(year, monthNumber, 0).getDate();
  return `${month}-${String(lastDay).padStart(2, '0')}`;
}

async function videoProductionReportMonths(db: D1Database, branch: string | null) {
  await ensureVideoProductionRequestTable(db);
  const where = [
    `vpr.status = 'confirmed'`,
    `COALESCE(vpr.result_received_date, '') <> ''`,
  ];
  const binds: any[] = [];
  if (branch) pushReportBranchWhere(where, binds, `COALESCE(u.branch, '')`, branch);
  const result = await db.prepare(`
    SELECT DISTINCT substr(vpr.result_received_date, 1, 7) AS month
    FROM video_production_requests vpr
    LEFT JOIN users u ON u.id = vpr.assignee_user_id
    WHERE ${where.join(' AND ')}
    ORDER BY month DESC
    LIMIT 36
  `).bind(...binds).all<{ month: string }>();
  return (result.results || []).map((row) => row.month).filter(Boolean);
}

async function videoProductionLaborRowsForAccounting(db: D1Database, month: string, branch: string | null) {
  if (!/^\d{4}-\d{2}$/.test(month)) return [];
  await ensureVideoProductionRequestTable(db);
  const monthStart = `${month}-01`;
  const monthEnd = accountingMonthEndDate(month);
  const where = [
    `vpr.status = 'confirmed'`,
    `vpr.result_received_date >= ?`,
    `vpr.result_received_date <= ?`,
  ];
  const binds: any[] = [monthStart, monthEnd];
  if (branch) pushReportBranchWhere(where, binds, `COALESCE(u.branch, '')`, branch);
  const result = await db.prepare(`
    SELECT
      vpr.assignee_user_id,
      COALESCE(u.name, '') AS assignee_name,
      COALESCE(u.branch, '') AS assignee_branch,
      COALESCE(u.department, '') AS assignee_department,
      COUNT(*) AS request_count,
      COALESCE(SUM(CASE WHEN vpr.video_type = 'short_form' THEN MAX(COALESCE(vpr.quantity, 1), 1) ELSE 0 END), 0) AS short_count,
      COALESCE(SUM(CASE WHEN vpr.video_type = 'long_form' THEN MAX(COALESCE(vpr.quantity, 1), 1) ELSE 0 END), 0) AS long_count,
      COALESCE(SUM(MAX(COALESCE(vpr.quantity, 1), 1)), 0) AS total_count,
      COALESCE(SUM(COALESCE(vpr.amount, 0)), 0) AS total_amount,
      MIN(vpr.result_received_date) AS first_result_date,
      MAX(vpr.result_received_date) AS last_result_date
    FROM video_production_requests vpr
    LEFT JOIN users u ON u.id = vpr.assignee_user_id
    WHERE ${where.join(' AND ')}
    GROUP BY vpr.assignee_user_id, u.name, u.branch, u.department
    ORDER BY last_result_date DESC, u.name ASC
  `).bind(...binds).all<any>();

  return (result.results || []).flatMap((row: any) => {
    const grossAmount = Number(row.total_amount || 0);
    if (!grossAmount) return [];
    const withholding = calculateVideoProductionWithholding(grossAmount);
    const netAmount = calculateVideoProductionNet(grossAmount);
    const totalCount = Number(row.total_count || 0);
    const shortCount = Number(row.short_count || 0);
    const longCount = Number(row.long_count || 0);
    const rangeText = row.first_result_date === row.last_result_date
      ? String(row.first_result_date || monthEnd)
      : `${row.first_result_date || monthStart}~${row.last_result_date || monthEnd}`;
    return [{
      id: `video-production:${month}:${row.assignee_user_id || 'unknown'}`,
      ledger_type: 'expense',
      entry_date: monthEnd,
      branch: compactAccountingText(row.assignee_branch) || '미지정',
      owner_name: compactAccountingText(row.assignee_name) || compactAccountingText(row.assignee_user_id) || '담당자',
      category: '인건비',
      item: '영상제작 외주급여',
      amount: grossAmount,
      direction: 'expense',
      memo: `결과물 확정 ${totalCount.toLocaleString('ko-KR')}건(숏폼 ${shortCount.toLocaleString('ko-KR')}건, 롱폼 ${longCount.toLocaleString('ko-KR')}건) · 공급가 기준 · 원천징수 ${withholding.toLocaleString('ko-KR')}원, 실지급 ${netAmount.toLocaleString('ko-KR')}원`,
      source_type: 'video_production',
      transaction_at: monthEnd,
      merchant_name: compactAccountingText(row.assignee_name),
      description: `영상제작 외주급여 ${month} · 결과물일 ${rangeText}`,
      card_last4: '',
      ledger_policy: '영상제작 결과물 정산',
      duplicate_status: 'unique',
      gross_amount: grossAmount,
      withholding_tax: withholding,
      video_short_count: shortCount,
      video_long_count: longCount,
      video_total_count: totalCount,
    }];
  });
}

async function ensureAccountingRuleTables(db: D1Database): Promise<void> {
  return ensureDatabaseTask(db, 'accounting-rule-tables-v1', async () => {
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_card_rules (
      id TEXT PRIMARY KEY,
      card_last4 TEXT NOT NULL,
      branch TEXT NOT NULL DEFAULT '',
      owner_name TEXT NOT NULL DEFAULT '',
      memo TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      updated_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      UNIQUE(card_last4)
    )
  `).run();
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_merchant_keyword_rules (
      id TEXT PRIMARY KEY,
      keyword TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      item TEXT NOT NULL DEFAULT '',
      memo TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      updated_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      UNIQUE(keyword)
    )
    `).run();
  });
}

accounting.get('/session2/reports', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  await ensureAccountingSession2Tables(db);

  const user = c.get('user');
  const reportType = String(c.req.query('report_type') || 'expense');
  if (reportType === 'profit-loss' && !canAccessProfitLossReport(user)) {
    return c.json({ error: 'Permission denied.' }, 403);
  }
  if (reportType === 'tax' && user?.role === 'accountant_asst') {
    return c.json({ error: '총무보조는 세무자료를 열람할 수 없습니다.' }, 403);
  }
  const requestedMonth = String(c.req.query('month') || '').trim();
  let month = /^\d{4}-\d{2}$/.test(requestedMonth) ? requestedMonth.slice(0, 7) : '';
  const branch = getScopedAccountingReportBranch(user, String(c.req.query('branch') || '').trim());
  if ((user?.role === 'accountant_asst' || PROFIT_LOSS_EXTRA_USER_IDS.includes(String(user?.sub || ''))) && !branch) {
    return c.json({ error: 'Assigned branch is required.' }, 403);
  }
  const isReconciliationReport = reportType === 'check-card' || reportType === 'audit';

  const monthWhere = [`COALESCE(le.entry_date, sr.transaction_at) <> ''`];
  const monthBinds: any[] = [];
  if (branch) {
    pushReportBranchWhere(monthWhere, monthBinds, `COALESCE(le.branch, ri.branch, '')`, branch);
  }
  const monthsSql = `
    SELECT DISTINCT substr(COALESCE(le.entry_date, sr.transaction_at), 1, 7) AS month
    FROM accounting_reconciliation_items ri
    JOIN accounting_source_rows sr ON sr.id = ri.source_row_id
    JOIN accounting_import_batches ib ON ib.id = sr.batch_id AND ib.status = 'confirmed'
    LEFT JOIN accounting_ledger_entries le ON le.reconciliation_id = ri.id
    WHERE ${monthWhere.join(' AND ')}
    ORDER BY month DESC
    LIMIT 36
  `;
  const monthsStatement = db.prepare(monthsSql);
  const months = monthBinds.length
    ? await monthsStatement.bind(...monthBinds).all<{ month: string }>()
    : await monthsStatement.all<{ month: string }>();
  const bookMonthWhere = [
    confirmedSalesSql('sales_records'),
    `${recognizedSalesDateSql('sales_records')} <> ''`,
  ];
  const bookMonthBinds: any[] = [];
  if (branch) {
    pushReportBranchWhere(bookMonthWhere, bookMonthBinds, 'branch', branch);
  }
  const bookMonthsSql = `
    SELECT DISTINCT substr(${recognizedSalesDateSql('sales_records')}, 1, 7) AS month
    FROM sales_records
    WHERE ${bookMonthWhere.join(' AND ')}
    ORDER BY month DESC
    LIMIT 36
  `;
  const bookMonthsStatement = db.prepare(bookMonthsSql);
  const bookMonths = bookMonthBinds.length
    ? await bookMonthsStatement.bind(...bookMonthBinds).all<{ month: string }>()
    : await bookMonthsStatement.all<{ month: string }>();
  const videoProductionMonths = ['expense', 'profit-loss', 'tax'].includes(reportType)
    ? await videoProductionReportMonths(db, branch)
    : [];
  const cardMonthWhere = [`COALESCE(transaction_date, '') <> ''`];
  const cardMonthBinds: any[] = [];
  if (branch) {
    pushReportBranchWhere(cardMonthWhere, cardMonthBinds, `COALESCE(NULLIF(branch, ''), category, '')`, branch);
  }
  const cardMonths = ['expense', 'profit-loss', 'tax'].includes(reportType)
    ? await db.prepare(`
        SELECT DISTINCT substr(REPLACE(transaction_date, '.', '-'), 1, 7) AS month
        FROM card_transactions
        WHERE ${cardMonthWhere.join(' AND ')}
        ORDER BY month DESC
        LIMIT 36
      `).bind(...cardMonthBinds).all<{ month: string }>()
    : { results: [] as Array<{ month: string }> };
  const availableMonths = Array.from(new Set([
    ...(months.results || []).map((row) => row.month).filter(Boolean),
    ...(bookMonths.results || []).map((row) => row.month).filter(Boolean),
    ...(cardMonths.results || []).map((row) => row.month).filter(Boolean),
    ...videoProductionMonths,
  ])).sort().reverse();
  if (requestedMonth === 'latest' || !requestedMonth) {
    month = pickDefaultReportMonth(availableMonths);
  }

  const latestImport = await db.prepare(`
    SELECT
      b.id,
      b.file_name,
      b.row_count,
      b.uploaded_at,
      b.confirmed_at,
      b.uploaded_by,
      b.confirmed_by,
      COALESCE(cu.name, uu.name, b.confirmed_by, b.uploaded_by, '') AS user_name,
      COALESCE(cu.email, uu.email, '') AS user_email,
      COALESCE(cu.branch, uu.branch, '') AS user_branch,
      COALESCE(cu.department, uu.department, '') AS user_department
    FROM accounting_import_batches b
    LEFT JOIN users cu ON cu.id = b.confirmed_by
    LEFT JOIN users uu ON uu.id = b.uploaded_by
    WHERE b.source_type = 'session2' AND b.status = 'confirmed'
    ORDER BY COALESCE(b.confirmed_at, b.uploaded_at) DESC, b.uploaded_at DESC
    LIMIT 1
  `).first<any>();

  const where: string[] = [];
  const binds: any[] = [];
  if (month) {
    where.push(`substr(${isReconciliationReport ? 'sr.transaction_at' : 'le.entry_date'}, 1, 7) = ?`);
    binds.push(month);
  }
  if (branch) {
    pushReportBranchWhere(where, binds, isReconciliationReport ? 'ri.branch' : 'le.branch', branch);
  }

  let sql = '';
  if (isReconciliationReport) {
    if (reportType === 'check-card') where.push(`sr.source_type = 'checkCard'`);
    if (reportType === 'check-card') where.push(`ri.status = 'reviewed'`);
    if (reportType === 'audit') {
      where.push(`(
        COALESCE(ri.duplicate_status, '') NOT IN ('unique', 'refund_offset', 'forced_unique')
        OR (
          le.id IS NULL
          AND COALESCE(ri.ledger_policy, '') NOT LIKE '%대체%'
          AND COALESCE(ri.ledger_policy, '') NOT LIKE '%증빙%'
        )
        OR COALESCE(NULLIF(sr.transaction_at, ''), '') = ''
        OR COALESCE(sr.amount, 0) = 0
      )`);
    }
    sql = `
      SELECT
        ri.id,
        ri.source_row_id,
        COALESCE(le.ledger_type, '') AS ledger_type,
        sr.source_type,
        sr.transaction_at,
        sr.amount,
        sr.direction,
        sr.merchant_name,
        sr.description,
        sr.card_last4,
        ri.branch,
        ri.owner_name,
        ri.category,
        ri.item,
        ri.memo,
        ri.ledger_policy,
        ri.duplicate_status,
        ri.status,
        CASE
          WHEN COALESCE(NULLIF(sr.transaction_at, ''), '') = '' THEN '일자 누락'
          WHEN COALESCE(sr.amount, 0) = 0 THEN '금액 확인'
          WHEN COALESCE(ri.duplicate_status, '') = 'duplicate' THEN '중복 의심'
          WHEN COALESCE(ri.duplicate_status, '') NOT IN ('unique', 'refund_offset', 'forced_unique') THEN '중복상태 확인'
          WHEN le.id IS NULL THEN '원장 미반영'
          ELSE ''
        END AS review_reason,
        COALESCE((
          SELECT
            sr2.transaction_at || ' / ' ||
            sr2.source_type || ' / ' ||
            CAST(ABS(sr2.amount) AS TEXT) || ' / ' ||
            COALESCE(NULLIF(sr2.merchant_name, ''), NULLIF(sr2.description, ''), sr2.source_key) ||
            ' / 키:' || sr2.source_key ||
            CASE
              WHEN COALESCE(le2.ledger_type, '') != '' THEN ' / 원장:' || le2.ledger_type
              WHEN COALESCE(ri2.status, '') != '' THEN ' / 상태:' || ri2.status
              ELSE ''
            END
          FROM accounting_source_rows sr2
          JOIN accounting_reconciliation_items ri2 ON ri2.source_row_id = sr2.id
          LEFT JOIN accounting_ledger_entries le2 ON le2.source_row_id = sr2.id
          WHERE sr2.id != sr.id
            AND (
              (COALESCE(ri.duplicate_group_key, '') != '' AND COALESCE(ri2.duplicate_group_key, '') = COALESCE(ri.duplicate_group_key, ''))
              OR (
                sr2.transaction_at = sr.transaction_at
              AND ABS(sr2.amount) = ABS(sr.amount)
              AND COALESCE(NULLIF(sr2.merchant_name, ''), NULLIF(sr2.description, '')) = COALESCE(NULLIF(sr.merchant_name, ''), NULLIF(sr.description, ''))
              )
              OR (
                sr2.transaction_at = sr.transaction_at
                AND ABS(sr2.amount) = ABS(sr.amount)
                AND COALESCE(sr2.card_last4, '') = COALESCE(sr.card_last4, '')
              )
            )
          ORDER BY CASE WHEN le2.id IS NOT NULL THEN 0 ELSE 1 END, sr2.created_at DESC
          LIMIT 1
        ), CASE
          WHEN COALESCE(ri.duplicate_status, '') = 'duplicate'
            THEN '비교상대 없음 / 중복키:' || COALESCE(NULLIF(ri.duplicate_group_key, ''), sr.source_key)
          ELSE ''
        END) AS duplicate_match,
        COALESCE(le.entry_date, sr.transaction_at) AS entry_date
      FROM accounting_reconciliation_items ri
      JOIN accounting_source_rows sr ON sr.id = ri.source_row_id
      JOIN accounting_import_batches ib ON ib.id = sr.batch_id AND ib.status = 'confirmed'
      LEFT JOIN accounting_ledger_entries le ON le.reconciliation_id = ri.id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY COALESCE(le.entry_date, sr.transaction_at) DESC, ri.created_at DESC
      LIMIT 2000
    `;
  } else {
    if (reportType === 'sales') where.push(`le.ledger_type = 'sales'`);
    if (reportType === 'expense') where.push(`le.ledger_type IN ('expense', 'expense_refund')`);
    if (reportType === 'profit-loss') where.push(`le.ledger_type IN ('sales', 'expense', 'expense_refund')`);
    if (reportType === 'tax') {
      where.push(`(le.category LIKE '%세금%' OR le.category LIKE '%인건비%' OR le.item LIKE '%소득%' OR le.item LIKE '%보험%' OR le.item LIKE '%부가세%')`);
    }
    sql = `
      SELECT
        le.id,
        le.reconciliation_id,
        le.source_row_id,
        le.ledger_type,
        le.entry_date,
        le.branch,
        le.owner_name,
        le.category,
        le.item,
        le.amount,
        le.direction,
        le.memo,
        le.status,
        sr.source_type,
        sr.transaction_at,
        sr.merchant_name,
        sr.description,
        sr.card_last4,
        ri.ledger_policy,
        ri.duplicate_status
      FROM accounting_ledger_entries le
      JOIN accounting_source_rows sr ON sr.id = le.source_row_id
      JOIN accounting_import_batches ib ON ib.id = sr.batch_id AND ib.status = 'confirmed'
      JOIN accounting_reconciliation_items ri ON ri.id = le.reconciliation_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY le.entry_date DESC, le.created_at DESC
      LIMIT 2000
    `;
  }

  const statement = db.prepare(sql);
  const result = binds.length ? await statement.bind(...binds).all<any>() : await statement.all<any>();
  let rows = result.results || [];
  if (!isReconciliationReport && ['sales', 'expense', 'profit-loss', 'tax'].includes(reportType)) {
    const bookWhere = [confirmedSalesSql('sr'), `COALESCE(sr.exclude_from_count, 0) = 0`];
    const bookBinds: any[] = [];
    if (reportType === 'sales') bookWhere.push(`COALESCE(sr.direction, 'income') != 'expense'`);
    if (reportType === 'expense' || reportType === 'tax') bookWhere.push(`COALESCE(sr.direction, 'income') = 'expense'`);
    if (reportType === 'tax') {
      bookWhere.push(`(
        sr.type LIKE '%세금%' OR sr.type_detail LIKE '%세금%' OR
        sr.type LIKE '%인건비%' OR sr.type_detail LIKE '%인건비%' OR
        sr.type_detail LIKE '%소득%' OR sr.type_detail LIKE '%보험%' OR sr.type_detail LIKE '%부가세%'
      )`);
    }
    if (month) {
      bookWhere.push(`substr(${recognizedSalesDateSql('sr')}, 1, 7) = ?`);
      bookBinds.push(month);
    }
    if (branch) {
      pushReportBranchWhere(bookWhere, bookBinds, 'sr.branch', branch);
    }
    bookWhere.push(`
      NOT EXISTS (
        SELECT 1
        FROM accounting_reconciliation_items ri
        JOIN accounting_source_rows sr_link ON sr_link.id = ri.source_row_id
        JOIN accounting_import_batches ib_link ON ib_link.id = sr_link.batch_id AND ib_link.status = 'confirmed'
        WHERE ri.linked_sales_record_id = sr.id
          AND ri.status = 'reviewed'
      )
    `);

    const bookRowsResult = await db.prepare(`
      SELECT
        'sales:' || sr.id AS id,
        '' AS reconciliation_id,
        '' AS source_row_id,
        CASE WHEN COALESCE(sr.direction, 'income') = 'expense' THEN 'expense' ELSE 'sales' END AS ledger_type,
        ${recognizedSalesDateSql('sr')} AS entry_date,
        sr.branch,
        COALESCE(u.name, '') AS owner_name,
        CASE
          WHEN COALESCE(sr.direction, 'income') = 'expense'
            THEN COALESCE(NULLIF(sr.type_detail, ''), NULLIF(sr.type, ''), '회계장부 지출')
          ELSE COALESCE(NULLIF(sr.type, ''), '매출')
        END AS category,
        COALESCE(NULLIF(sr.type_detail, ''), NULLIF(sr.type, ''), '') AS item,
        sr.amount,
        COALESCE(sr.direction, 'income') AS direction,
        COALESCE(sr.memo, '') AS memo,
        sr.status,
        'accountingBook' AS source_type,
        ${recognizedSalesDateSql('sr')} AS transaction_at,
        COALESCE(NULLIF(sr.depositor_name, ''), NULLIF(sr.client_name, ''), '') AS merchant_name,
        COALESCE(NULLIF(sr.client_name, ''), NULLIF(sr.type_detail, ''), '') AS description,
        '' AS card_last4,
        '회계장부' AS ledger_policy,
        'unique' AS duplicate_status
      FROM sales_records sr
      LEFT JOIN users u ON u.id = sr.user_id
      WHERE ${bookWhere.join(' AND ')}
      ORDER BY entry_date DESC, sr.created_at DESC
      LIMIT 2000
    `).bind(...bookBinds).all<any>();
    rows = [...rows, ...(bookRowsResult.results || [])]
      .sort((a: any, b: any) => String(b.entry_date || b.transaction_at || '').localeCompare(String(a.entry_date || a.transaction_at || '')))
      .slice(0, 2000);

    if (['expense', 'profit-loss', 'tax'].includes(reportType) && month) {
      const videoProductionRows = await videoProductionLaborRowsForAccounting(db, month, branch);
      if (videoProductionRows.length) {
        rows = [...rows, ...videoProductionRows]
          .sort((a: any, b: any) => String(b.entry_date || b.transaction_at || '').localeCompare(String(a.entry_date || a.transaction_at || '')))
          .slice(0, 2000);
      }
    }

    if (['expense', 'profit-loss', 'tax'].includes(reportType)) {
      const cardWhere: string[] = [`COALESCE(ct.transaction_date, '') <> ''`];
      const cardBinds: any[] = [];
      if (month) {
        cardWhere.push(`(ct.transaction_date LIKE ? OR ct.transaction_date LIKE ?)`);
        cardBinds.push(`${month}%`, `${month.replace('-', '.')}%`);
      }
      if (branch) {
        pushReportBranchWhere(cardWhere, cardBinds, `COALESCE(NULLIF(ct.branch, ''), ct.category, '')`, branch || '');
      }
      if (reportType === 'tax') {
        cardWhere.push(`(
          ct.usage_category LIKE '%세금%' OR ct.usage_category LIKE '%인건비%' OR
          ct.usage_item LIKE '%소득%' OR ct.usage_item LIKE '%보험%' OR ct.usage_item LIKE '%부가세%' OR
          ct.usage_item LIKE '%사업소득%' OR ct.usage_item LIKE '%세무%' OR
          ct.description LIKE '%소득%' OR ct.description LIKE '%보험%' OR ct.description LIKE '%부가세%' OR
          ct.merchant_name LIKE '%세무%'
        )`);
      }
      cardWhere.push(`NOT EXISTS (
        SELECT 1
        FROM accounting_ledger_entries le_dup
        JOIN accounting_source_rows sr_dup ON sr_dup.id = le_dup.source_row_id
        JOIN accounting_import_batches ib_dup ON ib_dup.id = sr_dup.batch_id AND ib_dup.status = 'confirmed'
        WHERE le_dup.entry_date = REPLACE(substr(ct.transaction_date, 1, 10), '.', '-')
          AND ABS(le_dup.amount) = ABS(ct.amount)
          AND REPLACE(REPLACE(REPLACE(LOWER(COALESCE(NULLIF(sr_dup.merchant_name, ''), sr_dup.description, '')), ' ', ''), '-', ''), '.', '')
            = REPLACE(REPLACE(REPLACE(LOWER(COALESCE(NULLIF(ct.merchant_name, ''), ct.description, '')), ' ', ''), '-', ''), '.', '')
      )`);
      const creditCardRowsResult = await db.prepare(`
        SELECT
          'credit-card:' || ct.id AS id,
          '' AS reconciliation_id,
          '' AS source_row_id,
          CASE WHEN ct.amount < 0 THEN 'expense_refund' ELSE 'expense' END AS ledger_type,
          ct.transaction_date AS entry_date,
          COALESCE(NULLIF(ct.branch, ''), ct.category, '') AS branch,
          COALESCE(u.name, '') AS owner_name,
          COALESCE(NULLIF(ct.usage_category, ''), '신용카드') AS category,
          COALESCE(NULLIF(ct.usage_item, ''), NULLIF(ct.merchant_name, ''), '신용카드 사용') AS item,
          ABS(ct.amount) AS amount,
          CASE WHEN ct.amount < 0 THEN 'income' ELSE 'expense' END AS direction,
          COALESCE(NULLIF(ct.description, ''), NULLIF(ct.merchant_name, ''), '') AS memo,
          'confirmed' AS status,
          'creditCard' AS source_type,
          ct.transaction_date AS transaction_at,
          ct.merchant_name,
          COALESCE(NULLIF(ct.description, ''), NULLIF(ct.usage_item, ''), '') AS description,
          substr(REPLACE(REPLACE(REPLACE(COALESCE(ct.card_number, ''), '-', ''), ' ', ''), '*', ''), -4) AS card_last4,
          '신용카드 사용내역' AS ledger_policy,
          'unique' AS duplicate_status
        FROM card_transactions ct
        LEFT JOIN users u ON u.id = ct.user_id
        WHERE ${cardWhere.join(' AND ')}
        ORDER BY ct.transaction_date DESC, ct.created_at DESC
        LIMIT 2000
      `).bind(...cardBinds).all<any>();
      rows = [...rows, ...(creditCardRowsResult.results || [])]
        .sort((a: any, b: any) => String(b.entry_date || b.transaction_at || '').localeCompare(String(a.entry_date || a.transaction_at || '')))
        .slice(0, 2000);
    }
  }
  if (reportType === 'profit-loss' && month) {
    const payrollRows = await payrollLaborRowsForProfitLoss(db, month, branch);
    if (payrollRows.length) {
      rows = [...rows, ...payrollRows]
        .sort((a: any, b: any) => String(b.entry_date || b.transaction_at || '').localeCompare(String(a.entry_date || a.transaction_at || '')))
        .slice(0, 2000);
    }
  }
  const summaryRows = rows;
  const profitLossStatement = reportType === 'profit-loss'
    ? buildProfitLossStatement(summaryRows, month, branch)
    : null;
  if (reportType === 'profit-loss') {
    const grouped = new Map<string, any>();
    for (const row of summaryRows) {
      const branchKey = String(row.branch || '미지정').trim() || '미지정';
      const current = grouped.get(branchKey) || {
        id: `profit-loss:${branchKey}`,
        branch: branchKey,
        income_total: 0,
        gross_expense_total: 0,
        refund_total: 0,
        expense_total: 0,
        net_profit: 0,
        row_count: 0,
      };
      const amount = Math.abs(Number(row.amount || 0));
      const isExpenseRefund = row.ledger_type === 'expense_refund';
      const isIncome = !isExpenseRefund && (row.ledger_type === 'sales' || row.direction === 'income');
      if (isExpenseRefund) {
        current.refund_total += amount;
        current.expense_total -= amount;
      } else if (isIncome) {
        current.income_total += amount;
      } else {
        current.gross_expense_total += amount;
        current.expense_total += amount;
      }
      current.row_count += 1;
      current.net_profit = current.income_total - current.expense_total;
      grouped.set(branchKey, current);
    }
    rows = Array.from(grouped.values())
      .sort((a, b) => Number(b.net_profit || 0) - Number(a.net_profit || 0) || String(a.branch).localeCompare(String(b.branch), 'ko'));
  }

  const summary = summaryRows.reduce((acc: any, row: any) => {
    const amount = Math.abs(Number(row.amount || 0));
    const isExpenseRefund = row.ledger_type === 'expense_refund';
    const isIncome = !isExpenseRefund && (row.ledger_type === 'sales' || row.direction === 'income');
    if (isExpenseRefund) {
      acc.refund_total += amount;
      acc.expense_total -= amount;
    } else if (isIncome) {
      acc.income_total += amount;
    } else {
      acc.gross_expense_total += amount;
      acc.expense_total += amount;
    }
    acc.row_count += 1;
    acc.net_total = acc.income_total - acc.expense_total;
    return acc;
  }, { row_count: 0, income_total: 0, gross_expense_total: 0, refund_total: 0, expense_total: 0, net_total: 0 });

  return c.json({
    rows,
    summary,
    months: availableMonths,
    latest_import: latestImport || null,
    profit_loss_statement: profitLossStatement,
  });
});

accounting.get('/session2/forecast-adjustments', async (c) => {
  const db = c.env.DB;
  await ensureAccountingSession2Tables(db);
  const user = c.get('user');
  if (!canAccessForecastReport(user)) return c.json({ error: 'Permission denied.' }, 403);
  const month = String(c.req.query('month') || '').slice(0, 7);
  const branch = getScopedAccountingReportBranch(user, String(c.req.query('branch') || '').trim());
  if (!month) return c.json({ error: 'month is required.' }, 400);
  if ((user?.role === 'accountant_asst' || PROFIT_LOSS_EXTRA_USER_IDS.includes(String(user?.sub || ''))) && !branch) return c.json({ error: 'Assigned branch is required.' }, 403);

  const row = await db.prepare(`
    SELECT rows_json, updated_at, updated_by
    FROM accounting_forecast_adjustments
    WHERE period_month = ? AND branch = ?
    LIMIT 1
  `).bind(month, branch || '전체').first<{ rows_json: string; updated_at: string; updated_by: string }>();

  let rows: any[] = [];
  try {
    rows = row?.rows_json ? JSON.parse(row.rows_json) : [];
  } catch {
    rows = [];
  }
  return c.json({ rows: Array.isArray(rows) ? rows : [], updated_at: row?.updated_at || '', updated_by: row?.updated_by || '' });
});

accounting.put('/session2/forecast-adjustments', async (c) => {
  const db = c.env.DB;
  await ensureAccountingSession2Tables(db);
  const user = c.get('user');
  if (!canAccessForecastReport(user)) return c.json({ error: 'Permission denied.' }, 403);
  if (!canEditProfitLossForecast(user)) return c.json({ error: 'Permission denied.' }, 403);
  const body = await c.req.json<{ month?: string; branch?: string; rows?: any[] }>();
  const month = String(body.month || '').slice(0, 7);
  const branch = getScopedAccountingReportBranch(user, String(body.branch || '').trim());
  if (!month) return c.json({ error: 'month is required.' }, 400);
  if ((user?.role === 'accountant_asst' || PROFIT_LOSS_EXTRA_USER_IDS.includes(String(user?.sub || ''))) && !branch) return c.json({ error: 'Assigned branch is required.' }, 403);
  const rows = Array.isArray(body.rows) ? body.rows.slice(0, 100).map((row) => ({
    id: String(row?.id || crypto.randomUUID()),
    label: String(row?.label || '').slice(0, 100),
    amount: String(row?.amount || '').slice(0, 50),
    memo: String(row?.memo || '').slice(0, 300),
  })) : [];
  const id = `${month}:${branch || '전체'}`;

  await db.prepare(`
    INSERT INTO accounting_forecast_adjustments (id, period_month, branch, rows_json, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now', '+9 hours'))
    ON CONFLICT(period_month, branch) DO UPDATE SET
      rows_json = excluded.rows_json,
      updated_by = excluded.updated_by,
      updated_at = datetime('now', '+9 hours')
  `).bind(id, month, branch || '전체', JSON.stringify(rows), user?.sub || '').run();

  return c.json({ success: true, rows });
});

accounting.post('/session2/ledger-row', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingSession2Tables(db);
  const payload = normalizeLedgerPayload(await c.req.json<Session2LedgerPayload>());
  if (!payload.entry_date) return c.json({ error: '일자를 입력해주세요.' }, 400);
  if (!payload.amount) return c.json({ error: '금액을 입력해주세요.' }, 400);

  const batchHash = 'manual-session2-ledger';
  const batch = await db.prepare('SELECT id FROM accounting_import_batches WHERE source_type = ? AND file_hash = ?')
    .bind('session2', batchHash)
    .first<{ id: string }>();
  const batchId = batch?.id || crypto.randomUUID();
  if (!batch) {
    await db.prepare(`
      INSERT INTO accounting_import_batches (id, source_type, file_name, file_hash, row_count, status, uploaded_by, confirmed_at, confirmed_by, notes)
      VALUES (?, 'session2', '수기 입력', ?, 0, 'confirmed', ?, datetime('now', '+9 hours'), ?, '지출/거래 원장 수기 입력')
    `).bind(batchId, batchHash, user?.sub || '', user?.sub || '').run();
  }

  const sourceId = crypto.randomUUID();
  const reconId = crypto.randomUUID();
  const ledgerId = crypto.randomUUID();
  const sourceKey = `manual:${ledgerId}`;
  const sourceAmount = payload.ledger_type === 'expense' ? payload.amount : -payload.amount;
  await db.prepare(`
    INSERT INTO accounting_source_rows
      (id, batch_id, source_type, row_index, source_key, transaction_at, amount, direction, merchant_name, description, card_last4, balance, raw_json)
    VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `).bind(sourceId, batchId, payload.source_type, sourceKey, payload.entry_date, sourceAmount, payload.direction, payload.merchant_name, payload.description || payload.memo, payload.card_last4, JSON.stringify({ manual: true, created_by: user?.sub || '' })).run();
  await db.prepare(`
    INSERT INTO accounting_reconciliation_items
      (id, source_row_id, linked_sales_record_id, branch, owner_name, category, item, memo,
       duplicate_group_key, duplicate_status, ledger_policy, status, reviewed_by, reviewed_at)
    VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, 'unique', ?, 'reviewed', ?, datetime('now', '+9 hours'))
  `).bind(reconId, sourceId, payload.branch, payload.owner_name, payload.category, payload.item, payload.memo, sourceKey, payload.ledger_policy, user?.sub || '').run();
  await db.prepare(`
    INSERT INTO accounting_ledger_entries
      (id, reconciliation_id, source_row_id, ledger_type, entry_date, branch, owner_name, category, item, amount, direction, memo, status, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?)
  `).bind(ledgerId, reconId, sourceId, payload.ledger_type, payload.entry_date, payload.branch, payload.owner_name, payload.category, payload.item, payload.amount, payload.direction, payload.memo, user?.sub || '').run();
  return c.json({ success: true, id: ledgerId }, 201);
});

accounting.put('/session2/ledger-row/:id', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingSession2Tables(db);
  const id = c.req.param('id');
  const current = await db.prepare(`
    SELECT id, source_row_id, reconciliation_id
    FROM accounting_ledger_entries
    WHERE id = ?
  `).bind(id).first<any>();
  if (!current) return c.json({ error: '원장 행을 찾을 수 없습니다.' }, 404);

  const payload = normalizeLedgerPayload(await c.req.json<Session2LedgerPayload>());
  if (!payload.entry_date) return c.json({ error: '일자를 입력해주세요.' }, 400);
  if (!payload.amount) return c.json({ error: '금액을 입력해주세요.' }, 400);
  const sourceAmount = payload.ledger_type === 'expense' ? payload.amount : -payload.amount;

  await db.prepare(`
    UPDATE accounting_source_rows
    SET source_type = ?, transaction_at = ?, amount = ?, direction = ?, merchant_name = ?, description = ?, card_last4 = ?, updated_at = datetime('now', '+9 hours')
    WHERE id = ?
  `).bind(payload.source_type, payload.entry_date, sourceAmount, payload.direction, payload.merchant_name, payload.description || payload.memo, payload.card_last4, current.source_row_id).run();
  await db.prepare(`
    UPDATE accounting_reconciliation_items
    SET branch = ?, owner_name = ?, category = ?, item = ?, memo = ?, ledger_policy = ?,
        status = 'reviewed', reviewed_by = ?, reviewed_at = datetime('now', '+9 hours'), updated_at = datetime('now', '+9 hours')
    WHERE id = ?
  `).bind(payload.branch, payload.owner_name, payload.category, payload.item, payload.memo, payload.ledger_policy, user?.sub || '', current.reconciliation_id).run();
  await db.prepare(`
    UPDATE accounting_ledger_entries
    SET ledger_type = ?, entry_date = ?, branch = ?, owner_name = ?, category = ?, item = ?,
        amount = ?, direction = ?, memo = ?, status = 'confirmed', updated_at = datetime('now', '+9 hours')
    WHERE id = ?
  `).bind(payload.ledger_type, payload.entry_date, payload.branch, payload.owner_name, payload.category, payload.item, payload.amount, payload.direction, payload.memo, id).run();
  return c.json({ success: true });
});

accounting.delete('/session2/ledger-row/:id', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  await ensureAccountingSession2Tables(db);
  const id = c.req.param('id');
  const current = await db.prepare(`
    SELECT id, source_row_id, reconciliation_id
    FROM accounting_ledger_entries
    WHERE id = ?
  `).bind(id).first<{ id: string; source_row_id: string; reconciliation_id: string }>();
  if (!current) return c.json({ error: '원장 행을 찾을 수 없습니다.' }, 404);

  await db.prepare('DELETE FROM accounting_ledger_entries WHERE id = ?').bind(id).run();
  await db.prepare('DELETE FROM accounting_reconciliation_items WHERE id = ?').bind(current.reconciliation_id).run();
  await db.prepare('DELETE FROM accounting_source_rows WHERE id = ?').bind(current.source_row_id).run();
  return c.json({ success: true });
});

// 분류엔진 작업 중 자료를 사용자별로 서버에 보관하여 PC/브라우저가 바뀌어도 이어서 작업한다.
accounting.get('/session2/draft', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingSession2Tables(db);
  const draft = await db.prepare(`
    SELECT session_json, updated_at
    FROM accounting_session_drafts
    WHERE user_id = ?
  `).bind(user?.sub || '').first<{ session_json: string; updated_at: string }>();
  if (!draft) return c.json({ session: null, updated_at: '' });
  try {
    return c.json({ session: JSON.parse(draft.session_json), updated_at: draft.updated_at });
  } catch {
    return c.json({ session: null, updated_at: draft.updated_at });
  }
});

accounting.put('/session2/draft', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingSession2Tables(db);
  const body = await c.req.json<{ session?: unknown }>();
  const sessionJson = JSON.stringify(body.session || { bank: null, checkCard: null });
  if (sessionJson.length > 1_500_000) return c.json({ error: '임시저장 자료가 너무 큽니다.' }, 413);
  await db.prepare(`
    INSERT INTO accounting_session_drafts (user_id, session_json, updated_at)
    VALUES (?, ?, datetime('now', '+9 hours'))
    ON CONFLICT(user_id) DO UPDATE SET session_json = excluded.session_json, updated_at = excluded.updated_at
  `).bind(user?.sub || '', sessionJson).run();
  return c.json({ success: true });
});

accounting.delete('/session2/draft', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingSession2Tables(db);
  await db.prepare('DELETE FROM accounting_session_drafts WHERE user_id = ?').bind(user?.sub || '').run();
  return c.json({ success: true });
});

// POST /api/accounting/session2/commit - session1 분류 결과를 원천/분류/원장 테이블에 저장
accounting.post('/session2/commit', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingSession2Tables(db);
  const body = await c.req.json<{
    batch_hash: string;
    file_name?: string;
    rows: Session2RowInput[];
  }>();

  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) return c.json({ error: '저장할 데이터가 없습니다.' }, 400);
  const batchHash = String(body.batch_hash || '').trim();
  if (!batchHash) return c.json({ error: 'batch_hash가 필요합니다.' }, 400);

  const existingBatch = await db.prepare(
    'SELECT id, status FROM accounting_import_batches WHERE source_type = ? AND file_hash = ?'
  ).bind('session2', batchHash).first<{ id: string; status: string }>();
  const batchId = existingBatch?.id || crypto.randomUUID();
  if (existingBatch?.status === 'confirmed') {
    const existingCounts = await db.prepare(`
      SELECT
        COUNT(DISTINCT sr.id) AS source_count,
        COUNT(DISTINCT ri.id) AS reconciliation_count,
        COUNT(DISTINCT le.id) AS ledger_count,
        SUM(CASE WHEN ri.ledger_policy = '업무성과 매칭' THEN 1 ELSE 0 END) AS matched_sales,
        SUM(CASE WHEN ri.ledger_policy = '입금 미매칭' THEN 1 ELSE 0 END) AS unmatched_income,
        SUM(CASE WHEN ri.ledger_policy LIKE '신용카드 중복:%' THEN 1 ELSE 0 END) AS card_duplicates
      FROM accounting_source_rows sr
      LEFT JOIN accounting_reconciliation_items ri ON ri.source_row_id = sr.id
      LEFT JOIN accounting_ledger_entries le ON le.source_row_id = sr.id
      WHERE sr.batch_id = ?
    `).bind(batchId).first<any>();
    await db.prepare('DELETE FROM accounting_session_drafts WHERE user_id = ?').bind(user?.sub || '').run();
    return c.json({
      success: true,
      already_committed: true,
      batch_id: batchId,
      source_inserted: 0,
      source_skipped: Number(existingCounts?.source_count || rows.length),
      reconciliation_upserted: Number(existingCounts?.reconciliation_count || 0),
      ledger_inserted: Number(existingCounts?.ledger_count || 0),
      ledger_skipped: Math.max(0, Number(existingCounts?.source_count || 0) - Number(existingCounts?.ledger_count || 0)),
      matched_sales: Number(existingCounts?.matched_sales || 0),
      unmatched_income: Number(existingCounts?.unmatched_income || 0),
      card_duplicates: Number(existingCounts?.card_duplicates || 0),
    });
  }
  if (!existingBatch) {
    await db.prepare(`
      INSERT INTO accounting_import_batches (id, source_type, file_name, file_hash, row_count, status, uploaded_by, confirmed_at, confirmed_by)
      VALUES (?, 'session2', ?, ?, ?, 'processing', ?, NULL, ?)
    `).bind(batchId, body.file_name || 'session2', batchHash, rows.length, user?.sub || '', user?.sub || '').run();
  } else {
    await db.prepare(`
      UPDATE accounting_import_batches
      SET file_name = ?, row_count = ?, status = 'processing',
          uploaded_by = ?, uploaded_at = datetime('now', '+9 hours'),
          confirmed_by = ?, confirmed_at = NULL
      WHERE id = ?
    `).bind(body.file_name || 'session2', rows.length, user?.sub || '', user?.sub || '', batchId).run();
  }

  let sourceInserted = 0;
  let sourceSkipped = 0;
  let reconciliationUpserted = 0;
  let ledgerInserted = 0;
  let ledgerSkipped = 0;
  let matchedSales = 0;
  let unmatchedIncome = 0;
  let cardDuplicates = 0;

  for (const row of rows) {
    const sourceType = row.source_type === 'checkCard' ? 'checkCard' : 'bank';
    const sourceKey = String(row.source_key || '').trim();
    if (!sourceKey) continue;
    const amount = Math.round(Number(row.amount || 0));
    const direction = normalizeAccountingDirection(amount, sourceType);
    const salesMatch = sourceType === 'bank' && amount > 0
      ? await matchSession2IncomeToSales(db, row, amount)
      : null;
    const cardDuplicateId = sourceType === 'bank' && amount < 0
      ? await findSession2CardDuplicate(db, row, amount)
      : '';
    const isUnmatchedIncome = sourceType === 'bank' && amount > 0 && !salesMatch;
    if (salesMatch) matchedSales += 1;
    if (isUnmatchedIncome) unmatchedIncome += 1;
    if (cardDuplicateId) cardDuplicates += 1;
    const linkedSalesRecordId = salesMatch?.id || String(row.linked_sales_record_id || '');
    const effectiveBranch = salesMatch?.branch || String(row.branch || '');
    const effectiveOwner = salesMatch?.owner_name || String(row.owner_name || '');
    const effectiveCategory = salesMatch ? '매출' : String(row.category || '');
    const effectiveItem = salesMatch ? (String(row.item || '') || '업무성과 입금') : String(row.item || '');
    const duplicateStatus = cardDuplicateId
      ? 'card_duplicate'
      : isUnmatchedIncome
        ? 'unmatched_income'
        : row.duplicate ? 'duplicate' : row.duplicate_status || 'unique';
    const reconciliationStatus = row.duplicate || isUnmatchedIncome ? 'draft' : 'reviewed';
    const ledgerPolicy = cardDuplicateId
      ? `신용카드 중복:${cardDuplicateId}`
      : isUnmatchedIncome
        ? '입금 미매칭'
        : salesMatch
          ? '업무성과 매칭'
          : String(row.ledger_policy || 'pending');
    const forceEvidence = !!cardDuplicateId || isUnmatchedIncome;
    const sourceId = crypto.randomUUID();
    const existingSource = await db.prepare(
      'SELECT id FROM accounting_source_rows WHERE source_type = ? AND source_key = ?'
    ).bind(sourceType, sourceKey).first<{ id: string }>();
    const finalSourceId = existingSource?.id || sourceId;
    if (existingSource) {
      sourceSkipped += 1;
    } else {
      await db.prepare(`
        INSERT INTO accounting_source_rows
          (id, batch_id, source_type, row_index, source_key, transaction_at, amount, direction, merchant_name, description, card_last4, balance, raw_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        finalSourceId,
        batchId,
        sourceType,
        Number(row.row_index || 0),
        sourceKey,
        row.transaction_at || '',
        amount,
        direction,
        String(row.merchant_name || '').slice(0, 240),
        String(row.description || '').slice(0, 500),
        String(row.card_last4 || '').slice(-4),
        row.balance ?? null,
        JSON.stringify(row.raw || {}),
      ).run();
      sourceInserted += 1;
    }

    const reconciliationId = crypto.randomUUID();
    const existingRecon = await db.prepare(
      'SELECT id FROM accounting_reconciliation_items WHERE source_row_id = ?'
    ).bind(finalSourceId).first<{ id: string }>();
    const finalReconId = existingRecon?.id || reconciliationId;
    if (existingRecon) {
      await db.prepare(`
        UPDATE accounting_reconciliation_items
        SET linked_sales_record_id = ?, branch = ?, owner_name = ?, category = ?, item = ?, memo = ?,
            duplicate_group_key = ?, duplicate_status = ?, ledger_policy = ?, status = ?,
            reviewed_by = ?, reviewed_at = datetime('now', '+9 hours'), updated_at = datetime('now', '+9 hours')
        WHERE id = ?
      `).bind(
        linkedSalesRecordId,
        effectiveBranch,
        effectiveOwner,
        effectiveCategory,
        effectiveItem,
        row.memo || '',
        sourceKey,
        duplicateStatus,
        ledgerPolicy,
        reconciliationStatus,
        user?.sub || '',
        finalReconId,
      ).run();
    } else {
      await db.prepare(`
        INSERT INTO accounting_reconciliation_items
          (id, source_row_id, linked_sales_record_id, branch, owner_name, category, item, memo,
           duplicate_group_key, duplicate_status, ledger_policy, status, reviewed_by, reviewed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+9 hours'))
      `).bind(
        finalReconId,
        finalSourceId,
        linkedSalesRecordId,
        effectiveBranch,
        effectiveOwner,
        effectiveCategory,
        effectiveItem,
        row.memo || '',
        sourceKey,
        duplicateStatus,
        ledgerPolicy,
        reconciliationStatus,
        user?.sub || '',
      ).run();
    }
    reconciliationUpserted += 1;

    const ledgerType = forceEvidence ? 'evidence' : normalizeLedgerType(ledgerPolicy, effectiveCategory, direction);
    if (ledgerType === 'evidence') {
      await db.prepare('DELETE FROM accounting_ledger_entries WHERE source_row_id = ?').bind(finalSourceId).run();
      ledgerSkipped += 1;
      continue;
    }
    await db.prepare(
      'DELETE FROM accounting_ledger_entries WHERE source_row_id = ? AND ledger_type <> ?'
    ).bind(finalSourceId, ledgerType).run();
    const existingLedger = await db.prepare(
      'SELECT id FROM accounting_ledger_entries WHERE source_row_id = ? AND ledger_type = ?'
    ).bind(finalSourceId, ledgerType).first<{ id: string }>();
    if (existingLedger) {
      await db.prepare(`
        UPDATE accounting_ledger_entries
        SET reconciliation_id = ?, entry_date = ?, branch = ?, owner_name = ?, category = ?, item = ?,
            amount = ?, direction = ?, memo = ?, status = 'confirmed', created_by = ?,
            updated_at = datetime('now', '+9 hours')
        WHERE id = ?
      `).bind(
        finalReconId,
        String(row.transaction_at || '').slice(0, 10),
        effectiveBranch,
        effectiveOwner,
        effectiveCategory,
        effectiveItem,
        Math.abs(amount),
        direction,
        row.memo || '',
        user?.sub || '',
        existingLedger.id,
      ).run();
      ledgerInserted += 1;
      continue;
    }
    await db.prepare(`
      INSERT INTO accounting_ledger_entries
        (id, reconciliation_id, source_row_id, ledger_type, entry_date, branch, owner_name, category, item, amount, direction, memo, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      crypto.randomUUID(),
      finalReconId,
      finalSourceId,
      ledgerType,
      String(row.transaction_at || '').slice(0, 10),
      effectiveBranch,
      effectiveOwner,
      effectiveCategory,
      effectiveItem,
      Math.abs(amount),
      direction,
      row.memo || '',
      user?.sub || '',
    ).run();
    ledgerInserted += 1;
  }

  await db.prepare(`
    UPDATE accounting_import_batches
    SET status = 'confirmed', confirmed_at = datetime('now', '+9 hours'), confirmed_by = ?
    WHERE id = ?
  `).bind(user?.sub || '', batchId).run();
  await db.prepare('DELETE FROM accounting_session_drafts WHERE user_id = ?').bind(user?.sub || '').run();

  return c.json({
    success: true,
    batch_id: batchId,
    source_inserted: sourceInserted,
    source_skipped: sourceSkipped,
    reconciliation_upserted: reconciliationUpserted,
    ledger_inserted: ledgerInserted,
    ledger_skipped: ledgerSkipped,
    matched_sales: matchedSales,
    unmatched_income: unmatchedIncome,
    card_duplicates: cardDuplicates,
  });
});

async function ensureAccountingSession2Tables(db: D1Database): Promise<void> {
  return ensureDatabaseTask(db, 'accounting-session2-tables-v1', async () => {
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_session_drafts (
      user_id TEXT PRIMARY KEY,
      session_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
    )
  `).run();
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_import_batches (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      file_name TEXT NOT NULL DEFAULT '',
      file_hash TEXT NOT NULL DEFAULT '',
      row_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft',
      uploaded_by TEXT,
      uploaded_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      confirmed_at TEXT,
      confirmed_by TEXT,
      notes TEXT NOT NULL DEFAULT '',
      UNIQUE(source_type, file_hash)
    )
  `).run();
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_source_rows (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      row_index INTEGER NOT NULL,
      source_key TEXT NOT NULL,
      transaction_at TEXT NOT NULL DEFAULT '',
      amount INTEGER NOT NULL DEFAULT 0,
      direction TEXT NOT NULL DEFAULT '',
      merchant_name TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      card_last4 TEXT NOT NULL DEFAULT '',
      balance INTEGER,
      raw_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      UNIQUE(source_type, source_key)
    )
  `).run();
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_reconciliation_items (
      id TEXT PRIMARY KEY,
      source_row_id TEXT NOT NULL,
      linked_source_row_id TEXT,
      linked_sales_record_id TEXT,
      branch TEXT NOT NULL DEFAULT '',
      owner_name TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      item TEXT NOT NULL DEFAULT '',
      memo TEXT NOT NULL DEFAULT '',
      duplicate_group_key TEXT NOT NULL DEFAULT '',
      duplicate_status TEXT NOT NULL DEFAULT 'unique',
      ledger_policy TEXT NOT NULL DEFAULT 'pending',
      status TEXT NOT NULL DEFAULT 'draft',
      reviewed_by TEXT,
      reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      UNIQUE(source_row_id)
    )
  `).run();
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_ledger_entries (
      id TEXT PRIMARY KEY,
      reconciliation_id TEXT NOT NULL,
      source_row_id TEXT NOT NULL,
      ledger_type TEXT NOT NULL,
      entry_date TEXT NOT NULL DEFAULT '',
      branch TEXT NOT NULL DEFAULT '',
      owner_name TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      item TEXT NOT NULL DEFAULT '',
      amount INTEGER NOT NULL DEFAULT 0,
      direction TEXT NOT NULL DEFAULT '',
      memo TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed',
      created_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      UNIQUE(source_row_id, ledger_type)
    )
  `).run();
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_report_exports (
      id TEXT PRIMARY KEY,
      report_type TEXT NOT NULL,
      period_month TEXT NOT NULL DEFAULT '',
      branch TEXT NOT NULL DEFAULT '',
      file_name TEXT NOT NULL DEFAULT '',
      row_count INTEGER NOT NULL DEFAULT 0,
      source_ledger_hash TEXT NOT NULL DEFAULT '',
      exported_by TEXT,
      exported_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      notes TEXT NOT NULL DEFAULT ''
    )
  `).run();
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS accounting_forecast_adjustments (
      id TEXT PRIMARY KEY,
      period_month TEXT NOT NULL,
      branch TEXT NOT NULL DEFAULT '전체',
      rows_json TEXT NOT NULL DEFAULT '[]',
      updated_by TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now', '+9 hours')),
      UNIQUE(period_month, branch)
    )
    `).run();
  });
}

async function ensureBankStagingColumns(db: D1Database): Promise<void> {
  return ensureDatabaseTask(db, 'accounting-bank-staging-columns-v1', async () => {
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS bank_staging (
      id TEXT PRIMARY KEY,
      depositor TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      transaction_date TEXT NOT NULL,
      description TEXT DEFAULT '',
      status TEXT DEFAULT 'pending',
      matched_sales_id TEXT,
      created_by TEXT,
      created_at TEXT DEFAULT (datetime('now', '+9 hours')),
      updated_at TEXT DEFAULT (datetime('now', '+9 hours')),
      direction TEXT DEFAULT 'income',
      counterparty TEXT DEFAULT '',
      category TEXT DEFAULT 'unmatched',
      raw_json TEXT DEFAULT ''
    )
  `).run();
    const statements = [
    "ALTER TABLE bank_staging ADD COLUMN direction TEXT DEFAULT 'income'",
    "ALTER TABLE bank_staging ADD COLUMN counterparty TEXT DEFAULT ''",
    "ALTER TABLE bank_staging ADD COLUMN category TEXT DEFAULT 'unmatched'",
    "ALTER TABLE bank_staging ADD COLUMN raw_json TEXT DEFAULT ''",
  ];
    for (const sql of statements) {
      try { await db.prepare(sql).run(); } catch { /* column already exists */ }
    }
  });
}

async function ensureCardSettlementColumns(db: D1Database): Promise<void> {
  return ensureDatabaseTask(db, 'accounting-card-settlement-columns-v1', async () => {
    const statements = [
    "ALTER TABLE sales_records ADD COLUMN card_settlement_amount INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sales_records ADD COLUMN card_fee_amount INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE sales_records ADD COLUMN card_settlement_staging_id TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sales_records ADD COLUMN card_settlement_note TEXT NOT NULL DEFAULT ''",
  ];
    for (const sql of statements) {
      try { await db.prepare(sql).run(); } catch { /* column already exists */ }
    }
  });
}

function normalizeBankText(value: unknown): string {
  return String(value || '').trim();
}

function classifyBankRow(direction: string, counterparty: string, description: string, requested?: string): string {
  if (requested) return requested;
  if (direction === 'expense') return 'expense';
  const text = `${counterparty} ${description}`.toLowerCase();
  if (CARD_SETTLEMENT_KEYWORDS.some((keyword) => text.includes(keyword.toLowerCase()))) return 'card_settlement';
  return 'sales_match';
}

function normalizeLedgerType(policy: string, category: string, direction: string): string {
  if (policy.includes('환불') && direction === 'income') return 'expense_refund';
  if (policy.includes('환불') && direction === 'expense') return 'expense';
  if (policy.includes('대체') || policy.includes('증빙')) return 'evidence';
  if (category === '매출' || direction === 'income') return 'sales';
  return 'expense';
}

function normalizeAccountingDirection(amount: number, sourceType: string): string {
  if (sourceType === 'checkCard') return 'expense';
  if (amount > 0) return 'income';
  if (amount < 0) return 'expense';
  return '';
}

type Session2RowInput = {
  source_type: 'bank' | 'checkCard';
  source_key: string;
  row_index: number;
  transaction_at?: string;
  amount?: number;
  merchant_name?: string;
  description?: string;
  card_last4?: string;
  balance?: number | null;
  raw?: Record<string, unknown>;
  branch?: string;
  owner_name?: string;
  category?: string;
  item?: string;
  memo?: string;
  linked_sales_record_id?: string;
  duplicate_status?: string;
  ledger_policy?: string;
  complete?: boolean;
  duplicate?: boolean;
};

type Session2SalesMatch = {
  id: string;
  branch: string;
  owner_name: string;
  client_name: string;
  depositor_name: string;
};

function compactAccountingMatchText(value: unknown): string {
  return String(value || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
}

async function matchSession2IncomeToSales(db: D1Database, row: Session2RowInput, amount: number): Promise<Session2SalesMatch | null> {
  const transactionDate = String(row.transaction_at || '').slice(0, 10);
  if (!transactionDate || amount <= 0) return null;
  const candidates = await db.prepare(`
    SELECT sr.id, sr.branch, COALESCE(u.name, '') AS owner_name, sr.client_name, sr.depositor_name
    FROM sales_records sr
    LEFT JOIN users u ON u.id = sr.user_id
    WHERE ${confirmedSalesSql('sr')}
      AND COALESCE(sr.direction, 'income') != 'expense'
      AND ${recognizedSalesDateSql('sr')} = ?
      AND ABS(sr.amount) = ?
    ORDER BY sr.created_at DESC
    LIMIT 20
  `).bind(transactionDate, Math.abs(amount)).all<Session2SalesMatch>();
  const rows = candidates.results || [];
  if (rows.length === 1) return rows[0];
  const merchant = compactAccountingMatchText(row.merchant_name || row.description);
  if (!merchant) return null;
  const textMatches = rows.filter((candidate) => {
    const candidateText = compactAccountingMatchText(`${candidate.depositor_name} ${candidate.client_name}`);
    return candidateText && (merchant.includes(candidateText) || candidateText.includes(merchant));
  });
  return textMatches.length === 1 ? textMatches[0] : null;
}

async function findSession2CardDuplicate(db: D1Database, row: Session2RowInput, amount: number): Promise<string> {
  const transactionDate = String(row.transaction_at || '').slice(0, 10);
  const merchant = compactAccountingMatchText(row.merchant_name || row.description);
  if (!transactionDate || amount >= 0 || !merchant) return '';
  const candidates = await db.prepare(`
    SELECT id, merchant_name, description
    FROM card_transactions
    WHERE REPLACE(substr(transaction_date, 1, 10), '.', '-') = ?
      AND ABS(amount) = ?
    LIMIT 20
  `).bind(transactionDate, Math.abs(amount)).all<{ id: string; merchant_name: string; description: string }>();
  const match = (candidates.results || []).find((candidate) => {
    const candidateText = compactAccountingMatchText(`${candidate.merchant_name} ${candidate.description}`);
    return candidateText && (merchant.includes(candidateText) || candidateText.includes(merchant));
  });
  return match?.id || '';
}

type Session2LedgerPayload = {
  entry_date?: string;
  branch?: string;
  owner_name?: string;
  category?: string;
  item?: string;
  amount?: number;
  memo?: string;
  description?: string;
  merchant_name?: string;
  card_last4?: string;
  ledger_policy?: string;
  source_type?: 'bank' | 'checkCard';
  ledger_type?: 'expense' | 'expense_refund' | 'sales';
};

function normalizeLedgerDate(value: unknown): string {
  return String(value || '').trim().slice(0, 10);
}

function normalizeLedgerAmount(value: unknown): number {
  return Math.abs(Math.round(Number(value || 0)));
}

function normalizeLedgerPayload(body: Session2LedgerPayload) {
  const ledgerType = body.ledger_type === 'expense_refund' || body.ledger_type === 'sales' ? body.ledger_type : 'expense';
  return {
    entry_date: normalizeLedgerDate(body.entry_date),
    branch: String(body.branch || '').trim() === '전체' ? '' : String(body.branch || '').trim(),
    owner_name: String(body.owner_name || '').trim(),
    category: String(body.category || '').trim(),
    item: String(body.item || '').trim(),
    amount: normalizeLedgerAmount(body.amount),
    memo: String(body.memo || '').trim(),
    description: String(body.description || '').trim(),
    merchant_name: String(body.merchant_name || '').trim(),
    card_last4: String(body.card_last4 || '').replace(/\D/g, '').slice(-4),
    ledger_policy: String(body.ledger_policy || '지출원장').trim(),
    source_type: body.source_type === 'checkCard' ? 'checkCard' : 'bank',
    ledger_type: ledgerType,
    direction: ledgerType === 'sales' || ledgerType === 'expense_refund' ? 'income' : 'expense',
  };
}

// 총무보조(accountant_asst) 열람·수정 제한 — 팀장·관리자급·이사·대표자는 총무담당만
const RESTRICTED_ROLES_FOR_ASST = ['master', 'ceo', 'cc_ref', 'admin', 'director', 'manager'];
async function canAccessUserAccounting(db: D1Database, viewer: any, targetUserId: string): Promise<boolean> {
  void db;
  void viewer;
  void targetUserId;
  return true;
}

// GET /api/accounting - 전체 직원 회계 정보 목록 (총무보조는 제한 대상 제외)
accounting.get('/', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const viewer = c.get('user');
  const result = await db.prepare(`
    SELECT ua.*, u.name as user_name, u.branch, u.department, u.role, u.position_title
    FROM user_accounting ua
    JOIN users u ON u.id = ua.user_id
    WHERE u.approved = 1
    ORDER BY u.name ASC
  `).all();
  let accounts = result.results as any[];
  if (false && viewer.role === 'accountant_asst') {
    accounts = isRestrictedBranchForAsst(viewer.branch)
      ? []
      : accounts.filter((a: any) => sameBranchName(a.branch, viewer.branch) && !RESTRICTED_ROLES_FOR_ASST.includes(a.role));
  }
  return c.json({ accounts });
});

// GET /api/accounting/reports/labor-cost - 고정급 인건비 통합 출력
accounting.get('/reports/labor-cost', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const user = c.get('user');
  if (!canAccessLaborCostReport(user)) return c.json({ error: 'Permission denied.' }, 403);
  const db = c.env.DB;
  const result = await db.prepare(`
    SELECT
      ua.user_id,
      ua.salary,
      ua.position_allowance,
      ua.grade,
      ua.pay_type,
      u.name AS user_name,
      u.branch,
      u.department,
      u.position_title,
      u.role
    FROM user_accounting ua
    JOIN users u ON u.id = ua.user_id
    WHERE u.approved = 1
      AND u.role != 'resigned'
      AND COALESCE(ua.pay_type, 'salary') = 'salary'
      AND (COALESCE(ua.salary, 0) > 0 OR COALESCE(ua.position_allowance, 0) > 0)
    ORDER BY u.branch ASC, u.department ASC, u.position_title ASC, u.name ASC
  `).all<any>();
  const rows = (result.results || []).map((row: any) => ({
    user_id: row.user_id,
    name: row.user_name || '',
    branch: row.branch || '',
    department: row.department || '',
    position_title: row.position_title || '',
    grade: row.grade || '',
    role: row.role || '',
    salary: Number(row.salary || 0),
    position_allowance: Number(row.position_allowance || 0),
    total: Number(row.salary || 0) + Number(row.position_allowance || 0),
  }));
  const summary = rows.reduce((acc: any, row: any) => {
    acc.total_salary += row.salary;
    acc.total_allowance += row.position_allowance;
    acc.total_labor_cost += row.total;
    acc.staff_count += 1;
    return acc;
  }, { total_salary: 0, total_allowance: 0, total_labor_cost: 0, staff_count: 0 });
  return c.json({ rows, summary });
});

accounting.get('/rules/check-card', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  await ensureAccountingRuleTables(db);
  const cardRules = await db.prepare(`
    SELECT id, card_last4, branch, owner_name, memo, created_at, updated_at
    FROM accounting_card_rules
    ORDER BY branch ASC, owner_name ASC, card_last4 ASC
  `).all();
  const keywordRules = await db.prepare(`
    SELECT id, keyword, category, item, memo, created_at, updated_at
    FROM accounting_merchant_keyword_rules
    ORDER BY category ASC, item ASC, keyword ASC
  `).all();
  return c.json({
    card_rules: cardRules.results || [],
    keyword_rules: keywordRules.results || [],
  });
});

accounting.post('/rules/check-card/card', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingRuleTables(db);
  const body: any = await c.req.json().catch(() => ({}));
  const cardLast4 = String(body.card_last4 || body.last4 || '').replace(/\D/g, '').slice(-4);
  if (cardLast4.length !== 4) return c.json({ error: '카드 뒷자리 4자리가 필요합니다.' }, 400);
  const id = crypto.randomUUID();
  await db.prepare(`
    INSERT INTO accounting_card_rules (id, card_last4, branch, owner_name, memo, created_by, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(card_last4) DO UPDATE SET
      branch = excluded.branch,
      owner_name = excluded.owner_name,
      memo = excluded.memo,
      updated_by = excluded.updated_by,
      updated_at = datetime('now', '+9 hours')
  `).bind(id, cardLast4, String(body.branch || ''), String(body.owner_name || body.owner || ''), String(body.memo || ''), user?.sub || '', user?.sub || '').run();
  const row = await db.prepare('SELECT id, card_last4, branch, owner_name, memo, created_at, updated_at FROM accounting_card_rules WHERE card_last4 = ?')
    .bind(cardLast4)
    .first();
  return c.json({ rule: row });
});

accounting.put('/rules/check-card/card/:id', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingRuleTables(db);
  const id = c.req.param('id');
  const body: any = await c.req.json().catch(() => ({}));
  const cardLast4 = String(body.card_last4 || body.last4 || '').replace(/\D/g, '').slice(-4);
  if (cardLast4.length !== 4) return c.json({ error: '카드 뒷자리 4자리가 필요합니다.' }, 400);
  await db.prepare(`
    UPDATE accounting_card_rules
    SET card_last4 = ?, branch = ?, owner_name = ?, memo = ?, updated_by = ?, updated_at = datetime('now', '+9 hours')
    WHERE id = ?
  `).bind(cardLast4, String(body.branch || ''), String(body.owner_name || body.owner || ''), String(body.memo || ''), user?.sub || '', id).run();
  const row = await db.prepare('SELECT id, card_last4, branch, owner_name, memo, created_at, updated_at FROM accounting_card_rules WHERE id = ?')
    .bind(id)
    .first();
  return c.json({ rule: row });
});

accounting.delete('/rules/check-card/card/:id', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  await ensureAccountingRuleTables(db);
  await db.prepare('DELETE FROM accounting_card_rules WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ success: true });
});

accounting.post('/rules/check-card/keyword', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingRuleTables(db);
  const body: any = await c.req.json().catch(() => ({}));
  const keyword = String(body.keyword || '').trim();
  if (!keyword) return c.json({ error: '가맹점 키워드가 필요합니다.' }, 400);
  const id = crypto.randomUUID();
  await db.prepare(`
    INSERT INTO accounting_merchant_keyword_rules (id, keyword, category, item, memo, created_by, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(keyword) DO UPDATE SET
      category = excluded.category,
      item = excluded.item,
      memo = excluded.memo,
      updated_by = excluded.updated_by,
      updated_at = datetime('now', '+9 hours')
  `).bind(id, keyword, String(body.category || ''), String(body.item || ''), String(body.memo || ''), user?.sub || '', user?.sub || '').run();
  const row = await db.prepare('SELECT id, keyword, category, item, memo, created_at, updated_at FROM accounting_merchant_keyword_rules WHERE keyword = ?')
    .bind(keyword)
    .first();
  return c.json({ rule: row });
});

accounting.put('/rules/check-card/keyword/:id', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  await ensureAccountingRuleTables(db);
  const id = c.req.param('id');
  const body: any = await c.req.json().catch(() => ({}));
  const keyword = String(body.keyword || '').trim();
  if (!keyword) return c.json({ error: '가맹점 키워드가 필요합니다.' }, 400);
  await db.prepare(`
    UPDATE accounting_merchant_keyword_rules
    SET keyword = ?, category = ?, item = ?, memo = ?, updated_by = ?, updated_at = datetime('now', '+9 hours')
    WHERE id = ?
  `).bind(keyword, String(body.category || ''), String(body.item || ''), String(body.memo || ''), user?.sub || '', id).run();
  const row = await db.prepare('SELECT id, keyword, category, item, memo, created_at, updated_at FROM accounting_merchant_keyword_rules WHERE id = ?')
    .bind(id)
    .first();
  return c.json({ rule: row });
});

accounting.delete('/rules/check-card/keyword/:id', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  await ensureAccountingRuleTables(db);
  await db.prepare('DELETE FROM accounting_merchant_keyword_rules WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ success: true });
});

// GET /api/accounting/:userId - 특정 직원 회계 정보
accounting.get('/:userId', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const userId = c.req.param('userId')!;
  const db = c.env.DB;
  const viewer = c.get('user');
  if (!(await canAccessUserAccounting(db, viewer, userId))) {
    return c.json({ error: '해당 직원의 회계 정보 열람 권한이 없습니다.' }, 403);
  }

  await ensurePayTypeHistoryTable(db);
  const [account, previousEmployeeAccount] = await Promise.all([
    db.prepare(`
    SELECT ua.*, u.name as user_name, u.branch, u.department, u.role, u.position_title
    FROM user_accounting ua
    JOIN users u ON u.id = ua.user_id
    WHERE ua.user_id = ?
  `).bind(userId).first(),
    db.prepare(`
      SELECT salary, standard_sales, grade, position_allowance, effective_month
      FROM user_pay_type_history
      WHERE user_id = ?
        AND pay_type = 'salary'
        AND salary > 0
      ORDER BY effective_month DESC, created_at DESC, rowid DESC
      LIMIT 1
    `).bind(userId).first(),
  ]);

  return c.json({
    account: account ? {
      ...account,
      net_salary: (await getPayTypeSnapshotForMonth(db, userId, currentKstMonth())).net_salary,
    } : null,
    previous_employee_account: previousEmployeeAccount || null,
  });
});

// PUT /api/accounting/:userId - 직원 회계 정보 생성/수정 (급여, 직급)
accounting.put('/:userId', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const userId = c.req.param('userId')!;
  const viewer = c.get('user');
  if (!(await canAccessUserAccounting(c.env.DB, viewer, userId))) {
    return c.json({ error: '해당 직원의 회계 정보 수정 권한이 없습니다.' }, 403);
  }
  const { salary, net_salary, grade, position_allowance, pay_type, commission_rate, ssn, address, effective_month } = await c.req.json<{
    salary?: number;
    net_salary?: number | null;
    grade?: string;
    position_allowance?: number;
    pay_type?: string;
    commission_rate?: number;
    ssn?: string;
    address?: string;
    effective_month?: string;
  }>();
  const db = c.env.DB;

  // 사용자 존재 확인
  const user = await db.prepare('SELECT id, login_type FROM users WHERE id = ? AND approved = 1')
    .bind(userId)
    .first<{ id: string; login_type?: string }>();
  if (!user) return c.json({ error: '사용자를 찾을 수 없습니다.' }, 404);

  // 직급 유효성 검사
  if (grade !== undefined && !['', 'M1', 'M2', 'M3', 'M4'].includes(grade)) {
    return c.json({ error: '유효하지 않은 직급입니다.' }, 400);
  }

  const existing = await db.prepare('SELECT * FROM user_accounting WHERE user_id = ?').bind(userId).first();

  const newSalary = salary !== undefined ? salary : (existing as any)?.salary || 0;
  const newGrade = grade !== undefined ? grade : (existing as any)?.grade || '';
  const newAllowance = position_allowance !== undefined ? position_allowance : (existing as any)?.position_allowance || 0;
  const newPayType = pay_type !== undefined ? pay_type : (existing as any)?.pay_type || 'salary';
  const newCommRate = commission_rate !== undefined ? commission_rate : (existing as any)?.commission_rate || 0;
  const newSsn = ssn !== undefined ? ssn : (existing as any)?.ssn || '';
  const newAddress = address !== undefined ? address : (existing as any)?.address || '';
  const onlyNetSalaryChange = net_salary !== undefined && !!existing
    && newSalary === (existing.salary || 0)
    && newGrade === (existing.grade || '')
    && newAllowance === (existing.position_allowance || 0)
    && newPayType === (existing.pay_type || 'salary')
    && newCommRate === (existing.commission_rate || 0)
    && newSsn === (existing.ssn || '')
    && newAddress === (existing.address || '');
  const standardSales = onlyNetSalaryChange ? Number(existing.standard_sales || 0) : Math.round(newSalary * 1.3 * 4);
  if (!['salary', 'commission'].includes(String(newPayType))) {
    return c.json({ error: '정산유형은 급여제 또는 비율제만 선택할 수 있습니다.' }, 400);
  }
  if (net_salary != null && (newPayType !== 'salary' || !Number.isSafeInteger(net_salary) || net_salary <= 0)) {
    return c.json({ error: '세후 고정 급여는 급여제 직원에게 1원 이상의 정수로 설정해야 합니다.' }, 400);
  }
  const expectedPayType = (user.login_type || 'employee') === 'freelancer' ? 'commission' : 'salary';
  const existingPayType = (existing as any)?.pay_type;
  // 이미 설정된 정산유형(예: 정규직인데 비율제)은 그대로 두고 직급수당 등 편집을 허용한다.
  // 새로 다른 유형으로 바꾸려는 경우에만 차단(전환 버튼 유도).
  if (newPayType !== expectedPayType && newPayType !== existingPayType) {
    return c.json({
      error: expectedPayType === 'commission'
        ? '프리랜서 계정은 비율제로만 저장할 수 있습니다. 정규직 변경은 정규직 전환 버튼을 이용해 주세요.'
        : '일반 계정은 급여제로만 저장할 수 있습니다. 프리랜서 변경은 프리랜서 전환 버튼을 이용해 주세요.',
    }, 409);
  }
  const currentMonth = currentKstMonth();
  const effectiveMonth = effective_month === undefined
    ? currentMonth
    : normalizeYearMonth(effective_month);
  if (!effectiveMonth) {
    return c.json({ error: '적용 시작월은 YYYY-MM 형식이어야 합니다.' }, 400);
  }
  const effectiveMonthNumber = Number(effectiveMonth.slice(5, 7));
  if (effectiveMonthNumber < 1 || effectiveMonthNumber > 12) {
    return c.json({ error: '적용 시작월의 월은 01~12 사이여야 합니다.' }, 400);
  }
  if (effectiveMonth > currentMonth) {
    return c.json({ error: '적용 시작월은 현재 월 이후로 지정할 수 없습니다.' }, 400);
  }

  const payrollSaves = await db.prepare(
    'SELECT period, locked FROM payroll_saves WHERE user_id = ?'
  ).bind(userId).all<{ period: string; locked: number }>();
  const affectedPayroll = classifyPayrollSavesFromMonth(payrollSaves.results || [], effectiveMonth);
  if (affectedPayroll.locked.length > 0) {
    return c.json({
      error: `적용월 이후에 확정된 급여정산이 있습니다: ${affectedPayroll.locked.join(', ')}. 먼저 확정취소 후 수정하세요.`,
      locked_periods: affectedPayroll.locked,
    }, 409);
  }

  await ensureNetSalaryColumn(db);
  const latestHistory = await db.prepare(`
    SELECT effective_month
    FROM user_pay_type_history
    WHERE user_id = ?
    ORDER BY effective_month DESC, created_at DESC, rowid DESC
    LIMIT 1
  `).bind(userId).first<{ effective_month: string }>();
  const shouldUpdateCurrentAccount = !onlyNetSalaryChange && (!existing
    || !latestHistory?.effective_month
    || effectiveMonth >= latestHistory.effective_month);
  const accountingStatement = !shouldUpdateCurrentAccount
    ? null
    : existing
    ? db.prepare(`
      UPDATE user_accounting SET salary = ?, standard_sales = ?, grade = ?, position_allowance = ?, pay_type = ?, commission_rate = ?, ssn = ?, address = ?, updated_at = datetime('now')
      WHERE user_id = ?
    `).bind(newSalary, standardSales, newGrade, newAllowance, newPayType, newCommRate, newSsn, newAddress, userId)
    : db.prepare(`
      INSERT INTO user_accounting (id, user_id, salary, standard_sales, grade, position_allowance, pay_type, commission_rate, ssn, address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(crypto.randomUUID(), userId, newSalary, standardSales, newGrade, newAllowance, newPayType, newCommRate, newSsn, newAddress);
  const historyStatement = db.prepare(`
    INSERT OR REPLACE INTO user_pay_type_history (
      id, user_id, effective_month, pay_type, commission_rate, salary, standard_sales,
      grade, position_allowance, net_salary, source, changed_by
    ) VALUES (
      COALESCE((SELECT id FROM user_pay_type_history WHERE user_id = ? AND effective_month = ? AND source = 'accounting_update'), ?),
      ?, ?, ?, ?, ?, ?, ?, ?,
      COALESCE(?, (SELECT net_salary FROM user_pay_type_history WHERE user_id = ? AND effective_month = ? AND source = 'accounting_update')),
      'accounting_update', ?
    )
  `).bind(
    userId,
    effectiveMonth,
    crypto.randomUUID(),
    userId,
    effectiveMonth,
    newPayType,
    newCommRate,
    newSalary,
    standardSales,
    newGrade,
    newAllowance,
    net_salary === undefined ? null : net_salary ?? 0,
    userId,
    effectiveMonth,
    viewer.sub || '',
  );
  const snapshotInvalidationStatements = affectedPayroll.recalculable.map((period) => db.prepare(`
    UPDATE payroll_saves
    SET data = CASE
          WHEN json_valid(data) THEN json_set(data, '$.payroll_snapshot', NULL)
          ELSE data
        END,
        updated_at = datetime('now')
    WHERE user_id = ? AND period = ? AND locked = 0
  `).bind(userId, period));
  await db.batch([
    ...(accountingStatement ? [accountingStatement] : []),
    historyStatement,
    ...snapshotInvalidationStatements,
  ]);

  return c.json({
    success: true,
    salary: newSalary,
    standard_sales: standardSales,
    grade: newGrade,
    position_allowance: newAllowance,
    pay_type: newPayType,
    commission_rate: newCommRate,
    ssn: newSsn,
    address: newAddress,
    effective_month: effectiveMonth,
    current_account_updated: shouldUpdateCurrentAccount,
    recalculation_required_periods: affectedPayroll.recalculable,
  });
});

// PUT /api/accounting/:userId/grade - 직급 강등 (관리자급 이상만)
accounting.put('/:userId/grade', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const userId = c.req.param('userId')!;
  const { grade } = await c.req.json<{ grade: string }>();
  const db = c.env.DB;
  const viewer = c.get('user');
  if (!(await canAccessUserAccounting(db, viewer, userId))) {
    return c.json({ error: '해당 직원의 직급 수정 권한이 없습니다.' }, 403);
  }

  if (!['M1', 'M2', 'M3', 'M4'].includes(grade)) {
    return c.json({ error: '유효하지 않은 직급입니다.' }, 400);
  }

  const existing = await db.prepare('SELECT * FROM user_accounting WHERE user_id = ?').bind(userId).first();
  if (!existing) return c.json({ error: '회계 정보가 없습니다.' }, 404);

  await ensureNetSalaryColumn(db);
  const effectiveMonth = currentKstMonth();
  await db.batch([
    db.prepare(`
      UPDATE user_accounting SET grade = ?, updated_at = datetime('now') WHERE user_id = ?
    `).bind(grade, userId),
    db.prepare(`
      INSERT OR REPLACE INTO user_pay_type_history (
        id, user_id, effective_month, pay_type, commission_rate, salary, standard_sales,
        grade, position_allowance, net_salary, source, changed_by
      ) VALUES (
        COALESCE((SELECT id FROM user_pay_type_history WHERE user_id = ? AND effective_month = ? AND source = 'accounting_update'), ?),
        ?, ?, ?, ?, ?, ?, ?, ?,
        (SELECT net_salary FROM user_pay_type_history WHERE user_id = ? AND effective_month = ? AND source = 'accounting_update'),
        'accounting_update', ?
      )
    `).bind(
      userId,
      effectiveMonth,
      crypto.randomUUID(),
      userId,
      effectiveMonth,
      (existing as any).pay_type || 'salary',
      Number((existing as any).commission_rate || 0),
      Number((existing as any).salary || 0),
      Number((existing as any).standard_sales || 0),
      grade,
      Number((existing as any).position_allowance || 0),
      userId,
      effectiveMonth,
      viewer.sub || '',
    ),
  ]);

  return c.json({ success: true });
});

// GET /api/accounting/evaluations/:userId - 특정 직원의 매출 평가 이력
accounting.get('/evaluations/:userId', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const userId = c.req.param('userId')!;
  const db = c.env.DB;
  const viewer = c.get('user');
  if (!(await canAccessUserAccounting(db, viewer, userId))) {
    return c.json({ error: '해당 직원의 평가 이력 열람 권한이 없습니다.' }, 403);
  }

  const result = await db.prepare(`
    SELECT * FROM sales_evaluations WHERE user_id = ? ORDER BY period_start DESC
  `).bind(userId).all();

  return c.json({ evaluations: result.results });
});

// POST /api/accounting/evaluate - 2개월 단위 매출 평가 실행
// 현재 기간의 commissions 합산 → 기준매출 비교 → 결과 저장
accounting.post('/evaluate', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const { period_start, period_end } = await c.req.json<{ period_start: string; period_end: string }>();
  const db = c.env.DB;

  if (!period_start || !period_end) {
    return c.json({ error: '평가 기간을 지정해주세요.' }, 400);
  }

  // 회계 정보가 있는 모든 직원 조회
  const accounts = await db.prepare(`
    SELECT ua.*
    FROM user_accounting ua
    JOIN users u ON u.id = ua.user_id
    WHERE ua.salary > 0
      AND COALESCE(ua.standard_sales, 0) > 0
      AND ${SALES_EVALUATION_EMPLOYEE_FILTER}
  `).bind(SALES_EVALUATION_EXCLUDED_USER_ID).all();
  const results: any[] = [];

  for (const acc of accounts.results as any[]) {
    // 해당 기간의 완료된 수수료(매출) 합산
    const salesResult = await db.prepare(`
      SELECT COALESCE(SUM(CAST(REPLACE(REPLACE(win_price, ',', ''), '원', '') AS INTEGER)), 0) as total
      FROM commissions
      WHERE user_id = ? AND status = 'completed'
        AND created_at >= ? AND created_at <= ?
    `).bind(acc.user_id, period_start, period_end + ' 23:59:59').first<{ total: number }>();

    const totalSales = salesResult?.total || 0;
    const metTarget = totalSales >= acc.standard_sales ? 1 : 0;

    // 이전 평가에서 연속 미달 횟수 조회
    const prevEval = await db.prepare(`
      SELECT consecutive_misses FROM sales_evaluations
      WHERE user_id = ? AND period_start < ?
      ORDER BY period_start DESC LIMIT 1
    `).bind(acc.user_id, period_start).first<{ consecutive_misses: number }>();

    const prevMisses = prevEval?.consecutive_misses || 0;
    const consecutiveMisses = metTarget ? 0 : prevMisses + 1;

    // 기존 평가가 있으면 업데이트, 없으면 삽입
    const existing = await db.prepare(
      'SELECT id FROM sales_evaluations WHERE user_id = ? AND period_start = ?'
    ).bind(acc.user_id, period_start).first();

    if (existing) {
      await db.prepare(`
        UPDATE sales_evaluations SET total_sales = ?, met_target = ?, consecutive_misses = ?, updated_at = datetime('now')
        WHERE user_id = ? AND period_start = ?
      `).bind(totalSales, metTarget, consecutiveMisses, acc.user_id, period_start).run();
    } else {
      const id = crypto.randomUUID();
      await db.prepare(`
        INSERT INTO sales_evaluations (id, user_id, period_start, period_end, standard_sales, total_sales, met_target, consecutive_misses)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(id, acc.user_id, period_start, period_end, acc.standard_sales, totalSales, metTarget, consecutiveMisses).run();
    }

    results.push({
      user_id: acc.user_id,
      standard_sales: acc.standard_sales,
      total_sales: totalSales,
      met_target: metTarget,
      consecutive_misses: consecutiveMisses,
    });
  }

  return c.json({ success: true, results });
});

// GET /api/accounting/alerts - 대시보드용 경고 목록 (미달 + 강등 대상)
accounting.get('/alerts/dashboard', async (c) => {
  const db = c.env.DB;
  const viewer = c.get('user');
  if (![...ACCOUNTING_ROLES].includes(viewer.role as any) && !ACCOUNTING_ALERT_EXTRA_USER_IDS.includes(viewer.sub)) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }

  // 현재 기준 평가 기간 계산 (2개월 단위: 1-2월, 3-4월, 5-6월 ...)
  const now = new Date();
  const month = now.getMonth() + 1; // 1-12
  const year = now.getFullYear();
  // 현재 속한 2개월 구간
  const periodMonth = month % 2 === 0 ? month - 1 : month;
  const periodStart = `${year}-${String(periodMonth).padStart(2, '0')}-01`;
  const periodEndMonth = periodMonth + 1;
  const periodEndYear = periodEndMonth > 12 ? year + 1 : year;
  const actualEndMonth = periodEndMonth > 12 ? 1 : periodEndMonth;
  // 해당 월의 마지막 날
  const lastDay = new Date(periodEndYear, actualEndMonth, 0).getDate();
  const periodEnd = `${periodEndYear}-${String(actualEndMonth).padStart(2, '0')}-${lastDay}`;

  // 최근 평가에서 미달인 직원들
  const alerts = await db.prepare(`
    SELECT se.*, ua.salary, ua.grade, u.name as user_name, u.branch, u.department, u.role
    FROM sales_evaluations se
    JOIN user_accounting ua ON ua.user_id = se.user_id
    JOIN users u ON u.id = se.user_id
    WHERE se.met_target = 0
      AND ${SALES_EVALUATION_EMPLOYEE_FILTER}
    ORDER BY se.consecutive_misses DESC, se.period_start DESC
  `).bind(SALES_EVALUATION_EXCLUDED_USER_ID).all();

  // 강등 대상 (3회 연속 미달)
  const demotionCandidates = (alerts.results as any[]).filter((a: any) => a.consecutive_misses >= 3);

  // 현재 기간 미달 경고
  const currentPeriodAlerts = (alerts.results as any[]).filter((a: any) =>
    a.period_start >= periodStart && a.period_end <= periodEnd
  );

  // 총무보조 제한 대상 필터
  const isAsst = viewer.role === 'accountant_asst';
  const filterFn = (r: any) => !isAsst || !RESTRICTED_ROLES_FOR_ASST.includes(r.role);
  return c.json({
    alerts: (alerts.results as any[]).filter(filterFn),
    demotion_candidates: demotionCandidates.filter(filterFn),
    current_period_alerts: currentPeriodAlerts.filter(filterFn),
    current_period: { start: periodStart, end: periodEnd },
  });
});

// ━━━ 거래내역 첨부 (Bank Staging) ━━━

// POST /api/accounting/upload-bank — 은행 엑셀 업로드 → 업무성과 중복 체크 → 스테이징
// GET /api/accounting/card-settlements/list - 카드대기 매출과 카드/PG 정산 입금 대기 목록
accounting.get('/card-settlements/list', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  await ensureBankStagingColumns(db);
  await ensureCardSettlementColumns(db);
  const month = c.req.query('month') || '';

  let salesQuery = `
    SELECT sr.*, u.name as user_name, u.department as user_department
    FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    WHERE ${pendingCardSettlementSql('sr')}
  `;
  const salesParams: any[] = [];
  if (month) {
    salesQuery += ' AND (sr.deposit_date LIKE ? OR sr.contract_date LIKE ?)';
    salesParams.push(month + '%', month + '%');
  }
  salesQuery += ' ORDER BY sr.deposit_date ASC, sr.contract_date ASC, sr.created_at ASC';

  let settlementQuery = `
    SELECT * FROM bank_staging
    WHERE status = 'pending' AND category = 'card_settlement'
  `;
  const settlementParams: any[] = [];
  if (month) {
    settlementQuery += ' AND transaction_date LIKE ?';
    settlementParams.push(month + '%');
  }
  settlementQuery += ' ORDER BY transaction_date ASC, created_at ASC';

  const pendingSales = salesParams.length
    ? await db.prepare(salesQuery).bind(...salesParams).all()
    : await db.prepare(salesQuery).all();
  const settlements = settlementParams.length
    ? await db.prepare(settlementQuery).bind(...settlementParams).all()
    : await db.prepare(settlementQuery).all();

  return c.json({
    pending_sales: pendingSales.results || [],
    settlement_deposits: settlements.results || [],
  });
});

// POST /api/accounting/card-settlements/:id/confirm - 카드대기 매출을 실제 정산 입금 기준으로 확정
accounting.post('/card-settlements/:id/confirm', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  await ensureBankStagingColumns(db);
  await ensureCardSettlementColumns(db);
  const id = c.req.param('id');
  const { settlement_date, settlement_amount, staging_id, note } = await c.req.json<{
    settlement_date?: string;
    settlement_amount?: number;
    staging_id?: string;
    note?: string;
  }>();

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (!['confirmed', 'card_pending'].includes(record.status) || record.payment_type !== '카드' || String(record.card_deposit_date || '').trim()) {
    return c.json({ error: '카드대기 상태의 매출만 정산 확정할 수 있습니다.' }, 400);
  }

  let settlement = null as any;
  if (staging_id) {
    settlement = await db.prepare("SELECT * FROM bank_staging WHERE id = ? AND status = 'pending'").bind(staging_id).first<any>();
    if (!settlement) return c.json({ error: '선택한 카드 정산 입금 대기건을 찾을 수 없습니다.' }, 404);
  }

  const settleDate = (settlement_date || settlement?.transaction_date || new Date().toISOString().slice(0, 10)).trim();
  const netAmount = Math.abs(Number(settlement_amount || settlement?.amount || 0) || 0);
  const grossAmount = Math.abs(Number(record.amount || 0) || 0);
  const feeAmount = netAmount > 0 ? Math.max(grossAmount - netAmount, 0) : 0;
  const memo = (note || '').trim();
  const destinationPayrollMonth = dateMonth(settleDate);
  const lockedDestinationPayroll = await lockedPayrollPeriodForMonth(
    db,
    record.user_id,
    destinationPayrollMonth,
  );
  if (lockedDestinationPayroll) {
    return c.json({
      error: `${lockedDestinationPayroll} 급여정산이 이미 확정되어 해당 월로 카드 정산할 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: lockedDestinationPayroll,
    }, 409);
  }

  const settlementStatement = db.prepare(`
    UPDATE sales_records
    SET status = 'confirmed',
        card_deposit_date = ?,
        card_settlement_amount = ?,
        card_fee_amount = ?,
        card_settlement_staging_id = ?,
        card_settlement_note = ?,
        updated_at = datetime('now', '+9 hours')
    WHERE id = ?
      AND status IN ('confirmed', 'card_pending')
      AND payment_type = '카드'
      AND TRIM(COALESCE(card_deposit_date, '')) = ''
      AND (
        ? = ''
        OR EXISTS (
          SELECT 1
          FROM bank_staging bs
          WHERE bs.id = ?
            AND bs.status = 'pending'
            AND bs.category = 'card_settlement'
            AND bs.transaction_date = ?
            AND bs.amount = ?
        )
      )
      AND ${NO_LOCKED_PAYROLL_MONTH_SQL}
  `).bind(
    settleDate,
    netAmount,
    feeAmount,
    staging_id || '',
    memo,
    id,
    staging_id || '',
    staging_id || '',
    settlement?.transaction_date || '',
    Number(settlement?.amount || 0),
    record.user_id,
    destinationPayrollMonth,
    payrollPeriodLabel(destinationPayrollMonth),
  );

  if (!staging_id) {
    const settlementResult = await settlementStatement.run();
    if (Number(settlementResult.meta?.changes ?? 0) !== 1) {
      return c.json({ error: '카드 정산 중 급여 확정 또는 매출 상태가 변경되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
    }
  } else {
    const stagingStatement = db.prepare(`
      UPDATE bank_staging
      SET status = 'approved', matched_sales_id = ?, updated_at = datetime('now')
      WHERE id = ?
        AND status = 'pending'
        AND category = 'card_settlement'
        AND transaction_date = ?
        AND amount = ?
        AND EXISTS (
          SELECT 1
          FROM sales_records sr
          WHERE sr.id = ?
            AND sr.status = 'confirmed'
            AND sr.card_deposit_date = ?
            AND sr.card_settlement_staging_id = ?
        )
    `).bind(
      id,
      staging_id,
      settlement.transaction_date,
      Number(settlement.amount || 0),
      id,
      settleDate,
      staging_id,
    );
    const [settlementResult, stagingResult] = await db.batch([
      settlementStatement,
      stagingStatement,
    ]);
    if (
      Number(settlementResult.meta?.changes ?? 0) !== 1
      || Number(stagingResult.meta?.changes ?? 0) !== 1
    ) {
      return c.json({ error: '카드 정산 입금건이 이미 처리되었거나 급여/매출 상태가 변경되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
    }
  }

  return c.json({ success: true, sales_id: id, settlement_amount: netAmount, fee_amount: feeAmount, settlement_date: settleDate, confirmed_by: user.sub });
});

accounting.post('/upload-bank', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  await ensureBankStagingColumns(db);
  const { rows } = await c.req.json<{ rows: { depositor?: string; counterparty?: string; amount: number; transaction_date: string; description?: string; direction?: string; category?: string; purpose?: string; raw_json?: string }[] }>();

  if (!rows || rows.length === 0) return c.json({ error: '데이터가 없습니다.' }, 400);

  let inserted = 0;
  let autoExpenses = 0;
  let dupSales = 0;
  let dupStaging = 0;
  const skipped: string[] = [];

  for (const row of rows) {
    const direction = row.direction === 'expense' ? 'expense' : 'income';
    const depositor = normalizeBankText(row.depositor || row.counterparty);
    const counterparty = normalizeBankText(row.counterparty || row.depositor);
    const amount = Math.abs(Number(String(row.amount || 0).replace(/[^0-9.-]/g, '')) || 0);
    const description = normalizeBankText(row.description);
    const purpose = normalizeBankText(row.purpose) || '은행 지출 자동이관';
    const category = classifyBankRow(direction, counterparty || depositor, description, row.category);
    let txDate = row.transaction_date || '';
    if (typeof txDate === 'number') {
      const d = new Date((txDate - 25569) * 86400000);
      txDate = d.toISOString().slice(0, 10);
    }
    txDate = String(txDate).trim();

    if (!depositor || amount <= 0 || !txDate) {
      skipped.push(`${depositor || '?'}: 정보 부족`);
      continue;
    }

    if (direction === 'expense') {
      const autoKey = `bank:auto:${txDate}:${direction}:${depositor}:${amount}:${description}`;
      const existingExpense = await db.prepare(`
        SELECT id FROM sales_records
        WHERE journal_entry_id = ?
           OR (client_name = ? AND amount = ? AND contract_date = ? AND direction = 'expense')
        LIMIT 1
      `).bind(autoKey, depositor, amount, txDate).first();
      if (existingExpense) { dupSales++; continue; }

      const id = crypto.randomUUID();
      const destinationPayrollMonth = dateMonth(txDate);
      const expenseInsertResult = await db.prepare(`
        INSERT INTO sales_records (id, user_id, type, type_detail, client_name, depositor_name, amount, contract_date, deposit_date, status, confirmed_at, confirmed_by, branch, department, memo, payment_type, direction, journal_entry_id, exclude_from_count)
        SELECT ?, ?, '기타', ?, ?, ?, ?, ?, ?, 'confirmed', datetime('now', '+9 hours'), ?, ?, ?, ?, '이체', 'expense', ?, 1
        WHERE ${NO_LOCKED_PAYROLL_MONTH_SQL}
      `).bind(
        id, user.sub, purpose, depositor, depositor, amount, txDate, txDate,
        user.sub, user.branch || '', user.department || '', description, autoKey,
        user.sub, destinationPayrollMonth, payrollPeriodLabel(destinationPayrollMonth),
      ).run();
      if (Number(expenseInsertResult.meta?.changes ?? 0) !== 1) {
        skipped.push(`${depositor}: ${payrollPeriodLabel(destinationPayrollMonth)} 급여 확정 월이라 자동 지출 이관 안 함`);
        continue;
      }
      autoExpenses++;
      continue;
    }

    // 1. 업무성과 중복 체크 (입금자명/고객명 + 금액 + 입금일)
    if (direction === 'income' && category === 'sales_match') {
      const salesDup = await db.prepare(`
        SELECT id FROM sales_records
        WHERE direction = 'income'
          AND (depositor_name = ? OR client_name = ?)
          AND amount = ?
          AND (deposit_date = ? OR contract_date = ?)
        LIMIT 1
      `).bind(depositor, depositor, amount, txDate, txDate).first();
      if (salesDup) { dupSales++; continue; }
    }

    // 2. 스테이징 내 중복 체크
    const stagingDup = await db.prepare(
      "SELECT id FROM bank_staging WHERE depositor = ? AND amount = ? AND transaction_date = ? AND COALESCE(direction, 'income') = ? LIMIT 1"
    ).bind(depositor, amount, txDate, direction).first();
    if (stagingDup) { dupStaging++; continue; }

    const id = crypto.randomUUID();
    await db.prepare(
      'INSERT INTO bank_staging (id, depositor, amount, transaction_date, description, created_by, direction, counterparty, category, raw_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, depositor, amount, txDate, description, user.sub, direction, counterparty || depositor, category, row.raw_json || '').run();
    inserted++;
  }

  return c.json({ success: true, total: rows.length, inserted, autoExpenses, dupSales, dupStaging, skipped });
});

// GET /api/accounting/staging — 스테이징 목록 조회
accounting.get('/staging', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const db = c.env.DB;
  await ensureBankStagingColumns(db);
  const month = c.req.query('month') || '';

  let query = "SELECT * FROM bank_staging WHERE status = 'pending'";
  const params: any[] = [];
  if (month) {
    query += ' AND transaction_date LIKE ?';
    params.push(month + '%');
  }
  query += ' ORDER BY transaction_date DESC, created_at DESC';

  const result = params.length > 0
    ? await db.prepare(query).bind(...params).all()
    : await db.prepare(query).all();

  return c.json({ items: result.results });
});

// POST /api/accounting/staging/:id/to-sales — 스테이징 → 매출전체로 이동 (새 매출 생성)
accounting.post('/staging/:id/to-sales', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  await ensureBankStagingColumns(db);
  const stagingId = c.req.param('id');
  const { type, user_id, type_detail, direction } = await c.req.json<{ type: string; user_id?: string; type_detail?: string; direction?: string }>();

  const item = await db.prepare("SELECT * FROM bank_staging WHERE id = ? AND status = 'pending'").bind(stagingId).first<any>();
  const entryDirection = direction === 'expense' || item?.direction === 'expense' ? 'expense' : 'income';
  const entryType = type || (entryDirection === 'expense' ? '지출' : '기타수입');
  if (!item) return c.json({ error: '항목을 찾을 수 없습니다.' }, 404);

  // 담당자 정보
  const assignee = user_id
    ? await db.prepare('SELECT id, name, branch, department FROM users WHERE id = ?').bind(user_id).first<any>()
    : null;
  const salesOwnerId = assignee?.id || user.sub;
  const destinationPayrollMonth = dateMonth(item.transaction_date);
  const lockedDestinationPayroll = await lockedPayrollPeriodForMonth(
    db,
    salesOwnerId,
    destinationPayrollMonth,
  );
  if (lockedDestinationPayroll) {
    return c.json({
      error: `${lockedDestinationPayroll} 급여정산이 이미 확정되어 해당 월의 매출로 이동할 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: lockedDestinationPayroll,
    }, 409);
  }

  const salesId = crypto.randomUUID();
  const insertStatement = db.prepare(`
    INSERT INTO sales_records (id, user_id, type, type_detail, client_name, depositor_name, amount, contract_date, deposit_date, status, confirmed_at, confirmed_by, branch, department, attribution_branch, memo, payment_type, direction)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', datetime('now', '+9 hours'), ?, ?, ?, ?, ?, '이체', ?
    WHERE ${NO_LOCKED_PAYROLL_MONTH_SQL}
      AND EXISTS (
        SELECT 1
        FROM bank_staging bs
        WHERE bs.id = ?
          AND bs.status = 'pending'
          AND bs.depositor = ?
          AND bs.amount = ?
          AND bs.transaction_date = ?
          AND COALESCE(bs.description, '') = ?
          AND COALESCE(bs.direction, 'income') = ?
      )
  `).bind(
    salesId, salesOwnerId, entryType, type_detail || '',
    item.depositor, item.depositor, item.amount,
    item.transaction_date, item.transaction_date,
    user.sub, assignee?.branch || user.branch || '', assignee?.department || user.department || '',
    resolveSalesAttributionBranch(assignee?.name || (assignee ? '' : user.name)),
    item.description || '거래내역 첨부에서 이동', entryDirection,
    salesOwnerId, destinationPayrollMonth, payrollPeriodLabel(destinationPayrollMonth),
    stagingId,
    item.depositor,
    Number(item.amount || 0),
    item.transaction_date,
    item.description || '',
    item.direction || 'income',
  );
  const stagingStatement = db.prepare(`
    UPDATE bank_staging
    SET status = 'approved', matched_sales_id = ?, updated_at = datetime('now')
    WHERE id = ?
      AND status = 'pending'
      AND depositor = ?
      AND amount = ?
      AND transaction_date = ?
      AND COALESCE(description, '') = ?
      AND COALESCE(direction, 'income') = ?
      AND EXISTS (
        SELECT 1
        FROM sales_records sr
        WHERE sr.id = ?
          AND sr.user_id = ?
          AND sr.status = 'confirmed'
          AND sr.deposit_date = ?
          AND COALESCE(sr.direction, 'income') = ?
      )
  `).bind(
    salesId,
    stagingId,
    item.depositor,
    Number(item.amount || 0),
    item.transaction_date,
    item.description || '',
    item.direction || 'income',
    salesId,
    salesOwnerId,
    item.transaction_date,
    entryDirection,
  );
  const [insertResult, stagingResult] = await db.batch([
    insertStatement,
    stagingStatement,
  ]);
  if (
    Number(insertResult.meta?.changes ?? 0) !== 1
    || Number(stagingResult.meta?.changes ?? 0) !== 1
  ) {
    return c.json({ error: '입금건이 이미 처리되었거나 매출 이동 중 급여가 확정되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
  }

  return c.json({ success: true, sales_id: salesId });
});

// DELETE /api/accounting/staging/:id — 스테이징 항목 삭제 (무시)
accounting.delete('/staging/:id', requireRole(...ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare("UPDATE bank_staging SET status = 'dismissed', updated_at = datetime('now') WHERE id = ?").bind(id).run();
  return c.json({ success: true });
});

export default accounting;
