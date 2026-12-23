import { Hono } from 'hono';
import type { AuthEnv, Document, Signature } from '../types';
import { authMiddleware } from '../middleware/auth';
import { canReadDocument } from '../lib/document-access';
import {
  canProxyApproval,
  evaluateSignaturePolicy,
  standaloneExpenseReceiptApproverSignatureDecision,
  type PendingSignatureStep,
} from '../../shared/signature-policy';
import { ensureTemplateAccessSchema, isFreelancerViewer } from '../lib/template-access';
import {
  EXPENSE_RECEIPT_TEMPLATE_ID,
  isExpenseReceiptTemplate,
} from '../../shared/expense-receipt';
import {
  ExpenseReceiptApprovalError,
  isActiveExpenseReceiptDelegate,
  signExpenseReceiptAuthorAtRevision,
} from '../lib/expense-receipt-approval';
import { canReadExpenseReceipt } from '../lib/expense-receipts';
import {
  canRunSignatureBackfill,
  SIGNATURE_BACKFILL_CANDIDATES_SQL,
} from '../lib/signature-backfill';
import { shouldHideMasterAccount } from '../../shared/sensitive-user-visibility';

const signatures = new Hono<AuthEnv>();
signatures.use('*', authMiddleware);
signatures.use('*', async (c, next) => {
  await ensureTemplateAccessSchema(c.env.DB);
  await next();
});

// POST /api/signatures - sign a document
signatures.post('/', async (c) => {
  const user = c.get('user');
  const { document_id, signature_data, signature_type, step_id, expense_receipt_revision } = await c.req.json<{
    document_id: string;
    signature_data: string;
    signature_type: 'author' | 'approver';
    step_id?: string;
    expense_receipt_revision?: number;
  }>();

  if (!document_id || !signature_data || !['author', 'approver'].includes(signature_type)) {
    return c.json({ error: '문서 ID, 서명 데이터, 서명 종류는 필수입니다.' }, 400);
  }
  const isStamp = signature_data === '/LNCstemp.png';
  const isPngDataUrl = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(signature_data);
  if ((!isStamp && !isPngDataUrl) || signature_data.length > 1_500_000) {
    return c.json({ error: '유효한 PNG 서명 데이터가 아닙니다.' }, 400);
  }

  const db = c.env.DB;

  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(document_id).first<Document>();
  if (doc && isExpenseReceiptTemplate(doc.template_id) && user.auth_type !== 'user') {
    return c.json({ error: '영수증 첨부 신청서의 서명과 직인은 사용자 로그인으로만 처리할 수 있습니다.' }, 403);
  }
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);

  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) return c.json({ error: '권한이 없습니다.' }, 403);

  let pendingSteps: PendingSignatureStep[] = [];
  let totalStepCount = 0;
  if (signature_type === 'approver') {
    const pendingResult = await db.prepare(
      `SELECT s.id, s.approver_id, s.step_order, u.role as approver_role
       FROM approval_steps s
       LEFT JOIN users u ON u.id = s.approver_id
       WHERE s.document_id = ? AND s.status = 'pending'
       ORDER BY s.step_order ASC`
    ).bind(document_id).all<PendingSignatureStep>();
    pendingSteps = pendingResult.results || [];
    if (pendingSteps.length === 0) {
      const stepCount = await db.prepare(
        'SELECT COUNT(*) as cnt FROM approval_steps WHERE document_id = ?'
      ).bind(document_id).first<{ cnt: number }>();
      totalStepCount = stepCount?.cnt || 0;
    }
    if (isExpenseReceiptTemplate(doc.template_id)) {
      const targetStep = step_id
        ? pendingSteps.find((step) => step.id === step_id)
        : pendingSteps[0];
      if (!targetStep || !(await isActiveExpenseReceiptDelegate(
        db,
        document_id,
        targetStep.id,
        user.sub,
        user.role,
      ))) {
        return c.json({ error: '제출 시 지정된 총무 결재자만 대표 직인을 사용할 수 있습니다.' }, 403);
      }
      const standaloneDecision = standaloneExpenseReceiptApproverSignatureDecision(doc.template_id);
      if (standaloneDecision && !standaloneDecision.allowed) {
        return c.json({ error: standaloneDecision.error }, standaloneDecision.status);
      }
    }
  }

  const signatureRole = isFreelancerViewer(user) ? 'member' : user.role;
  const policy = evaluateSignaturePolicy({
    userId: user.sub,
    userRole: signatureRole,
    documentAuthorId: doc.author_id,
    documentStatus: doc.status,
    signatureType: signature_type,
    isCeoStamp: isStamp,
    stepId: step_id,
    pendingSteps,
    totalStepCount,
    documentTemplateId: doc.template_id,
  });
  if (!policy.allowed) return c.json({ error: policy.error }, policy.status);

  // 작성자/일반 결재자는 중복 서명을 막고, 권한자의 순차 대리 결재만 여러 번 허용한다.
  const existingCount = await db.prepare(
    'SELECT COUNT(*) as cnt FROM signatures WHERE document_id = ? AND user_id = ?'
  ).bind(document_id, user.sub).first<{ cnt: number }>();

  const maxSigns = signature_type === 'approver' && canProxyApproval(signatureRole) ? 10 : 1;
  if (existingCount && existingCount.cnt >= maxSigns) {
    return c.json({ error: '이미 서명한 문서입니다.' }, 409);
  }

  const id = crypto.randomUUID();
  const ip = (c.req.header('CF-Connecting-IP')
    || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim()
    || 'unknown').slice(0, 200);
  const requestUserAgent = (c.req.header('User-Agent') || 'unknown').slice(0, 1000);
  const userAgent = requestUserAgent;

  if (isExpenseReceiptTemplate(doc.template_id) && signature_type === 'author') {
    try {
      const signed = await signExpenseReceiptAuthorAtRevision(db, {
        documentId: document_id,
        authorId: user.sub,
        signatureData: signature_data,
        expectedRevision: Number(expense_receipt_revision),
        ipAddress: ip,
        userAgent,
      });
      await db.prepare(
        'INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)'
      ).bind(
        crypto.randomUUID(), document_id, user.sub, 'signed',
        `영수증 첨부 신청서 작성자 서명이 완료되었습니다. revision=${signed.revision}; IP=${ip}`,
      ).run();
      return c.json({
        signature: {
          id: signed.signatureId,
          document_id,
          user_id: user.sub,
          signed_at: new Date().toISOString(),
          expense_receipt_revision: signed.revision,
        },
      }, 201);
    } catch (error) {
      if (error instanceof ExpenseReceiptApprovalError) {
        return c.json({ error: error.message }, error.status);
      }
      throw error;
    }
  }

  await db.prepare(
    'INSERT INTO signatures (id, document_id, user_id, signature_data, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(id, document_id, user.sub, signature_data, ip, userAgent).run();

  // Log the signature
  await db.prepare(
    'INSERT INTO document_logs (id, document_id, user_id, action, details) VALUES (?, ?, ?, ?, ?)'
  ).bind(crypto.randomUUID(), document_id, user.sub, 'signed', `전자서명이 완료되었습니다. IP: ${ip}`).run();

  return c.json({
    signature: { id, document_id, user_id: user.sub, signed_at: new Date().toISOString() }
  }, 201);
});

// GET /api/signatures/document/:documentId
signatures.get('/document/:documentId', async (c) => {
  const documentId = c.req.param('documentId');
  const user = c.get('user');
  const db = c.env.DB;
  const doc = await db.prepare('SELECT * FROM documents WHERE id = ?').bind(documentId).first<Document>();
  if (doc && isExpenseReceiptTemplate(doc.template_id) && user.auth_type !== 'user') {
    return c.json({ error: '영수증 첨부 신청서 서명은 사용자 로그인으로만 조회할 수 있습니다.' }, 403);
  }
  if (!doc) return c.json({ error: '문서를 찾을 수 없습니다.' }, 404);
  const canRead = isExpenseReceiptTemplate(doc.template_id)
    ? canReadExpenseReceipt(user, doc)
    : await canReadDocument(db, user, doc);
  if (!canRead) return c.json({ error: '권한이 없습니다.' }, 403);

  const result = await db.prepare(
    "SELECT s.*, COALESCE(NULLIF(TRIM(u.name), ''), '탈퇴 사용자') as user_name, u.role as signer_role FROM signatures s LEFT JOIN users u ON s.user_id = u.id WHERE s.document_id = ? ORDER BY s.signed_at ASC"
  ).bind(documentId).all<Signature & { user_name: string; signer_role?: string }>();

  const signatureRows = (result.results || []).map(({ signer_role, ...signature }) => ({
    ...signature,
    user_name: shouldHideMasterAccount(user) && signer_role === 'master' ? '서명자' : signature.user_name,
  }));
  return c.json({ signatures: signatureRows });
});

// POST /api/signatures/backfill - 승인 완료했지만 서명 없는 건에 서명 강제 삽입 (master only)
signatures.post('/backfill', async (c) => {
  const user = c.get('user');
  if (!canRunSignatureBackfill(user, isFreelancerViewer(user))) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }

  const db = c.env.DB;

  // 승인된 step 중 서명이 없는 건 찾기
  const missing = await db.prepare(SIGNATURE_BACKFILL_CANDIDATES_SQL)
    .bind(EXPENSE_RECEIPT_TEMPLATE_ID)
    .all<{ approver_id: string; document_id: string }>();

  const candidates = missing.results || [];
  const approverIds = [...new Set(candidates.map((row) => row.approver_id))];
  const savedSignatureByUser = new Map<string, string>();
  if (approverIds.length > 0) {
    const users = await db.prepare(`
      SELECT id, saved_signature FROM users
      WHERE id IN (${approverIds.map(() => '?').join(',')})
        AND COALESCE(saved_signature, '') != ''
    `).bind(...approverIds).all<{ id: string; saved_signature: string }>();
    for (const row of users.results || []) savedSignatureByUser.set(row.id, row.saved_signature);
  }
  const inserts = candidates.flatMap((row) => {
    const signature = savedSignatureByUser.get(row.approver_id);
    return signature ? [db.prepare(
      "INSERT INTO signatures (id, document_id, user_id, signature_data, ip_address, user_agent) VALUES (?, ?, ?, ?, 'backfill', 'backfill')"
    ).bind(crypto.randomUUID(), row.document_id, row.approver_id, signature)] : [];
  });
  if (inserts.length > 0) await db.batch(inserts);

  return c.json({ success: true, backfilled: inserts.length, total_missing: candidates.length });
});

export default signatures;
