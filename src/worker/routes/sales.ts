import { validateSalesProxy } from '../../shared/sales-proxy.ts';
import { ensureSalesProxySchema } from '../lib/sales-proxy-schema.ts';
import { Hono } from 'hono';
import { winningAuctionKind, winningAuctionDetail } from '../../shared/winning-auction.ts';
import { ensureAuctionScheduleTable } from '../lib/auction-schedule-schema.ts';
import type { AuthEnv } from '../types';
import { authMiddleware, requireRole } from '../middleware/auth';
import { sendAlimtalkByTemplate, APP_URL } from '../alimtalk';
import { branchAliases, isHeadOfficeBranch, normalizeBranchName, sameBranchName } from '../lib/branchAliases';
import { getAdminVisibleBranches } from '../lib/branch-approval-overrides';
import { resolveSalesRecordSqlScope } from '../lib/sales-record-scope';
import {
  kstDateOnly,
  refundApprovalMonth,
  refundRecoveryOriginDate,
} from '../../shared/refund-recovery';
import { loadPayrollRefundRecoveries, resolveRefundRecovery } from '../lib/refund-recovery';
import { accountingEntryInitialStatus, effectiveSalesStatus, normalizeSalesRecognition } from '../../shared/sales-recognition';
import { confirmedSalesSql, recognizedSalesDateSql, salesMonthlyReportingPeriodSql, salesPeriodSql } from '../lib/sales-recognition';
import { canUseRequestedSalesOwner } from '../../shared/sales-assignment';
import {
  canCancelSalesRefundRequest,
  canRevertCompletedSalesRefund,
  restoredSalesStatusAfterRefundRequestCancel,
  restoredSalesStatusAfterRefundRevert,
} from '../../shared/sales-refund-request-cancel';
import { isValidCustomerPhone, normalizeCustomerName, normalizeCustomerPhone } from '../../shared/sales-customer-identity';
import { resolveSalesCustomer, searchSalesCustomers } from '../lib/sales-customer-master';
import { resolveSalesAttributionBranch } from '../lib/sales-attribution';
import {
  CONTRACT_AWARD_MONTHLY_POLICY_FROM,
  rankContractPerformanceCandidates,
} from '../../shared/contract-award';
import {
  isContractAwardRecipient,
  loadCompanyContractRanking,
  loadLegacyBranchContractRanking,
} from '../lib/contract-award-ranking';
import {
  assertLawitgoWinningSaleDeletable,
  ensureLawitgoWinningSchema,
  LawitgoWinningOverrideError,
  LawitgoWinningSaleDeleteBlockedError,
  type LawitgoWinningOverrideInput,
  type LawitgoWinningOverrideContext,
  type ValidatedLawitgoWinningOverride,
  prepareLawitgoWinningOverrideContext,
  stageLawitgoWinningOutbox,
  upsertLawitgoWinningOverride,
  upsertValidatedLawitgoWinningOverride,
  validateLawitgoWinningOverrideInput,
} from '../lib/lawitgo-winning-delivery';
import {
  ensureEmploymentTypeHistoryTable,
  resolveEmploymentTypeFromHistory,
  type EmploymentTypeHistoryRow,
} from '../lib/employment-conversion';
import {
  ensurePayTypeHistoryTable,
  resolvePayTypeSnapshotFromHistory,
  type PayTypeHistorySnapshot,
} from '../lib/pay-type-history';
import { SALES_EXPORT_ROLES } from '../../shared/sales-export';
import { monthlySalesContribution } from '../../shared/sales-monthly-reporting';
import { canManageOwnedBusinessWrite } from '../../shared/owned-write-access';
import { normalizeSalesBulkDeleteIds } from '../../shared/sales-bulk-delete';

const sales = new Hono<AuthEnv>();
sales.use('*', authMiddleware);
sales.use('*', async (c, next) => { await ensureSalesProxySchema(c.env.DB); await next(); });

const ACCOUNTING_ROLES = ['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'] as const;
const EDIT_ACCOUNTING_ROLES = ['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'] as const;
const PROXY_FINANCIAL_EDIT_ROLES = ['master', 'accountant', 'accountant_asst'] as const;
const TEST_ACCOUNT_KEYWORDS = ['test', '테스트', 'dummy', 'sample', 'example', '임시'];
const CASE_ALLOWANCE_SALES_EXCLUDE_FROM_DATE = '2026-06-01';

async function canAccessSalesRecordMutation(
  db: D1Database,
  user: AuthEnv['Variables']['user'],
  recordId: string,
): Promise<boolean> {
  const scope = await resolveSalesRecordSqlScope(db, user);
  if (!scope.sql) return true;
  const row = await db.prepare(`
    SELECT 1 AS allowed
    FROM sales_records sr
    LEFT JOIN users u ON u.id = sr.user_id
    WHERE sr.id = ? AND ${scope.sql}
    LIMIT 1
  `).bind(recordId, ...scope.params).first<{ allowed: number }>();
  return Boolean(row);
}
const NO_LOCKED_PAYROLL_SALE_SQL = `NOT EXISTS (
  SELECT 1
  FROM payroll_saves locked_payroll
  LEFT JOIN json_each(
      CASE
        WHEN json_valid(locked_payroll.data)
          THEN COALESCE(json_extract(locked_payroll.data, '$.payroll_snapshot.response.records'), '[]')
        ELSE '[]'
      END
    ) locked_record ON 1 = 1
  WHERE locked_payroll.user_id = ? AND locked_payroll.locked = 1
    AND (
      CAST(json_extract(locked_record.value, '$.id') AS TEXT) = ?
      OR (
        COALESCE(
          CASE WHEN json_valid(locked_payroll.data)
            THEN json_type(locked_payroll.data, '$.payroll_snapshot.response.records')
          END,
          ''
        ) != 'array'
        AND EXISTS (
          SELECT 1 FROM sales_records legacy_sale
          WHERE legacy_sale.id = ?
            AND locked_payroll.period IN (
              CASE
                WHEN COALESCE(legacy_sale.payment_type, '') = '카드'
                  THEN substr(COALESCE(legacy_sale.card_deposit_date, ''), 1, 7)
                WHEN COALESCE(legacy_sale.payment_type, '') != ''
                  THEN substr(COALESCE(legacy_sale.deposit_date, ''), 1, 7)
                ELSE substr(COALESCE(legacy_sale.contract_date, ''), 1, 7)
              END,
              substr(
                CASE
                  WHEN COALESCE(legacy_sale.payment_type, '') = '카드' THEN COALESCE(legacy_sale.card_deposit_date, '')
                  WHEN COALESCE(legacy_sale.payment_type, '') != '' THEN COALESCE(legacy_sale.deposit_date, '')
                  ELSE COALESCE(legacy_sale.contract_date, '')
                END,
                1,
                4
              ) || '년 ' || CAST(substr(
                CASE
                  WHEN COALESCE(legacy_sale.payment_type, '') = '카드' THEN COALESCE(legacy_sale.card_deposit_date, '')
                  WHEN COALESCE(legacy_sale.payment_type, '') != '' THEN COALESCE(legacy_sale.deposit_date, '')
                  ELSE COALESCE(legacy_sale.contract_date, '')
                END,
                6,
                2
              ) AS INTEGER) || '월'
            )
        )
      )
    )
)`;

const NO_LOCKED_PAYROLL_MONTH_SQL = `NOT EXISTS (
  SELECT 1
  FROM payroll_saves destination_payroll
  WHERE destination_payroll.user_id = ?
    AND destination_payroll.locked = 1
    AND destination_payroll.period IN (?, ?)
)`;

const PAYROLL_MONTH_OPEN_OR_SALE_INCLUDED_SQL = `(
  NOT EXISTS (
    SELECT 1
    FROM payroll_saves destination_payroll
    WHERE destination_payroll.user_id = ?
      AND destination_payroll.locked = 1
      AND destination_payroll.period IN (?, ?)
  )
  OR EXISTS (
    SELECT 1
    FROM payroll_saves destination_payroll
    JOIN json_each(
      CASE
        WHEN json_valid(destination_payroll.data)
          AND json_type(destination_payroll.data, '$.payroll_snapshot.response.records') = 'array'
          THEN json_extract(destination_payroll.data, '$.payroll_snapshot.response.records')
        ELSE '[]'
      END
    ) destination_record
    WHERE destination_payroll.user_id = ?
      AND destination_payroll.locked = 1
      AND destination_payroll.period IN (?, ?)
      AND CAST(json_extract(destination_record.value, '$.id') AS TEXT) = ?
      AND COALESCE(json_extract(destination_record.value, '$.refund_amount'), 0) = ?
  )
)`;

const NO_LOCKED_PAYROLL_REFUND_ABOVE_SQL = `NOT EXISTS (
  SELECT 1
  FROM payroll_saves locked_payroll
  JOIN json_each(
    CASE
      WHEN json_valid(locked_payroll.data)
        AND json_type(locked_payroll.data, '$.payroll_snapshot.response.records') = 'array'
        THEN json_extract(locked_payroll.data, '$.payroll_snapshot.response.records')
      ELSE '[]'
    END
  ) locked_record
  WHERE locked_payroll.user_id = ? AND locked_payroll.locked = 1
    AND CAST(json_extract(locked_record.value, '$.id') AS TEXT) = ?
    AND COALESCE(json_extract(locked_record.value, '$.refund_amount'), 0) > ?
)`;

function payrollPeriodLabel(month: string): string {
  const [year, monthText] = month.split('-');
  return `${Number(year)}년 ${Number(monthText)}월`;
}

function payrollPeriodMonth(period: string): string {
  const value = String(period || '').trim();
  if (/^\d{4}-\d{2}$/.test(value)) return value;
  const korean = value.match(/^(\d{4})년\s*(\d{1,2})월$/);
  return korean ? `${korean[1]}-${String(Number(korean[2])).padStart(2, '0')}` : '';
}

function payrollRecognitionMonth(record: Record<string, unknown>): string {
  if (effectiveSalesStatus(record) !== 'confirmed') return '';
  const paymentType = String(record.payment_type || '');
  const recognizedDate = paymentType === '카드'
    ? String(record.card_deposit_date || '')
    : paymentType
      ? String(record.deposit_date || '')
      : String(record.contract_date || '');
  const month = recognizedDate.trim().slice(0, 7);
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

async function lockedPayrollSnapshotIncludesSale(
  db: D1Database,
  userId: string,
  month: string,
  salesRecordId: string,
  expectedRefundAmount: number,
): Promise<boolean> {
  if (!month) return false;
  const row = await db.prepare(`
    SELECT 1 AS found
    FROM payroll_saves locked_payroll
    JOIN json_each(
      CASE
        WHEN json_valid(locked_payroll.data)
          AND json_type(locked_payroll.data, '$.payroll_snapshot.response.records') = 'array'
          THEN json_extract(locked_payroll.data, '$.payroll_snapshot.response.records')
        ELSE '[]'
      END
    ) locked_record
    WHERE locked_payroll.user_id = ?
      AND locked_payroll.locked = 1
      AND locked_payroll.period IN (?, ?)
      AND CAST(json_extract(locked_record.value, '$.id') AS TEXT) = ?
      AND COALESCE(json_extract(locked_record.value, '$.refund_amount'), 0) = ?
    LIMIT 1
  `).bind(
    userId,
    month,
    payrollPeriodLabel(month),
    salesRecordId,
    expectedRefundAmount,
  ).first<{ found: number }>().catch(() => null);
  return Number(row?.found) === 1;
}

async function payrollRestorationDestination(
  db: D1Database,
  record: Record<string, unknown>,
  restoredStatus: string,
  restoredRefundAmount = Number(record.refund_amount) || 0,
): Promise<{ month: string; blockedPeriod: string }> {
  const month = payrollRecognitionMonth({ ...record, status: restoredStatus });
  const lockedPeriod = await lockedPayrollPeriodForMonth(db, String(record.user_id || ''), month);
  if (!lockedPeriod) return { month, blockedPeriod: '' };
  const alreadyIncluded = await lockedPayrollSnapshotIncludesSale(
    db,
    String(record.user_id || ''),
    month,
    String(record.id || ''),
    restoredRefundAmount,
  );
  return { month, blockedPeriod: alreadyIncluded ? '' : lockedPeriod };
}

async function lockedPayrollRefundFloor(
  db: D1Database,
  userId: string,
  salesRecordId: string,
): Promise<{ period: string; amount: number } | null> {
  const row = await db.prepare(`
    SELECT locked_payroll.period,
      MAX(COALESCE(json_extract(locked_record.value, '$.refund_amount'), 0)) AS amount
    FROM payroll_saves locked_payroll
    JOIN json_each(
      CASE
        WHEN json_valid(locked_payroll.data)
          AND json_type(locked_payroll.data, '$.payroll_snapshot.response.records') = 'array'
          THEN json_extract(locked_payroll.data, '$.payroll_snapshot.response.records')
        ELSE '[]'
      END
    ) locked_record
    WHERE locked_payroll.user_id = ? AND locked_payroll.locked = 1
      AND CAST(json_extract(locked_record.value, '$.id') AS TEXT) = ?
    GROUP BY locked_payroll.period
    ORDER BY amount DESC, locked_payroll.period
    LIMIT 1
  `).bind(userId, salesRecordId).first<{ period: string; amount: number }>().catch(() => null);
  return row ? { period: String(row.period || ''), amount: Number(row.amount) || 0 } : null;
}

function excludeCaseAllowanceSalesSql(alias = 'sr'): string {
  return `NOT (
    COALESCE(${alias}.contract_date, '') >= '${CASE_ALLOWANCE_SALES_EXCLUDE_FROM_DATE}'
    AND (
      COALESCE(${alias}.type_detail, '') LIKE '명도성과금%'
      OR COALESCE(${alias}.external_id, '') LIKE 'myungdo-bonus-%'
    )
  )`;
}

// admin 권한 확장: 본인 지사 외 추가 지사 열람 가능 (특정 사용자 예외)
// 진성헌(서초·admin·본부장): 서초 + 대전 매출 열람
const ADMIN_EXTRA_BRANCHES: Record<string, string[]> = {
  'c32c3021-b8f6-42f8-b977-7e6e53a7e6f6': ['대전지사'], // 진성헌
};

// 활동 내역 로그 기록 대상 역할 (총무/총무보조만)
const LOGGED_ROLES = new Set(['accountant', 'accountant_asst']);

function hasAlimtalkBranch(settings: string | null | undefined, branch: string | null | undefined): boolean {
  const normalizedBranch = normalizeBranchName(branch);
  if (!settings || !normalizedBranch) return false;
  return settings.split(',').some((value) => sameBranchName(value, normalizedBranch));
}

type LogUser = { sub: string; name?: string; role: string };
type LogInput = {
  action: 'update' | 'delete' | 'status_change' | 'refund_approve' | 'refund_request_cancel' | 'refund_revert' | 'refund_recovery_resolve' | 'deposit_claim_approve' | 'deposit_delete' | 'payment_method_change' | 'memo_add' | 'memo_update' | 'memo_delete';
  target_type?: string;
  target_id: string;
  target_label: string;
  diff_summary: string;
  before?: any;
  after?: any;
};

async function lockedPayrollPeriodContainingSale(
  db: D1Database,
  userId: string,
  salesRecordId: string,
): Promise<string> {
  const row = await db.prepare(`
    SELECT ps.period
    FROM payroll_saves ps
    LEFT JOIN json_each(
        CASE
          WHEN json_valid(ps.data)
            THEN COALESCE(json_extract(ps.data, '$.payroll_snapshot.response.records'), '[]')
          ELSE '[]'
        END
      ) snapshot_record ON 1 = 1
    LEFT JOIN sales_records legacy_sale ON legacy_sale.id = ?
    WHERE ps.user_id = ? AND ps.locked = 1
      AND (
        CAST(json_extract(snapshot_record.value, '$.id') AS TEXT) = ?
        OR (
          COALESCE(
            CASE WHEN json_valid(ps.data)
              THEN json_type(ps.data, '$.payroll_snapshot.response.records')
            END,
            ''
          ) != 'array'
          AND (
            CASE
              WHEN ps.period GLOB '????-??' THEN ps.period
              ELSE substr(ps.period, 1, 4) || '-' || printf('%02d', CAST(
                replace(replace(substr(ps.period, 6), '월', ''), ' ', '') AS INTEGER
              ))
            END
          ) = (
            CASE
              WHEN COALESCE(legacy_sale.payment_type, '') = '카드'
                THEN substr(COALESCE(legacy_sale.card_deposit_date, ''), 1, 7)
              WHEN COALESCE(legacy_sale.payment_type, '') != ''
                THEN substr(COALESCE(legacy_sale.deposit_date, ''), 1, 7)
              ELSE substr(COALESCE(legacy_sale.contract_date, ''), 1, 7)
            END
          )
        )
      )
    ORDER BY ps.period
    LIMIT 1
  `).bind(salesRecordId, userId, salesRecordId).first<{ period: string }>().catch(() => null);
  return String(row?.period || '');
}

async function logActivity(db: D1Database, user: LogUser, input: LogInput, sourcePage: string = 'sales') {
  if (!LOGGED_ROLES.has(user.role)) return;
  try {
    await db.prepare(`
      INSERT INTO accounting_activity_logs
        (id, actor_id, actor_name, actor_role, action, target_type, target_id, target_label, diff_summary, before_snapshot, after_snapshot, source_page, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+9 hours'))
    `).bind(
      crypto.randomUUID(), user.sub, user.name || '', user.role,
      input.action, input.target_type || 'sales_record', input.target_id,
      input.target_label || '', input.diff_summary || '',
      input.before ? JSON.stringify(input.before) : null,
      input.after ? JSON.stringify(input.after) : null,
      sourcePage || 'sales',
    ).run();
  } catch (e) {
    console.error('[activity-log] failed:', e);
  }
}

// 컨텍스트(c)에서 X-Source-Page 헤더를 읽어 'sales' | 'accounting' 반환 (기본 'sales')
function getSourcePage(c: any): string {
  const v = c.req.header('X-Source-Page') || c.req.header('x-source-page');
  if (v === 'accounting' || v === 'sales') return v;
  return 'sales';
}

// 매출 레코드를 사람이 읽기 쉬운 라벨로 변환
function recordLabel(r: any): string {
  const name = r.client_name || r.depositor_name || '미기재';
  const amt = Number(r.amount || 0).toLocaleString('ko-KR');
  const date = r.contract_date || '';
  return `${date} ${name} ${amt}원`.trim();
}

// 전후 diff 요약 생성 (변경된 필드만)
function buildDiff(before: any, after: any, fields: { key: string; label: string; fmt?: (v: any) => string }[]): string {
  const parts: string[] = [];
  for (const f of fields) {
    const b = before[f.key];
    const a = after[f.key];
    if ((b ?? '') === (a ?? '')) continue;
    const bv = f.fmt ? f.fmt(b) : String(b ?? '');
    const av = f.fmt ? f.fmt(a) : String(a ?? '');
    parts.push(`${f.label}: ${bv || '(없음)'} → ${av || '(없음)'}`);
  }
  return parts.join(', ');
}

function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthRange(endMonth: string, count: number): string[] {
  const match = String(endMonth || '').match(/^(\d{4})-(\d{2})$/);
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const end = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - (count - 1 - i), 1));
    return monthKey(d);
  });
}

function monthRangeBetween(startMonth: string, endMonth: string): string[] | null {
  const startMatch = String(startMonth || '').match(/^(\d{4})-(\d{2})$/);
  if (!startMatch) return null;
  const endMatch = String(endMonth || '').match(/^(\d{4})-(\d{2})$/);
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const start = new Date(Date.UTC(Number(startMatch[1]), Number(startMatch[2]) - 1, 1));
  const end = endMatch ? new Date(Date.UTC(Number(endMatch[1]), Number(endMatch[2]) - 1, 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  if (start > end) return [];
  const months: string[] = [];
  const cursor = new Date(start);
  while (cursor <= end && months.length < 12) {
    months.push(monthKey(cursor));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return months;
}

type SalesWinningSourceRequest = {
  auction_kind?: unknown;
  client_name?: unknown;
  client_phone?: unknown;
  contract_date?: unknown;
  court?: unknown;
  case_number?: unknown;
  property_type?: unknown;
};

function winningSourceText(value: unknown): string {
  return String(value || '').trim();
}

function parseWinningSourceData(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function buildSalesWinningOverrideInput(
  request: SalesWinningSourceRequest,
  assigneeUserId: string,
  linkedSource: unknown = {},
): LawitgoWinningOverrideInput {
  const source = parseWinningSourceData(linkedSource);
  return {
    auctionKind: winningAuctionKind(source.auctionKind || request.auction_kind),
    customerName: winningSourceText(request.client_name),
    customerPhone: winningSourceText(request.client_phone),
    court: winningSourceText(request.court) || winningSourceText(source.court),
    caseNumber: winningSourceText(request.case_number) || winningSourceText(source.caseNo),
    propertyType: winningSourceText(request.property_type) || winningSourceText(source.propertyType),
    winningDate: winningSourceText(request.contract_date).slice(0, 10),
    assigneeUserId: winningSourceText(assigneeUserId),
  };
}

async function cleanupFailedWinningSale(db: D1Database, salesRecordId: string): Promise<void> {
  try {
    await assertLawitgoWinningSaleDeletable(db, salesRecordId);
  } catch (error) {
    console.error('[sales] preserved a Lawitgo sending/sent sale during failed-create cleanup', error);
    return;
  }

  try {
    await db.batch([
      db.prepare("DELETE FROM lawitgo_winning_outbox WHERE sales_record_id = ? AND status NOT IN ('sending', 'sent')").bind(salesRecordId),
      db.prepare('DELETE FROM lawitgo_winning_overrides WHERE sales_record_id = ?').bind(salesRecordId),
    ]);
  } catch (error) {
    console.error('[sales] failed to clean up incomplete Lawitgo winning metadata', error);
  }

  // The metadata tables may not exist yet on an older database. Always attempt
  // the source sale deletion separately so a failed snapshot can never leave a
  // half-created winning record behind.
  try {
    await db.prepare('DELETE FROM sales_records WHERE id = ?').bind(salesRecordId).run();
  } catch (error) {
    console.error('[sales] failed to clean up incomplete Lawitgo winning sale', error);
  }
}

const SALES_DIFF_FIELDS = [
  { key: 'type', label: '유형' },
  { key: 'type_detail', label: '사건내용' },
  { key: 'client_name', label: '고객명' },
  { key: 'depositor_name', label: '입금자명' },
  { key: 'amount', label: '금액', fmt: (v: any) => Number(v || 0).toLocaleString('ko-KR') + '원' },
  { key: 'contract_date', label: '계약일' },
  { key: 'deposit_date', label: '입금일' },
  { key: 'card_deposit_date', label: '카드정산일' },
  { key: 'tax_invoice_date', label: '증빙일자' },
  { key: 'tax_invoice_type', label: '증빙구분' },
  { key: 'payment_type', label: '결제방식' },
  { key: 'status', label: '상태' },
  { key: 'memo', label: '메모' },
];

// ━━━ 매출 내역 CRUD ━━━

// GET /api/sales — 매출 목록 (권한별 필터)
sales.get('/', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  await ensureAuctionScheduleTable(db);
  await ensureLawitgoWinningSchema(db);
  const { month, month_end, user_id: filterUserId, date_mode } = c.req.query();

  let query = `
    SELECT sr.*, sr.deposit_date, u.name as user_name, u.position_title,
      cu.name as confirmed_by_name, ru.name as refund_approved_by_name,
      winning_schedule.data as winning_schedule_data,
      winning_metadata.auction_kind as winning_auction_kind,
      winning_metadata.case_number as winning_case_number,
      winning_metadata.property_type as winning_property_type
    FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    LEFT JOIN users cu ON cu.id = sr.confirmed_by
    LEFT JOIN users ru ON ru.id = sr.refund_approved_by
    LEFT JOIN freelancer_auction_schedules winning_schedule
      ON winning_schedule.id = substr(sr.external_id, instr(sr.external_id, ':') + 1)
      AND (sr.external_id LIKE 'auction-schedule:%' OR sr.external_id LIKE 'auction_schedule:%')
    LEFT JOIN lawitgo_winning_overrides winning_metadata ON winning_metadata.sales_record_id = sr.id
  `;
  const conditions: string[] = [];
  const params: any[] = [];
  let reportingPeriod: { from: string; to: string } | null = null;
  conditions.push(excludeCaseAllowanceSalesSql('sr'));

  const salesScope = await resolveSalesRecordSqlScope(db, user);
  if (salesScope.sql) {
    conditions.push(salesScope.sql);
    params.push(...salesScope.params);
  }

  // 담당자 필터
  if (filterUserId) {
    conditions.push('sr.user_id = ?');
    params.push(filterUserId);
  }

  // 월별 필터: month_end 있으면 범위(시작월~종료월), 없으면 단일월
  if (month) {
    const endMonth = month_end || month;
    const mStart = month + '-01';
    const [ey, em] = endMonth.split('-').map(Number);
    const mEnd = `${endMonth}-${new Date(ey, em, 0).getDate()}`;
    if (date_mode === 'settle') {
      conditions.push(`(
        (sr.payment_type = '카드' AND sr.card_deposit_date >= ? AND sr.card_deposit_date <= ?)
        OR (sr.payment_type != '카드' AND sr.payment_type != '' AND sr.deposit_date >= ? AND sr.deposit_date <= ?)
        OR ((sr.payment_type = '' OR sr.payment_type IS NULL) AND sr.contract_date >= ? AND sr.contract_date <= ?)
      )`);
      params.push(mStart, mEnd, mStart, mEnd, mStart, mEnd);
    } else {
      // 확정매출은 실제 인식일(카드=정산일, 그 외=입금일),
      // 비확정 건은 기존 계약일 기준으로 조회한다.
      conditions.push(salesMonthlyReportingPeriodSql('sr'));
      params.push(mStart, mEnd, mStart, mEnd);
      reportingPeriod = { from: mStart, to: mEnd };
    }
  }

  if (conditions.length > 0) query += ' WHERE ' + conditions.join(' AND ');
  query += ' ORDER BY sr.created_at DESC';

  const result = params.length > 0
    ? await db.prepare(query).bind(...params).all()
    : await db.prepare(query).all();

  return c.json({ records: (result.results || []).map((row: any) => {
    const { winning_schedule_data, winning_auction_kind, winning_case_number, winning_property_type, ...record } = row;
    if (record.type === '낙찰') {
      const source = parseWinningSourceData(winning_schedule_data);
      record.auction_kind = winningAuctionKind(source.auctionKind || winning_auction_kind, record.type_detail);
      if (record.auction_kind === 'public' && (source.caseNo || winning_case_number)) {
        record.type_detail = winningAuctionDetail({ auctionKind: 'public', caseNumber: source.caseNo || winning_case_number, propertyType: source.propertyType || winning_property_type });
      }
    }
    const normalized = normalizeSalesRecognition(record);
    return reportingPeriod ? { ...normalized, ...monthlySalesContribution(normalized, reportingPeriod.from, reportingPeriod.to) } : normalized;
  }) });
});

// GET /api/sales/export — 월별 업무성과 엑셀 원본 (마스터·총무 전용)
sales.get('/export', requireRole(...SALES_EXPORT_ROLES), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const month = String(c.req.query('month') || '');
  const monthEnd = String(c.req.query('month_end') || month);
  const filterUserId = String(c.req.query('user_id') || '');

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthEnd)) {
    return c.json({ error: '조회 월 형식이 올바르지 않습니다.' }, 400);
  }
  if (monthEnd < month) return c.json({ error: '종료월은 시작월보다 빠를 수 없습니다.' }, 400);

  const [endYear, endMonthNumber] = monthEnd.split('-').map(Number);
  const monthStartDate = `${month}-01`;
  const monthEndDate = `${monthEnd}-${String(new Date(endYear, endMonthNumber, 0).getDate()).padStart(2, '0')}`;
  // 업무성과 엑셀은 매출만 내보낸다. 지출(대리입찰 비용 등)은 회계장부에서 관리한다.
  const conditions = [
    excludeCaseAllowanceSalesSql('sr'),
    salesMonthlyReportingPeriodSql('sr'),
    `COALESCE(NULLIF(sr.direction, ''), 'income') != 'expense'`,
  ];
  const params: any[] = [monthStartDate, monthEndDate, monthStartDate, monthEndDate];
  const salesScope = await resolveSalesRecordSqlScope(db, user);
  if (salesScope.sql) {
    conditions.push(salesScope.sql);
    params.push(...salesScope.params);
  }
  if (filterUserId) {
    conditions.push('sr.user_id = ?');
    params.push(filterUserId);
  }

  const result = await db.prepare(`
    SELECT sr.id, sr.user_id, u.name AS user_name, sr.type, sr.type_detail,
      sr.client_name, sr.depositor_name, sr.client_phone,
      sr.amount, sr.contract_date, sr.payment_type, sr.deposit_date,
      sr.card_deposit_date, sr.status, sr.direction, sr.branch, sr.attribution_branch,
      sr.refund_amount, sr.refund_approved_at,
      sr.contract_submitted, sr.contract_not_submitted, sr.contract_not_approved
    FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY sr.contract_date DESC, sr.created_at DESC
  `).bind(...params).all();

  return c.json({ records: (result.results || []).map((row: any) => {
    const normalized = normalizeSalesRecognition(row);
    return { ...normalized, ...monthlySalesContribution(normalized, monthStartDate, monthEndDate) };
  }) });
});

// GET /api/sales/contract-tracker — 실시간 컨설턴트 계약 현황 (대표·총무·정민호 열람)
// 결제일(deposit_date) 단일 기준 — 카드/이체 무관. 결제일 미입력 건은 카운트 제외. 환불 제외.
const CONTRACT_TRACKER_EXTRA_USERS = ['2b6b3606-e425-4361-a115-9283cfef842f']; // 정민호
sales.get('/contract-tracker', async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const allowedRoles = ['master', 'ceo', 'accountant', 'accountant_asst'];
  if (!allowedRoles.includes(user.role) && !CONTRACT_TRACKER_EXTRA_USERS.includes(user.sub)) {
    return c.json({ error: '열람 권한이 없습니다.' }, 403);
  }
  const period = c.req.query('period') || 'today';
  const monthParam = c.req.query('month') || ''; // 'YYYY-MM' for period=month
  const monthFromParam = c.req.query('month_from') || '';
  const monthToParam = c.req.query('month_to') || '';

  // KST 기준 오늘
  const nowMs = Date.now() + 9 * 3600 * 1000;
  const kstNow = new Date(nowMs);
  const yyyy = kstNow.getUTCFullYear();
  const mm = String(kstNow.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kstNow.getUTCDate()).padStart(2, '0');
  const today = `${yyyy}-${mm}-${dd}`;
  const addDays = (base: string, delta: number) => {
    const [y, m, d] = base.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d) + delta * 86400000);
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
  };

  const monthRangeToDates = (fromMonthRaw: string, toMonthRaw: string) => {
    const fallback = `${yyyy}-${mm}`;
    const fromMonth = /^\d{4}-\d{2}$/.test(fromMonthRaw) ? fromMonthRaw : fallback;
    const toMonth = /^\d{4}-\d{2}$/.test(toMonthRaw) ? toMonthRaw : fromMonth;
    const start = fromMonth <= toMonth ? fromMonth : toMonth;
    const end = fromMonth <= toMonth ? toMonth : fromMonth;
    const [endY, endM] = end.split('-').map(Number);
    const lastDay = new Date(Date.UTC(endY, endM, 0)).getUTCDate();
    return {
      fromDate: `${start}-01`,
      toDate: `${end}-${String(lastDay).padStart(2, '0')}`,
    };
  };

  let fromDate: string, toDate: string;
  if (monthFromParam || monthToParam) {
    const range = monthRangeToDates(monthFromParam, monthToParam);
    fromDate = range.fromDate;
    toDate = range.toDate;
  }
  else if (period === 'today') { fromDate = today; toDate = today; }
  else if (period === 'yesterday') { fromDate = addDays(today, -1); toDate = addDays(today, -1); }
  else if (period === 'week') { fromDate = addDays(today, -6); toDate = today; } // 최근 7일 (오늘 포함)
  else if (period === 'month') {
    // 'YYYY-MM' 기준 해당 월의 1일 ~ 말일
    const range = monthRangeToDates(monthParam, monthParam);
    fromDate = range.fromDate;
    toDate = range.toDate;
  }
  else return c.json({ error: 'period 오류' }, 400);

  // 대상 사용자: 프리랜서·정규직 컨설턴트 (member/manager) + 영업 참여 admin/director (본부장·이사 등)
  // 제외: 본사 관리, 명도팀, support
  // admin/director는 실제 계약 기록이 있는 경우에만 포함 — 비영업 관리자는 자동 제외
  const usersResult = await db.prepare(`
    SELECT id, name, branch, department, position_title, role, login_type
    FROM users
    WHERE approved = 1
      AND REPLACE(branch, ' ', '') != '본사관리'
      AND department != '명도팀'
      AND (
        role IN ('member', 'manager')
        OR (
          role IN ('admin', 'director')
          AND EXISTS (
            SELECT 1 FROM sales_records sr
            WHERE sr.user_id = users.id
              AND sr.type = '계약'
              AND sr.status != 'refunded'
              AND (sr.exclude_from_count IS NULL OR sr.exclude_from_count = 0)
          )
        )
      )
  `).all<any>();
  const eligibleUsers = (usersResult.results || []);

  // 기간 내 계약 집계 — 결제일(deposit_date) 단일 기준
  const salesResult = await db.prepare(`
    SELECT user_id,
      SUM(CASE WHEN customer_amount >= 2200000 THEN 2 ELSE 1 END) as contract_count,
      SUM(customer_amount) as total_amount,
      SUM(raw_count) as raw_count
    FROM (
      SELECT user_id,
        CASE
          WHEN COALESCE(client_name, '') = '' OR COALESCE(client_phone, '') = '' THEN id
          ELSE LOWER(TRIM(client_name)) || '|' || REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(client_phone, ''), '-', ''), ' ', ''), '(', ''), ')', '')
        END as customer_key,
        SUM(amount) as customer_amount,
        COUNT(*) as raw_count
      FROM sales_records
      WHERE type = '계약'
        AND ${confirmedSalesSql('sales_records')}
        AND (exclude_from_count IS NULL OR exclude_from_count = 0)
        AND ${recognizedSalesDateSql('sales_records')} >= ?
        AND ${recognizedSalesDateSql('sales_records')} <= ?
      GROUP BY user_id, customer_key
    )
    GROUP BY user_id
  `).bind(fromDate, toDate).all<any>();

  const statsMap: Record<string, { contract_count: number; total_amount: number; raw_count: number }> = {};
  for (const r of (salesResult.results || [])) {
    statsMap[r.user_id] = {
      contract_count: Number(r.contract_count) || 0,
      total_amount: Number(r.total_amount) || 0,
      raw_count: Number(r.raw_count) || 0,
    };
  }

  const users = eligibleUsers.map(u => ({
    user_id: u.id,
    user_name: u.name,
    branch: u.branch || '미지정',
    department: u.department || '',
    position_title: u.position_title || '',
    role: u.role,
    login_type: u.login_type || 'employee',
    contract_count: statsMap[u.id]?.contract_count || 0,
    total_amount: statsMap[u.id]?.total_amount || 0,
    raw_count: statsMap[u.id]?.raw_count || 0,
  }));

  // 전직원 합계
  const totalCount = users.reduce((s, u) => s + u.contract_count, 0);
  const totalAmount = users.reduce((s, u) => s + u.total_amount, 0);

  return c.json({
    period: monthFromParam || monthToParam ? 'month_range' : period, from: fromDate, to: toDate,
    users, total_count: totalCount, total_amount: totalAmount,
  });
});

// GET /api/sales/missing-documents — 컨설팅 계약서/물건분석보고서 미제출 현황
sales.get('/missing-documents', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const month = c.req.query('month') || '';
  const role = user.role;
  const allowed = ['master', 'ceo', 'cc_ref', 'admin', 'director', 'manager', 'accountant', 'accountant_asst'];
  if (!allowed.includes(role)) return c.json({ error: '권한이 없습니다.' }, 403);

  let query = `
    SELECT sr.id, sr.type, sr.client_name, sr.amount, sr.contract_date, sr.status,
      sr.branch, sr.department, sr.user_id,
      u.name as user_name, u.position_title
    FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    WHERE sr.status != 'refunded'
      AND sr.type IN ('계약', '낙찰')
      AND COALESCE(sr.contract_submitted, 0) = 0
      AND COALESCE(sr.contract_not_submitted, 0) = 0
  `;
  const params: any[] = [];

  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [y, m] = month.split('-').map(Number);
    query += ' AND sr.contract_date >= ? AND sr.contract_date <= ?';
    params.push(`${month}-01`, `${month}-${new Date(y, m, 0).getDate()}`);
  }

  const salesScope = await resolveSalesRecordSqlScope(db, user);
  if (salesScope.sql) {
    query += ` AND ${salesScope.sql}`;
    params.push(...salesScope.params);
  }
  query += ' ORDER BY u.branch, u.department, u.name, sr.contract_date DESC';

  const result = params.length ? await db.prepare(query).bind(...params).all<any>() : await db.prepare(query).all<any>();
  const grouped = new Map<string, any>();
  for (const row of result.results || []) {
    const key = row.user_id;
    if (!grouped.has(key)) {
      grouped.set(key, {
        user_id: row.user_id,
        user_name: row.user_name,
        position_title: row.position_title || '',
        branch: row.branch || '',
        department: row.department || '',
        contract_missing: 0,
        property_report_missing: 0,
        total_missing: 0,
        records: [],
      });
    }
    const item = grouped.get(key);
    if (row.type === '낙찰') item.property_report_missing += 1;
    else item.contract_missing += 1;
    item.total_missing += 1;
    item.records.push({
      id: row.id,
      type: row.type,
      doc_type: row.type === '낙찰' ? '물건분석보고서' : '컨설팅 계약서',
      client_name: row.client_name || '',
      amount: row.amount || 0,
      contract_date: row.contract_date || '',
      status: row.status || '',
    });
  }

  const users = Array.from(grouped.values()).sort((a, b) =>
    (b.total_missing - a.total_missing) || String(a.branch).localeCompare(String(b.branch), 'ko') || String(a.user_name).localeCompare(String(b.user_name), 'ko')
  );
  return c.json({
    month: month || null,
    users,
    totals: {
      consultants: users.length,
      contract_missing: users.reduce((s, u) => s + u.contract_missing, 0),
      property_report_missing: users.reduce((s, u) => s + u.property_report_missing, 0),
      total_missing: users.reduce((s, u) => s + u.total_missing, 0),
    },
  });
});

// GET /api/sales/ranking — 전사 계약건수 랭킹 (집계만, 전 직원 열람 가능)
sales.get('/ranking', async (c) => {
  const db = c.env.DB;
  const { period_start, period_end } = c.req.query();
  if (!period_start || !period_end) return c.json({ error: 'period_start, period_end 필수' }, 400);
  const [ey, em] = period_end.split('-').map(Number);
  const mStart = `${period_start}-01`;
  const mEnd = `${period_end}-${new Date(ey, em, 0).getDate()}`;
  const isMonthlyAwardRanking = period_start === period_end
    && period_start >= CONTRACT_AWARD_MONTHLY_POLICY_FROM;
  const sourceRows = isMonthlyAwardRanking
    ? await loadCompanyContractRanking(db, mStart, mEnd)
    : await loadLegacyBranchContractRanking(db, mStart, mEnd);
  const candidates = sourceRows
    .filter((row) => !isMonthlyAwardRanking || isContractAwardRecipient(row));
  // 매출 화면은 기존과 같이 건수와 금액이 모두 같으면 기간과 무관하게 공동순위를 표시한다.
  const ranking = rankContractPerformanceCandidates(candidates).map((row) => ({
    user_id: row.user_id,
    user_name: row.user_name,
    eff_branch: row.eff_branch,
    position: row.position,
    count: row.count,
    total_amount: row.total_amount,
    rank: row.rank,
  }));

  return c.json({ ranking });
});

// GET /api/sales/customer-contracts — 낙찰 등록 시 동일 담당자의 계약 고객만 조회
sales.get('/customer-contracts', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const clientName = String(c.req.query('client_name') || '').trim();
  const requestedOwnerId = String(c.req.query('user_id') || '').trim();
  if (!clientName) return c.json({ contracts: [] });
  if (!canUseRequestedSalesOwner(user.role, user.sub, requestedOwnerId)) {
    return c.json({ error: '다른 담당자의 계약 고객을 조회할 권한이 없습니다.' }, 403);
  }
  const ownerId = requestedOwnerId || user.sub;
  const result = await db.prepare(`
    SELECT id, user_id, type, client_name, client_phone, status, contract_date,
      appraisal_rate, winning_rate
    FROM sales_records
    WHERE user_id = ?
      AND type = '계약'
      AND status != 'refunded'
      AND REPLACE(LOWER(TRIM(client_name)), ' ', '') = ?
      AND COALESCE(client_phone, '') != ''
    ORDER BY contract_date DESC, created_at DESC
  `).bind(ownerId, normalizeCustomerName(clientName)).all<{
    id: string; user_id: string; type: '계약'; client_name: string; client_phone: string;
    status: string; contract_date: string; appraisal_rate: number; winning_rate: number;
  }>();
  const contracts = new Map<string, NonNullable<typeof result.results>[number]>();
  for (const contract of result.results || []) {
    const phone = normalizeCustomerPhone(contract.client_phone);
    if (isValidCustomerPhone(phone) && !contracts.has(phone)) contracts.set(phone, contract);
  }
  return c.json({ contracts: [...contracts.values()] });
});

// GET /api/sales/customer-search — 이름 입력 자동완성용 담당자별 고객 마스터 검색
sales.get('/customer-search', async (c) => {
  const user = c.get('user');
  const query = String(c.req.query('q') || '').trim();
  const requestedOwnerId = String(c.req.query('user_id') || '').trim();
  if (!canUseRequestedSalesOwner(user.role, user.sub, requestedOwnerId)) {
    return c.json({ error: '다른 담당자의 고객을 조회할 권한이 없습니다.' }, 403);
  }
  if (!query) return c.json({ customers: [] });
  const ownerId = requestedOwnerId || user.sub;
  const customers = await searchSalesCustomers(c.env.DB, ownerId, query);
  return c.json({ customers });
});

// POST /api/sales — 매출 내역 추가
sales.post('/', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const body = await c.req.json<{
    type: string; type_detail?: string;
    client_name: string; depositor_name?: string; depositor_different?: boolean;
    amount: number; contract_date?: string; journal_entry_id?: string;
    direction?: string;
    appraisal_rate?: number; winning_rate?: number;
    client_phone?: string;
    payment_type?: string; receipt_type?: string; receipt_phone?: string;
    proxy_cost?: number;
    proxy_agent?: string; proxy_date?: string; proxy_undecided?: boolean;
    user_id?: string;
    customer_id?: string;
    court?: string;
    case_number?: string;
    property_type?: string;
    auction_kind?: 'court' | 'public';
  }>();

  if (!['계약', '낙찰', '중개', '권리분석보증서', '매수신청대리', '기타'].includes(body.type)) {
    return c.json({ error: '유효하지 않은 매출 유형입니다.' }, 400);
  }

  let proxy = { proxy_agent: '', proxy_date: '', proxy_undecided: 1 };
  if (body.type === '매수신청대리') {
    try { proxy = validateSalesProxy(body); }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : '대리 정보를 확인해 주세요.' }, 400); }
  }
  const direction = body.direction === 'expense' ? 'expense' : 'income';
  let ownerId = user.sub;
  let ownerName = user.name || '';
  let ownerBranch = user.branch;
  let ownerDepartment = user.department;
  let linkedWinningSource: Record<string, unknown> = {};

  const requestedOwnerId = String(body.user_id || '').trim();
  if (!canUseRequestedSalesOwner(user.role, user.sub, requestedOwnerId)) {
    return c.json({ error: '다른 담당자의 매출을 등록할 권한이 없습니다.' }, 403);
  }

  if (requestedOwnerId && requestedOwnerId !== user.sub) {
    const requestedOwner = await db.prepare(`
      SELECT id, name, role, branch, department, approved
      FROM users
      WHERE id = ?
    `).bind(requestedOwnerId).first<{
      id: string;
      name: string;
      role: string;
      branch: string;
      department: string;
      approved: number;
    }>();

    if (!requestedOwner || requestedOwner.approved !== 1 || requestedOwner.role === 'resigned') {
      return c.json({ error: '등록 가능한 담당자를 찾을 수 없습니다.' }, 404);
    }

    ownerId = requestedOwner.id;
    ownerName = requestedOwner.name || '';
    ownerBranch = requestedOwner.branch || '';
    ownerDepartment = requestedOwner.department || '';
  }

  if (body.journal_entry_id) {
    const linkedEntry = await db.prepare(`
      SELECT j.user_id, j.branch, j.department, j.data, u.name as user_name
      FROM journal_entries j
      LEFT JOIN users u ON u.id = j.user_id
      WHERE j.id = ?
    `).bind(body.journal_entry_id).first<{
      user_id: string;
      branch: string;
      department: string;
      data: string;
      user_name: string;
    }>();

    if (!linkedEntry) {
      return c.json({ error: '연결된 일지를 찾을 수 없습니다.' }, 404);
    }

    const canCreateForLinkedEntry = linkedEntry.user_id === user.sub
      || ['master', 'ceo', 'cc_ref'].includes(user.role)
      || (user.role === 'admin' && sameBranchName(linkedEntry.branch, user.branch));
    if (!canCreateForLinkedEntry) {
      return c.json({ error: '연결된 일지의 매출을 등록할 권한이 없습니다.' }, 403);
    }

    ownerId = linkedEntry.user_id;
    ownerName = linkedEntry.user_name || ownerName;
    ownerBranch = linkedEntry.branch || ownerBranch;
    ownerDepartment = linkedEntry.department || ownerDepartment;
    linkedWinningSource = parseWinningSourceData(linkedEntry.data);
  }

  let clientPhone = String(body.client_phone || '').trim();
  if (body.type === '낙찰' && !isValidCustomerPhone(clientPhone)) {
    const contracts = await db.prepare(`
      SELECT client_phone
      FROM sales_records
      WHERE user_id = ?
        AND type = '계약'
        AND status != 'refunded'
        AND REPLACE(LOWER(TRIM(client_name)), ' ', '') = ?
        AND COALESCE(client_phone, '') != ''
      ORDER BY contract_date DESC, created_at DESC
    `).bind(ownerId, normalizeCustomerName(body.client_name)).all<{ client_phone: string }>();
    const phones = new Map<string, string>();
    for (const contract of contracts.results || []) {
      const digits = normalizeCustomerPhone(contract.client_phone);
      if (isValidCustomerPhone(digits) && !phones.has(digits)) phones.set(digits, contract.client_phone);
    }
    if (phones.size === 1) clientPhone = [...phones.values()][0];
  }

  if ((body.type === '계약' || body.type === '낙찰') && !isValidCustomerPhone(clientPhone)) {
    return c.json({
      error: body.type === '낙찰'
        ? '낙찰 고객 전화번호를 입력해 주세요. 같은 이름의 계약 고객이 여러 명이면 정확한 전화번호를 선택해야 합니다.'
        : '계약 고객 전화번호를 입력해 주세요.',
    }, 400);
  }

  if (body.type === '낙찰' && !String(body.contract_date || '').trim()) {
    return c.json({ error: '낙찰일을 입력해 주세요.' }, 400);
  }
  const effectiveContractDate = body.contract_date || new Date().toISOString().slice(0, 10);
  const winningOverrideInput = body.type === '낙찰'
    ? buildSalesWinningOverrideInput({
        ...body,
        client_phone: clientPhone,
        contract_date: effectiveContractDate,
      }, ownerId, linkedWinningSource)
    : null;
  if (winningOverrideInput) {
    try {
      await validateLawitgoWinningOverrideInput(db, winningOverrideInput);
    } catch (error) {
      if (error instanceof LawitgoWinningOverrideError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  }

  let customerId: string | null = null;
  if (body.type === '계약' || body.type === '낙찰') {
    try {
      const customer = await resolveSalesCustomer(db, {
        ownerId,
        name: body.client_name,
        phone: clientPhone,
        customerId: body.customer_id,
      });
      customerId = customer.id;
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : '고객 정보를 확인해 주세요.' }, 400);
    }
  }

  const id = crypto.randomUUID();
  let inserted = false;
  try {
    await db.prepare(`
      INSERT INTO sales_records (id, user_id, type, type_detail, client_name, depositor_name, depositor_different, amount, contract_date, journal_entry_id, direction, branch, department, attribution_branch, payment_type, receipt_type, receipt_phone, proxy_cost, customer_id, proxy_agent, proxy_date, proxy_undecided)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id, ownerId, body.type, winningOverrideInput ? winningAuctionDetail(winningOverrideInput, body.type_detail) : body.type_detail || '', body.client_name,
      body.depositor_name || '', body.depositor_different ? 1 : 0,
      body.amount || 0, effectiveContractDate,
      body.journal_entry_id || null, direction, ownerBranch, ownerDepartment,
      resolveSalesAttributionBranch(ownerName),
      body.payment_type || '', body.receipt_type || '', body.receipt_phone || '',
      body.proxy_cost || 0, customerId, proxy.proxy_agent, proxy.proxy_date, proxy.proxy_undecided
    ).run();
    inserted = true;

    // 계약조건 기록 (별도 UPDATE — 컬럼 호환성)
    if (body.appraisal_rate || body.winning_rate || clientPhone) {
      await db.prepare("UPDATE sales_records SET appraisal_rate = ?, winning_rate = ?, client_phone = ? WHERE id = ?")
        .bind(body.appraisal_rate || 0, body.winning_rate || 0, clientPhone, id).run();
    }
    if (winningOverrideInput) {
      await upsertLawitgoWinningOverride(db, id, winningOverrideInput, user.sub);
    }
  } catch (error) {
    if (winningOverrideInput && inserted) await cleanupFailedWinningSale(db, id);
    if (error instanceof LawitgoWinningOverrideError) return c.json({ error: error.message }, error.status);
    throw error;
  }

  // 알림톡: 매출 등록(입금대기) → 해당 지사 알림톡 ON한 총무에게 DEPOSIT_CLAIM
  const creatorBranch = ownerBranch || '';
  if (creatorBranch) {
    const accountants = await db.prepare(
      "SELECT phone, alimtalk_branches FROM users WHERE role IN ('accountant', 'accountant_asst') AND approved = 1 AND phone != ''"
    ).all<{ phone: string; alimtalk_branches: string }>();
    const phones = (accountants.results || [])
      .filter(r => hasAlimtalkBranch(r.alimtalk_branches, creatorBranch))
      .map(r => r.phone)
      .filter(Boolean);
    if (phones.length > 0) {
      c.executionCtx.waitUntil(sendAlimtalkByTemplate(
        c.env as unknown as Record<string, unknown>, 'DEPOSIT_CLAIM',
        { claimer_name: ownerName, depositor: body.depositor_name || body.client_name, amount: Number(body.amount || 0).toLocaleString('ko-KR'), deposit_date: body.contract_date || new Date().toISOString().slice(0, 10), branch: creatorBranch, link: `${APP_URL}/sales` },
        phones,
      ).catch(() => {}));
    }
  }

  return c.json({ success: true, id });
});

// GET /api/sales/duplicate-check — 계약자명+금액 기준 중복 매출 확인
sales.get('/duplicate-check', async (c) => {
  const db = c.env.DB;
  const clientName = (c.req.query('client_name') || '').trim();
  const amount = Number(c.req.query('amount') || 0);
  if (!clientName || amount <= 0) return c.json({ duplicates: [] });

  const normalizedClient = clientName.replace(/\s+/g, '').toLowerCase();
  const rows = await db.prepare(`
    SELECT sr.id, sr.type, sr.client_name, sr.amount, sr.contract_date, sr.status,
           sr.branch, u.name as user_name
    FROM sales_records sr
    LEFT JOIN users u ON u.id = sr.user_id
    WHERE LOWER(REPLACE(TRIM(sr.client_name), ' ', '')) = ?
      AND CAST(sr.amount AS INTEGER) = ?
      AND COALESCE(sr.status, '') != 'refunded'
      AND COALESCE(sr.direction, 'income') != 'expense'
    ORDER BY sr.contract_date DESC, sr.created_at DESC
    LIMIT 10
  `).bind(normalizedClient, amount).all();

  return c.json({ duplicates: rows.results || [] });
});

// Proxy scheduling metadata may be corrected by the owner after payment confirmation.
// This endpoint cannot change financial or approval fields.
sales.put('/:id/proxy', async c => {
  const id = c.req.param('id')!;
  const actor = c.get('user');
  const record = await c.env.DB.prepare('SELECT * FROM sales_records WHERE id=?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.user_id !== actor.sub && !ACCOUNTING_ROLES.includes(actor.role as typeof ACCOUNTING_ROLES[number])) return c.json({ error: '권한이 없습니다.' }, 403);
  if (record.type !== '매수신청대리' || ['refunded', 'refund_requested'].includes(record.status)) return c.json({ error: '대리 정보를 수정할 수 없는 매출입니다.' }, 400);
  let proxy;
  try { proxy = validateSalesProxy(await c.req.json()); }
  catch (error) { return c.json({ error: error instanceof Error ? error.message : '입력 오류' }, 400); }
  const result = await c.env.DB.prepare(
    "UPDATE sales_records SET proxy_agent=?,proxy_date=?,proxy_undecided=?,updated_at=datetime('now','+9 hours') WHERE id=? AND type='매수신청대리' AND status NOT IN ('refunded','refund_requested')"
  ).bind(proxy.proxy_agent,proxy.proxy_date,proxy.proxy_undecided,id).run();
  if (!result.meta.changes) return c.json({ error: '매출 상태가 변경되었습니다. 새로고침해 주세요.' }, 409);
  await logActivity(c.env.DB, actor as LogUser, {
    action: 'update', target_id: id, target_label: recordLabel(record),
    diff_summary: '매수신청 대리인·대리일·미정 여부 수정', before: record, after: { ...record, ...proxy },
  }, getSourcePage(c));
  return c.json({ success: true, ...proxy });
});

// PUT /api/sales/:id — 매출 내역 수정 (본인 건, pending 상태만)
sales.put('/:id/convert-to-winning', requireRole('master'), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;
  const body = await c.req.json<{
    auction_kind?: 'court' | 'public';
    court?: string;
    case_number?: string;
    property_type?: string;
    winning_date?: string;
    client_phone?: string;
  }>();

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.type === '낙찰') return c.json({ error: '이미 낙찰 매출로 등록된 내역입니다.' }, 409);
  if (['refunded', 'refund_requested'].includes(record.status)) {
    return c.json({ error: '환불 처리 중이거나 완료된 매출은 낙찰로 전환할 수 없습니다.' }, 409);
  }
  const completedRecovery = await db.prepare(
    'SELECT 1 AS found FROM refund_recovery_resolutions WHERE sales_record_id = ?'
  ).bind(id).first<{ found: number }>();
  if (completedRecovery) {
    return c.json({ error: '급여에서 회수 완료된 매출은 낙찰로 전환할 수 없습니다.' }, 409);
  }
  const lockedPayrollPeriod = await lockedPayrollPeriodContainingSale(db, record.user_id, id);
  if (lockedPayrollPeriod) {
    return c.json({
      error: `${lockedPayrollPeriod} 확정 급여에 반영된 매출은 낙찰로 전환할 수 없습니다. 먼저 해당 급여를 확정 취소해주세요.`,
      payroll_period: lockedPayrollPeriod,
    }, 409);
  }

  const winningDate = String(body.winning_date || '').trim();
  const winningInput = buildSalesWinningOverrideInput({
    auction_kind: body.auction_kind,
    client_name: record.client_name,
    client_phone: body.client_phone || record.client_phone,
    contract_date: winningDate,
    court: body.court,
    case_number: body.case_number,
    property_type: body.property_type,
  }, record.user_id);

  let validated: ValidatedLawitgoWinningOverride;
  try {
    validated = await validateLawitgoWinningOverrideInput(db, winningInput);
  } catch (error) {
    if (error instanceof LawitgoWinningOverrideError) return c.json({ error: error.message }, error.status);
    throw error;
  }

  const nextTypeDetail = winningAuctionDetail(validated, record.type_detail);
  const results = await db.batch([
    db.prepare(`
      UPDATE sales_records
      SET type = '낙찰', type_detail = ?, contract_date = ?, client_phone = ?, updated_at = datetime('now', '+9 hours')
      WHERE id = ? AND type = ?
        AND status NOT IN ('refunded', 'refund_requested')
        AND NOT EXISTS (SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?)
        AND ${NO_LOCKED_PAYROLL_SALE_SQL}
    `).bind(
      nextTypeDetail, validated.winningDate, validated.customerPhone,
      id, record.type, id,
      record.user_id, id, id,
    ),
    db.prepare(`
      INSERT INTO lawitgo_winning_overrides (
        sales_record_id, customer_name, customer_phone, court, case_number,
        property_type, winning_date, assignee_user_id, updated_by, auction_kind
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM sales_records WHERE id = ? AND type = '낙찰')
      ON CONFLICT(sales_record_id) DO UPDATE SET
        customer_name = excluded.customer_name,
        customer_phone = excluded.customer_phone,
        court = excluded.court,
        case_number = excluded.case_number,
        property_type = excluded.property_type,
        winning_date = excluded.winning_date,
        assignee_user_id = excluded.assignee_user_id,
        updated_by = excluded.updated_by,
        auction_kind = excluded.auction_kind,
        updated_at = datetime('now', '+9 hours')
    `).bind(
      id, validated.customerName, validated.customerPhone, validated.court, validated.caseNumber,
      validated.propertyType, validated.winningDate, validated.assigneeUserId, user.sub,
      validated.auctionKind || 'court', id,
    ),
  ]);
  if (Number(results[0]?.meta?.changes ?? 0) === 0) {
    return c.json({ error: '매출 또는 급여 상태가 변경되어 낙찰 전환을 중단했습니다. 새로고침 후 다시 시도해주세요.' }, 409);
  }

  await stageLawitgoWinningOutbox(db);
  const nextRecord = {
    ...record,
    type: '낙찰',
    type_detail: nextTypeDetail,
    contract_date: validated.winningDate,
    client_phone: validated.customerPhone,
  };
  await logActivity(db, user as LogUser, {
    action: 'update', target_id: id, target_label: recordLabel(nextRecord),
    diff_summary: `마스터 낙찰 전환: ${record.type} → 낙찰 / ${validated.court || '공매'} ${validated.caseNumber}`,
    before: record,
    after: nextRecord,
  }, getSourcePage(c));

  return c.json({ success: true, id, type: '낙찰' });
});

sales.put('/:id', async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;
  const body = await c.req.json<{
    type?: string; type_detail?: string;
    client_name?: string; depositor_name?: string; depositor_different?: boolean;
    amount?: number; contract_date?: string; deposit_date?: string;
    payment_type?: string; receipt_type?: string; receipt_phone?: string;
    card_deposit_date?: string;
    tax_invoice_date?: string; tax_invoice_type?: string;
    appraisal_rate?: number; winning_rate?: number; client_phone?: string;
    proxy_cost?: number;
  }>();

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  const isOwner = record.user_id === user.sub;
  const isAdminPlus = ['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'].includes(user.role);
  if (!isOwner && !(await canAccessSalesRecordMutation(db, user, id))) {
    return c.json({ error: '관할 지사의 매출만 수정할 수 있습니다.' }, 403);
  }
  const canEditProxyFinancials = PROXY_FINANCIAL_EDIT_ROLES.includes(user.role as typeof PROXY_FINANCIAL_EDIT_ROLES[number]);
  const changesProxyFinancials = (
    (record.type === '매수신청대리' || body.type === '매수신청대리')
    && (
      (body.amount !== undefined && Number(body.amount) !== Number(record.amount || 0))
      || (body.proxy_cost !== undefined && Number(body.proxy_cost) !== Number(record.proxy_cost || 0))
    )
  );
  if (changesProxyFinancials && !canEditProxyFinancials) {
    return c.json({ error: '매수신청대리 금액과 대리비용은 총무만 수정할 수 있습니다.' }, 403);
  }
  const completedRecovery = await db.prepare(
    'SELECT 1 AS found FROM refund_recovery_resolutions WHERE sales_record_id = ?'
  ).bind(id).first<{ found: number }>();
  if (completedRecovery) {
    return c.json({ error: '급여에서 회수 완료된 환불 건은 매출 금액·정산 정보를 변경할 수 없습니다.' }, 409);
  }
  const changesLockedPayrollSource = (
    (body.type !== undefined && String(body.type) !== String(record.type || ''))
    || (body.type_detail !== undefined && String(body.type_detail) !== String(record.type_detail || ''))
    || (body.amount !== undefined && Number(body.amount) !== Number(record.amount || 0))
    || (body.contract_date !== undefined && String(body.contract_date) !== String(record.contract_date || ''))
    || (body.deposit_date !== undefined && String(body.deposit_date) !== String(record.deposit_date || ''))
    || (body.payment_type !== undefined && String(body.payment_type) !== String(record.payment_type || ''))
    || (body.card_deposit_date !== undefined && String(body.card_deposit_date) !== String(record.card_deposit_date || ''))
    || (body.proxy_cost !== undefined && Number(body.proxy_cost) !== Number(record.proxy_cost || 0))
  );
  if (changesLockedPayrollSource) {
    const lockedPayrollPeriod = await lockedPayrollPeriodContainingSale(db, record.user_id, id);
    if (lockedPayrollPeriod) {
      return c.json({
        error: `${lockedPayrollPeriod} 확정 급여에 반영된 매출의 금액·인식일·결제정보는 변경할 수 없습니다. 먼저 해당 급여를 확정 취소해주세요.`,
        payroll_period: lockedPayrollPeriod,
      }, 409);
    }
  }

  if (!isOwner && !isAdminPlus) return c.json({ error: '권한이 없습니다.' }, 403);
  if (record.status !== 'pending' && !isAdminPlus) return c.json({ error: '확정된 매출은 수정할 수 없습니다.' }, 400);
  if (!isAdminPlus && (
    body.card_deposit_date !== undefined ||
    body.tax_invoice_date !== undefined ||
    body.tax_invoice_type !== undefined
  )) {
    return c.json({ error: '증빙/정산 정보는 총무만 수정할 수 있습니다.' }, 403);
  }
  if (body.type && body.type !== record.type && (body.type === '낙찰' || record.type === '낙찰')) {
    return c.json({
      error: '낙찰 매출의 유형은 일반 수정에서 변경할 수 없습니다. 신규 낙찰은 Lawitgo 필수정보와 함께 등록하고, 기존 낙찰정보는 발송관리에서 정정하세요.',
    }, 400);
  }
  // 확정 매출의 금액 축소는 부분환불 기능으로만. 직접 축소하면 프리랜서 공제(clawback)가 누락된다.
  if (body.amount !== undefined
    && Number(body.amount) < Number(record.amount)
    && (record.status === 'confirmed' || record.status === 'card_pending')) {
    return c.json({ error: '확정 매출의 금액을 낮추려면 "부분환불" 기능(환불액 입력)을 사용하세요. 직접 축소하면 프리랜서 공제가 누락됩니다.' }, 400);
  }

  // 카드의 확정 여부는 상품 유형이나 이전 상태가 아니라 정산일로만 결정한다.
  const newCardDepDate = body.card_deposit_date ?? record.card_deposit_date ?? '';
  const nextPaymentType = body.payment_type ?? record.payment_type ?? '';
  const previousEffectiveStatus = effectiveSalesStatus(record);
  const statusUpdate = effectiveSalesStatus({
    status: record.status,
    direction: record.direction,
    payment_type: nextPaymentType,
    card_deposit_date: newCardDepDate,
  });

  // 매수신청대리: amount 또는 proxy_cost 변경 시 type_detail 자동 갱신
  // (총무가 detail 뷰에서 proxy_cost를 편집할 때 type_detail이 stale로 남는 문제 방지)
  let resolvedTypeDetail = body.type_detail ?? record.type_detail;
  const resolvedType = body.type || record.type;
  const proxyTypeChanged = resolvedType !== record.type;
  const resolvedAmount = body.amount ?? record.amount;
  const resolvedProxyCost = body.proxy_cost ?? record.proxy_cost ?? 0;
  if (
    resolvedType === '매수신청대리' &&
    body.type_detail === undefined &&
    (body.proxy_cost !== undefined || body.amount !== undefined)
  ) {
    const payroll = Math.round((resolvedAmount || 0) / 1.1) - resolvedProxyCost;
    resolvedTypeDetail = `대리비용 ${resolvedProxyCost.toLocaleString()}원 / 급여반영 ${payroll >= 0 ? '' : '-'}${Math.abs(payroll).toLocaleString()}원`;
  }

  const nextRecord = {
    ...record,
    type: resolvedType,
    type_detail: resolvedTypeDetail,
    client_name: body.client_name ?? record.client_name,
    depositor_name: body.depositor_name ?? record.depositor_name,
    amount: resolvedAmount,
    contract_date: body.contract_date ?? record.contract_date,
    deposit_date: body.deposit_date ?? record.deposit_date,
    payment_type: nextPaymentType,
    card_deposit_date: newCardDepDate,
    tax_invoice_date: body.tax_invoice_date ?? record.tax_invoice_date ?? '',
    tax_invoice_type: body.tax_invoice_type ?? record.tax_invoice_type ?? '',
    status: statusUpdate,
  };
  const destinationPayrollMonth = changesLockedPayrollSource
    ? payrollRecognitionMonth(nextRecord)
    : '';
  const lockedDestinationPayroll = await lockedPayrollPeriodForMonth(
    db,
    record.user_id,
    destinationPayrollMonth,
  );
  if (lockedDestinationPayroll) {
    return c.json({
      error: `${lockedDestinationPayroll} 급여정산이 이미 확정되어 해당 월의 매출 금액·인식일·결제정보를 변경할 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: lockedDestinationPayroll,
    }, 409);
  }
  const lockedPayrollMutationGuardSql = changesLockedPayrollSource
    ? `AND ${NO_LOCKED_PAYROLL_SALE_SQL}`
    : '';
  const lockedPayrollMutationGuardBindings = changesLockedPayrollSource
    ? [record.user_id, id, id]
    : [];
  const lockedDestinationPayrollGuardSql = destinationPayrollMonth
    ? `AND ${NO_LOCKED_PAYROLL_MONTH_SQL}`
    : '';
  const lockedDestinationPayrollGuardBindings = destinationPayrollMonth
    ? [record.user_id, destinationPayrollMonth, payrollPeriodLabel(destinationPayrollMonth)]
    : [];

  const updateResult = await db.prepare(`
    UPDATE sales_records SET type = ?, type_detail = ?, client_name = ?, depositor_name = ?,
      depositor_different = ?, amount = ?, contract_date = ?, deposit_date = ?,
      payment_type = ?, receipt_type = ?, receipt_phone = ?, card_deposit_date = ?,
      tax_invoice_date = ?, tax_invoice_type = ?,
      appraisal_rate = ?, winning_rate = ?, client_phone = ?, proxy_cost = ?,
      proxy_agent = CASE WHEN ? THEN '' ELSE proxy_agent END,
      proxy_date = CASE WHEN ? THEN '' ELSE proxy_date END,
      proxy_undecided = CASE WHEN ? THEN 1 ELSE proxy_undecided END,
      status = ?, updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) ${lockedPayrollMutationGuardSql} ${lockedDestinationPayrollGuardSql}
  `).bind(
    resolvedType, resolvedTypeDetail,
    body.client_name ?? record.client_name, body.depositor_name ?? record.depositor_name,
    body.depositor_different !== undefined ? (body.depositor_different ? 1 : 0) : record.depositor_different,
    resolvedAmount, body.contract_date ?? record.contract_date,
    body.deposit_date ?? record.deposit_date ?? '',
    nextPaymentType, body.receipt_type ?? record.receipt_type ?? '',
    body.receipt_phone ?? record.receipt_phone ?? '', newCardDepDate,
    body.tax_invoice_date ?? record.tax_invoice_date ?? '',
    body.tax_invoice_type ?? record.tax_invoice_type ?? '',
    body.appraisal_rate ?? record.appraisal_rate ?? 0, body.winning_rate ?? record.winning_rate ?? 0,
    body.client_phone ?? record.client_phone ?? '',
    resolvedProxyCost,
    proxyTypeChanged ? 1 : 0, proxyTypeChanged ? 1 : 0, proxyTypeChanged ? 1 : 0,
    statusUpdate, id, id,
    ...lockedPayrollMutationGuardBindings,
    ...lockedDestinationPayrollGuardBindings,
  ).run();
  if (Number(updateResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '매출 수정 중 급여 확정 또는 환불 회수 상태가 변경되어 수정하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
  }

  // 총무/총무보조 수정 시 활동 로그
  const diff = buildDiff(record, nextRecord, SALES_DIFF_FIELDS);
  if (diff) {
    await logActivity(db, user as LogUser, {
      action: record.status !== nextRecord.status ? 'status_change' : 'update',
      target_id: id, target_label: recordLabel(nextRecord),
      diff_summary: diff, before: record, after: nextRecord,
    }, getSourcePage(c));
  }

  // 알림톡: 카드 정산일 입력으로 card_pending → confirmed 전환 시 담당자에게 ACCOUNTING_CONFIRMED
  if (previousEffectiveStatus === 'card_pending' && statusUpdate === 'confirmed') {
    const consultant = await db.prepare('SELECT name, phone FROM users WHERE id = ?').bind(record.user_id).first<{ name: string; phone: string }>();
    if (consultant?.phone) {
      c.executionCtx.waitUntil(sendAlimtalkByTemplate(
        c.env as unknown as Record<string, unknown>, 'ACCOUNTING_CONFIRMED',
        { consultant_name: consultant.name, depositor: record.depositor_name || record.client_name, amount: Number(record.amount || 0).toLocaleString('ko-KR'), confirm_date: newCardDepDate, link: `${APP_URL}/sales` },
        [consultant.phone],
      ).catch(() => {}));
    }
  }

  return c.json({ success: true });
});

// ━━━ 입금 확인 (회계) ━━━

// POST /api/sales/:id/confirm — 입금 확인 (회계가 입금일자 입력)
sales.post('/:id/confirm', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;
  const { deposit_date } = await c.req.json<{ deposit_date?: string }>().catch(() => ({ deposit_date: undefined }));

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.status !== 'pending') return c.json({ error: '이미 처리된 건입니다.' }, 400);

  const depDate = deposit_date || new Date().toISOString().slice(0, 10);
  // 카드 결제 → card_pending (카드 정산일 입력 전까지 대기)
  const newStatus = effectiveSalesStatus({
    status: 'confirmed',
    payment_type: record.payment_type,
    card_deposit_date: record.card_deposit_date,
  });
  const destinationPayrollMonth = payrollRecognitionMonth({
    ...record,
    status: newStatus,
    deposit_date: depDate,
  });
  const lockedDestinationPayroll = await lockedPayrollPeriodForMonth(
    db,
    record.user_id,
    destinationPayrollMonth,
  );
  if (lockedDestinationPayroll) {
    return c.json({
      error: `${lockedDestinationPayroll} 급여정산이 이미 확정되어 이 매출을 해당 월에 입금 확인할 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: lockedDestinationPayroll,
    }, 409);
  }
  const lockedDestinationPayrollGuardSql = destinationPayrollMonth
    ? `AND ${NO_LOCKED_PAYROLL_MONTH_SQL}`
    : '';
  const lockedDestinationPayrollGuardBindings = destinationPayrollMonth
    ? [record.user_id, destinationPayrollMonth, payrollPeriodLabel(destinationPayrollMonth)]
    : [];
  const confirmResult = await db.prepare(`
    UPDATE sales_records SET status = ?, confirmed_at = datetime('now', '+9 hours'), confirmed_by = ?, deposit_date = ?, updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND status = 'pending' AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) ${lockedDestinationPayrollGuardSql}
  `).bind(
    newStatus,
    user.sub,
    depDate,
    id,
    id,
    ...lockedDestinationPayrollGuardBindings,
  ).run();
  if (Number(confirmResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '입금 확인 중 급여 확정 또는 환불 회수 상태가 변경되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
  }

  await logActivity(db, user as LogUser, {
    action: 'status_change', target_id: id, target_label: recordLabel(record),
    diff_summary: `상태: ${record.status} → ${newStatus}${depDate ? `, 입금일: ${depDate}` : ''}`,
    before: { status: record.status, deposit_date: record.deposit_date },
    after: { status: newStatus, deposit_date: depDate },
  }, getSourcePage(c));

  // 알림톡: 담당자에게 결제확인 완료 (이체 → confirmed 일 때만; 카드는 정산일 입력 시점에 발송)
  if (newStatus === 'confirmed') {
    const consultant = await db.prepare('SELECT name, phone FROM users WHERE id = ?').bind(record.user_id).first<{ name: string; phone: string }>();
    if (consultant?.phone) {
      c.executionCtx.waitUntil(sendAlimtalkByTemplate(
        c.env as unknown as Record<string, unknown>, 'ACCOUNTING_CONFIRMED',
        { consultant_name: consultant.name, depositor: record.depositor_name || record.client_name, amount: Number(record.amount || 0).toLocaleString('ko-KR'), confirm_date: depDate, link: `${APP_URL}/sales` },
        [consultant.phone],
      ).catch(() => {}));
    }
  }

  return c.json({ success: true });
});

// POST /api/sales/:id/unconfirm — 입금확인 취소 (총무/총무보조/master)
sales.post('/:id/unconfirm', requireRole('master', 'accountant', 'accountant_asst'), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.status !== 'confirmed' && record.status !== 'card_pending') return c.json({ error: '확정된 매출만 취소할 수 있습니다.' }, 400);
  const lockedPayrollPeriod = await lockedPayrollPeriodContainingSale(db, record.user_id, id);
  if (lockedPayrollPeriod) {
    return c.json({
      error: `${lockedPayrollPeriod} 확정 급여에 반영된 매출은 입금확인을 취소할 수 없습니다. 먼저 해당 급여를 확정 취소해주세요.`,
      payroll_period: lockedPayrollPeriod,
    }, 409);
  }

  const unconfirmResult = await db.prepare(`
    UPDATE sales_records SET status = 'pending', confirmed_at = NULL, confirmed_by = NULL, deposit_date = '', card_deposit_date = '', updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) AND ${NO_LOCKED_PAYROLL_SALE_SQL}
  `).bind(id, id, record.user_id, id, id).run();
  if (Number(unconfirmResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '입금확인 취소 중 급여 회수가 완료되어 상태를 변경하지 않았습니다.' }, 409);
  }

  await logActivity(db, user as LogUser, {
    action: 'status_change', target_id: id, target_label: recordLabel(record),
    diff_summary: `확정취소: ${record.status} → pending`,
    before: { status: record.status, deposit_date: record.deposit_date, card_deposit_date: record.card_deposit_date },
    after: { status: 'pending', deposit_date: '', card_deposit_date: '' },
  }, getSourcePage(c));

  return c.json({ success: true });
});

// ━━━ 환불 신청/승인 ━━━

// POST /api/sales/:id/refund-request — 환불 신청 (담당자)
sales.post('/:id/refund-request', async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.user_id !== user.sub && !(await canAccessSalesRecordMutation(db, user, id))) {
    return c.json({ error: '관할 지사의 매출만 환불 신청할 수 있습니다.' }, 403);
  }
  if (record.user_id !== user.sub && !['master', 'ceo', 'cc_ref', 'admin'].includes(user.role)) {
    return c.json({ error: '본인 건만 환불 신청할 수 있습니다.' }, 403);
  }
  if (record.status !== 'confirmed' && record.status !== 'card_pending') return c.json({ error: '확정된 매출만 환불 신청할 수 있습니다.' }, 400);

  const refundRequestResult = await db.prepare(`
    UPDATE sales_records SET status = 'refund_requested', refund_requested_at = datetime('now', '+9 hours'), updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    )
  `).bind(id, id).run();
  if (Number(refundRequestResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '환불 신청 중 급여 회수가 완료되어 상태를 변경하지 않았습니다.' }, 409);
  }

  return c.json({ success: true });
});

// POST /api/sales/:id/refund-request-cancel — 환불 신청 취소 (총무·마스터·대표)
sales.post('/:id/refund-request-cancel', async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;

  if (!canCancelSalesRefundRequest(user.role)) {
    return c.json({ error: '환불신청을 취소할 권한이 없습니다.' }, 403);
  }

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.status !== 'refund_requested') return c.json({ error: '환불 신청 상태인 건만 취소할 수 있습니다.' }, 400);

  const restoredStatus = restoredSalesStatusAfterRefundRequestCancel(record);
  const restoredRefundAmount = Number(record.refund_amount) || 0;
  const restoration = await payrollRestorationDestination(
    db,
    record,
    restoredStatus,
    restoredRefundAmount,
  );
  if (restoration.blockedPeriod) {
    return c.json({
      error: `${restoration.blockedPeriod} 급여정산이 이미 확정되었고 이 매출은 정산서에 반영되지 않아 환불 신청을 취소할 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: restoration.blockedPeriod,
    }, 409);
  }
  const restorationGuardSql = restoration.month
    ? `AND ${PAYROLL_MONTH_OPEN_OR_SALE_INCLUDED_SQL}`
    : '';
  const restorationGuardBindings = restoration.month
    ? [
      record.user_id,
      restoration.month,
      payrollPeriodLabel(restoration.month),
      record.user_id,
      restoration.month,
      payrollPeriodLabel(restoration.month),
      id,
      restoredRefundAmount,
    ]
    : [];
  const cancelResult = await db.prepare(`
    UPDATE sales_records
    SET status = ?, refund_requested_at = NULL, updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND status = 'refund_requested' AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) ${restorationGuardSql}
  `).bind(restoredStatus, id, id, ...restorationGuardBindings).run();
  if (Number(cancelResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '환불 신청 취소 중 급여 확정 또는 회수 상태가 변경되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
  }

  await logActivity(db, user as LogUser, {
    action: 'refund_request_cancel',
    target_id: id,
    target_label: recordLabel(record),
    diff_summary: `환불신청 취소: ${record.status} → ${restoredStatus}`,
    before: { status: record.status, refund_requested_at: record.refund_requested_at },
    after: { status: restoredStatus, refund_requested_at: null },
  }, getSourcePage(c));

  return c.json({ success: true, status: restoredStatus });
});

// POST /api/sales/:id/refund-revert — 환불완료 되돌리기 (총무담당·마스터·대표)
sales.post('/:id/refund-revert', async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;

  if (!canRevertCompletedSalesRefund(user.role)) {
    return c.json({ error: '환불완료를 되돌릴 권한이 없습니다.' }, 403);
  }

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.status !== 'refunded') return c.json({ error: '환불완료 상태인 건만 되돌릴 수 있습니다.' }, 400);

  const recovery = await db.prepare(`
    SELECT payroll_month
    FROM refund_recovery_resolutions
    WHERE sales_record_id = ?
    LIMIT 1
  `).bind(id).first<{ payroll_month?: string | null }>();
  if (recovery) {
    return c.json({
      error: '이미 급여정산에서 환불 회수 처리완료된 건은 되돌릴 수 없습니다. 먼저 급여 회수 처리 상태를 확인해 주세요.',
      payroll_month: recovery.payroll_month || null,
    }, 409);
  }

  const restoredStatus = restoredSalesStatusAfterRefundRevert(record);
  const restoration = await payrollRestorationDestination(db, record, restoredStatus, 0);
  if (restoration.blockedPeriod) {
    return c.json({
      error: `${restoration.blockedPeriod} 급여정산이 이미 확정되었고 이 매출은 정산서에 반영되지 않아 환불완료를 되돌릴 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: restoration.blockedPeriod,
    }, 409);
  }
  const restorationGuardSql = restoration.month
    ? `AND ${PAYROLL_MONTH_OPEN_OR_SALE_INCLUDED_SQL}`
    : '';
  const restorationGuardBindings = restoration.month
    ? [
      record.user_id,
      restoration.month,
      payrollPeriodLabel(restoration.month),
      record.user_id,
      restoration.month,
      payrollPeriodLabel(restoration.month),
      id,
      0,
    ]
    : [];
  const revertResult = await db.prepare(`
    UPDATE sales_records
    SET status = ?,
        refund_amount = 0,
        refund_requested_at = NULL,
        refund_approved_at = NULL,
        refund_approved_by = NULL,
        updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND status = 'refunded' AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) ${restorationGuardSql}
  `).bind(restoredStatus, id, id, ...restorationGuardBindings).run();
  if (Number(revertResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '환불완료 되돌리기 중 급여 확정 또는 회수 상태가 변경되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
  }

  await logActivity(db, user as LogUser, {
    action: 'refund_revert',
    target_id: id,
    target_label: recordLabel(record),
    diff_summary: `환불완료 되돌리기: ${record.status} → ${restoredStatus}`,
    before: {
      status: record.status,
      refund_amount: Number(record.refund_amount) || 0,
      refund_requested_at: record.refund_requested_at || null,
      refund_approved_at: record.refund_approved_at || null,
      refund_approved_by: record.refund_approved_by || null,
    },
    after: {
      status: restoredStatus,
      refund_amount: 0,
      refund_requested_at: null,
      refund_approved_at: null,
      refund_approved_by: null,
    },
  }, getSourcePage(c));

  return c.json({ success: true, status: restoredStatus });
});

// POST /api/sales/:id/refund-approve — 환불 승인 (회계)
sales.post('/:id/refund-approve', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (record.status !== 'refund_requested') return c.json({ error: '환불 신청된 건만 승인할 수 있습니다.' }, 400);

  const approveResult = await db.prepare(`
    UPDATE sales_records SET status = 'refunded', refund_amount = amount, refund_approved_at = datetime('now', '+9 hours'), refund_approved_by = ?, updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    )
  `).bind(user.sub, id, id).run();
  if (Number(approveResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '환불 승인 중 급여 회수가 완료되어 상태를 변경하지 않았습니다.' }, 409);
  }

  await logActivity(db, user as LogUser, {
    action: 'refund_approve', target_id: id, target_label: recordLabel(record),
    diff_summary: `환불승인: ${record.status} → refunded`,
    before: { status: record.status },
    after: { status: 'refunded' },
  }, getSourcePage(c));

  // 알림톡: 환불 승인 → 해당 지사 총무에게 REFUND_NOTICE
  const consultant = await db.prepare('SELECT name FROM users WHERE id = ?').bind(record.user_id).first<{ name: string }>();
  const recordBranch = record.branch || '';
  if (recordBranch) {
    const accountants = await db.prepare(
      "SELECT phone, alimtalk_branches FROM users WHERE role IN ('accountant', 'accountant_asst') AND approved = 1 AND phone != ''"
    ).all<{ phone: string; alimtalk_branches: string }>();
    const phones = (accountants.results || [])
      .filter(r => hasAlimtalkBranch(r.alimtalk_branches, recordBranch))
      .map(r => r.phone)
      .filter(Boolean);
    if (phones.length > 0) {
      c.executionCtx.waitUntil(sendAlimtalkByTemplate(
        c.env as unknown as Record<string, unknown>, 'REFUND_NOTICE',
        { consultant_name: consultant?.name || '', client_name: record.client_name || '', amount: Number(record.amount || 0).toLocaleString('ko-KR'), branch: recordBranch, link: `${APP_URL}/sales` },
        phones,
      ).catch(() => {}));
    }
  }

  return c.json({ success: true });
});

// POST /api/sales/:id/partial-refund — 부분환불 (회계): 환불액만 기록, 매출은 유지(집계 원금), 프리랜서 공제는 환불액 비례
sales.post('/:id/partial-refund', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;
  const body = await c.req.json<{ refund_amount?: number }>().catch(() => ({} as { refund_amount?: number }));
  const refundAmount = Math.floor(Number(body.refund_amount) || 0);

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  const completedRecovery = await db.prepare(
    'SELECT 1 AS found FROM refund_recovery_resolutions WHERE sales_record_id = ?'
  ).bind(id).first<{ found: number }>();
  if (completedRecovery) {
    return c.json({ error: '급여에서 회수 완료된 환불 건은 환불액을 다시 변경할 수 없습니다.' }, 409);
  }
  if (record.status !== 'confirmed' && record.status !== 'card_pending') {
    return c.json({ error: '확정된 매출만 부분환불할 수 있습니다.' }, 400);
  }
  const total = Number(record.amount) || 0;
  if (refundAmount <= 0) return c.json({ error: '환불액을 1원 이상 입력하세요.' }, 400);
  if (refundAmount > total) return c.json({ error: '환불액이 매출 총액을 초과할 수 없습니다.' }, 400);
  const lockedRefundFloor = await lockedPayrollRefundFloor(db, record.user_id, id);
  if (lockedRefundFloor && refundAmount < lockedRefundFloor.amount) {
    return c.json({
      error: `${lockedRefundFloor.period} 확정 급여에 ${lockedRefundFloor.amount.toLocaleString('ko-KR')}원 환불이 이미 반영되어 그보다 낮출 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: lockedRefundFloor.period,
      minimum_refund_amount: lockedRefundFloor.amount,
    }, 409);
  }

  const isFull = refundAmount >= total;
  const refundResult = await db.prepare(`
    UPDATE sales_records
    SET refund_amount = ?, refund_approved_at = datetime('now', '+9 hours'), refund_approved_by = ?,
        status = CASE WHEN ? = 1 THEN 'refunded' ELSE status END,
        updated_at = datetime('now', '+9 hours')
    WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) AND ${NO_LOCKED_PAYROLL_REFUND_ABOVE_SQL}
  `).bind(
    refundAmount,
    user.sub,
    isFull ? 1 : 0,
    id,
    id,
    record.user_id,
    id,
    refundAmount,
  ).run();
  if (Number(refundResult.meta?.changes ?? 0) === 0) {
    return c.json({ error: '환불 처리 중 급여 확정 또는 회수 상태가 변경되어 환불액을 변경하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
  }

  await logActivity(db, user as LogUser, {
    action: 'refund_approve', target_id: id, target_label: recordLabel(record),
    diff_summary: isFull
      ? `전액환불(부분환불 입력) ${refundAmount.toLocaleString('ko-KR')}원`
      : `부분환불 ${refundAmount.toLocaleString('ko-KR')}원 / 총 ${total.toLocaleString('ko-KR')}원 (매출 유지, 공제 비례)`,
    before: { status: record.status, refund_amount: Number(record.refund_amount) || 0 },
    after: { status: isFull ? 'refunded' : record.status, refund_amount: refundAmount },
  }, getSourcePage(c));

  return c.json({ success: true, refund_amount: refundAmount, is_full: isFull });
});

// ━━━ [6-2] 계약서 제출/미제출 ━━━

// PUT /api/sales/:id/contract-check — 계약서 제출 체크
sales.put('/:id/contract-check', async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;
  const record = await db.prepare('SELECT id, user_id FROM sales_records WHERE id = ?').bind(id).first<{ id: string; user_id: string }>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  if (!canManageOwnedBusinessWrite(user, record.user_id)) return c.json({ error: '권한이 없습니다.' }, 403);
  const body = await c.req.json<{
    contract_submitted?: number;
    contract_not_submitted?: number;
    contract_not_reason?: string;
  }>();

  const sets: string[] = ["updated_at = datetime('now', '+9 hours')"];
  const params: any[] = [];
  if (body.contract_submitted !== undefined) { sets.push('contract_submitted = ?'); params.push(body.contract_submitted); }
  if (body.contract_not_submitted !== undefined) { sets.push('contract_not_submitted = ?'); params.push(body.contract_not_submitted); }
  if (body.contract_not_reason !== undefined) { sets.push('contract_not_reason = ?'); params.push(body.contract_not_reason); }
  if (sets.length === 1) return c.json({ error: '변경할 계약서 상태가 없습니다.' }, 400);
  params.push(id);

  await db.prepare(`UPDATE sales_records SET ${sets.join(', ')} WHERE id = ?`).bind(...params).run();
  return c.json({ success: true });
});

// PUT /api/sales/:id/contract-not-approve — 계약서 미제출 사유 승인 (회계)
sales.put('/:id/contract-not-approve', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;
  const body: { approved?: number } = await c.req.json<{ approved?: number }>().catch(() => ({}));
  const approved = body.approved === 0 ? 0 : 1;
  await db.prepare("UPDATE sales_records SET contract_not_approved = ?, contract_not_approved_by = ?, updated_at = datetime('now', '+9 hours') WHERE id = ?")
    .bind(approved, approved ? user.sub : null, id).run();
  return c.json({ success: true });
});

// ━━━ 회계 메모 ━━━

// PUT /api/sales/:id/memo — 회계 전용 메모
sales.put('/:id/memo', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id');
  const { memo } = await c.req.json<{ memo: string }>();
  const db = c.env.DB;

  await db.prepare("UPDATE sales_records SET memo = ?, updated_at = datetime('now', '+9 hours') WHERE id = ?")
    .bind(memo || '', id).run();

  return c.json({ success: true });
});

// DELETE /api/sales/by-entry/:entryId — 낙찰 취소 시 매출 삭제
sales.delete('/by-entry/:entryId', async (c) => {
  const entryId = c.req.param('entryId');
  const user = c.get('user');
  const db = c.env.DB;
  const journalEntry = await db.prepare('SELECT id, user_id FROM journal_entries WHERE id = ?')
    .bind(entryId).first<{ id: string; user_id: string }>();
  if (!journalEntry) return c.json({ error: '일지를 찾을 수 없습니다.' }, 404);
  if (!canManageOwnedBusinessWrite(user, journalEntry.user_id)) return c.json({ error: '권한이 없습니다.' }, 403);
  const candidates = await db.prepare(
    "SELECT id FROM sales_records WHERE journal_entry_id = ? AND status = 'pending'",
  ).bind(entryId).all<{ id: string }>();
  try {
    for (const candidate of candidates.results || []) {
      await assertLawitgoWinningSaleDeletable(db, candidate.id);
    }
  } catch (error) {
    if (error instanceof LawitgoWinningSaleDeleteBlockedError) {
      return c.json({ error: error.message }, error.status);
    }
    throw error;
  }
  await db.prepare("DELETE FROM sales_records WHERE journal_entry_id = ? AND status = 'pending'").bind(entryId).run();
  return c.json({ success: true });
});

// ━━━ 대시보드용 알림 ━━━

// GET /api/sales/pending — 입금 대기 건 (대시보드)
sales.get('/dashboard/pending', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const isAccountingOrAdmin = [...ACCOUNTING_ROLES].includes(user.role as any);

  if (!isAccountingOrAdmin) return c.json({ records: [] });

  let query = `
    SELECT sr.*, u.name as user_name FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    WHERE sr.status = 'pending'
  `;
  const params: any[] = [];

  if (user.role === 'admin' && !isHeadOfficeBranch(user.branch)) {
    const allBranches = await getAdminVisibleBranches(db, user, ADMIN_EXTRA_BRANCHES[user.sub] || []);
    if (allBranches.length > 1) {
      const placeholders = allBranches.map(() => '?').join(',');
      query += ` AND sr.branch IN (${placeholders})`;
      params.push(...allBranches);
    } else {
      query += ' AND sr.branch = ?';
      params.push(allBranches[0] || user.branch);
    }
  }

  query += ' ORDER BY sr.created_at DESC LIMIT 20';
  const result = params.length > 0
    ? await db.prepare(query).bind(...params).all()
    : await db.prepare(query).all();

  return c.json({ records: (result.results || []).map((row: any) => normalizeSalesRecognition(row)) });
});

// GET /api/sales/dashboard/refund-impacts — 환불로 인한 성과금/랭킹 영향 알림 (총무/관리자)
sales.get('/dashboard/refund-impacts', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const isAccountingOrAdmin = ['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'].includes(user.role);
  if (!isAccountingOrAdmin) return c.json({ impacts: [] });

  // 최근 60일 이내 환불 승인된 건 조회
  const refunded = await db.prepare(`
    SELECT sr.*, u.name as user_name, u.branch as user_branch, ua.pay_type
    FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    LEFT JOIN user_accounting ua ON ua.user_id = sr.user_id
    WHERE COALESCE(sr.refund_amount, 0) > 0
      AND sr.refund_approved_at >= datetime('now', '-60 days')
      AND NOT EXISTS (
        SELECT 1 FROM refund_recovery_resolutions rrr
        WHERE rrr.sales_record_id = sr.id
      )
    ORDER BY sr.refund_approved_at DESC
  `).all();

  // 회수 판정용: 관련 담당자들의 '잠금(지급확정)' 정산월 + 확정시각
  const recoveryGroups = new Map<string, { userId: string; payrollMonth: string }>();
  for (const row of (refunded.results || []) as any[]) {
    const payrollMonth = refundApprovalMonth(row.refund_approved_at);
    if (row.user_id && payrollMonth) {
      recoveryGroups.set(`${row.user_id}|${payrollMonth}`, { userId: row.user_id, payrollMonth });
    }
  }
  const refundRecoveryById = new Map<string, any>();
  for (const group of recoveryGroups.values()) {
    const recoveries = await loadPayrollRefundRecoveries(db, {
      userId: group.userId,
      payrollMonth: group.payrollMonth,
      includeZero: true,
    });
    for (const recovery of recoveries) refundRecoveryById.set(recovery.id, recovery);
  }

  const impacts: any[] = [];
  for (const r of (refunded.results || []) as any[]) {
    // 환불 건이 어느 정산 기간에 속했는지 판단
    const settleDate = refundRecoveryOriginDate(r);
    if (!settleDate) continue;
    const [sy, sm] = settleDate.split('-').map(Number);
    const bonusPeriodStart = sm % 2 === 0 ? sm - 1 : sm;
    const bonusPeriodLabel = `${sy}년 ${bonusPeriodStart}~${bonusPeriodStart + 1}월`;

    // 현재 월과 비교 — 이전 기간 환불만 영향 있음
    const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const nowY = now.getUTCFullYear();
    const nowM = now.getUTCMonth() + 1;
    const nowPeriodStart = nowM % 2 === 0 ? nowM - 1 : nowM;
    const isSamePeriod = sy === nowY && bonusPeriodStart === nowPeriodStart;

    const isContract = r.type === '계약';
    const authoritativeRecovery = refundRecoveryById.get(String(r.id || ''));
    const originPayType = String(authoritativeRecovery?.origin_pay_type || r.pay_type || 'salary');
    const recoveryAmount = Number(authoritativeRecovery?.recovery_amount) || 0;
    const affectsBonus = originPayType === 'salary' && !isSamePeriod;
    const affectsCommission = originPayType === 'commission' && recoveryAmount > 0;

    impacts.push({
      id: r.id,
      user_id: r.user_id,
      user_name: r.user_name,
      user_branch: r.user_branch,
      type: r.type,
      client_name: r.client_name,
      amount: r.amount,
      refund_amount: r.refund_amount,
      settle_date: settleDate,
      refund_approved_at: r.refund_approved_at,
      bonus_period_label: bonusPeriodLabel,
      pay_type: originPayType,
      is_contract: isContract,
      affects_bonus: affectsBonus,
      affects_commission: affectsCommission,
      recovery_amount: recoveryAmount,
      is_previous_period: !isSamePeriod,
    });
  }

  // 총무보조는 팀장·관리자급·이사·대표자 제외
  const RESTRICTED_ROLES = ['master', 'ceo', 'cc_ref', 'admin', 'director', 'manager'];
  let finalImpacts = impacts;
  if (user.role === 'accountant_asst') {
    // user_role이 필요하므로 refetch
    const ids = Array.from(new Set(impacts.map(i => i.user_id)));
    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(',');
      const userRoles = await db.prepare(`SELECT id, role FROM users WHERE id IN (${placeholders})`).bind(...ids).all();
      const roleMap = new Map((userRoles.results as any[]).map(u => [u.id, u.role]));
      finalImpacts = impacts.filter(i => !RESTRICTED_ROLES.includes(roleMap.get(i.user_id) || ''));
    }
  }

  return c.json({ impacts: finalImpacts });
});

// POST /api/sales/:id/refund-recovery-resolve — 급여정산 확정 후 환불 회수 완료
sales.post('/:id/refund-recovery-resolve', requireRole('master', 'accountant'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const salesRecordId = c.req.param('id')!;
  const body = await c.req.json<{ payroll_month?: string }>()
    .catch(() => ({} as { payroll_month?: string }));
  const result = await resolveRefundRecovery(db, {
    salesRecordId,
    payrollMonth: String(body.payroll_month || ''),
    resolvedBy: user.sub,
  });
  if (!result.success) {
    return c.json({ error: result.error, code: result.code }, result.status);
  }

  if (!result.alreadyResolved) {
    await logActivity(db, user, {
      action: 'refund_recovery_resolve',
      target_type: 'refund_recovery',
      target_id: salesRecordId,
      target_label: `${result.payrollPeriod} 환불 회수`,
      diff_summary: `급여정산 확정 후 환불 회수 완료${result.recoveryAmount > 0 ? ` (${result.recoveryAmount.toLocaleString('ko-KR')}원)` : ''}`,
      after: { payroll_period: result.payrollPeriod, recovery_amount: result.recoveryAmount },
    }, 'accounting');
  }

  return c.json({
    success: true,
    already_resolved: result.alreadyResolved,
    recovery_amount: result.recoveryAmount,
    payroll_period: result.payrollPeriod,
  });
});

// GET /api/sales/dashboard/refund-requests — 환불 신청 건 (대시보드)
sales.get('/dashboard/refund-requests', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const isAccountingOrAdmin = ['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'].includes(user.role);

  if (!isAccountingOrAdmin) return c.json({ records: [] });

  const result = await db.prepare(`
    SELECT sr.*, u.name as user_name FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    WHERE sr.status = 'refund_requested'
    ORDER BY sr.refund_requested_at DESC
  `).all();

  return c.json({ records: (result.results || []).map((row: any) => normalizeSalesRecognition(row)) });
});

// GET /api/sales/stats — 매출/환불 통계
sales.get('/stats', requireRole('master', 'ceo', 'cc_ref', 'admin', 'accountant'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const { month, month_end, department, user_id: filterUserId } = c.req.query();
  const branch = normalizeBranchName(c.req.query('branch') || '');

  let query = `
    SELECT sr.*, u.name as user_name, u.branch as user_branch, u.department as user_department
    FROM sales_records sr
    JOIN users u ON u.id = sr.user_id
    WHERE 1=1
      AND ${excludeCaseAllowanceSalesSql('sr')}
  `;
  const params: any[] = [];

  if (month) {
    const endMonth = month_end || month;
    const mStart = month + '-01';
    const [ey, em] = endMonth.split('-').map(Number);
    const mEnd = `${endMonth}-${new Date(ey, em, 0).getDate()}`;
    query += ` AND ${salesPeriodSql('sr')}`;
    params.push(mStart, mEnd, mStart, mEnd);
  }
  if (branch) { query += " AND sr.branch = ?"; params.push(branch); }
  if (department) { query += " AND sr.department = ?"; params.push(department); }
  if (filterUserId) { query += " AND sr.user_id = ?"; params.push(filterUserId); }

  // 관리자 지사 제한
  if (user.role === 'admin' && !isHeadOfficeBranch(user.branch)) {
    const allBranches = await getAdminVisibleBranches(db, user, ADMIN_EXTRA_BRANCHES[user.sub] || []);
    if (allBranches.length > 1) {
      const placeholders = allBranches.map(() => '?').join(',');
      query += ` AND sr.branch IN (${placeholders})`;
      params.push(...allBranches);
    } else {
      query += ' AND sr.branch = ?';
      params.push(allBranches[0] || user.branch);
    }
  }

  query += ' ORDER BY sr.contract_date DESC';
  const result = params.length > 0
    ? await db.prepare(query).bind(...params).all()
    : await db.prepare(query).all();

  return c.json({ records: (result.results || []).map((row: any) => normalizeSalesRecognition(row)) });
});

// ━━━ 입금 등록 (역방향: 회계 → 담당자) ━━━

// GET /api/sales/deposits — 입금 등록 목록
// GET /api/sales/manager-performance - 담당자 월별 매출 달성 추이
sales.get('/manager-performance', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const role = user.role;
  const canViewAll = role === 'master' || (role === 'admin' && isHeadOfficeBranch(user.branch));
  const canViewBranch = role === 'admin' && !isHeadOfficeBranch(user.branch);
  const canViewTeam = role === 'manager';

  if (!canViewAll && !canViewBranch && !canViewTeam) {
    return c.json({ error: '담당자 매출성과 열람 권한이 없습니다.' }, 403);
  }

  const monthEnd = c.req.query('month_end') || '';
  const monthStart = c.req.query('month_start') || '';
  const requestedMonths = monthRangeBetween(monthStart, monthEnd);
  const months = requestedMonths !== null
    ? requestedMonths
    : monthRange(monthEnd, Math.min(12, Math.max(3, Number(c.req.query('months') || 6) || 6)));
  const requestedBranch = (c.req.query('branch') || '').trim();
  const employmentType = c.req.query('employment_type') === 'freelancer'
    ? 'freelancer'
    : 'employee';
  if (months.length === 0) {
    return c.json({
      months,
      rows: [],
      scope: canViewAll ? 'all' : canViewBranch ? 'branch' : 'team',
      employment_type: employmentType,
    });
  }
  const startDate = `${months[0]}-01`;
  const [endYear, endMonth] = months[months.length - 1].split('-').map(Number);
  const endDate = `${months[months.length - 1]}-${new Date(endYear, endMonth, 0).getDate()}`;
  await Promise.all([
    ensureEmploymentTypeHistoryTable(db),
    ensurePayTypeHistoryTable(db),
  ]);

  const memberConditions = [
    "u.approved = 1",
    "u.role != 'resigned'",
    "(u.role IN ('member', 'manager', 'director') OR COALESCE(u.login_type, 'employee') = 'freelancer' OR COALESCE(ua.pay_type, 'salary') = 'commission')",
  ];
  const memberParams: any[] = [];
  memberConditions.push(`NOT (${TEST_ACCOUNT_KEYWORDS.map(() =>
    "(LOWER(COALESCE(u.name, '')) LIKE ? OR LOWER(COALESCE(u.email, '')) LIKE ? OR LOWER(COALESCE(u.branch, '')) LIKE ? OR LOWER(COALESCE(u.department, '')) LIKE ?)"
  ).join(' OR ')})`);
  for (const keyword of TEST_ACCOUNT_KEYWORDS) {
    const pattern = `%${keyword.toLowerCase()}%`;
    memberParams.push(pattern, pattern, pattern, pattern);
  }
  const addBranchCondition = (branch: string | null | undefined) => {
    const aliases = branchAliases(branch);
    if (aliases.length > 0) {
      memberConditions.push(`u.branch IN (${aliases.map(() => '?').join(',')})`);
      memberParams.push(...aliases);
    } else {
      memberConditions.push('u.branch = ?');
      memberParams.push(branch || '');
    }
  };
  if (canViewBranch) {
    const allBranches = await getAdminVisibleBranches(db, user, ADMIN_EXTRA_BRANCHES[user.sub] || []);
    if (allBranches.length > 0) {
      memberConditions.push(`u.branch IN (${allBranches.map(() => '?').join(',')})`);
      memberParams.push(...allBranches);
    } else {
      addBranchCondition(user.branch);
    }
  }
  if (canViewAll && requestedBranch) {
    addBranchCondition(requestedBranch);
  }
  if (canViewTeam) {
    addBranchCondition(user.branch);
    memberConditions.push('u.department = ?');
    memberParams.push(user.department);
  }

  const membersResult = await db.prepare(`
    SELECT u.id, u.name, u.role, u.branch, u.department, u.position_title,
           COALESCE(u.login_type, 'employee') as current_login_type,
           COALESCE(ua.pay_type, 'salary') as current_pay_type,
           COALESCE(ua.standard_sales, 0) as current_standard_sales
    FROM users u
    LEFT JOIN user_accounting ua ON ua.user_id = u.id
    WHERE ${memberConditions.join(' AND ')}
    ORDER BY u.branch, u.department, u.name
  `).bind(...memberParams).all<any>();
  const candidateMembers = membersResult.results || [];
  if (candidateMembers.length === 0) {
    return c.json({
      months,
      rows: [],
      scope: canViewAll ? 'all' : canViewBranch ? 'branch' : 'team',
      employment_type: employmentType,
    });
  }

  const candidateIds = candidateMembers.map((member: any) => member.id);
  const employmentHistoryRows: Array<EmploymentTypeHistoryRow & { user_id: string }> = [];
  const payTypeHistoryRows: Array<PayTypeHistorySnapshot & { user_id: string; created_at?: string }> = [];
  const historyChunkSize = 80;
  for (let offset = 0; offset < candidateIds.length; offset += historyChunkSize) {
    const chunkIds = candidateIds.slice(offset, offset + historyChunkSize);
    const candidatePlaceholders = chunkIds.map(() => '?').join(',');
    const [employmentHistoryResult, payTypeHistoryResult] = await Promise.all([
      db.prepare(`
        SELECT user_id, from_login_type, to_login_type, effective_month, created_at
        FROM user_employment_type_history
        WHERE user_id IN (${candidatePlaceholders})
        ORDER BY user_id, effective_month, created_at, rowid
      `).bind(...chunkIds).all<EmploymentTypeHistoryRow & { user_id: string }>(),
      db.prepare(`
        SELECT user_id, pay_type, commission_rate, salary, standard_sales,
               grade, position_allowance, effective_month, created_at
        FROM user_pay_type_history
        WHERE user_id IN (${candidatePlaceholders})
        ORDER BY user_id, effective_month, created_at, rowid
      `).bind(...chunkIds).all<PayTypeHistorySnapshot & { user_id: string; created_at?: string }>(),
    ]);
    employmentHistoryRows.push(...(employmentHistoryResult.results || []));
    payTypeHistoryRows.push(...(payTypeHistoryResult.results || []));
  }
  const employmentHistoryByUser = new Map<string, EmploymentTypeHistoryRow[]>();
  for (const row of employmentHistoryRows) {
    const list = employmentHistoryByUser.get(row.user_id) || [];
    list.push(row);
    employmentHistoryByUser.set(row.user_id, list);
  }
  const payTypeHistoryByUser = new Map<string, PayTypeHistorySnapshot[]>();
  for (const row of payTypeHistoryRows) {
    const list = payTypeHistoryByUser.get(row.user_id) || [];
    list.push(row);
    payTypeHistoryByUser.set(row.user_id, list);
  }
  const applicableMonthsByUser = new Map<string, string[]>();
  const paySnapshotByUserMonth = new Map<string, PayTypeHistorySnapshot>();
  const members = candidateMembers.filter((member: any) => {
    const applicableMonths = months.filter((targetMonth) => {
      const loginType = resolveEmploymentTypeFromHistory(
        employmentHistoryByUser.get(member.id) || [],
        targetMonth,
        member.current_login_type === 'freelancer' ? 'freelancer' : 'employee',
      );
      const paySnapshot = resolvePayTypeSnapshotFromHistory(
        payTypeHistoryByUser.get(member.id) || [],
        targetMonth,
        {
          pay_type: member.current_pay_type,
          standard_sales: member.current_standard_sales,
        },
      );
      paySnapshotByUserMonth.set(`${member.id}|${targetMonth}`, paySnapshot);
      const isFreelancerAtMonth = loginType === 'freelancer'
        || member.role === 'freelancer'
        || paySnapshot.pay_type === 'commission';
      if (employmentType === 'freelancer') return isFreelancerAtMonth;
      return ['member', 'manager'].includes(member.role)
        && member.role !== 'freelancer'
        && !isFreelancerAtMonth;
    });
    if (applicableMonths.length === 0) return false;
    applicableMonthsByUser.set(member.id, applicableMonths);
    return true;
  });
  if (members.length === 0) {
    return c.json({
      months,
      rows: [],
      scope: canViewAll ? 'all' : canViewBranch ? 'branch' : 'team',
      employment_type: employmentType,
    });
  }

  const ids = members.map((m: any) => m.id);
  const amountMap = new Map<string, number>();
  for (let offset = 0; offset < ids.length; offset += historyChunkSize) {
    const chunkIds = ids.slice(offset, offset + historyChunkSize);
    const placeholders = chunkIds.map(() => '?').join(',');
    const salesResult = await db.prepare(`
      SELECT sr.user_id, substr(${recognizedSalesDateSql('sr')}, 1, 7) as month,
        SUM(
          CASE
            WHEN sr.type = '매수신청대리'
              THEN MAX(ROUND(sr.amount / 1.1) - COALESCE(sr.proxy_cost, 0), 0)
            ELSE sr.amount
          END
        ) as amount
      FROM sales_records sr
      WHERE ${confirmedSalesSql('sr')}
        AND ${excludeCaseAllowanceSalesSql('sr')}
        AND sr.direction != 'expense'
        AND COALESCE(sr.exclude_from_count, 0) = 0
        AND ${recognizedSalesDateSql('sr')} >= ?
        AND ${recognizedSalesDateSql('sr')} <= ?
        AND sr.user_id IN (${placeholders})
      GROUP BY sr.user_id, substr(${recognizedSalesDateSql('sr')}, 1, 7)
    `).bind(startDate, endDate, ...chunkIds).all<any>();
    for (const row of salesResult.results || []) {
      amountMap.set(`${row.user_id}|${row.month}`, Number(row.amount || 0));
    }
  }

  const rows = members.map((m: any) => {
    const applicableMonths = applicableMonthsByUser.get(m.id) || [];
    const monthly = applicableMonths.map((month) => {
      const amount = amountMap.get(`${m.id}|${month}`) || 0;
      const snapshot = paySnapshotByUserMonth.get(`${m.id}|${month}`);
      const target = employmentType === 'freelancer'
        ? 0
        : Math.round(Number(snapshot?.standard_sales || 0) / 2);
      return { month, amount, target, met: target > 0 ? amount >= target : amount > 0 };
    });
    const target = monthly[monthly.length - 1]?.target || 0;
    const totalAmount = monthly.reduce((sum, item) => sum + item.amount, 0);
    const metCount = monthly.filter((item) => item.met).length;
    return {
      user_id: m.id,
      name: m.name,
      branch: m.branch,
      department: m.department,
      position_title: m.position_title,
      monthly_target: target,
      total_amount: totalAmount,
      average_amount: Math.round(totalAmount / monthly.length),
      met_count: metCount,
      miss_count: monthly.length - metCount,
      months: monthly,
    };
  }).sort((a: any, b: any) => a.total_amount - b.total_amount || a.average_amount - b.average_amount || String(a.name).localeCompare(String(b.name)));

  return c.json({
    months,
    rows,
    scope: canViewAll ? 'all' : canViewBranch ? 'branch' : 'team',
    employment_type: employmentType,
  });
});

sales.get('/deposits', async (c) => {
  const db = c.env.DB;
  const result = await db.prepare(`
    SELECT dn.*, cu.name as created_by_name, cl.name as claimed_by_name, au.name as approved_by_name
    FROM deposit_notices dn
    LEFT JOIN users cu ON cu.id = dn.created_by
    LEFT JOIN users cl ON cl.id = dn.claimed_by
    LEFT JOIN users au ON au.id = dn.approved_by
    ORDER BY dn.created_at DESC
  `).all();
  return c.json({ deposits: result.results });
});

// POST /api/sales/deposits — 입금 등록 (회계)
sales.post('/deposits', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const { depositor, amount, deposit_date } = await c.req.json<{
    depositor: string; amount: number; deposit_date: string;
  }>();

  const id = crypto.randomUUID();
  await db.prepare(`
    INSERT INTO deposit_notices (id, depositor, amount, deposit_date, d_day_date, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(id, depositor, amount, deposit_date, deposit_date, user.sub).run();

  return c.json({ success: true, id });
});

// POST /api/sales/deposits/:id/claim — 담당자가 본인 건으로 클레임
sales.post('/deposits/:id/claim', async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;
  const body = await c.req.json<{
    type: string; type_detail?: string; client_name: string; contract_date?: string;
    client_phone?: string; court?: string; case_number?: string; property_type?: string;
    auction_kind?: 'court' | 'public';
  }>();
  const { type, type_detail, client_name, contract_date } = body;

  if (!['계약', '낙찰', '중개', '권리분석보증서', '매수신청대리', '기타'].includes(type)) {
    return c.json({ error: '유효하지 않은 매출 유형입니다.' }, 400);
  }

  const notice = await db.prepare('SELECT * FROM deposit_notices WHERE id = ?').bind(id).first<any>();
  if (!notice) return c.json({ error: '입금 내역을 찾을 수 없습니다.' }, 404);
  if (notice.status !== 'pending') return c.json({ error: '이미 처리된 건입니다.' }, 400);

  if (type === '낙찰' && !String(contract_date || '').trim()) {
    return c.json({ error: '낙찰일을 입력해 주세요. 입금일은 낙찰일로 대신 사용할 수 없습니다.' }, 400);
  }
  const effectiveContractDate = type === '낙찰' ? String(contract_date).trim() : (contract_date || notice.deposit_date);
  const winningOverrideInput = type === '낙찰'
    ? buildSalesWinningOverrideInput({ ...body, contract_date: effectiveContractDate }, user.sub)
    : null;
  if (winningOverrideInput) {
    try {
      await validateLawitgoWinningOverrideInput(db, winningOverrideInput);
    } catch (error) {
      if (error instanceof LawitgoWinningOverrideError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  }

  // 매출 내역 생성 (입금등록 클레임 → 기본 이체로 기록)
  const salesId = crypto.randomUUID();
  let inserted = false;
  try {
    await db.prepare(`
      INSERT INTO sales_records (id, user_id, type, type_detail, client_name, depositor_name, depositor_different, client_phone, amount, contract_date, status, confirmed_at, confirmed_by, branch, department, attribution_branch, payment_type)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'pending', NULL, NULL, ?, ?, ?, '이체')
    `).bind(
      salesId, user.sub, type, winningOverrideInput ? winningAuctionDetail(winningOverrideInput, type_detail) : type_detail || '', client_name,
      notice.depositor, body.client_phone || '', notice.amount, effectiveContractDate,
      user.branch, user.department, resolveSalesAttributionBranch(user.name)
    ).run();
    inserted = true;

    if (winningOverrideInput) {
      await upsertLawitgoWinningOverride(db, salesId, winningOverrideInput, user.sub);
    }

    // A concurrent claim must not leave a duplicate sale or an orphan snapshot.
    const claimResult = await db.prepare(`
      UPDATE deposit_notices SET claimed_by = ?, claimed_at = datetime('now', '+9 hours'), sales_record_id = ?, status = 'claimed', updated_at = datetime('now', '+9 hours')
      WHERE id = ? AND status = 'pending'
    `).bind(user.sub, salesId, id).run();
    if ((claimResult.meta?.changes || 0) !== 1) {
      throw new LawitgoWinningOverrideError('이미 처리된 입금 내역입니다.', 409);
    }
  } catch (error) {
    if (inserted) await cleanupFailedWinningSale(db, salesId);
    if (error instanceof LawitgoWinningOverrideError) return c.json({ error: error.message }, error.status);
    throw error;
  }

  // 알림톡: 입금 매칭 신청 → 해당 지사 알림톡 ON한 총무에게 DEPOSIT_CLAIM
  const claimerBranch = user.branch || '';
  const accountants = await db.prepare(
    "SELECT phone, alimtalk_branches FROM users WHERE role IN ('accountant', 'accountant_asst') AND approved = 1 AND phone != ''"
  ).all<{ phone: string; alimtalk_branches: string }>();
  const phones = (accountants.results || [])
    .filter(r => hasAlimtalkBranch(r.alimtalk_branches, claimerBranch))
    .map(r => r.phone)
    .filter(Boolean);
  if (phones.length > 0) {
    c.executionCtx.waitUntil(sendAlimtalkByTemplate(
      c.env as unknown as Record<string, unknown>, 'DEPOSIT_CLAIM',
      { claimer_name: user.name, depositor: notice.depositor, amount: Number(notice.amount).toLocaleString('ko-KR'), deposit_date: notice.deposit_date || '', branch: claimerBranch, link: `${APP_URL}/sales` },
      phones,
    ).catch(() => {}));
  }

  return c.json({ success: true, sales_record_id: salesId });
});

// POST /api/sales/deposits/:id/approve — 최종 승인 (회계)
sales.post('/deposits/:id/approve', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;

  const notice = await db.prepare('SELECT * FROM deposit_notices WHERE id = ?').bind(id).first<any>();
  if (!notice) return c.json({ error: '입금 내역을 찾을 수 없습니다.' }, 404);
  if (notice.status !== 'claimed') return c.json({ error: '담당자가 클레임한 건만 승인할 수 있습니다.' }, 400);

  // 연결된 매출도 확정
  if (notice.sales_record_id) {
    const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?')
      .bind(notice.sales_record_id).first<any>();
    if (!record) return c.json({ error: '연결된 매출 내역을 찾을 수 없습니다.' }, 404);
    const depositDate = String(notice.deposit_date || '').trim();
    const destinationPayrollMonth = payrollRecognitionMonth({
      ...record,
      status: 'confirmed',
      deposit_date: depositDate,
    });
    const lockedDestinationPayroll = await lockedPayrollPeriodForMonth(
      db,
      record.user_id,
      destinationPayrollMonth,
    );
    if (lockedDestinationPayroll) {
      return c.json({
        error: `${lockedDestinationPayroll} 급여정산이 이미 확정되어 이 입금 건을 승인할 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
        payroll_period: lockedDestinationPayroll,
      }, 409);
    }
    const lockedDestinationPayrollGuardSql = destinationPayrollMonth
      ? `AND ${NO_LOCKED_PAYROLL_MONTH_SQL}`
      : '';
    const lockedDestinationPayrollGuardBindings = destinationPayrollMonth
      ? [record.user_id, destinationPayrollMonth, payrollPeriodLabel(destinationPayrollMonth)]
      : [];
    const salesConfirmStatement = db.prepare(`
      UPDATE sales_records
      SET status = 'confirmed', confirmed_at = datetime('now', '+9 hours'), confirmed_by = ?,
          deposit_date = ?, updated_at = datetime('now', '+9 hours')
      WHERE id = ? AND status = 'pending'
        AND EXISTS (
          SELECT 1 FROM deposit_notices claimed_notice
          WHERE claimed_notice.id = ? AND claimed_notice.status = 'claimed'
            AND claimed_notice.sales_record_id = sales_records.id
        )
        ${lockedDestinationPayrollGuardSql}
    `).bind(
      user.sub,
      depositDate,
      notice.sales_record_id,
      id,
      ...lockedDestinationPayrollGuardBindings,
    );
    const noticeApproveStatement = db.prepare(`
      UPDATE deposit_notices
      SET status = 'approved', approved_by = ?, approved_at = datetime('now', '+9 hours'),
          updated_at = datetime('now', '+9 hours')
      WHERE id = ? AND status = 'claimed' AND sales_record_id = ?
        AND EXISTS (
          SELECT 1 FROM sales_records confirmed_sale
          WHERE confirmed_sale.id = ? AND confirmed_sale.status = 'confirmed'
            AND COALESCE(confirmed_sale.deposit_date, '') = ?
        )
    `).bind(user.sub, id, notice.sales_record_id, notice.sales_record_id, depositDate);
    const [salesConfirmResult, noticeApproveResult] = await db.batch([
      salesConfirmStatement,
      noticeApproveStatement,
    ]);
    if (
      Number(salesConfirmResult.meta?.changes ?? 0) !== 1
      || Number(noticeApproveResult.meta?.changes ?? 0) !== 1
    ) {
      return c.json({ error: '입금 승인 중 급여 확정 또는 매출 상태가 변경되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
    }
  } else {
    const noticeApproveResult = await db.prepare(`
      UPDATE deposit_notices
      SET status = 'approved', approved_by = ?, approved_at = datetime('now', '+9 hours'),
          updated_at = datetime('now', '+9 hours')
      WHERE id = ? AND status = 'claimed' AND sales_record_id IS NULL
    `).bind(user.sub, id).run();
    if (Number(noticeApproveResult.meta?.changes ?? 0) !== 1) {
      return c.json({ error: '입금 승인 상태가 변경되었습니다. 화면을 새로고침해주세요.' }, 409);
    }
  }

  await logActivity(db, user as LogUser, {
    action: 'deposit_claim_approve',
    target_type: 'deposit_notice', target_id: id,
    target_label: `${notice.depositor} ${Number(notice.amount || 0).toLocaleString('ko-KR')}원 (${notice.deposit_date || ''})`,
    diff_summary: `입금신청 최종승인 (담당자 매출 확정 처리)`,
    before: notice, after: { ...notice, status: 'approved' },
  }, getSourcePage(c));

  return c.json({ success: true });
});

// DELETE /api/sales/deposits/:id — 입금등록 내역 삭제 (총무/총무보조/master)
sales.delete('/deposits/:id', requireRole('master', 'accountant', 'accountant_asst'), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const db = c.env.DB;
  const notice = await db.prepare('SELECT * FROM deposit_notices WHERE id = ?').bind(id).first<any>();
  if (!notice) return c.json({ error: '내역을 찾을 수 없습니다.' }, 404);
  if (notice.sales_record_id) {
    await db.prepare('UPDATE deposit_notices SET sales_record_id = NULL WHERE id = ?').bind(id).run();
  }
  await db.prepare('DELETE FROM deposit_notices WHERE id = ?').bind(id).run();

  await logActivity(db, user as LogUser, {
    action: 'deposit_delete',
    target_type: 'deposit_notice', target_id: id,
    target_label: `${notice.depositor} ${Number(notice.amount || 0).toLocaleString('ko-KR')}원 (${notice.deposit_date || ''})`,
    diff_summary: `입금등록 삭제`,
    before: notice,
  }, getSourcePage(c));

  return c.json({ success: true });
});

// ━━━ 회계장부용: 매출내역 추가 (회계가 직접) ━━━
sales.post('/accounting-entry', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const { amount, content, date, assignee_id, direction, payment_method } = await c.req.json<{
    amount: number; content: string; date: string; assignee_id: string; direction?: string; payment_method?: string;
  }>();

  const dir = direction === 'expense' ? 'expense' : 'income';
  const paymentType = payment_method === '카드' ? '카드' : '이체';
  // 카드 정산대기는 수입 매출에만 적용한다. 지출은 입력일에 즉시 회계 인식한다.
  const initialStatus = accountingEntryInitialStatus(dir, paymentType);
  const depositDate = dir === 'income' && paymentType === '이체' ? String(date || '').trim() : '';
  const actualAssignee = assignee_id === '__all__' ? user.sub : assignee_id;
  const assignee = await db.prepare('SELECT id, name, branch, department FROM users WHERE id = ?').bind(actualAssignee).first<any>();
  if (!assignee) return c.json({ error: '담당자를 찾을 수 없습니다.' }, 404);

  const destinationPayrollMonth = payrollRecognitionMonth({
    status: initialStatus,
    payment_type: paymentType,
    contract_date: date,
    deposit_date: depositDate,
    card_deposit_date: '',
    direction: dir,
  });
  const lockedDestinationPayroll = await lockedPayrollPeriodForMonth(
    db,
    actualAssignee,
    destinationPayrollMonth,
  );
  if (lockedDestinationPayroll) {
    return c.json({
      error: `${lockedDestinationPayroll} 급여정산이 이미 확정되어 해당 월의 매출로 등록할 수 없습니다. 먼저 급여 확정을 취소해주세요.`,
      payroll_period: lockedDestinationPayroll,
    }, 409);
  }
  const lockedDestinationPayrollGuardSql = destinationPayrollMonth
    ? `WHERE ${NO_LOCKED_PAYROLL_MONTH_SQL}`
    : '';
  const lockedDestinationPayrollGuardBindings = destinationPayrollMonth
    ? [actualAssignee, destinationPayrollMonth, payrollPeriodLabel(destinationPayrollMonth)]
    : [];
  const id = crypto.randomUUID();
  const insertResult = await db.prepare(`
    INSERT INTO sales_records (id, user_id, type, type_detail, client_name, amount, contract_date, deposit_date, status, confirmed_at, confirmed_by, direction, branch, department, attribution_branch, payment_type)
    SELECT ?, ?, '기타', ?, ?, ?, ?, ?, ?, datetime('now', '+9 hours'), ?, ?, ?, ?, ?, ?
    ${lockedDestinationPayrollGuardSql}
  `).bind(
    id,
    actualAssignee,
    content,
    content,
    amount,
    date,
    depositDate,
    initialStatus,
    user.sub,
    dir,
    assignee.branch || '',
    assignee.department || '',
    resolveSalesAttributionBranch(assignee.name),
    paymentType,
    ...lockedDestinationPayrollGuardBindings,
  ).run();
  if (Number(insertResult.meta?.changes ?? 0) !== 1) {
    return c.json({ error: '매출 등록 중 급여가 확정되어 처리하지 않았습니다. 화면을 새로고침해주세요.' }, 409);
  }

  return c.json({ success: true, id });
});

type SalesDeleteResult =
  | { success: true; id: string }
  | { success: false; id: string; status: 403 | 404 | 409; error: string; payroll_period?: string };

async function deleteSalesRecord(
  db: D1Database,
  user: AuthEnv['Variables']['user'],
  id: string,
  sourcePage: string,
): Promise<SalesDeleteResult> {
  // 담당자 이름까지 스냅샷에 포함
  const record = await db.prepare(`
    SELECT sr.*, u.name as user_name FROM sales_records sr
    LEFT JOIN users u ON u.id = sr.user_id WHERE sr.id = ?
  `).bind(id).first<any>();
  if (!record) return { success: false, id, status: 404, error: '매출 내역을 찾을 수 없습니다.' };
  if (!(await canAccessSalesRecordMutation(db, user, id))) {
    return { success: false, id, status: 403, error: '관할 지사의 매출만 삭제할 수 있습니다.' };
  }
  const lockedPayrollPeriod = await lockedPayrollPeriodContainingSale(db, record.user_id, id);
  if (lockedPayrollPeriod) {
    return {
      success: false,
      id,
      status: 409,
      error: `${lockedPayrollPeriod} 확정 급여에 반영된 매출은 삭제할 수 없습니다. 먼저 해당 급여를 확정 취소해주세요.`,
      payroll_period: lockedPayrollPeriod,
    };
  }
  const completedRecovery = await db.prepare(
    'SELECT 1 AS found FROM refund_recovery_resolutions WHERE sales_record_id = ?'
  ).bind(id).first<{ found: number }>();
  if (completedRecovery) {
    return { success: false, id, status: 409, error: '급여에서 회수 완료된 환불 건은 매출 내역을 삭제할 수 없습니다.' };
  }

  let forcedLawitgoUnlock = false;
  try {
    await assertLawitgoWinningSaleDeletable(db, id);
  } catch (error) {
    if (error instanceof LawitgoWinningSaleDeleteBlockedError) {
      if (!['master', 'accountant'].includes(user.role)) {
        return { success: false, id, status: error.status, error: error.message };
      }
      // 마스터·총무담당 강제 삭제: Lawitgo 감사 잠금은 outbox('sending'/'sent') 행에 의존하므로,
      // 그 행을 먼저 제거하면 앱 검사와 DB 트리거(trg_sales_records_preserve_lawitgo_audit)를 함께 통과한다.
      console.warn(`[sales] force-deleting Lawitgo-locked sale ${id} by ${user.sub} (${user.role})`);
      forcedLawitgoUnlock = true;
    } else {
      throw error;
    }
  }

  // 회수 완료가 동시에 기록되더라도 근거 행을 cascade로 지우지 않도록 하나의 batch에서 조건부로 처리한다.
  const deletionStatements: D1PreparedStatement[] = [];
  if (forcedLawitgoUnlock) {
    deletionStatements.push(db.prepare(`
      DELETE FROM lawitgo_winning_outbox
      WHERE sales_record_id = ? AND NOT EXISTS (
        SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
      ) AND ${NO_LOCKED_PAYROLL_SALE_SQL}
    `).bind(id, id, record.user_id, id, id));
  }
  deletionStatements.push(db.prepare(`
    UPDATE deposit_notices
    SET sales_record_id = NULL, claimed_by = NULL, claimed_at = NULL, status = 'pending'
    WHERE sales_record_id = ? AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) AND ${NO_LOCKED_PAYROLL_SALE_SQL}
  `).bind(id, id, record.user_id, id, id));
  deletionStatements.push(db.prepare(`
    DELETE FROM sales_records
    WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
    ) AND ${NO_LOCKED_PAYROLL_SALE_SQL}
  `).bind(id, id, record.user_id, id, id));
  const deletionResults = await db.batch(deletionStatements);
  const salesDeletion = deletionResults[deletionResults.length - 1];
  if (Number(salesDeletion?.meta?.changes ?? 0) === 0) {
    return { success: false, id, status: 409, error: '매출 삭제 중 급여 회수가 완료되어 삭제하지 않았습니다.' };
  }

  await logActivity(db, user as LogUser, {
    action: 'delete', target_id: id,
    target_label: `[${record.user_name || '?'}] ${recordLabel(record)}`,
    diff_summary: `매출 삭제 (유형: ${record.type || ''}, 상태: ${record.status || ''})${forcedLawitgoUnlock ? ' · Lawitgo 발송건 강제삭제' : ''}`,
    before: record,
  }, sourcePage);

  return { success: true, id };
}

// POST /api/sales/bulk-delete — 선택 매출 일괄 삭제 (단건 삭제 보호 규칙 재사용)
sales.post('/bulk-delete', requireRole('master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json<{ ids?: unknown }>().catch((): { ids?: unknown } => ({}));
  const ids = normalizeSalesBulkDeleteIds(body.ids);
  if (ids.length === 0) return c.json({ error: '삭제할 매출을 선택해주세요.' }, 400);

  const deletedIds: string[] = [];
  const failures: Array<{ id: string; status: number; error: string; payroll_period?: string }> = [];
  for (const id of ids) {
    try {
      const result = await deleteSalesRecord(c.env.DB, user, id, getSourcePage(c));
      if (result.success) deletedIds.push(id);
      else failures.push({ id, status: result.status, error: result.error, payroll_period: result.payroll_period });
    } catch (error) {
      console.error(`[sales bulk-delete] failed for ${id}`, error);
      failures.push({ id, status: 500, error: '매출 삭제 중 오류가 발생했습니다.' });
    }
  }

  return c.json({
    success: failures.length === 0,
    requested_count: ids.length,
    deleted_count: deletedIds.length,
    deleted_ids: deletedIds,
    failures,
  });
});

// DELETE /api/sales/:id — 매출 삭제 (총무/총무보조 포함)
sales.delete('/:id', requireRole('master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'), async (c) => {
  const result = await deleteSalesRecord(c.env.DB, c.get('user'), c.req.param('id')!, getSourcePage(c));
  if (!result.success) {
    const payload = { error: result.error, ...(result.payroll_period ? { payroll_period: result.payroll_period } : {}) };
    if (result.status === 403) return c.json(payload, 403);
    return result.status === 404 ? c.json(payload, 404) : c.json(payload, 409);
  }

  return c.json({ success: true });
});

// PUT /api/sales/:id/phone — 전화번호만 수정 (확정된 매출도 가능)
// 권한: master, accountant, accountant_asst, 본인(매출 등록자)
sales.put('/:id/phone', async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const { client_phone } = await c.req.json<{ client_phone: string }>();
  const db = c.env.DB;

  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);

  const isOwner = record.user_id === user.sub;
  const allowed = isOwner || ['master', 'accountant', 'accountant_asst'].includes(user.role);
  if (!allowed) return c.json({ error: '권한이 없습니다.' }, 403);

  const newPhone = (client_phone || '').trim();
  let customerId = record.customer_id || null;
  if (record.type === '계약' || record.type === '낙찰') {
    if (!isValidCustomerPhone(newPhone)) {
      return c.json({ error: '고객 전화번호는 숫자 기준 10~11자리로 입력해 주세요.' }, 400);
    }
    try {
      const customer = await resolveSalesCustomer(db, {
        ownerId: record.user_id,
        name: record.client_name,
        phone: newPhone,
      });
      customerId = customer.id;
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : '고객 정보를 확인해 주세요.' }, 400);
    }
  }
  await db.prepare("UPDATE sales_records SET client_phone = ?, customer_id = ?, updated_at = datetime('now', '+9 hours') WHERE id = ?")
    .bind(newPhone, customerId, id).run();

  if ((record.client_phone || '') !== newPhone) {
    await logActivity(db, user as LogUser, {
      action: 'update', target_id: id, target_label: recordLabel(record),
      diff_summary: `전화번호: ${record.client_phone || '(없음)'} → ${newPhone || '(없음)'}`,
      before: { client_phone: record.client_phone || '' },
      after: { client_phone: newPhone, customer_id: customerId },
    }, getSourcePage(c));
  }
  return c.json({ success: true });
});

// PUT /api/sales/:id/exclude-count — 계약 미포함 토글 (중복 계약용)
sales.put('/:id/exclude-count', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const { exclude } = await c.req.json<{ exclude: boolean }>();
  const db = c.env.DB;
  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  const newVal = exclude ? 1 : 0;
  await db.prepare("UPDATE sales_records SET exclude_from_count = ?, updated_at = datetime('now', '+9 hours') WHERE id = ?")
    .bind(newVal, id).run();
  if ((record.exclude_from_count || 0) !== newVal) {
    await logActivity(db, user as LogUser, {
      action: 'update', target_id: id, target_label: recordLabel(record),
      diff_summary: `계약미포함: ${record.exclude_from_count ? 'ON' : 'OFF'} → ${newVal ? 'ON' : 'OFF'}`,
      before: { exclude_from_count: record.exclude_from_count || 0 },
      after: { exclude_from_count: newVal },
    }, getSourcePage(c));
  }
  return c.json({ success: true });
});

// PUT /api/sales/:id/payment-method — 결제방법 표시 (카드/이체)
sales.put('/:id/payment-method', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const id = c.req.param('id')!;
  const user = c.get('user');
  const { payment_method } = await c.req.json<{ payment_method: string }>();
  const db = c.env.DB;
  const record = await db.prepare('SELECT * FROM sales_records WHERE id = ?').bind(id).first<any>();
  if (!record) return c.json({ error: '매출 내역을 찾을 수 없습니다.' }, 404);
  await db.prepare("UPDATE sales_records SET payment_method = ?, updated_at = datetime('now', '+9 hours') WHERE id = ?")
    .bind(payment_method || '', id).run();

  if ((record.payment_method || '') !== (payment_method || '')) {
    await logActivity(db, user as LogUser, {
      action: 'payment_method_change', target_id: id, target_label: recordLabel(record),
      diff_summary: `결제방법: ${record.payment_method || '(없음)'} → ${payment_method || '(없음)'}`,
      before: { payment_method: record.payment_method },
      after: { payment_method: payment_method || '' },
    }, getSourcePage(c));
  }

  return c.json({ success: true });
});

// [6-4] 엑셀 일괄 업로드 (회계 전용) — 새 양식 (A~V열 포지셔널)
sales.post('/bulk-import', requireRole(...EDIT_ACCOUNTING_ROLES), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const body = await c.req.json<{ records: {
    row_no: number;                // 엑셀 원본 행 번호 (경고용)
    date_a?: string;               // A열 날짜 (환불일자)
    branch_raw?: string;           // B열 지사
    user_name?: string;            // C열 담당자
    client_name?: string;          // D열 고객명
    client_phone?: string;         // E열 전화번호
    type_raw?: string;             // G열 계약유형
    contract_date?: string;        // H열 계약일
    amount: number;                // I열 매출액 (부가세 포함, 음수 가능)
    pay_date?: string;             // K열 결제일
    card_approve_date?: string;    // L열 카드승인일 (카드건만)
    evidence_raw?: string;         // M열 증빙
    payment_raw?: string;          // N열 결제방식
    memo_s?: string;               // S열 비고
    court?: string;                // T열 관할법원 (낙찰 필수)
    case_number?: string;          // U열 사건번호 (낙찰 필수)
    property_type?: string;        // V열 물건종류 (낙찰 필수)
    // 환불 감지 플래그
    refund_mark?: 'refund' | 'card_cancel' | '';  // L/M열 텍스트에서 추출
    has_red_color?: boolean;       // 셀 빨간색 표시
  }[] }>();

  if (!body.records || body.records.length === 0) return c.json({ error: '데이터가 없습니다.' }, 400);

  // 공백 정규화 (다중 공백 → 제거)
  const normalize = (raw: string): string => (raw || '').replace(/\s+/g, '').trim();

  // B열 지사 매핑: 본사→의정부본사, 강남→서초지사, 대전→대전지사, 부산→부산지사
  const mapBranch = (raw: string): string => {
    const v = normalize(raw);
    if (!v) return '';
    if (v.includes('본사관리')) return '본사관리';
    if (v.includes('의정부') || v.includes('본사')) return '의정부본사';
    if (v.includes('강남') || v.includes('서초')) return '서초지사';
    if (v.includes('대전')) return '대전지사';
    if (v.includes('부산')) return '부산지사';
    return v;
  };

  // G열 계약유형 매핑 (괄호·공백 허용, 포함 매칭)
  const mapType = (raw: string): { type: string; type_detail: string } => {
    const original = (raw || '').trim();
    // 괄호·공백 제거 후 비교
    const clean = normalize(raw).replace(/[()[\]{}]/g, '');
    if (!clean) return { type: '기타', type_detail: '' };
    if (clean.includes('컨설팅계약') || clean === '계약') return { type: '계약', type_detail: '' };
    if (clean.includes('낙찰수수료') || clean === '낙찰') return { type: '낙찰', type_detail: '' };
    if (clean.includes('권리분석')) return { type: '권리분석보증서', type_detail: '' };
    if (clean.includes('매수신청대리')) return { type: '매수신청대리', type_detail: '' };
    if (clean.includes('중개수수료') || clean === '중개') return { type: '중개', type_detail: '' };
    return { type: '기타', type_detail: original };
  };

  // 결제방식 정규화
  const mapPayment = (raw: string): string => {
    const v = String(raw || '').trim();
    if (!v) return '';
    if (v.includes('카드')) return '카드';
    if (v.includes('이체') || v.includes('계좌') || v.includes('현금')) return '이체';
    return '';
  };

  // S열 비고에서 휴대폰 번호 추출 (현금영수증 번호)
  const extractPhone = (raw: string): string => {
    if (!raw) return '';
    const m = String(raw).match(/010-?\d{3,4}-?\d{4}/);
    return m ? m[0].replace(/(\d{3})-?(\d{3,4})-?(\d{4})/, '$1-$2-$3') : '';
  };

  // 날짜 정규화 (엑셀 숫자 날짜 또는 문자열)
  const normDate = (raw: any): string => {
    if (raw === null || raw === undefined || raw === '') return '';
    if (typeof raw === 'number') {
      const d = new Date((raw - 25569) * 86400000);
      return d.toISOString().slice(0, 10);
    }
    return String(raw).trim().slice(0, 10);
  };

  let count = 0;
  let refundCount = 0;
  const skipped: string[] = [];
  const skipCounts = {
    no_client: 0,
    zero_amount: 0,
    duplicate: 0,
    no_origin: 0,
    multi_match: 0,
    refund_already_recovered: 0,
    locked_payroll: 0,
    lawitgo_repair_required: 0,
  };

  // 사전 로드 1: 모든 사용자 (이름으로 조회)
  const allUsers = await db.prepare('SELECT id, name, branch, department, approved, role FROM users WHERE name != ""').all();
  const usersByName = new Map<string, any>();
  const activeUsersByName = new Map<string, any[]>();
  (allUsers.results as any[]).forEach(u => {
    if (!u.name) return;
    const name = u.name.trim();
    usersByName.set(name, u);
    if (u.approved === 1 && u.role !== 'resigned') {
      const matches = activeUsersByName.get(name) || [];
      matches.push(u);
      activeUsersByName.set(name, matches);
    }
  });
  const lockedPayrollRows = await db.prepare(
    'SELECT user_id, period FROM payroll_saves WHERE locked = 1'
  ).all<{ user_id: string; period: string }>();
  const lockedPayrollMonths = new Set(
    (lockedPayrollRows.results || [])
      .map(row => `${String(row.user_id || '')}|${payrollPeriodMonth(row.period)}`)
      .filter(key => !key.endsWith('|')),
  );

  // 사전 로드 2: 기존 매출 (client+amount 인덱스 — 중복 체크 및 환불 매칭용)
  const existing = await db.prepare(`
    SELECT id, user_id, client_name, depositor_name, amount, refund_amount, contract_date, payment_type, status, branch,
      EXISTS (
        SELECT 1 FROM refund_recovery_resolutions rrr WHERE rrr.sales_record_id = sales_records.id
      ) AS refund_recovery_resolved
    FROM sales_records WHERE status IN ('confirmed', 'card_pending', 'pending')
  `).all();
  const existingList = existing.results as any[];
  // 중복 체크용 맵: client+amount+contractDate → id
  const dupKey = (name: string, amt: number, date: string) => `${name}|${amt}|${date}`;
  const dupMap = new Map<string, string>();
  existingList.forEach(e => dupMap.set(dupKey(e.client_name, e.amount, e.contract_date), e.id));
  // 환불 매칭용: client or depositor + amount + (payment_type)
  const refundMatches = (client: string, amt: number, payment: string): any[] => {
    return existingList.filter(e =>
      (e.client_name === client || e.depositor_name === client) &&
      e.amount === amt &&
      (!payment || e.payment_type === payment)
    );
  };

  // 이번 업로드 내에서 이미 쓴 키 (중복 방지)
  const localDupSet = new Set<string>();
  // 배치 처리용
  const batchStatements: any[] = [];
  const batchOperations: Array<{
    kind: 'insert' | 'refund';
    rowNo?: number;
    clientName?: string;
    amount?: number;
    payrollMonth?: string;
  }> = [];
  let winningOverrideContext: LawitgoWinningOverrideContext | null = null;

  for (const r of body.records) {
    const rowNo = r.row_no || 0;
    const clientName = (r.client_name || '').trim();
    const rawAmount = Number(String(r.amount ?? 0).replace(/[^0-9.\-]/g, '')) || 0;
    const amount = Math.abs(rawAmount);
    const isNegative = rawAmount < 0;

    if (!clientName) { skipCounts.no_client++; continue; }  // 합계/빈 행 조용히 스킵
    if (amount <= 0) { skipCounts.zero_amount++; continue; }

    // 환불 판별: (1) L/M열 텍스트 (2) 빨간색 (3) I열 음수
    const refundMark = r.refund_mark || '';
    const isRefundByText = refundMark === 'refund' || refundMark === 'card_cancel';
    const isRefundByColor = !!r.has_red_color;
    const isRefundByNegative = isNegative;
    const isRefund = isRefundByText || isRefundByColor || isRefundByNegative;

    // 결제방식 결정 — 카드취소는 카드, 환불은 이체, 외엔 N열
    let paymentType = mapPayment(r.payment_raw || '');
    if (refundMark === 'card_cancel') paymentType = '카드';
    else if (refundMark === 'refund' && !paymentType) paymentType = '이체';

    if (isRefund) {
      // 환불 모드: 메모리 내 매칭 (기존 DB + 이번 업로드 둘 다)
      const refundDate = normDate(r.date_a) || kstDateOnly();
      const matches = refundMatches(clientName, amount, paymentType);

      if (matches.length === 0) {
        skipCounts.no_origin++;
        skipped.push(`행${rowNo}: ${clientName} ${amount.toLocaleString()}원 — 원본 매출 없음`);
        continue;
      }
      if (matches.length > 1) {
        skipCounts.multi_match++;
        skipped.push(`행${rowNo}: ${clientName} ${amount.toLocaleString()}원 — 다건 매칭(${matches.length}건)`);
        continue;
      }

      const orig = matches[0];
      if (Number(orig.refund_recovery_resolved) === 1) {
        skipCounts.refund_already_recovered++;
        skipped.push(`행${rowNo}: ${clientName} ${amount.toLocaleString()}원 — 급여 회수 완료 건이라 환불액 변경 안 함`);
        continue;
      }
      // DB 업데이트 및 in-memory 상태 반영(같은 원본에 중복 환불 방지)
      batchStatements.push(
        db.prepare(`
          UPDATE sales_records
          SET status = 'refunded', refund_amount = amount, refund_approved_at = ?, refund_approved_by = ?,
              memo = CASE WHEN memo = '' OR memo IS NULL THEN ? ELSE memo || CHAR(10) || ? END,
              updated_at = datetime('now', '+9 hours')
          WHERE id = ? AND NOT EXISTS (
            SELECT 1 FROM refund_recovery_resolutions WHERE sales_record_id = ?
          )
        `).bind(
          refundDate + 'T00:00:00', user.sub,
          `엑셀 일괄환불 (${refundDate})`, `엑셀 일괄환불 (${refundDate})`,
          orig.id, orig.id,
        )
      );
      batchOperations.push({ kind: 'refund', rowNo, clientName, amount });
      orig.status = 'refunded';  // 이후 매칭에서 제외
      orig.refund_amount = orig.amount;
      continue;
    }

    // 일반 매출 등록
    const userName = (r.user_name || '').trim();
    const u = userName ? usersByName.get(userName) : null;

    const { type, type_detail } = mapType(r.type_raw || '');
    const winningUserCandidates = type === '낙찰' ? (activeUsersByName.get(userName) || []) : [];
    if (type === '낙찰' && winningUserCandidates.length !== 1) {
      skipCounts.lawitgo_repair_required++;
      const reason = winningUserCandidates.length > 1
        ? `동명이인 담당자가 ${winningUserCandidates.length}명입니다.`
        : '등록된 활성 담당자를 확인하세요.';
      skipped.push(`행${rowNo}: 낙찰정보 보완 필요 — ${reason}`);
      continue;
    }
    const resolvedUser = type === '낙찰' ? winningUserCandidates[0] : u;
    const depL = normDate(r.card_approve_date);  // L열 입금일
    const explicitContractDate = normDate(r.contract_date); // H열 계약일/낙찰일
    if (type === '낙찰' && !explicitContractDate) {
      skipCounts.lawitgo_repair_required++;
      skipped.push(`행${rowNo}: 낙찰정보 보완 필요 — H열 낙찰일을 입력하세요. 입금일·결제일은 대신 사용할 수 없습니다.`);
      continue;
    }
    const contractDate = explicitContractDate || depL || normDate(r.pay_date) || normDate(r.date_a);

    // 중복 체크 (메모리)
    const dkey = dupKey(clientName, amount, contractDate);
    if (dupMap.has(dkey) || localDupSet.has(dkey)) {
      skipCounts.duplicate++;
      skipped.push(`행${rowNo}: ${clientName} ${amount.toLocaleString()}원 — 중복 (${contractDate})`);
      continue;
    }
    const userId = resolvedUser?.id || user.sub;
    const branchFromExcel = mapBranch(r.branch_raw || '');
    const branch = branchFromExcel || resolvedUser?.branch || user.branch || '';
    const department = resolvedUser?.department || user.department || '';
    const finalTypeDetail = !resolvedUser && userName
      ? `[담당: ${userName}] ${type_detail}`.trim()
      : type_detail;

    const depositDate = paymentType === '카드' ? '' : depL;
    const cardDepDate = paymentType === '카드' ? depL : '';

    const evidence = (r.evidence_raw || '').trim();
    const receiptType = evidence.includes('현금영수증') ? '현금영수증' : '';
    const receiptPhone = receiptType ? extractPhone(r.memo_s || '') : '';

    const memoParts: string[] = [];
    if (!resolvedUser && userName) memoParts.push(`미가입 담당자: ${userName}`);
    if (r.memo_s && !receiptPhone) memoParts.push(String(r.memo_s).slice(0, 200));

    const importedStatus = paymentType === '카드' && !cardDepDate ? 'card_pending' : 'confirmed';
    const destinationPayrollMonth = payrollRecognitionMonth({
      status: importedStatus,
      payment_type: paymentType,
      contract_date: contractDate,
      deposit_date: depositDate,
      card_deposit_date: cardDepDate,
      direction: 'income',
    });
    if (destinationPayrollMonth && lockedPayrollMonths.has(`${userId}|${destinationPayrollMonth}`)) {
      skipCounts.locked_payroll++;
      skipped.push(
        `행${rowNo}: ${clientName} ${amount.toLocaleString()}원 — ${payrollPeriodLabel(destinationPayrollMonth)} 급여 확정 월이라 등록 안 함`,
      );
      continue;
    }
    const id = crypto.randomUUID();
    let winningOverrideInput: LawitgoWinningOverrideInput | null = null;
    let validatedWinningOverride: ValidatedLawitgoWinningOverride | null = null;
    if (type === '낙찰') {
      // Never substitute the uploader for an unknown spreadsheet assignee.
      // Lawitgo must receive the actual consultant identity and mapping.
      if (!resolvedUser) {
        skipCounts.lawitgo_repair_required++;
        skipped.push(`행${rowNo}: 낙찰정보 보완 필요 — 등록된 담당자를 확인하세요.`);
        continue;
      }
      winningOverrideInput = buildSalesWinningOverrideInput({
        client_name: clientName,
        client_phone: r.client_phone,
        contract_date: contractDate,
        court: r.court,
        case_number: r.case_number,
        property_type: r.property_type,
      }, resolvedUser.id);
      try {
        if (!winningOverrideContext) {
          winningOverrideContext = await prepareLawitgoWinningOverrideContext(db);
        }
        validatedWinningOverride = await validateLawitgoWinningOverrideInput(
          db,
          winningOverrideInput,
          winningOverrideContext,
        );
      } catch (error) {
        skipCounts.lawitgo_repair_required++;
        const reason = error instanceof Error ? error.message : '필수정보를 확인하세요.';
        skipped.push(`행${rowNo}: 낙찰정보 보완 필요 — ${reason}`);
        continue;
      }
    }

    const lockedDestinationPayrollGuardSql = destinationPayrollMonth
      ? `WHERE ${NO_LOCKED_PAYROLL_MONTH_SQL}`
      : '';
    const lockedDestinationPayrollGuardBindings = destinationPayrollMonth
      ? [userId, destinationPayrollMonth, payrollPeriodLabel(destinationPayrollMonth)]
      : [];
    const insertStatement = db.prepare(`
        INSERT INTO sales_records
          (id, user_id, type, type_detail, client_name, depositor_name, client_phone,
           amount, contract_date, deposit_date, card_deposit_date, status,
           confirmed_at, confirmed_by, branch, department, attribution_branch, memo,
           payment_type, receipt_type, receipt_phone)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+9 hours'), ?, ?, ?, ?, ?, ?, ?, ?
        ${lockedDestinationPayrollGuardSql}
      `).bind(
        id, userId, type, finalTypeDetail, clientName, clientName, r.client_phone || '',
        amount, contractDate, depositDate, cardDepDate, importedStatus, user.sub,
        branch, department, resolveSalesAttributionBranch(resolvedUser?.name || userName), memoParts.join(' | '),
        paymentType, receiptType, receiptPhone,
        ...lockedDestinationPayrollGuardBindings,
      );

    if (winningOverrideInput) {
      if (!validatedWinningOverride || !winningOverrideContext) {
        skipCounts.lawitgo_repair_required++;
        skipped.push(`행${rowNo}: 낙찰정보 보완 필요 — 검증 결과를 확인할 수 없습니다.`);
        continue;
      }
      let inserted = false;
      try {
        const insertResult = await insertStatement.run();
        if (Number(insertResult.meta?.changes ?? 0) !== 1) {
          skipCounts.locked_payroll++;
          skipped.push(
            `행${rowNo}: ${clientName} ${amount.toLocaleString()}원 — 처리 중 ${payrollPeriodLabel(destinationPayrollMonth)} 급여가 확정되어 등록 안 함`,
          );
          continue;
        }
        inserted = true;
        await upsertValidatedLawitgoWinningOverride(
          db,
          id,
          validatedWinningOverride,
          user.sub,
          winningOverrideContext,
        );
        count++;
      } catch (error) {
        if (inserted) await cleanupFailedWinningSale(db, id);
        skipCounts.lawitgo_repair_required++;
        const reason = error instanceof Error ? error.message : '스냅샷 저장에 실패했습니다.';
        skipped.push(`행${rowNo}: 낙찰정보 보완 필요 — ${reason}`);
        continue;
      }
    } else {
      batchStatements.push(insertStatement);
      batchOperations.push({ kind: 'insert', rowNo, clientName, amount, payrollMonth: destinationPayrollMonth });
    }

    localDupSet.add(dkey);
    // in-memory 매칭 캐시에 추가 (같은 업로드 내 환불과 매칭 가능하게)
    existingList.push({
      id, user_id: userId, client_name: clientName, depositor_name: clientName,
      amount, contract_date: contractDate, payment_type: paymentType, status: importedStatus, branch
    });
    if (!resolvedUser && userName) skipped.push(`행${rowNo}: ${userName} 미가입 (총무 명의로 등록됨)`);
  }

  // D1 batch 실행 (subrequest 1번으로 다건 처리)
  const BATCH_SIZE = 50;
  for (let i = 0; i < batchStatements.length; i += BATCH_SIZE) {
    const batchResults = await db.batch(batchStatements.slice(i, i + BATCH_SIZE));
    const operations = batchOperations.slice(i, i + BATCH_SIZE);
    batchResults.forEach((result, index) => {
      const operation = operations[index];
      if (operation?.kind === 'insert') {
        if (Number(result.meta?.changes ?? 0) > 0) {
          count++;
          return;
        }
        skipCounts.locked_payroll++;
        skipped.push(
          `행${operation.rowNo || 0}: ${operation.clientName || ''} ${Number(operation.amount || 0).toLocaleString()}원 — 처리 중 ${payrollPeriodLabel(operation.payrollMonth || '')} 급여가 확정되어 등록 안 함`,
        );
        return;
      }
      if (operation?.kind !== 'refund') return;
      if (Number(result.meta?.changes ?? 0) > 0) {
        refundCount++;
        return;
      }
      skipCounts.refund_already_recovered++;
      skipped.push(
        `행${operation.rowNo || 0}: ${operation.clientName || ''} ${Number(operation.amount || 0).toLocaleString()}원 — 처리 중 급여 회수가 완료되어 환불액 변경 안 함`,
      );
    });
  }

  return c.json({ success: true, count, refund_count: refundCount, skipped, skip_counts: skipCounts });
});

// ━━━ 활동 내역 조회 (master, accountant만) ━━━
sales.get('/activity-logs', requireRole('master', 'accountant'), async (c) => {
  const db = c.env.DB;
  const { month, actor_id, action, limit, source_page } = c.req.query();
  const limitNum = Math.min(Number(limit) || 200, 500);

  const conditions: string[] = [];
  const params: any[] = [];

  if (month) {
    const [y, m] = month.split('-').map(Number);
    const mStart = `${month}-01`;
    const mEnd = `${month}-${new Date(y, m, 0).getDate()}`;
    conditions.push('date(l.created_at) >= ? AND date(l.created_at) <= ?');
    params.push(mStart, mEnd);
  }
  if (actor_id) { conditions.push('l.actor_id = ?'); params.push(actor_id); }
  if (action) { conditions.push('l.action = ?'); params.push(action); }
  if (source_page === 'sales' || source_page === 'accounting') {
    conditions.push('l.source_page = ?');
    params.push(source_page);
  }

  let query = `
    SELECT l.*, u.name as actor_display_name, u.branch as actor_branch
    FROM accounting_activity_logs l
    LEFT JOIN users u ON u.id = l.actor_id
  `;
  if (conditions.length) query += ' WHERE ' + conditions.join(' AND ');
  query += ` ORDER BY l.created_at DESC LIMIT ${limitNum}`;

  const result = params.length > 0
    ? await db.prepare(query).bind(...params).all()
    : await db.prepare(query).all();
  return c.json({ logs: result.results });
});

// ━━━ 총무 메모 (admin_memos) ━━━

// GET /api/sales/memos?related_type=sales&related_id=xxx (총무/관리자만)
sales.get('/memos', requireRole('master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'), async (c) => {
  const db = c.env.DB;
  const type = c.req.query('related_type');
  const id = c.req.query('related_id');

  let query = 'SELECT m.*, u.name as author_name FROM admin_memos m LEFT JOIN users u ON m.created_by = u.id';
  if (type && id) {
    query += ' WHERE m.related_type = ? AND m.related_id = ?';
    const result = await db.prepare(query + ' ORDER BY m.created_at DESC').bind(type, id).all();
    return c.json({ memos: result.results });
  } else if (type) {
    query += ' WHERE m.related_type = ?';
    const result = await db.prepare(query + ' ORDER BY m.created_at DESC LIMIT 200').bind(type).all();
    return c.json({ memos: result.results });
  }
  const result = await db.prepare(query + ' ORDER BY m.created_at DESC LIMIT 200').all();
  return c.json({ memos: result.results });
});

// POST /api/sales/memos (총무만 작성)
sales.post('/memos', requireRole('master', 'accountant', 'accountant_asst'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const { related_type, related_id, content } = await c.req.json<{ related_type: string; related_id: string; content: string }>();
  if (!content?.trim()) return c.json({ error: '내용을 입력하세요.' }, 400);

  const id = crypto.randomUUID();
  const trimmed = content.trim();
  await db.prepare(
    "INSERT INTO admin_memos (id, related_type, related_id, content, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now', '+9 hours'), datetime('now', '+9 hours'))"
  ).bind(id, related_type, related_id, trimmed, user.sub).run();

  // 활동 로깅: 메모 추가
  await logActivity(db, user as LogUser, {
    action: 'memo_add', target_type: 'memo', target_id: id,
    target_label: `${related_type}/${related_id} 메모 추가`,
    diff_summary: trimmed.slice(0, 100),
    after: { content: trimmed, related_type, related_id },
  }, getSourcePage(c));

  return c.json({ success: true, id });
});

// PUT /api/sales/memos/:id (총무만 수정)
sales.put('/memos/:id', requireRole('master', 'accountant', 'accountant_asst'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const id = c.req.param('id')!;
  const { content } = await c.req.json<{ content: string }>();
  const before = await db.prepare('SELECT * FROM admin_memos WHERE id = ?').bind(id).first<any>();
  const trimmed = (content || '').trim();
  await db.prepare("UPDATE admin_memos SET content = ?, updated_at = datetime('now', '+9 hours') WHERE id = ?").bind(trimmed, id).run();
  if (before) {
    await logActivity(db, user as LogUser, {
      action: 'memo_update', target_type: 'memo', target_id: id,
      target_label: `${before.related_type}/${before.related_id} 메모 수정`,
      diff_summary: `${(before.content || '').slice(0, 50)} → ${trimmed.slice(0, 50)}`,
      before, after: { ...before, content: trimmed },
    }, getSourcePage(c));
  }
  return c.json({ success: true });
});

// DELETE /api/sales/memos/:id (총무만 삭제)
sales.delete('/memos/:id', requireRole('master', 'accountant', 'accountant_asst'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const id = c.req.param('id')!;
  const before = await db.prepare('SELECT * FROM admin_memos WHERE id = ?').bind(id).first<any>();
  await db.prepare('DELETE FROM admin_memos WHERE id = ?').bind(id).run();
  if (before) {
    await logActivity(db, user as LogUser, {
      action: 'memo_delete', target_type: 'memo', target_id: id,
      target_label: `${before.related_type}/${before.related_id} 메모 삭제`,
      diff_summary: (before.content || '').slice(0, 100),
      before,
    }, getSourcePage(c));
  }
  return c.json({ success: true });
});

export default sales;
