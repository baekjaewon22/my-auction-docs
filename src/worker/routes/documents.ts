import { Hono, type MiddlewareHandler } from 'hono';
import type { AuthEnv, Document } from '../types';
import { authMiddleware } from '../middleware/auth';
import { sendAlimtalkByTemplate, APP_URL } from '../alimtalk';
import { calculateLeaveEntitlement, reinitUserLeave } from './leave';
import {
  recreateAlertsForDoc,
  markAlertActedApproved,
  markAlertActedRejected,
  cancelAllAlertsForDoc,
} from '../lib/approval-alerts';
import { dispatchApprovalAlerts } from '../lib/approval-alerts-dispatcher';
import { recheckAlertsAfterDocumentChange } from '../lib/journal-alerts';
import { isHeadOfficeBranch, sameBranchName } from '../lib/branchAliases';
import { getAdminVisibleBranches } from '../lib/branch-approval-overrides';
import { buildOrgApprovalChain } from '../lib/org-approval-chain';
import {
  buildPropertyReportApprovalChain,
  PROPERTY_REPORT_TEMPLATE_ID,
} from '../lib/property-report-approval';
import { canReadDocument, getDocumentAccessRecord } from '../lib/document-access';
import {
  ensureTemplateAccessSchema,
  isFreelancerViewer,
  isMyAuctionDocument,
} from '../lib/template-access';
import {
  ExpenseReceiptContentError,
  EXPENSE_RECEIPT_REPRESENTATIVE_STAMP,
  EXPENSE_RECEIPT_TEMPLATE_ID,
  canonicalizeExpenseReceiptContent,
  evaluateExpenseReceiptEditPolicy,
  hasExpenseReceiptDraftChanged,
  isExpenseReceiptTemplate,
} from '../../shared/expense-receipt';
import { escapeHtml, sanitizeDocumentContent } from '../../shared/html';
import {
  ExpenseReceiptApprovalError,
  acquireExpenseReceiptMutationClaim,
  approveExpenseReceipt,
  revertExpenseReceiptApproval,
  ensureExpenseReceiptApprovalSchema,
  findExpenseReceiptRepresentative,
  getActiveExpenseReceiptActor,
  getExpenseReceiptDocumentRevision,
  getLatestExpenseReceiptApprovalAction,
  getRequestAudit,
  listExpenseReceiptDelegates,
  rejectExpenseReceipt,
  releaseExpenseReceiptMutationClaim,
  submitExpenseReceiptApproval,
} from '../lib/expense-receipt-approval';
import {
  canReadExpenseReceipt,
  countActiveExpenseReceiptAttachments,
  deleteExpenseReceiptDocumentAndQueueArtifacts,
  ExpenseReceiptDocumentDeleteConflictError,
} from '../lib/expense-receipts';
import { sendExpenseReceiptResultAlimtalk } from '../lib/expense-receipt-result-alimtalk';
import { sendExpenseReceiptSlackNotification } from '../lib/expense-receipt-slack';
import { renderApprovedDocumentPdf } from '../drive-backup-runner';

const LEAVE_REQUEST_TEMPLATE_IDS = new Set(['tpl-att-001', 'tpl-att-002', 'tpl-att-011']);

function expenseReceiptKstToday(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

async function canonicalizeCompleteExpenseReceiptDraft(
  db: D1Database,
  authorId: string,
  content: string,
): Promise<string> {
  const author = await db.prepare(`
    SELECT name, department, position_title FROM users WHERE id = ?
  `).bind(authorId).first<{ name: string; department: string; position_title: string }>();
  if (!author) return content;
  try {
    return JSON.stringify(canonicalizeExpenseReceiptContent(
      content,
      author,
      expenseReceiptKstToday(),
    ));
  } catch (error) {
    // Drafts may be intentionally incomplete. They become canonical as soon as
    // all required fields are present, before a revision-bound author signature.
    if (error instanceof ExpenseReceiptContentError) return content;
    throw error;
  }
}

function parseDateString(value: string): Date | null {
  const [year, month, day] = String(value || '').slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Date(Date.UTC(year, month - 1, day));
}

function formatDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function isWeekendDate(date: Date): boolean {
  const day = date.getUTCDay();
  return day === 0 || day === 6;
}

async function getLeaveHolidayDates(db: D1Database, startDate: string, endDate: string): Promise<Set<string>> {
  const startYear = Number(String(startDate || '').slice(0, 4));
  const endYear = Number(String(endDate || startDate || '').slice(0, 4));
  if (!startYear || !endYear) return new Set();
  const fromYear = Math.min(startYear, endYear);
  const toYear = Math.max(startYear, endYear);
  try {
    const result = await db.prepare(`
      SELECT holiday_date
      FROM system_holidays
      WHERE enabled = 1
        AND applies_to IN ('all', 'leave')
        AND substr(holiday_date, 1, 4) >= ?
        AND substr(holiday_date, 1, 4) <= ?
    `).bind(String(fromYear), String(toYear)).all<{ holiday_date: string }>();
    return new Set((result.results || []).map((row) => row.holiday_date).filter(Boolean));
  } catch {
    return new Set();
  }
}

function countLeaveBusinessDays(startDate: string, endDate: string, holidays = new Set<string>()): number {
  const start = parseDateString(startDate);
  const end = parseDateString(endDate);
  if (!start || !end || end < start) return 1;
  const cursor = new Date(start);
  let count = 0;
  while (cursor <= end) {
    const dateText = formatDateString(cursor);
    if (!isWeekendDate(cursor) && !holidays.has(dateText)) count += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return Math.max(1, count);
}

async function buildApprovalChain(
  db: D1Database,
  authorId: string,
  allowFreelancerApprover: boolean,
  allowMissingOrgNode: boolean,
): Promise<string[]> {
  return buildOrgApprovalChain(db, authorId, {
    allowFreelancerApprover,
    allowMissingOrgNode,
  });
}

const documents = new Hono<AuthEnv>();
documents.use('*', authMiddleware);
documents.use('*', async (c, next) => {
  await ensureTemplateAccessSchema(c.env.DB);
  await next();
});
const ASSIGNED_APPROVER_EXISTS = 'EXISTS (SELECT 1 FROM approval_steps aps WHERE aps.document_id = d.id AND aps.approver_id = ?)';
const DOCUMENT_APPROVER_ROLES = new Set(['master', 'ceo', 'cc_ref', 'admin', 'director', 'manager', 'accountant']);
const DOCUMENT_REJECT_PROXY_ROLES = new Set(['master', 'ceo', 'cc_ref', 'admin', 'manager', 'accountant']);
const DOCUMENT_ADMIN_ROLES = new Set(['master', 'ceo', 'cc_ref', 'admin']);
const EXPENSE_RECEIPT_NON_DRAFT_READ_ROLES = new Set(['ceo', 'accountant', 'accountant_asst']);

async function canMutateDocument(
  db: D1Database,
  user: AuthEnv['Variables']['user'],
  doc: Document,
): Promise<boolean> {
  if (doc.author_id === user.sub) return true;
  if (!(await canReadDocument(db, user, doc))) return false;
  if (user.role === 'master' || user.role === 'ceo') return true;
  if (user.role === 'cc_ref') return sameBranchName(user.branch, doc.branch);
  if (user.role === 'admin') {
    const visibleBranches = await getAdminVisibleBranches(db, user);
    return visibleBranches.some((branch) => sameBranchName(branch, doc.branch));
  }
  return false;
}

function isServiceTokenExpenseReceipt(
  user: { auth_type?: string },
  doc: { template_id?: string | null },
): boolean {
  return user.auth_type !== 'user' && isExpenseReceiptTemplate(doc.template_id);
}

function appendExpenseReceiptListScope(
  user: { sub: string; role: string; auth_type?: string; login_type?: string },
  conditions: string[],
  params: string[],
): void {
  if (user.auth_type !== 'user') {
    conditions.push("COALESCE(d.template_id, '') != ?");
    params.push(EXPENSE_RECEIPT_TEMPLATE_ID);
    return;
  }
  if (user.role === 'master') return;
  const hasNonDraftRead = user.login_type !== 'freelancer'
    && EXPENSE_RECEIPT_NON_DRAFT_READ_ROLES.has(user.role);
  conditions.push(hasNonDraftRead
    ? "(COALESCE(d.template_id, '') != ? OR d.author_id = ? OR d.status != 'draft')"
    : "(COALESCE(d.template_id, '') != ? OR d.author_id = ?)");
  params.push(EXPENSE_RECEIPT_TEMPLATE_ID, user.sub);
}

const requireDocumentApprover: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const user = c.get('user');
  if (user.role === 'accountant_asst') {
    if (user.auth_type !== 'user') {
      return c.json({ error: '사용자 로그인으로만 결재할 수 있습니다.' }, 403);
    }
    const documentId = c.req.param('id');
    const receipt = documentId
      ? await c.env.DB.prepare('SELECT template_id FROM documents WHERE id = ?')
        .bind(documentId).first<{ template_id: string | null }>()
      : null;
    if (!isExpenseReceiptTemplate(receipt?.template_id)) {
      return c.json({ error: '권한이 없습니다.' }, 403);
    }
    await next();
    return;
  }
  if (!DOCUMENT_APPROVER_ROLES.has(user.role) && !isFreelancerViewer(user)) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }
  await next();
};
const requireEmployeeDocumentAdmin: MiddlewareHandler<AuthEnv> = async (c, next) => {
  const user = c.get('user');
  if (isFreelancerViewer(user) || !DOCUMENT_ADMIN_ROLES.has(user.role)) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }
  await next();
};

// Permission-based document visibility:
// master/ceo: all documents
// admin: same branch only
// manager: same branch + same department only
// member: own documents only

// GET /api/documents/cancel-requests — 취소 신청 목록 (관리자용) — /:id 보다 먼저 정의
documents.get('/cancel-requests', requireEmployeeDocumentAdmin, async (c) => {
  const db = c.env.DB;
  const user = c.get('user');
  const conditions = ['d.cancel_requested = 1', 'd.cancelled = 0'];
  const params: string[] = [];
  appendExpenseReceiptListScope(user, conditions, params);
  const statement = db.prepare(
    `SELECT d.*, u.name as author_name FROM documents d
     LEFT JOIN users u ON d.author_id = u.id
     WHERE ${conditions.join(' AND ')}
     ORDER BY d.updated_at DESC`
  );
  const result = params.length > 0 ? await statement.bind(...params).all() : await statement.all();
  return c.json({ documents: result.results });
});

// GET /api/documents
// Query params (모두 선택):
//   ?status=draft|submitted|approved|rejected
//   ?author_id=me                 — 본인 문서만 (Dashboard 등 본인 위주 조회 최적화)
//   ?since=YYYY-MM-DD             — updated_at 기준 이 날짜 이후만
//   ?exclude_drafts=true          — 권한 룰 외에 draft 전부 제외 (개인 신청서 알림 검사용)
//   ?fields=meta_only             — content 컬럼 제외 (응답 크기 대폭 축소)
//   ?limit=N                      — 최대 N개
documents.get('/', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const status = c.req.query('status');
  const authorIdParam = c.req.query('author_id');
  const since = c.req.query('since');
  const excludeDrafts = c.req.query('exclude_drafts') === 'true';
  const approvalOnly = c.req.query('approval_only') === 'true';
  const fields = c.req.query('fields');
  const limitRaw = c.req.query('limit');
  // SELECT 절 — meta_only 모드는 content 제외
  const metaOnly = fields === 'meta_only';
  const selectCols = metaOnly
    ? `d.id, d.title, d.template_id, d.author_id, d.team_id, d.branch, d.department,
       d.status, d.reject_reason, d.created_at, d.updated_at,
       d.cancel_requested, d.cancel_reason, d.cancelled, u.name as author_name`
    : 'd.*, u.name as author_name';

  let query = `SELECT ${selectCols} FROM documents d LEFT JOIN users u ON d.author_id = u.id`;
  const conditions: string[] = [];
  const params: string[] = [];

  appendExpenseReceiptListScope(user, conditions, params);

  if (user.role === 'master') {
    // 마스터는 영수증 신청서 초안을 포함해 전용 보관함과 같은 범위로 조회한다.
    conditions.push("(d.status != 'draft' OR d.author_id = ? OR d.template_id = ?)");
    params.push(user.sub, EXPENSE_RECEIPT_TEMPLATE_ID);
  } else if (user.role === 'ceo' || user.role === 'cc_ref') {
    // Full access — 단, 타인의 draft는 제외
    conditions.push("(d.status != 'draft' OR d.author_id = ?)");
    params.push(user.sub);
  } else if (user.role === 'accountant' || user.role === 'accountant_asst') {
    // 총무(담당/보조): 전체 문서함 열람 가능 — 타인 draft 제외
    conditions.push("(d.status != 'draft' OR d.author_id = ?)");
    params.push(user.sub);
  } else if (user.role === 'director') {
    // 총괄이사: 본인 + 대전/부산 지사 — 타인 draft 제외
    conditions.push(`(d.author_id = ? OR d.branch IN ('대전', '대전지사', '부산', '부산지사') OR ${ASSIGNED_APPROVER_EXISTS})`);
    conditions.push("(d.status != 'draft' OR d.author_id = ?)");
    params.push(user.sub, user.sub, user.sub);
  } else if (user.role === 'admin' && isHeadOfficeBranch(user.branch)) {
    // 의정부 관리자: 전체 열람 — 타인 draft 제외
    conditions.push("(d.status != 'draft' OR d.author_id = ?)");
    params.push(user.sub);
  } else if (user.role === 'admin') {
    // 기타 지사 관리자: 본인 지사 — 타인 draft 제외
    const allBranches = await getAdminVisibleBranches(db, user);
    const placeholders = allBranches.map(() => '?').join(',');
    conditions.push(`(d.branch IN (${placeholders}) OR ${ASSIGNED_APPROVER_EXISTS})`);
    conditions.push("(d.status != 'draft' OR d.author_id = ?)");
    params.push(...allBranches);
    params.push(user.sub, user.sub);
  } else if (user.role === 'manager') {
    conditions.push(`((d.branch = ? AND d.department = ?) OR ${ASSIGNED_APPROVER_EXISTS})`);
    conditions.push("(d.status != 'draft' OR d.author_id = ?)");
    params.push(user.branch);
    params.push(user.department);
    params.push(user.sub, user.sub);
  } else {
    conditions.push(`(d.author_id = ? OR (d.status != 'draft' AND ${ASSIGNED_APPROVER_EXISTS}))`);
    params.push(user.sub, user.sub);
  }

  if (isFreelancerViewer(user)) {
    conditions.push('d.is_myauction = 1');
  }

  // 추가 필터
  if (authorIdParam === 'me') {
    conditions.push('d.author_id = ?');
    params.push(user.sub);
  } else if (authorIdParam) {
    conditions.push('d.author_id = ?');
    params.push(authorIdParam);
  }

  if (since) {
    conditions.push('d.updated_at >= ?');
    params.push(since);
  }

  if (excludeDrafts) {
    conditions.push("d.status != 'draft'");
  }

  if (approvalOnly) {
    conditions.push(ASSIGNED_APPROVER_EXISTS);
    params.push(user.sub);
  }

  if (status) {
    conditions.push('d.status = ?');
    params.push(status);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }
  query += ' ORDER BY d.updated_at DESC';

  // limit 파라미터 (안전 상한 1000)
  const limit = limitRaw ? Math.min(parseInt(limitRaw, 10) || 0, 1000) : 0;
  if (limit > 0) {
    query += ' LIMIT ?';
    params.push(String(limit));
  }

  const stmt = db.prepare(query);
  const result = params.length > 0 ? await stmt.bind(...params).all() : await stmt.all();
  return c.json({ documents: result.results });
});

// GET /api/documents/:id
documents.get('/:id', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const doc = await db.prepare(
    'SELECT d.*, u.name as author_name FROM documents d LEFT JOIN users u ON d.author_id = u.id WHERE d.id = ?'
  ).bind(id).first<Document & { author_name: string }>();
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);

  if (isServiceTokenExpenseReceipt(user, doc)) {
    return c.json({ error: '영수증 첨부 신청서는 사용자 로그인으로만 조회할 수 있습니다.' }, 403);
  }

  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }

  if (isExpenseReceiptTemplate(doc.template_id)) {
    const expenseReceiptRevision = await getExpenseReceiptDocumentRevision(db, id);
    const approvalAction = await getLatestExpenseReceiptApprovalAction(db, id).catch(() => null);
    const pendingStep = doc.status === 'submitted' && !doc.cancelled && !doc.cancel_requested
      ? await db.prepare(`
        SELECT id FROM approval_steps
        WHERE document_id = ? AND status = 'pending'
        ORDER BY step_order ASC LIMIT 1
      `).bind(id).first<{ id: string }>()
      : null;
    const activeActor = user.auth_type === 'user' && pendingStep
      ? await getActiveExpenseReceiptActor(db, id, pendingStep.id, user.sub, user.role).catch(() => null)
      : null;
    const canAct = doc.author_id !== user.sub
      && !!activeActor
      && doc.status === 'submitted'
      && !doc.cancelled
      && !doc.cancel_requested;
    return c.json({
      document: {
        ...doc,
        expense_receipt_revision: expenseReceiptRevision,
        expense_receipt_approval_action: approvalAction,
        can_expense_receipt_approve: canAct,
        can_expense_receipt_reject: canAct,
      },
    });
  }

  return c.json({ document: doc });
});

// GET /api/documents/:id/pdf — 서버 렌더 PDF 열람(구글드라이브 백업과 동일 파이프라인 재사용)
documents.get('/:id/pdf', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const doc = await db.prepare(
    'SELECT d.*, u.name as author_name FROM documents d LEFT JOIN users u ON d.author_id = u.id WHERE d.id = ?'
  ).bind(id).first<Document & { author_name: string }>();
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);

  if (isServiceTokenExpenseReceipt(user, doc)) {
    return c.json({ error: '영수증 첨부 신청서는 사용자 로그인으로만 조회할 수 있습니다.' }, 403);
  }

  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }

  try {
    const pdf = await renderApprovedDocumentPdf(c.env, {
      id: doc.id,
      title: doc.title,
      template_id: doc.template_id,
    });
    return new Response(pdf, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent((doc.title || 'document') + '.pdf')}`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error(`[documents pdf] render failed for ${id}`, error);
    return c.json({ error: error instanceof Error ? error.message : 'PDF 생성에 실패했습니다.' }, 500);
  }
});

// POST /api/documents
documents.post('/', async (c) => {
  const user = c.get('user');
  const { title, content, template_id } = await c.req.json<{
    title: string; content?: string; template_id?: string;
  }>();
  if (isExpenseReceiptTemplate(template_id) && user.auth_type !== 'user') {
    return c.json({ error: '영수증 첨부 신청서는 사용자 로그인으로만 생성할 수 있습니다.' }, 403);
  }
  if (!title) return c.json({ error: '문서 제목은 필수입니다.' }, 400);
  if (template_id && LEAVE_REQUEST_TEMPLATE_IDS.has(template_id)) {
    return c.json({ error: '연차/반차/특별휴가 신청은 연차관리에서 신청하세요.' }, 400);
  }

  const db = c.env.DB;
  const id = crypto.randomUUID();

  const template = template_id
    ? await db.prepare(
      'SELECT id, content, is_myauction FROM templates WHERE id = ? AND is_active = 1'
    ).bind(template_id).first<{ id: string; content: string; is_myauction: number }>()
    : null;
  if (template_id && !template) {
    return c.json({ error: '사용 가능한 템플릿을 찾을 수 없습니다.' }, 404);
  }
  if (isFreelancerViewer(user) && (!template || template.is_myauction !== 1)) {
    return c.json({ error: '프리랜서는 마이옥션 템플릿으로만 문서를 작성할 수 있습니다.' }, 403);
  }

  let initialContent = content || '{}';
  if (template && !content) {
      const profile = await db.prepare(
        'SELECT name, department, position_title, branch, phone, email FROM users WHERE id = ?'
      ).bind(user.sub).first<{ name: string; department: string; position_title: string; branch: string; phone: string; email: string }>();

      let html = template.content;

      if (profile) {
        // KST 날짜
        const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
        const yyyy = now.getUTCFullYear();
        const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(now.getUTCDate()).padStart(2, '0');

        // {{변수}} 치환
        const vars: Record<string, string> = {
          '이름': escapeHtml(profile.name),
          '성명': escapeHtml(profile.name),
          '부서': escapeHtml(profile.department),
          '팀': escapeHtml(profile.department),
          '직급': escapeHtml(profile.position_title),
          '보직': escapeHtml(profile.position_title),
          '지사': escapeHtml(profile.branch),
          '전화번호': escapeHtml(profile.phone),
          '이메일': escapeHtml(profile.email),
          '이름_직급': escapeHtml(`${profile.name} ${profile.position_title}`),
          '날짜': `${yyyy}-${mm}-${dd}`,
          '년도': String(yyyy),
          '월': String(now.getUTCMonth() + 1),
          '일': String(now.getUTCDate()),
          '작성일': `${yyyy}년 ${Number(mm)}월 ${Number(dd)}일`,
        };

        for (const [key, value] of Object.entries(vars)) {
          html = html.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), value);
        }

        // 기존 테이블 구조 호환 (성 명 / 부 서 / 직 급 셀)
        html = html.replace(
          /(<th[^>]*>성\s*명<\/th>\s*<td[^>]*>)(.*?)(<\/td>)/,
          (_match, opening, _current, closing) => `${opening}${escapeHtml(profile.name)}${closing}`
        );
        html = html.replace(
          /(<th[^>]*>부\s*서<\/th>\s*<td[^>]*>)(.*?)(<\/td>)/,
          (_match, opening, _current, closing) => `${opening}${escapeHtml(profile.department)}${closing}`
        );
        html = html.replace(
          /(<th[^>]*>직\s*급<\/th>\s*<td[^>]*>)(.*?)(<\/td>)/,
          (_match, opening, _current, closing) => `${opening}${escapeHtml(profile.position_title)}${closing}`
        );
      }
      initialContent = html;
  }

  if (isExpenseReceiptTemplate(template_id)) {
    initialContent = await canonicalizeCompleteExpenseReceiptDraft(db, user.sub, initialContent);
  }
  initialContent = sanitizeDocumentContent(initialContent);

  await db.prepare(
    'INSERT INTO documents (id, title, content, template_id, is_myauction, author_id, team_id, branch, department, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(
    id,
    title,
    initialContent,
    template_id || null,
    template?.is_myauction === 1 ? 1 : 0,
    user.sub,
    user.team_id || null,
    user.branch,
    user.department,
    'draft',
  ).run();

  await db.prepare(
    'INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)'
  ).bind(crypto.randomUUID(), id, user.sub, 'created', '문서가 생성되었습니다.').run();

  return c.json({ document: { id, title, status: 'draft' } }, 201);
});

// PUT /api/documents/:id
documents.put('/:id', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  if (isExpenseReceiptTemplate(doc.template_id)) {
    await ensureExpenseReceiptApprovalSchema(db);
    const editPolicy = evaluateExpenseReceiptEditPolicy({
      authType: user.auth_type,
      actorId: user.sub,
      actorRole: user.role,
      authorId: doc.author_id,
      documentStatus: doc.status,
    });
    if (!editPolicy.allowed) return c.json({ error: editPolicy.error }, editPolicy.status);
  }
  if (isFreelancerViewer(user) && !isMyAuctionDocument(doc)) {
    return c.json({ error: '마이옥션 문서만 이용할 수 있습니다.' }, 403);
  }
  if (!isExpenseReceiptTemplate(doc.template_id) && !(await canMutateDocument(db, user, doc))) {
    return c.json({ error: '관할 지사의 문서만 수정할 수 있습니다.' }, 403);
  }
  // 승인된 문서는 절대 수정 불가
  if (doc.status === 'approved') return c.json({ error: '승인된 문서는 수정할 수 없습니다.' }, 400);
  // draft/rejected: 본인만 수정 가능 (master 예외)
  if (
    (doc.status === 'draft' || doc.status === 'rejected') &&
    doc.author_id !== user.sub &&
    (isFreelancerViewer(user) || user.role !== 'master')
  ) {
    return c.json({ error: '작성중/반려 문서는 본인만 수정할 수 있습니다.' }, 403);
  }
  // submitted: 관리자 이상만 수정 가능 (본인도 불가)
  if (doc.status === 'submitted') {
    return c.json({ error: '제출된 문서는 직접 수정할 수 없습니다. 반려 후 작성자가 수정해주세요.' }, 409);
  }

  const { title, content } = await c.req.json<{ title?: string; content?: string }>();
  const nextTitle = title || doc.title;
  let nextContent = content || doc.content;
  if (isExpenseReceiptTemplate(doc.template_id)) {
    nextContent = await canonicalizeCompleteExpenseReceiptDraft(db, doc.author_id, nextContent);
    nextContent = sanitizeDocumentContent(nextContent);
    if (!hasExpenseReceiptDraftChanged(
      { title: doc.title, content: doc.content },
      { title: nextTitle, content: nextContent },
    )) {
      return c.json({ success: true, author_signature_invalidated: false });
    }
    try {
      await db.batch([
        db.prepare('DELETE FROM expense_receipt_signature_attestations WHERE document_id = ?').bind(id),
        db.prepare(`
          DELETE FROM signatures
          WHERE document_id = ? AND user_id = ? AND signature_data != ?
        `).bind(id, doc.author_id, EXPENSE_RECEIPT_REPRESENTATIVE_STAMP),
        db.prepare("UPDATE documents SET title = ?, content = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(nextTitle, nextContent, id),
      ]);
    } catch (error) {
      if (/immutable|submitted expense receipt|constraint/i.test(String(error))) {
        return c.json({ error: '이미 제출 처리된 영수증 첨부 신청서는 수정할 수 없습니다.' }, 409);
      }
      throw error;
    }
    const revision = await getExpenseReceiptDocumentRevision(db, id);
    return c.json({ success: true, author_signature_invalidated: true, expense_receipt_revision: revision });
  }
  nextContent = sanitizeDocumentContent(nextContent);
  await db.prepare("UPDATE documents SET title = ?, content = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(nextTitle, nextContent, id).run();
  return c.json({ success: true });
});

// POST /api/documents/:id/submit
documents.post('/:id/submit', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  if (isFreelancerViewer(user) && !isMyAuctionDocument(doc)) {
    return c.json({ error: '마이옥션 문서만 제출할 수 있습니다.' }, 403);
  }
  if (doc.author_id !== user.sub) return c.json({ error: '본인 문서만 제출할 수 있습니다.' }, 403);
  if (doc.status !== 'draft' && doc.status !== 'rejected') return c.json({ error: '작성중 또는 반려된 문서만 제출할 수 있습니다.' }, 400);

  let expenseReceiptDelegates: Awaited<ReturnType<typeof listExpenseReceiptDelegates>> = [];
  let expenseReceiptCanonicalContent: string | null = null;
  let chain: string[];
  if (isExpenseReceiptTemplate(doc.template_id)) {
    if (user.auth_type !== 'user') {
      return c.json({ error: '영수증 첨부 신청서는 사용자 로그인으로만 제출할 수 있습니다.' }, 403);
    }
    const authorProfile = await db.prepare(`
      SELECT name, department, position_title
      FROM users WHERE id = ? AND approved = 1 AND role != 'resigned'
    `).bind(doc.author_id).first<{ name: string; department: string; position_title: string }>();
    if (!authorProfile) {
      return c.json({ error: '활성 신청자 계정을 확인할 수 없습니다.' }, 403);
    }
    try {
      const canonicalContent = canonicalizeExpenseReceiptContent(
        doc.content,
        authorProfile,
        expenseReceiptKstToday(),
      );
      expenseReceiptCanonicalContent = JSON.stringify(canonicalContent);
    } catch (error) {
      if (error instanceof ExpenseReceiptContentError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
    if (expenseReceiptCanonicalContent !== doc.content) {
      return c.json({
        error: '신청 내용 또는 신청자 정보가 갱신되었습니다. 다시 저장한 뒤 최신 내용에 서명해 주세요.',
      }, 409);
    }
    const authorSignature = await db.prepare(`
      SELECT id FROM signatures
      WHERE document_id = ? AND user_id = ? AND signature_data != ?
      ORDER BY signed_at DESC LIMIT 1
    `).bind(id, doc.author_id, EXPENSE_RECEIPT_REPRESENTATIVE_STAMP).first<{ id: string }>();
    if (!authorSignature) {
      return c.json({ error: '신청자 서명을 완료한 후 제출해주세요.' }, 400);
    }
    const attachmentCount = await countActiveExpenseReceiptAttachments(db, id);
    if (attachmentCount < 1) {
      return c.json({ error: '영수증 이미지를 1장 이상 첨부한 후 제출해주세요.' }, 400);
    }
    const representative = await findExpenseReceiptRepresentative(db);
    if (!representative) {
      return c.json({ error: '활성 대표이사 계정을 찾을 수 없어 제출할 수 없습니다.' }, 409);
    }
    expenseReceiptDelegates = await listExpenseReceiptDelegates(db, doc.author_id);
    chain = [representative.id];
  } else {
    // 결재선 자동 생성
    chain = await buildApprovalChain(
      db,
      user.sub,
      isMyAuctionDocument(doc),
      true,
    );
  }
  if (doc.template_id === PROPERTY_REPORT_TEMPLATE_ID) {
    chain = await buildPropertyReportApprovalChain(db, doc.branch || user.branch);
    if (chain.length === 0) {
      return c.json(
        { error: '해당 지사의 물건분석보고서 결재 관리자를 찾을 수 없습니다. 지원 지사와 관리자 계정을 확인해 주세요.' },
        400,
      );
    }
  }
  if (isFreelancerViewer(user) && chain.length === 0) {
    return c.json(
      { error: '결재선이 설정되지 않았습니다. 관리자에게 조직도 또는 지사 상위승인자 설정을 요청하세요.' },
      400,
    );
  }

  // 외근 보고서는 대표(CEO) 결재 불필요 — 결재선에서 CEO 제외
  const NO_CEO_TEMPLATES = ['tpl-work-007'];
  if (doc.template_id && NO_CEO_TEMPLATES.includes(doc.template_id)) {
    const ceoIds: string[] = [];
    for (const uid of chain) {
      const u = await db.prepare('SELECT role FROM users WHERE id = ?').bind(uid).first<{ role: string }>();
      if (u?.role === 'ceo') ceoIds.push(uid);
    }
    chain = chain.filter(uid => !ceoIds.includes(uid));
  }

  if (isExpenseReceiptTemplate(doc.template_id)) {
    const representativeId = chain[0];
    if (!representativeId || expenseReceiptCanonicalContent === null) {
      return c.json({ error: '대표이사 결재 단계 또는 신청 내용을 확정할 수 없습니다.' }, 409);
    }
    const representativeName = await db.prepare('SELECT name FROM users WHERE id = ?')
      .bind(representativeId).first<{ name: string }>();
    const details = `문서가 제출되었습니다. 결재선: ${representativeName?.name || representativeId}`;
    try {
      await submitExpenseReceiptApproval(db, {
        documentId: id,
        authorId: doc.author_id,
        representativeId,
        canonicalContent: expenseReceiptCanonicalContent,
        delegates: expenseReceiptDelegates,
        logDetails: details,
      });
    } catch (error) {
      if (error instanceof ExpenseReceiptApprovalError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }

    const isResubmit = doc.status === 'rejected';
    await recreateAlertsForDoc(db, id, { isResubmit }).catch((err) => {
      console.error('[ALERT-FAIL] expense receipt submit alert recreation failed', {
        docId: id, isResubmit, err: String(err),
      });
    });
    c.executionCtx.waitUntil(
      dispatchApprovalAlerts(c.env as unknown as { DB: D1Database } & Record<string, unknown>)
        .catch((err) => console.error('[immediate dispatch on expense receipt submit] error', err)),
    );
    // 총무 Slack 채널 알림 (알림톡·웹푸시와 병행, best-effort)
    let slackReceiptCount = 0;
    try { slackReceiptCount = await countActiveExpenseReceiptAttachments(db, id); } catch { /* ignore */ }
    let slackContent: { author_name?: string; purpose?: string; total_amount?: number } = {};
    try { slackContent = JSON.parse(expenseReceiptCanonicalContent || '{}'); } catch { /* ignore */ }
    c.executionCtx.waitUntil(
      sendExpenseReceiptSlackNotification(c.env as unknown as Record<string, unknown> & { DB: D1Database }, {
        documentId: id,
        authorName: slackContent.author_name || '',
        branch: doc.branch || '',
        department: doc.department || '',
        purpose: slackContent.purpose || '',
        totalAmount: Number(slackContent.total_amount || 0),
        receiptCount: slackReceiptCount,
        isResubmit,
      }).catch((err) => console.error('[expense-receipt slack] submit notification failed', err)),
    );
    return c.json({ success: true, chain: 1 });
  }

  // 기존 결재선 삭제 (반려 후 재제출 대응)
  await db.prepare('DELETE FROM approval_steps WHERE document_id = ?').bind(id).run();
  // 반려 후 재제출 시 이전 결재자 서명이 남으면 pending 단계가 승인처럼 보이므로 작성자 서명만 유지한다.
  await db.prepare('DELETE FROM signatures WHERE document_id = ? AND user_id != ?').bind(id, doc.author_id).run();

  // 팀장 중 오늘 휴가자는 자동 건너뛰기 (role='manager'만 대상)
  const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const todayLeaves = await db.prepare(
    "SELECT user_id FROM leave_requests WHERE status = 'approved' AND start_date <= ? AND end_date >= ?"
  ).bind(today, today).all();
  const onLeaveIds = new Set((todayLeaves.results || []).map((r: any) => r.user_id));

  // 결재선 INSERT (팀장+휴가중 → 자동 승인 + saved_signature 자동 첨부)
  for (let i = 0; i < chain.length; i++) {
    const approverId = chain[i];
    const approvalStepId = crypto.randomUUID();
    const approverInfo = await db.prepare('SELECT role, saved_signature FROM users WHERE id = ?')
      .bind(approverId).first<{ role: string; saved_signature: string | null }>();
    const isManagerOnLeave = approverInfo?.role === 'manager' && onLeaveIds.has(approverId);
    const status = isManagerOnLeave ? 'approved' : 'pending';
    const comment = isManagerOnLeave ? '팀장 휴무로 자동 승인' : null;
    const signedAt = isManagerOnLeave ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null;
    await db.prepare(
      'INSERT INTO approval_steps (id, document_id, step_order, approver_id, status, comment, signed_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(approvalStepId, id, i + 1, approverId, status, comment, signedAt).run();

    // 휴무 자동 승인 시 본인 saved_signature 도 함께 INSERT (슬롯 시각 일관성)
    if (isManagerOnLeave && approverInfo?.saved_signature) {
      await db.prepare(
        "INSERT INTO signatures (id, document_id, user_id, signature_data, ip_address, user_agent) VALUES (?, ?, ?, ?, 'auto-leave', ?)"
      ).bind(crypto.randomUUID(), id, approverId, approverInfo.saved_signature, 'auto-leave-skip').run();
    }
  }

  await db.prepare("UPDATE documents SET status = 'submitted', reject_reason = NULL, updated_at = datetime('now') WHERE id = ?").bind(id).run();

  const chainNames = [];
  for (const uid of chain) {
    const u = await db.prepare('SELECT name FROM users WHERE id = ?').bind(uid).first<{ name: string }>();
    chainNames.push(u?.name || uid);
  }
  const details = chain.length > 0
    ? `문서가 제출되었습니다. 결재선: ${chainNames.join(' → ')}`
    : '문서가 제출되었습니다. (결재선 없음 — 조직도 미배치)';

  await db.prepare('INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), id, user.sub, 'submitted', details).run();

  // 영속 알림 테이블: alert 행 재구성 (notification_sent=0)
  // - 'rejected' 상태에서 재제출이면 cycle_no +1 (이력 보존)
  // - 그 외 (draft 첫 제출)는 cycle_no=1
  const isResubmit = doc.status === 'rejected';
  await recreateAlertsForDoc(db, id, { isResubmit }).catch((err) => {
    // INSERT 실패 시 cron의 reconciler가 30분 이내 자동 보강하므로 로그만 강화
    console.error('[ALERT-FAIL] recreateAlertsForDoc 실패 — reconciler가 보강 예정', {
      docId: id, isResubmit, err: String(err)
    });
  });

  // 즉시 알림톡 발송 (waitUntil로 응답 차단 X) — 미발송 alert dispatcher 호출
  // cron은 안전망으로 30분마다 한 번 더 돌며 누락분 처리
  c.executionCtx.waitUntil(
    dispatchApprovalAlerts(c.env as unknown as { DB: D1Database } & Record<string, unknown>)
      .catch((err) => console.error('[immediate dispatch on submit] error', err))
  );

  // 휴가/출장 문서 제출 시 → 작성자의 personal/trip alert 재매칭 (해소될 수 있음)
  const titleLow = (doc.title || '').toLowerCase();
  if (/연차|반차|휴가|시간차|지각|조퇴|외출|병가|결근|출장/.test(titleLow)) {
    c.executionCtx.waitUntil(
      recheckAlertsAfterDocumentChange(db, doc.author_id)
        .catch((err) => console.error('[recheckAlerts on submit]', err))
    );
  }

  return c.json({ success: true, chain: chain.length });
});

// POST /api/documents/:id/approve-revert — 영수증 지출결의: 최종승인 되돌리기 (제출/결재대기로 복귀)
documents.post('/:id/approve-revert', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;
  if (!['master', 'ceo', 'accountant', 'accountant_asst'].includes(user.role)) {
    return c.json({ error: '승인 되돌리기 권한이 없습니다.' }, 403);
  }
  if (user.auth_type !== 'user') {
    return c.json({ error: '사용자 로그인으로만 되돌릴 수 있습니다.' }, 403);
  }
  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  if (!isExpenseReceiptTemplate(doc.template_id)) {
    return c.json({ error: '영수증 첨부 신청서만 되돌릴 수 있습니다.' }, 400);
  }
  try {
    const audit = getRequestAudit(c);
    await revertExpenseReceiptApproval(db, {
      documentId: id,
      actorId: user.sub,
      actorName: user.name || '',
      actorRole: user.role,
      ipAddress: audit.ipAddress,
      userAgent: audit.userAgent,
    });
    return c.json({ success: true });
  } catch (error) {
    if (error instanceof ExpenseReceiptApprovalError) {
      return c.json({ error: error.message }, error.status);
    }
    throw error;
  }
});

// POST /api/documents/:id/approve (다단계 결재)
documents.post('/:id/approve', requireDocumentApprover, async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;
  let body: { step_id?: string; comment?: string } = {};
  try { body = await c.req.json(); } catch { body = {}; }

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }
  if (doc.status !== 'submitted') return c.json({ error: '제출된 문서만 승인할 수 있습니다.' }, 400);
  if (doc.cancelled) return c.json({ error: '취소된 문서는 승인할 수 없습니다.' }, 409);

  // 물건분석보고서는 원칙적으로 지정된 지사 관리자 본인이 대표 직인을 사용해 결재한다.
  // 단, human master는 모든 지사 문서의 운영상 최종 대리 승인 권한을 가진다.
  if (isExpenseReceiptTemplate(doc.template_id)) {
    if (user.auth_type !== 'user') {
      return c.json({ error: '영수증 첨부 신청서는 사용자 로그인으로만 승인할 수 있습니다.' }, 403);
    }
    try {
      const audit = getRequestAudit(c);
      const result = await approveExpenseReceipt(db, {
        documentId: id,
        requestedStepId: body.step_id,
        actorId: user.sub,
        actorRole: user.role,
        comment: body.comment,
        ipAddress: audit.ipAddress,
        userAgent: audit.userAgent,
      });
      const author = await db.prepare("SELECT phone FROM users WHERE id = ? AND approved = 1 AND role != 'resigned'")
        .bind(doc.author_id).first<{ phone: string }>();
      if (author?.phone) {
        c.executionCtx.waitUntil(sendExpenseReceiptResultAlimtalk(
          c.env as unknown as Record<string, unknown> & { DB: D1Database },
          {
            action: 'approved',
            documentId: id,
            approvalStepId: result.stepId,
            decisionDate: expenseReceiptKstToday(),
            phone: author.phone,
          },
        ).catch((error) => {
          console.error('[expense-receipt] approved result alimtalk failed', { documentId: id, error: String(error) });
        }));
      }
      return c.json({
        success: true,
        final: true,
        expense_receipt_approval_action: {
          action: 'approved',
          actor_id: result.actor.id,
          actor_name: result.actor.name,
          actor_role: result.actor.role,
        },
      });
    } catch (error) {
      if (error instanceof ExpenseReceiptApprovalError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
  }

  if (doc.template_id === PROPERTY_REPORT_TEMPLATE_ID) {
    const assigned = await db.prepare(
      "SELECT approver_id FROM approval_steps WHERE document_id = ? AND status = 'pending' ORDER BY step_order ASC LIMIT 1"
    ).bind(id).first<{ approver_id: string }>();
    const isHumanMaster = user.auth_type === 'user' && user.role === 'master';
    if (!assigned || (assigned.approver_id !== user.sub && !isHumanMaster)) {
      return c.json({ error: '물건분석보고서는 해당 지사의 지정 관리자만 승인할 수 있습니다.' }, 403);
    }
  }

  // 결재선에서 현재 대기중인 내 단계 찾기
  let myStep: { id: string; step_order: number } | null = null;
  if (body.step_id) {
    myStep = await db.prepare(
      "SELECT * FROM approval_steps WHERE document_id = ? AND id = ? AND status = 'pending'"
    ).bind(id, body.step_id).first<{ id: string; step_order: number }>() || null;
    if (!myStep) return c.json({ error: '승인 대기 중인 결재 단계를 찾을 수 없습니다.' }, 404);
    const isOwnStep = await db.prepare(
      "SELECT id FROM approval_steps WHERE id = ? AND approver_id = ?"
    ).bind(body.step_id, user.sub).first();
    if (!isOwnStep && (isFreelancerViewer(user) || !['master', 'ceo', 'cc_ref', 'admin', 'accountant'].includes(user.role))) {
      return c.json({ error: '해당 결재 단계를 대리 승인할 권한이 없습니다.' }, 403);
    }
  } else {
    myStep = await db.prepare(
      "SELECT * FROM approval_steps WHERE document_id = ? AND approver_id = ? AND status = 'pending'"
    ).bind(id, user.sub).first<{ id: string; step_order: number }>() || null;
  }

  if (!myStep) {
    // 대리 승인은 상위 권한(master/ceo/cc_ref/admin/accountant)만 가능 — manager 제외
    // 현재 진행중 단계 1개만 승인 (cascade 방지). 프론트 double-submit 가드와 단일 단계 진행 조합으로
    // 더블클릭 시에도 전체 일괄 승인은 발생하지 않음. 정당한 연쇄 프록시(관리자→CEO)는 허용.
    if (!isFreelancerViewer(user) && ['master', 'ceo', 'cc_ref', 'admin', 'accountant'].includes(user.role)) {
      const headStep = await db.prepare(
        "SELECT id, approver_id FROM approval_steps WHERE document_id = ? AND status = 'pending' ORDER BY step_order ASC LIMIT 1"
      ).bind(id).first<{ id: string; approver_id: string }>();
      if (!headStep) {
        const pendingCount = await db.prepare(
          "SELECT COUNT(*) as cnt FROM approval_steps WHERE document_id = ? AND status = 'pending'"
        ).bind(id).first<{ cnt: number }>();
        if (pendingCount && pendingCount.cnt > 0) {
          return c.json({ error: '승인 대기 중인 단계가 없습니다.' }, 400);
        }
      } else {
      await db.prepare(
        "UPDATE approval_steps SET status = 'approved', signed_at = datetime('now'), comment = ? WHERE id = ?"
      ).bind('proxy:' + user.sub, headStep.id).run();

      // 대리 승인 시 서명 자동 삽입 — CEO는 대표 직인, 그 외는 본인 saved_signature
      // 단, 이미 해당 결재자(또는 CEO 직인)의 서명이 있으면 건너뛰기 (중복 방지)
      const approverInfo = await db.prepare('SELECT role, saved_signature FROM users WHERE id = ?')
        .bind(headStep.approver_id).first<{ role: string; saved_signature: string }>();
      const isCeoStep = approverInfo?.role === 'ceo';
      if (isCeoStep) {
        // CEO 슬롯: 대표 직인 이미 있는지 체크
        const existingStamp = await db.prepare(
          "SELECT id FROM signatures WHERE document_id = ? AND signature_data = '/LNCstemp.png'"
        ).bind(id).first();
        if (!existingStamp) {
          // user_id 는 CEO 본인(headStep.approver_id) — 슬롯 매칭 시 user_id 일치로도 식별 가능하도록
          await db.prepare(
            "INSERT INTO signatures (id, document_id, user_id, signature_data, ip_address, user_agent) VALUES (?, ?, ?, '/LNCstemp.png', 'proxy-auto', ?)"
          ).bind(crypto.randomUUID(), id, headStep.approver_id, 'proxy-by:' + user.sub).run();
        }
      } else if (approverInfo?.saved_signature) {
        // 비 CEO: 원래 결재자의 저장 서명 (user_id는 결재자 본인)
        const existingSig = await db.prepare(
          'SELECT id FROM signatures WHERE document_id = ? AND user_id = ?'
        ).bind(id, headStep.approver_id).first();
        if (!existingSig) {
          await db.prepare(
            "INSERT INTO signatures (id, document_id, user_id, signature_data, ip_address, user_agent) VALUES (?, ?, ?, ?, 'proxy-auto', ?)"
          ).bind(crypto.randomUUID(), id, headStep.approver_id, approverInfo.saved_signature, 'proxy-by:' + user.sub).run();
        }
      }
      }
    } else {
      return c.json({ error: '현재 승인 차례가 아니거나 결재선에 포함되지 않았습니다.' }, 403);
    }
  } else {
    // 앞 단계가 모두 승인되었는지 확인
    const prevPending = await db.prepare(
      "SELECT COUNT(*) as cnt FROM approval_steps WHERE document_id = ? AND step_order < ? AND status != 'approved'"
    ).bind(id, myStep.step_order).first<{ cnt: number }>();

    if (prevPending && prevPending.cnt > 0) {
      return c.json({ error: '이전 단계 승인이 완료되지 않았습니다.' }, 400);
    }

    // 내 단계 승인
    await db.prepare(
      "UPDATE approval_steps SET status = 'approved', signed_at = datetime('now') WHERE id = ?"
    ).bind(myStep.id).run();
  }

  // 남은 pending 단계 확인
  const remaining = await db.prepare(
    "SELECT COUNT(*) as cnt FROM approval_steps WHERE document_id = ? AND status = 'pending'"
  ).bind(id).first<{ cnt: number }>();

  const allDone = !remaining || remaining.cnt === 0;

  if (allDone) {
    if (doc.template_id === PROPERTY_REPORT_TEMPLATE_ID) {
      await db.prepare(`
        INSERT OR IGNORE INTO signatures (id, document_id, user_id, signature_data, ip_address, user_agent)
        SELECT 'property-report-stamp-' || s.document_id || '-' || s.approver_id,
               s.document_id,
               s.approver_id,
               '/LNCstemp.png',
               'property-report-finalize',
               'branch-manager-representative-stamp'
        FROM approval_steps s
        WHERE s.document_id = ?
          AND s.status = 'approved'
          AND NOT EXISTS (
            SELECT 1 FROM signatures sig
            WHERE sig.document_id = s.document_id
              AND sig.signature_data = '/LNCstemp.png'
          )
        ORDER BY s.step_order DESC
        LIMIT 1
      `).bind(id).run();
    }

    await db.prepare(`
      INSERT OR IGNORE INTO signatures (id, document_id, user_id, signature_data, ip_address, user_agent)
      SELECT 'ceo-stamp-' || s.document_id || '-' || s.approver_id,
             s.document_id,
             s.approver_id,
             '/LNCstemp.png',
             'auto-finalize',
             'auto-finalize'
      FROM approval_steps s
      JOIN users u ON u.id = s.approver_id
      WHERE s.document_id = ?
        AND s.status = 'approved'
        AND u.role = 'ceo'
        AND NOT EXISTS (
          SELECT 1 FROM signatures sig
          WHERE sig.document_id = s.document_id
            AND sig.signature_data = '/LNCstemp.png'
        )
    `).bind(id).run();

    // 전체 승인 완료
    await db.prepare("UPDATE documents SET status = 'approved', updated_at = datetime('now') WHERE id = ?").bind(id).run();
    await db.prepare('INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), id, user.sub, 'approved', '문서가 최종 승인되었습니다.').run();

    // 연차/월차/반차/특별휴가 문서 승인 시 leave_requests 자동 등록
    // - 연차/월차/반차: annual_leave 차감 + 입사일 기반 entitlement 보장
    // - 특별휴가: 차감 없이 기록만 (유급)
    const title = doc.title || '';
    const isSpecial = title.includes('특별') || title.includes('경조');
    const isLeaveDoc = title.includes('연차') || title.includes('월차') || title.includes('반차') || isSpecial;
    if (isLeaveDoc) {
      const leaveType = isSpecial
        ? '특별휴가'
        : title.includes('반차') ? '반차' : '연차';

      // 날짜 결정: "휴가 기간 : 2026년 4월 28일 ~ 2026년 4월 30일" 처럼 시작/종료가 다르면 다일로 처리
      const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const contentText = (doc.content || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
      let startDate = today;
      let endDate = today;

      // "휴가 기간"/"기간" 키워드 뒤 200자에서 우선 추출 (작성일자 오인 방지)
      const periodMatch = contentText.match(/(?:휴가\s*기간|기간|일자)\s*[:：]?\s*([^]{0,200})/);
      const scanText = periodMatch ? periodMatch[1] : contentText;
      const dateRe = /(\d{4})\s*[년.\-]\s*(\d{1,2})\s*[월.\-]\s*(\d{1,2})/g;
      const found: string[] = [];
      let dm;
      while ((dm = dateRe.exec(scanText)) !== null) {
        found.push(`${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`);
        if (found.length >= 2) break;
      }
      if (found.length >= 1) {
        startDate = found[0];
        endDate = found[1] || found[0];
        if (endDate < startDate) endDate = startDate;
      }

      // days는 호환 저장값, 실제 차감은 hours 기준(연차 8h, 반차 4h)
      let days: number;
      if (leaveType === '반차') {
        days = 0.5;
        endDate = startDate;
      } else if (leaveType === '특별휴가') {
        const totalMatch = scanText.match(/총\s*(\d+(?:\.\d+)?)\s*일/);
        if (totalMatch) {
          days = Math.min(31, Math.max(1, parseFloat(totalMatch[1])));
        } else {
          const holidays = await getLeaveHolidayDates(db, startDate, endDate);
          days = Math.min(31, countLeaveBusinessDays(startDate, endDate, holidays));
        }
      } else {
        const holidays = await getLeaveHolidayDates(db, startDate, endDate);
        days = Math.min(31, countLeaveBusinessDays(startDate, endDate, holidays));
      }
      const deductHours = leaveType === '반차' ? 4 : days * 8;
      const deductDays = Math.round((deductHours / 8) * 1000) / 1000;

      // [중복 방지]
      const dup = await db.prepare(
        "SELECT id FROM leave_requests WHERE user_id = ? AND leave_type = ? AND start_date = ? AND end_date = ? AND status IN ('pending', 'approved', 'cancel_requested') LIMIT 1"
      ).bind(doc.author_id, leaveType, startDate, endDate).first();

      if (!dup) {
        await reinitUserLeave(db, doc.author_id);

        // annual_leave 레코드 보장 — 입사일 기반 entitlement 사용 (15일 하드코딩 X)
        const existing = await db.prepare('SELECT * FROM annual_leave WHERE user_id = ?').bind(doc.author_id).first<any>();
        if (!existing) {
          const u = await db.prepare('SELECT hire_date, created_at FROM users WHERE id = ?').bind(doc.author_id).first<{ hire_date: string; created_at: string }>();
          const hireDate = u?.hire_date || u?.created_at?.slice(0, 10) || '';
          const ent = calculateLeaveEntitlement(hireDate);
          await db.prepare('INSERT INTO annual_leave (id, user_id, total_days, used_days, leave_type, monthly_days, monthly_used) VALUES (?, ?, ?, 0, ?, ?, 0)')
            .bind(crypto.randomUUID(), doc.author_id, ent.totalAnnual, ent.type, ent.totalMonthly).run();
        }

        // 차감: 특별휴가는 차감 안 함 / 그 외는 leave_type 따라 monthly_used 또는 used_days
        if (leaveType !== '특별휴가') {
          const leaveData = await db.prepare('SELECT leave_type FROM annual_leave WHERE user_id = ?').bind(doc.author_id).first<any>();
          if (leaveData?.leave_type === 'monthly') {
            await db.prepare("UPDATE annual_leave SET monthly_used = monthly_used + ?, updated_at = datetime('now') WHERE user_id = ?")
              .bind(deductDays, doc.author_id).run();
          } else {
            await db.prepare("UPDATE annual_leave SET used_days = used_days + ?, updated_at = datetime('now') WHERE user_id = ?")
              .bind(deductDays, doc.author_id).run();
          }
        }

        // 특별휴가는 사유에 [기타] 접두사 미부여 → Leave.tsx에서 "유급"으로 표시됨
        const reason = leaveType === '특별휴가'
          ? `특별휴가 (${doc.title})`
          : `문서결재 자동등록 (${doc.title})`;
        await db.prepare(
          "INSERT INTO leave_requests (id, user_id, leave_type, start_date, end_date, hours, days, reason, status, approved_by, approved_at, branch, department) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, datetime('now'), ?, ?)"
        ).bind(
          crypto.randomUUID(), doc.author_id, leaveType, startDate, endDate, deductHours, deductDays,
          reason, user.sub, doc.branch || '', doc.department || ''
        ).run();
      }
    }
    // 알림톡: 최종 승인 → 작성자에게 DOC_FINAL_APPROVED
    const author = await db.prepare("SELECT phone FROM users WHERE id = ? AND approved = 1 AND role != 'resigned'").bind(doc.author_id).first<{ phone: string }>();
    if (author?.phone) {
      const today = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
      c.executionCtx.waitUntil(sendAlimtalkByTemplate(
        c.env as unknown as Record<string, unknown>, 'DOC_FINAL_APPROVED',
        { doc_title: doc.title, approver_name: user.name, approve_date: today },
        [author.phone],
      ).catch(() => {}));
    }
  } else {
    // 중간 단계 승인 로그
    await db.prepare('INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), id, user.sub, 'step_approved', `${user.name}님이 승인하였습니다.`).run();

    // 다음 결재자 알림톡은 cron(`*/30`)이 alert_approval_pending 기반으로 발송
    // (기존 인라인 DOC_STEP_APPROVED 발송 제거됨 — 중복 방지)
  }

  // 영속 알림: 승인 액션 반영 (현재 approver acted, 다음 차례 알림 생성)
  await markAlertActedApproved(db, id, user.sub).catch((err) => {
    console.error('markAlertActedApproved 실패:', err);
  });

  // 다음 결재자 알림톡 즉시 발송 (waitUntil)
  c.executionCtx.waitUntil(
    dispatchApprovalAlerts(c.env as unknown as { DB: D1Database } & Record<string, unknown>)
      .catch((err) => console.error('[immediate dispatch on approve] error', err))
  );

  return c.json({ success: true, final: allDone });
});

// POST /api/documents/:id/reject (결재선 기반 반려)
documents.post('/:id/reject', requireDocumentApprover, async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const { reason, step_id } = await c.req.json<{ reason?: string; step_id?: string }>();
  const db = c.env.DB;

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }
  if (doc.status !== 'submitted') return c.json({ error: '제출된 문서만 반려할 수 있습니다.' }, 400);
  if (doc.cancelled) return c.json({ error: '취소된 문서는 반려할 수 없습니다.' }, 409);

  // 결재선에 포함된 사용자이거나 master/ceo만 반려 가능
  if (isExpenseReceiptTemplate(doc.template_id)) {
    if (user.auth_type !== 'user') {
      return c.json({ error: '영수증 첨부 신청서는 사용자 로그인으로만 반려할 수 있습니다.' }, 403);
    }
    try {
      const audit = getRequestAudit(c);
      const result = await rejectExpenseReceipt(db, {
        documentId: id,
        requestedStepId: step_id,
        actorId: user.sub,
        actorRole: user.role,
        comment: reason,
        ipAddress: audit.ipAddress,
        userAgent: audit.userAgent,
      });
      const author = await db.prepare("SELECT phone FROM users WHERE id = ? AND approved = 1 AND role != 'resigned'")
        .bind(doc.author_id).first<{ phone: string }>();
      if (author?.phone) {
        c.executionCtx.waitUntil(sendExpenseReceiptResultAlimtalk(
          c.env as unknown as Record<string, unknown> & { DB: D1Database },
          {
            action: 'rejected',
            documentId: id,
            approvalStepId: result.stepId,
            decisionDate: expenseReceiptKstToday(),
            phone: author.phone,
          },
        ).catch((error) => {
          console.error('[expense-receipt] rejected result alimtalk failed', { documentId: id, error: String(error) });
        }));
      }
      return c.json({
        success: true,
        expense_receipt_approval_action: {
          action: 'rejected',
          actor_id: result.actor.id,
          actor_name: result.actor.name,
          actor_role: result.actor.role,
        },
      });
    } catch (error) {
      if (error instanceof ExpenseReceiptApprovalError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
  }

  const myStep = await db.prepare(
    "SELECT * FROM approval_steps WHERE document_id = ? AND approver_id = ? AND status = 'pending'"
  ).bind(id, user.sub).first();

  if (!myStep && (isFreelancerViewer(user) || !DOCUMENT_REJECT_PROXY_ROLES.has(user.role))) {
    return c.json({ error: '결재선에 포함되지 않았습니다.' }, 403);
  }

  // 내 단계를 rejected로, 나머지 pending도 모두 rejected로
  await db.prepare(
    "UPDATE approval_steps SET status = 'rejected' WHERE document_id = ? AND status = 'pending'"
  ).bind(id).run();
  // 반려되면 결재자 서명은 더 이상 유효하지 않다. 작성자 서명만 남겨 재제출을 준비한다.
  await db.prepare('DELETE FROM signatures WHERE document_id = ? AND user_id != ?').bind(id, doc.author_id).run();

  await db.prepare("UPDATE documents SET status = 'rejected', reject_reason = ?, updated_at = datetime('now') WHERE id = ?")
    .bind(reason || '', id).run();
  await db.prepare('INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), id, user.sub, 'rejected', `문서가 반려되었습니다. 사유: ${reason || '없음'}`).run();

  // 알림톡: 반려 → 작성자에게 DOC_REJECTED
  const author = await db.prepare("SELECT phone FROM users WHERE id = ? AND approved = 1 AND role != 'resigned'").bind(doc.author_id).first<{ phone: string }>();
  if (author?.phone) {
    c.executionCtx.waitUntil(sendAlimtalkByTemplate(
      c.env as unknown as Record<string, unknown>, 'DOC_REJECTED',
      { doc_title: doc.title, rejector_name: user.name, reject_reason: reason || '없음', link: `${APP_URL}/documents/${id}` },
      [author.phone],
    ).catch(() => {}));
  }

  // 영속 알림: 모든 미종결 alert acted/rejected
  await markAlertActedRejected(db, id).catch((err) => {
    console.error('markAlertActedRejected 실패:', err);
  });

  return c.json({ success: true });
});

// DELETE /api/documents/:id
documents.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (doc && isServiceTokenExpenseReceipt(user, doc)) {
    return c.json({ error: '영수증 첨부 신청서는 사용자 로그인으로만 삭제할 수 있습니다.' }, 403);
  }
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  if (isExpenseReceiptTemplate(doc.template_id)) {
    const isMasterActor = !isFreelancerViewer(user) && user.role === 'master';
    if (!['draft', 'rejected'].includes(doc.status)) {
      if (!isMasterActor) {
        return c.json({ error: '제출된 영수증 첨부 신청서는 직접 삭제할 수 없습니다.' }, 400);
      }
      // 마스터 강제 삭제: 제출·승인·취소 건도 삭제 가능하도록 삭제 가능한 상태로 정규화한 뒤
      // 기존 삭제 경로(트리거·claim 포함)를 그대로 통과시킨다.
      await db.prepare(`UPDATE documents
        SET status='rejected', cancelled=0, cancel_requested=0, updated_at=datetime('now')
        WHERE id=? AND template_id=?`).bind(id, EXPENSE_RECEIPT_TEMPLATE_ID).run();
      doc.status = 'rejected';
      doc.cancelled = 0;
      doc.cancel_requested = 0;
    }
    if (doc.author_id !== user.sub && user.role !== 'master') {
      return c.json({ error: '영수증 첨부 신청서를 삭제할 권한이 없습니다.' }, 403);
    }
  }
  if (isFreelancerViewer(user) && !isMyAuctionDocument(doc)) {
    return c.json({ error: '마이옥션 문서만 이용할 수 있습니다.' }, 403);
  }
  if (!isExpenseReceiptTemplate(doc.template_id) && !(await canMutateDocument(db, user, doc))) {
    return c.json({ error: '관할 지사의 문서만 삭제할 수 있습니다.' }, 403);
  }
  // 승인된 문서는 삭제 불가 (master만 예외)
  if (doc.status === 'approved' && (isFreelancerViewer(user) || user.role !== 'master')) {
    return c.json({ error: '승인된 문서는 삭제할 수 없습니다.' }, 400);
  }

  // 제출 중: 본인 또는 관리자 이상만 삭제 가능
  if (doc.status === 'submitted') {
    if (
      doc.author_id !== user.sub &&
      (isFreelancerViewer(user) || !DOCUMENT_ADMIN_ROLES.has(user.role))
    ) {
      return c.json({ error: '제출된 문서는 작성자 또는 관리자만 삭제할 수 있습니다.' }, 403);
    }
  } else {
    // draft/rejected: 본인 또는 관리자 이상
    if (
      doc.author_id !== user.sub &&
      (isFreelancerViewer(user) || !DOCUMENT_ADMIN_ROLES.has(user.role))
    ) {
      return c.json({ error: '권한이 없습니다.' }, 403);
    }
  }

  // 제출 중인 문서 삭제 시 결재선도 삭제
  let expenseReceiptDeleteClaim: string | null = null;
  if (isExpenseReceiptTemplate(doc.template_id)) {
    try {
      expenseReceiptDeleteClaim = await acquireExpenseReceiptMutationClaim(db, id);
    } catch (error) {
      if (error instanceof ExpenseReceiptApprovalError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
    try {
      await deleteExpenseReceiptDocumentAndQueueArtifacts(c.env, id, expenseReceiptDeleteClaim);
      return c.json({ success: true });
    } catch (error) {
      await releaseExpenseReceiptMutationClaim(db, id, expenseReceiptDeleteClaim).catch(() => {});
      if (error instanceof ExpenseReceiptDocumentDeleteConflictError
        || /submitted expense receipt|constraint/i.test(String(error))) {
        return c.json({ error: '제출 처리된 영수증 첨부 신청서는 삭제할 수 없습니다.' }, 409);
      }
      console.error('[expense-receipt] atomic document delete failed; R2 objects were preserved or queued', {
        documentId: id,
        error: String(error),
      });
      return c.json({ error: '문서 삭제 처리에 실패했습니다. 잠시 후 다시 시도해주세요.' }, 503);
    }
  }

  if (doc.status === 'submitted') {
    await db.prepare('DELETE FROM approval_steps WHERE document_id = ?').bind(id).run();
  }

  await db.prepare('DELETE FROM documents WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

// GET /api/documents/:id/steps — 결재선 단계 조회
documents.get('/:id/steps', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;
  const doc = await getDocumentAccessRecord(db, id);
  if (doc && isServiceTokenExpenseReceipt(user, doc)) {
    return c.json({ error: '사용자 로그인으로만 조회할 수 있습니다.' }, 403);
  }
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) return c.json({ error: '권한이 없습니다.' }, 403);
  const result = await db.prepare(
    'SELECT s.*, u.name as approver_name, u.position_title as approver_title, u.role as approver_role FROM approval_steps s LEFT JOIN users u ON s.approver_id = u.id WHERE s.document_id = ? ORDER BY s.step_order'
  ).bind(id).all();
  return c.json({ steps: result.results });
});

// POST /api/documents/steps-batch — 여러 문서의 결재선 단계를 한 번에 조회 (대시보드 N+1 방지)
documents.post('/steps-batch', async (c) => {
  const user = c.get('user');
  const { ids } = await c.req.json<{ ids: string[] }>().catch(() => ({ ids: [] as string[] }));
  if (!ids || ids.length === 0) return c.json({ steps: {} });
  const db = c.env.DB;
  // 안전 상한 (한 요청에 200개까지)
  const safeIds = ids.slice(0, 200);
  const requestedPlaceholders = safeIds.map(() => '?').join(',');
  const docs = await db.prepare(
    `SELECT id, template_id, is_myauction, author_id, branch, department, status FROM documents WHERE id IN (${requestedPlaceholders})`
  ).bind(...safeIds).all<Document>();
  const adminBranches = user.role === 'admin' && !isHeadOfficeBranch(user.branch)
    ? await getAdminVisibleBranches(db, user)
    : undefined;
  const assignedRows = await db.prepare(
    `SELECT DISTINCT document_id
     FROM approval_steps
     WHERE approver_id = ? AND document_id IN (${requestedPlaceholders})`
  ).bind(user.sub, ...safeIds).all<{ document_id: string }>();
  const assignedDocumentIds = new Set(
    (assignedRows.results || []).map((row) => row.document_id),
  );
  const readableIds: string[] = [];
  for (const doc of docs.results || []) {
    if (isServiceTokenExpenseReceipt(user, doc)) continue;
    const canRead = isExpenseReceiptTemplate(doc.template_id)
      ? canReadExpenseReceipt(user, doc)
      : await canReadDocument(db, user, doc, adminBranches, assignedDocumentIds);
    if (canRead) {
      readableIds.push(doc.id);
    }
  }
  if (readableIds.length === 0) return c.json({ steps: {} });
  const placeholders = readableIds.map(() => '?').join(',');
  const result = await db.prepare(
    `SELECT s.*, u.name as approver_name, u.position_title as approver_title, u.role as approver_role
     FROM approval_steps s
     LEFT JOIN users u ON s.approver_id = u.id
     WHERE s.document_id IN (${placeholders})
     ORDER BY s.document_id, s.step_order`
  ).bind(...readableIds).all();

  const grouped: Record<string, any[]> = {};
  for (const row of (result.results || []) as any[]) {
    const docId = row.document_id as string;
    if (!grouped[docId]) grouped[docId] = [];
    grouped[docId].push(row);
  }
  // 빈 배열도 채워줌 (요청한 모든 id에 대해 키 존재 보장)
  for (const id of readableIds) {
    if (!grouped[id]) grouped[id] = [];
  }
  return c.json({ steps: grouped });
});

// GET /api/documents/:id/logs
documents.get('/:id/logs', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;
  const doc = await getDocumentAccessRecord(db, id);
  if (doc && isServiceTokenExpenseReceipt(user, doc)) {
    return c.json({ error: '사용자 로그인으로만 조회할 수 있습니다.' }, 403);
  }
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) return c.json({ error: '권한이 없습니다.' }, 403);
  const result = await db.prepare(
    'SELECT dl.*, u.name as user_name FROM document_logs dl LEFT JOIN users u ON dl.user_id = u.id WHERE dl.document_id = ? ORDER BY dl.created_at DESC'
  ).bind(id).all();
  return c.json({ logs: result.results });
});

// POST /api/documents/:id/cancel-request — 취소 신청 (작성자)
documents.post('/:id/cancel-request', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;
  const { reason } = await c.req.json<{ reason?: string }>();

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (doc && isServiceTokenExpenseReceipt(user, doc)) {
    return c.json({ error: '사용자 로그인으로만 취소 요청할 수 있습니다.' }, 403);
  }
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  if (isFreelancerViewer(user) && !isMyAuctionDocument(doc)) {
    return c.json({ error: '마이옥션 문서만 이용할 수 있습니다.' }, 403);
  }
  if (doc.author_id !== user.sub && (isFreelancerViewer(user) || user.role !== 'master')) {
    return c.json({ error: '본인 문서만 취소 신청할 수 있습니다.' }, 403);
  }
  if (doc.status !== 'approved' && doc.status !== 'submitted') {
    return c.json({ error: '제출 또는 승인된 문서만 취소 신청 가능합니다.' }, 400);
  }

  await db.prepare(
    "UPDATE documents SET cancel_requested = 1, cancel_reason = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(reason || '', id).run();

  await db.prepare('INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), id, user.sub, 'cancel_requested', `취소 신청. 사유: ${reason || '없음'}`).run();

  return c.json({ success: true });
});

// POST /api/documents/:id/cancel-approve — 취소 승인 (관리자)
documents.post('/:id/cancel-approve', requireEmployeeDocumentAdmin, async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(id).first<Document>();
  if (doc && isServiceTokenExpenseReceipt(user, doc)) {
    return c.json({ error: '사용자 로그인으로만 취소 승인할 수 있습니다.' }, 403);
  }
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  if (isExpenseReceiptTemplate(doc.template_id) && user.role !== 'master') {
    return c.json({ error: '영수증 첨부 신청서의 취소 승인 권한이 없습니다.' }, 403);
  }
  if (!doc.cancel_requested) {
    return c.json({ error: '취소 신청된 문서가 아닙니다.' }, 400);
  }

  if (isExpenseReceiptTemplate(doc.template_id)) {
    const results = await db.batch([
      db.prepare(`UPDATE documents
        SET cancelled = 1, cancel_requested = 0, updated_at = datetime('now')
        WHERE id = ? AND cancel_requested = 1 AND COALESCE(cancelled, 0) = 0`).bind(id),
      db.prepare(`UPDATE approval_steps
        SET status = 'rejected', signed_at = NULL, comment = 'cancelled'
        WHERE document_id = ? AND status = 'pending'
          AND EXISTS (SELECT 1 FROM documents d WHERE d.id = ? AND COALESCE(d.cancelled, 0) = 1)`)
        .bind(id, id),
    ]);
    if (Number(results[0]?.meta?.changes || 0) !== 1) {
      return c.json({ error: '문서 상태가 변경되어 취소 승인하지 못했습니다.' }, 409);
    }
  } else {
    await db.prepare(
      "UPDATE documents SET cancelled = 1, cancel_requested = 0, updated_at = datetime('now') WHERE id = ?"
    ).bind(id).run();
  }

  // 연차/월차/반차 문서였고 승인 완료 상태였으면 휴가 복원
  if (doc.status === 'approved' && (doc.title.includes('연차') || doc.title.includes('월차') || doc.title.includes('반차'))) {
    // leave_requests에서 문서결재 자동등록 건 삭제
    await db.prepare("DELETE FROM leave_requests WHERE user_id = ? AND reason LIKE ? AND status = 'approved'")
      .bind(doc.author_id, `%${doc.title}%`).run();
    await reinitUserLeave(db, doc.author_id);
  }

  await db.prepare('INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), id, user.sub, 'cancelled', `취소 승인 처리. 사유: ${doc.cancel_reason || '없음'}`).run();

  // 영속 알림: 모든 미종결 alert cancelled
  await cancelAllAlertsForDoc(db, id).catch((err) => {
    console.error('cancelAllAlertsForDoc 실패:', err);
  });

  return c.json({ success: true });
});

export default documents;
