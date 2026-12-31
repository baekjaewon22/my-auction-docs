import { Hono } from 'hono';
import businessCardsRoute from './routes/business-cards';
import { cors } from 'hono/cors';
import { appendFrameAncestorsDirective } from '../shared/content-security-policy';
import auth from './routes/auth';
import teams from './routes/teams';
import templates from './routes/templates';
import documents from './routes/documents';
import signatures from './routes/signatures';
import users from './routes/users';
import journal from './routes/journal';
import leave from './routes/leave';
import departmentsRoute from './routes/departments';
import branchesRoute from './routes/branches';
import org from './routes/org';
import alimtalkRoute from './routes/alimtalk';
import minutes from './routes/minutes';
import commissions from './routes/commissions';
import accounting from './routes/accounting';
import salesRoute from './routes/sales';
import payrollRoute, { lockPaidPayrollSaves } from './routes/payroll';
import cardRoute from './routes/card';
import analyticsRoute from './routes/analytics';
import introductionViewsRoute from './routes/introduction-views';
import comprehensiveRoute from './routes/analytics-comprehensive';
import myStatisticsRoute from './routes/my-statistics';
import casesRoute from './routes/cases';
import adminNotesRoute from './routes/admin-notes';
import cooperationRoute from './routes/cooperation';
import roomsRoute from './routes/rooms';
import personalCalendarRoute from './routes/personal-calendar';
import driveRoute from './routes/drive';
import expenseReceiptsRoute from './routes/expense-receipts';
import briefingMaterialsRoute from './routes/briefing-materials';
import linksRoute from './routes/links';
import approvalAlertsRoute from './routes/approval-alerts';
import journalAlertsRoute from './routes/journal-alerts';
import serviceTokensRoute from './routes/service-tokens';
import freelancerBidsRoute from './routes/freelancer-bids';
import auctionScheduleRoute from './routes/auction-schedule';
import systemSettingsRoute from './routes/system-settings';
import reportRoute from './routes/report';
import automationAgentQueueRoute from './routes/automation-agent-queue';
import auctionReferenceRoute from './routes/auction-reference';
import announcementPopupsRoute from './routes/announcement-popups';
import webPushRoute from './routes/web-push';
import lawitgoProgressRoute from './routes/lawitgo-progress';
import publicCalendarRoute from './routes/public-calendar';
import lawitgoSettlementLedgerRoute from './routes/lawitgo-settlement-ledger';
import lawitgoWinningAdminRoute from './routes/lawitgo-winning-admin';
import videoProductionRequestsRoute from './routes/video-production-requests';
import briefingsRoute from './routes/briefings';
import { mentionDigestsRoute, mentionsRoute } from './routes/external-mentions';
import developerSettingsRoute from './routes/developer-settings';
import { createDriveFileVerifier, verifyPrintToken, runBackupBatch } from './drive-backup-runner';
import { encryptToken, exchangeCodeForTokens, fetchUserEmail, resolveRedirectUri } from './drive-oauth';
import { ALIMTALK_TEMPLATES, sendAlimtalkByTemplate } from './alimtalk';
import { cleanupExpiredArticlePdfs } from './lib/article-pdfs';
import { cleanupNoticePdfObjects } from './lib/notice-pdfs';
import { cleanupOldDocuments } from './lib/document-retention';
import { cleanupBackedUpBriefingMaterials } from './lib/briefing-material-retention';
import {
  EXPENSE_RECEIPT_TEMPLATE_ID,
  cleanupBackedUpExpenseReceipts,
  ensureExpenseReceiptSchema,
  listActiveExpenseReceiptAttachments,
  retryExpenseReceiptR2Cleanup,
} from './lib/expense-receipts';
import { consumeDriveOAuthState, DRIVE_OAUTH_ADMIN_ROLES, verifyDriveOAuthState } from './lib/drive-oauth-state';
import { escapeHtml } from '../shared/html';
import { cleanupExpiredPrintRenderSessions } from './lib/print-render-session';
import { authMiddleware, requireHumanMaster } from './middleware/auth';

const app = new Hono<{ Bindings: Env }>();
const EMBED_PAGES = ['/users', '/accounting', '/payroll', '/alimtalk-logs', '/org'];
const DEV_FRAME_ANCESTORS = ['http://127.0.0.1:5173', 'http://127.0.0.1:5174'];

function uniqueValues(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function allowedFrameAncestors(env: Env): string[] {
  const configured = String((env as any).ALL_FOR_ONE_FRAME_ANCESTORS || '')
    .split(/\s+/)
    .filter(Boolean);
  const dev = env.ENVIRONMENT === 'production' ? [] : DEV_FRAME_ANCESTORS;
  return uniqueValues(["'self'", ...dev, ...configured]);
}

function frameAncestorsCsp(env: Env): string {
  return `frame-ancestors ${allowedFrameAncestors(env).join(' ')};`;
}

function contentSecurityPolicy(env: Env): string {
  const base = [
    "default-src 'self'",
    "script-src 'self' https://accounts.google.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://accounts.google.com https://www.googleapis.com https://*.googleapis.com",
    "frame-src 'self' blob: https://accounts.google.com https://drive.google.com https://auction-planner.kr",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ') + ';';
  return appendFrameAncestorsDirective(base, frameAncestorsCsp(env));
}

function corsAllowedOrigins(c: { env: Env; req: { url: string } }): string[] {
  const configured = String((c.env as any).CORS_ALLOWED_ORIGINS || '').split(/\s+/).filter(Boolean);
  const dev = c.env.ENVIRONMENT === 'production' ? [] : DEV_FRAME_ANCESTORS;
  return uniqueValues([new URL(c.req.url).origin, ...dev, ...configured]);
}

// Google Identity Services 팝업이 window.closed 등을 체크할 수 있도록 COOP 완화
app.use('*', async (c, next) => {
  await next();
  c.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  c.header('Content-Security-Policy', contentSecurityPolicy(c.env));
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (c.env.ENVIRONMENT === 'production') {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  c.header('X-Embed-Allowed-Pages', EMBED_PAGES.join(','));
});

app.use('/api/*', cors({
  origin: (origin, c) => corsAllowedOrigins(c).includes(origin) ? origin : '',
  allowHeaders: ['Content-Type', 'Authorization', 'X-Service-Token', 'X-AFO-Device-Key', 'X-Requested-With', 'X-Source-Page'],
  allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  credentials: true,
}));

app.use('/card/*', cors({
  origin: (origin, c) => corsAllowedOrigins(c).includes(origin) ? origin : '',
  allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  credentials: true,
}));

// Deploying Worker code does not apply D1 migrations automatically. Ensure the
// receipt template and its storage tables exist before the generic template UI
// or document-create endpoint can be reached for the first time.
app.use('/api/*', async (c, next) => {
  const path = c.req.path;
  if (path === '/api/templates' || path.startsWith('/api/templates/')
    || path === '/api/documents' || path.startsWith('/api/documents/')) {
    await ensureExpenseReceiptSchema(c.env.DB);
  }
  await next();
});

// Global error handler - always return JSON
app.onError((err, c) => {
  const requestId = c.req.header('X-Request-Id') || crypto.randomUUID();
  console.error('API Error:', { requestId, path: c.req.path, message: err.message, stack: err.stack });
  c.header('X-Request-Id', requestId);
  return c.json({ error: '서버 오류가 발생했습니다.', request_id: requestId }, 500);
});

// API Routes
app.route('/api/auth', auth);
app.route('/api/teams', teams);
app.route('/api/templates', templates);
app.route('/api/documents', documents);
app.route('/api/signatures', signatures);
app.route('/api/users', users);
app.route('/api/journal', journal);
app.route('/api/leave', leave);
app.route('/api/departments', departmentsRoute);
app.route('/api/branches', branchesRoute);
app.route('/api/org', org);
app.route('/api/alimtalk', alimtalkRoute);
app.route('/api/minutes', minutes);
app.route('/api/commissions', commissions);
app.route('/api/accounting', accounting);
app.route('/api/sales', salesRoute);
app.route('/api/payroll', payrollRoute);
app.route('/api/card', cardRoute);
app.route('/api/analytics', analyticsRoute);
app.route('/api/introduction-views', introductionViewsRoute);
app.route('/api/analytics/comprehensive', comprehensiveRoute);
app.route('/api/my-statistics', myStatisticsRoute);
app.route('/api/cases', casesRoute);
app.route('/api/admin-notes', adminNotesRoute);
app.route('/api/cooperation', cooperationRoute);
app.route('/api/rooms', roomsRoute);
app.route('/api/personal-calendar', personalCalendarRoute);
app.route('/api/drive', driveRoute);
app.route('/api/expense-receipts', expenseReceiptsRoute);
app.route('/api/briefing-materials', briefingMaterialsRoute);
app.route('/api/links', linksRoute);
app.route('/api/approval-alerts', approvalAlertsRoute);
app.route('/api/journal-alerts', journalAlertsRoute);
app.route('/api/service-tokens', serviceTokensRoute);
app.route('/api/freelancer-bids', freelancerBidsRoute);
app.route('/api/auction-schedule', auctionScheduleRoute);
app.route('/api/lawitgo-progress', lawitgoProgressRoute);
app.route('/api/lawitgo/progress', lawitgoProgressRoute);
app.route('/api/public/calendar', publicCalendarRoute);
app.route('/api/lawitgo-settlement-ledger', lawitgoSettlementLedgerRoute);
app.route('/api/lawitgo-winning-admin', lawitgoWinningAdminRoute);
app.route('/api/video-production-requests', videoProductionRequestsRoute);
app.route('/api/briefings', briefingsRoute);
app.route('/api/mentions', mentionsRoute);
app.route('/api/mention-digests', mentionDigestsRoute);
app.route('/api/system', systemSettingsRoute);
app.route('/api/report', reportRoute);
app.route('/api/automation-agent', automationAgentQueueRoute);
app.route('/api/auction-reference', auctionReferenceRoute);
app.route('/api/announcement-popups', announcementPopupsRoute);
app.route('/api/web-push', webPushRoute);
app.route('/api/developer-settings', developerSettingsRoute);

// OAuth 콜백 — Google이 /oauth/drive/callback 으로 redirect (최상위 경로)
app.get('/oauth/drive/callback', async (c) => {
  const code = c.req.query('code');
  const state = c.req.query('state');
  const error = c.req.query('error');
  const db = c.env.DB;
  const clientSecret = (c.env as any).GOOGLE_CLIENT_SECRET as string | undefined;

  const oauthHeaders = {
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  const renderHtml = (html: string) => c.html(html, 200, oauthHeaders);
  const renderPage = (title: string, body: string, color = '#d93025') => renderHtml(`
    <!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
    <body style="font-family: sans-serif; padding: 40px; text-align: center;">
      <h2 style="color:${color};">${escapeHtml(title)}</h2>
      <div style="max-width:600px; margin:0 auto; color:#444; line-height:1.6;">${body}</div>
      <p style="margin-top:24px;"><a href="/archive?drive=1" style="color:#1a73e8;">문서보관함으로 돌아가기</a></p>
    </body></html>
  `);

  if (error) return renderPage('연결 취소됨', `사유: <code>${escapeHtml(error)}</code>`);
  if (!code) return renderPage('연결 실패', '<code>code</code> 파라미터가 없습니다.', '#d93025');
  if (!clientSecret) return renderPage('서버 설정 오류', 'GOOGLE_CLIENT_SECRET이 Worker에 설정되어 있지 않습니다.', '#d93025');

  // state는 서버 비밀키 서명 + D1 일회용 nonce로 서명 위조와 재사용을 모두 차단한다.
  if (!state) return renderPage('state 누락', 'OAuth state가 전달되지 않았습니다. 다시 연결을 시도해 주세요.');
  let oauthUserId = '';
  let oauthNonce = '';
  try {
    const verifiedState = await verifyDriveOAuthState(clientSecret, state);
    oauthUserId = verifiedState.userId;
    oauthNonce = verifiedState.nonce;
  } catch (err: any) {
    return renderPage('state 검증 실패', `
      OAuth state 서명 검증 실패. 토큰이 만료됐거나 변조됐습니다.<br/>
      <small>${escapeHtml((err?.message || err).toString().slice(0, 200))}</small><br/>
      다시 연결을 시도해 주세요.
    `);
  }

  const oauthUser = await db.prepare('SELECT approved, role FROM users WHERE id = ?')
    .bind(oauthUserId).first<{ approved: number; role: string }>();
  if (
    !oauthUser
    || oauthUser.approved !== 1
    || !DRIVE_OAUTH_ADMIN_ROLES.includes(oauthUser.role as typeof DRIVE_OAUTH_ADMIN_ROLES[number])
  ) {
    return renderPage('권한 확인 실패', 'Google Drive를 연결할 수 있는 관리자 권한이 없습니다.');
  }
  if (!await consumeDriveOAuthState(db, oauthUserId, oauthNonce)) {
    return renderPage('state 검증 실패', '이미 사용됐거나 만료된 OAuth 요청입니다. 다시 연결을 시도해 주세요.');
  }

  try {
    const redirectUri = resolveRedirectUri(c.req.raw);
    const tok = await exchangeCodeForTokens(code, clientSecret, redirectUri);
    if (!tok.refresh_token) {
      return renderPage('refresh_token 미발급', `
        Google이 refresh_token을 발급하지 않았습니다. <a href="https://myaccount.google.com/permissions" target="_blank">Google 계정 권한</a>에서 기존 앱 권한을 삭제 후 다시 시도해 주세요.
      `);
    }
    const email = await fetchUserEmail(tok.access_token) || '';
    const { ct, iv } = await encryptToken(tok.refresh_token, clientSecret);

    await db.prepare(`
      UPDATE drive_settings SET
        refresh_token_encrypted = ?, token_iv = ?,
        connected_email = ?, connected_at = datetime('now'),
        auto_enabled = 1, updated_at = datetime('now')
      WHERE id = 'default'
    `).bind(ct, iv, email).run();

    return renderHtml(`
      <!doctype html><html lang="ko"><head><meta charset="utf-8"><title>연결 완료</title>
      <meta http-equiv="refresh" content="2;url=/archive?drive=1"></head>
      <body style="font-family: sans-serif; padding: 40px; text-align: center;">
        <h2 style="color:#188038;">✓ Google Drive 연결 완료</h2>
        <p>연결 계정: <strong>${escapeHtml(email)}</strong></p>
        <p>이제 30분마다 승인 완료 문서가 자동으로 백업됩니다.</p>
        <p><a href="/archive?drive=1" style="color:#1a73e8;">지금 문서보관함으로 이동</a></p>
      </body></html>
    `);
  } catch (err: any) {
    return renderPage('연결 실패', `<pre style="text-align:left;white-space:pre-wrap;">${escapeHtml((err.message || err).toString().slice(0, 800))}</pre>`);
  }
});

// 인쇄 전용 라우트 — Browser Rendering이 PDF 생성 시 navigate
// /print/:docId?token=<printJwt> — 정적 HTML 반환 (SPA가 /print 경로를 렌더링)
// 실제로는 SPA 라우팅으로 처리되므로 여기선 별도 핸들러 불필요
// 토큰 검증은 SPA 측 api.print.render 엔드포인트에서 수행

// /api/print/verify — Browser Rendering이 토큰 유효성 체크용으로 호출 가능
app.get('/api/print/verify', async (c) => {
  const token = c.req.query('token') || '';
  const result = await verifyPrintToken(token, c.env);
  if (!result) return c.json({ valid: false }, 401);
  return c.json({ valid: true, docId: result.docId });
});

// /api/print/data/:docId — print 라우트에서 공개적으로 호출 (printToken 검증)
app.get('/api/print/data/:docId', async (c) => {
  const docId = c.req.param('docId');
  const token = c.req.query('token') || '';
  const verified = await verifyPrintToken(token, c.env);
  if (!verified || verified.docId !== docId) {
    return c.json({ error: 'invalid token' }, 401);
  }
  const db = c.env.DB;
  const doc = await db.prepare(`
    SELECT d.*, u.name as author_name, u.branch as author_branch, u.department as author_department,
      u.position_title as author_position
    FROM documents d LEFT JOIN users u ON u.id = d.author_id WHERE d.id = ?
  `).bind(docId).first<any>();
  if (!doc) return c.json({ error: 'not found' }, 404);
  const sigs = await db.prepare(`
    SELECT s.*, u.name as user_name FROM signatures s
    LEFT JOIN users u ON u.id = s.user_id WHERE s.document_id = ? ORDER BY s.signed_at ASC
  `).bind(docId).all<any>();
  const steps = await db.prepare(`
    SELECT s.*, u.name as approver_name, u.position_title as approver_title, u.role as approver_role
    FROM approval_steps s LEFT JOIN users u ON u.id = s.approver_id
    WHERE s.document_id = ? ORDER BY s.step_order
  `).bind(docId).all<any>();
  let expenseReceiptAttachments: Array<{
    id: string;
    file_name: string;
    file_type: string;
    file_size: number;
    sort_order: number;
  }> = [];
  let expenseReceiptApprovalAction: Record<string, unknown> | null = null;
  if (doc.template_id === EXPENSE_RECEIPT_TEMPLATE_ID) {
    await ensureExpenseReceiptSchema(db);
    expenseReceiptAttachments = (await listActiveExpenseReceiptAttachments(db, docId)).map((attachment) => ({
      id: attachment.id,
      file_name: attachment.file_name,
      file_type: attachment.file_type,
      file_size: attachment.file_size,
      sort_order: attachment.sort_order,
    }));
    expenseReceiptApprovalAction = await db.prepare(`SELECT action,
        actual_actor_id AS actor_id, actual_actor_name AS actor_name, actual_actor_role AS actor_role,
        comment, created_at
      FROM expense_receipt_approval_actions WHERE document_id=?
      ORDER BY created_at DESC LIMIT 1`).bind(docId).first<Record<string, unknown>>().catch(() => null);
  }
  return c.json({
    document: doc,
    signatures: sigs.results || [],
    approval_steps: steps.results || [],
    expense_receipt_attachments: expenseReceiptAttachments,
    expense_receipt_approval_action: expenseReceiptApprovalAction,
  });
});

// Browser Rendering 전용 영수증 원본. 같은 문서의 살아 있는 render-session만 허용한다.
app.get('/api/print/expense-receipts/:docId/attachments/:attachmentId', async (c) => {
  const docId = c.req.param('docId');
  const verified = await verifyPrintToken(c.req.query('token') || '', c.env);
  if (!verified || verified.docId !== docId) return c.json({ error: 'invalid token' }, 401);
  await ensureExpenseReceiptSchema(c.env.DB);
  const attachment = await c.env.DB.prepare(`SELECT object_key, file_type
    FROM expense_receipt_attachments
    WHERE id=? AND document_id=? AND deleted_at IS NULL AND purged_at IS NULL AND object_key IS NOT NULL`)
    .bind(c.req.param('attachmentId'), docId).first<{ object_key: string; file_type: string }>();
  if (!attachment) return c.json({ error: 'receipt attachment not found' }, 404);
  const object = await c.env.ARTICLE_BUCKET.get(attachment.object_key);
  if (!object?.body) return c.json({ error: 'receipt object not found' }, 404);
  return new Response(object.body, { headers: {
    'Content-Type': attachment.file_type,
    'Content-Length': String(object.size),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  } });
});

// Health check
app.route('/card', businessCardsRoute);
app.get('/api/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

app.get('/api/embed/config', (c) => c.json({
  allowed: allowedFrameAncestors(c.env).length > 1,
  frame_ancestors: allowedFrameAncestors(c.env),
  pages: EMBED_PAGES,
  auth: {
    html_pages: 'user_jwt_required',
    service_token: 'api_only',
    cookie_required: false,
  },
}));

// Slack 총무 체크리스트 테스트 발송. SLACK_ACCOUNTING_TEST_TOKEN secret과 query token이 일치해야 실행된다.
app.post('/api/_test-slack-sales-proxy', authMiddleware, requireHumanMaster(), async c => {
  const requestId = crypto.randomUUID();
  const { sendSalesProxySlackTest } = await import('./lib/sales-proxy-slack');
  return c.json(await sendSalesProxySlackTest(c.env as any, requestId));
});

app.post('/api/_test-slack-accounting-checklist', authMiddleware, requireHumanMaster(), async (c) => {
  const {
    accountingSlackSlotForManual,
    sendAccountingSlackChecklist,
  } = await import('./lib/accounting-slack-checklist');
  const slot = c.req.query('slot');
  const force = c.req.query('force') === '1';
  const manualSlot = slot === 'am' || slot === 'pm'
    ? accountingSlackSlotForManual(slot)
    : null;
  const runLabel = c.req.query('label') || manualSlot?.runLabel || '수동 발송';
  const runKey = c.req.query('runKey') || manualSlot?.runKey;
  const result = await sendAccountingSlackChecklist(c.env as any, runLabel, {
    runKey,
    skipSuccessfulGroups: !force,
  });
  return c.json({ success: true, ...result });
});

app.post('/api/_test-slack-room-reservation', authMiddleware, requireHumanMaster(), async (c) => {
  try {
    const { sendRoomReservationSlackTest } = await import('./lib/room-reservation-slack');
    const result = await sendRoomReservationSlackTest(c.env as any);
    return c.json({ success: true, ...result });
  } catch (err: any) {
    return c.json({ success: false, error: err?.message || String(err) }, 500);
  }
});

// 법률지원/명도견적 알림톡 수동 재발송. ALIMTALK_MANUAL_TOKEN secret과 query token이 일치해야 실행된다.
app.post('/api/_manual-community-alimtalk-resend', authMiddleware, requireHumanMaster(), async (c) => {
  const db = c.env.DB;
  const noteId = c.req.query('note_id') || '';
  const category = c.req.query('category') || 'legal_support';
  const force = c.req.query('force') !== '0';
  const note = noteId
    ? await db.prepare(`
        SELECT n.id, n.title, n.category, n.legal_subcategory, n.court, n.case_number,
          n.author_id, n.author_name, n.is_anonymous, n.created_at
        FROM admin_notes n
        WHERE n.id = ?
      `).bind(noteId).first<any>()
    : await db.prepare(`
        SELECT n.id, n.title, n.category, n.legal_subcategory, n.court, n.case_number,
          n.author_id, n.author_name, n.is_anonymous, n.created_at
        FROM admin_notes n
        WHERE COALESCE(n.category, 'community') = ?
        ORDER BY n.created_at DESC
        LIMIT 1
      `).bind(category).first<any>();
  if (!note) return c.json({ error: '재발송할 게시글이 없습니다.', category, note_id: noteId || null }, 404);

  const { sendCommunityNoteCreatedAlimtalk } = await import('./lib/community-alimtalk');
  const result = await sendCommunityNoteCreatedAlimtalk(c.env as any, db, note, { force });
  return c.json({ success: true, note_id: note.id, category: note.category, ...result });
});

// 알림톡 최종 도착 상태 수동 갱신. ALIMTALK_MANUAL_TOKEN secret과 query token이 일치해야 실행된다.
app.post('/api/_manual-alimtalk-refresh-status', authMiddleware, requireHumanMaster(), async (c) => {
  const limit = Math.min(parseInt(c.req.query('limit') || '50', 10) || 50, 200);
  const { refreshRecentAlimtalkDeliveryStatuses } = await import('./alimtalk');
  const result = await refreshRecentAlimtalkDeliveryStatuses(c.env as any, c.env.DB, limit);
  return c.json({ success: true, ...result });
});

// NCP에 실제 등록된 알림톡 템플릿 조회. 템플릿 코드 불일치 진단용.
app.get('/api/_manual-alimtalk-templates', authMiddleware, requireHumanMaster(), async (c) => {
  const code = c.req.query('code') || undefined;
  const { listAlimtalkTemplates } = await import('./alimtalk');
  const templates = await listAlimtalkTemplates(c.env as any, code);
  return c.json({ success: true, templates });
});

// 모든 알림톡 템플릿 실발송 점검 — 활성 사람 마스터만 허용한다.
app.post('/api/_test-alimtalk-all', authMiddleware, requireHumanMaster(), async (c) => {
  const targetPhone = String(c.req.query('phone') || '').replace(/\D/g, '');
  if (!/^01\d{8,9}$/.test(targetPhone)) {
    return c.json({ error: '테스트 수신 전화번호를 명시해주세요.' }, 400);
  }

  const LINK = 'https://my-docs.kr/dashboard';
  const sampleVars: Record<string, Record<string, string>> = {
    SIGNUP_VERIFY: { verify_code: '123456' },
    DOC_SUBMITTED: { author_name: '홍길동', doc_title: '외근 보고서', department: '경매사업부1팀', submit_date: '2026-04-17', link: LINK },
    EXPENSE_RECEIPT_SUBMITTED: {
      applicant_name: '홍길동',
      doc_title: '영수증 첨부 지출결의서',
      branch: '의정부본사',
      department: '경영지원팀',
      receipt_count: '2',
      submit_date: '2026-04-17',
      link: LINK,
    },
    EXPENSE_RECEIPT_APPROVED: { approve_date: '2026-04-17', link: LINK },
    EXPENSE_RECEIPT_REJECTED: { reject_date: '2026-04-17', link: LINK },
    DOC_STEP_APPROVED: { approver_name: '팀장', doc_title: '외근 보고서', author_name: '홍길동', department: '경매사업부1팀', link: LINK },
    DOC_FINAL_APPROVED: { doc_title: '외근 보고서', approver_name: '대표이사', approve_date: '2026-04-17' },
    DOC_REJECTED: { doc_title: '외근 보고서', rejector_name: '팀장', reject_reason: '재제출 요망', link: LINK },
    SIGNUP_APPROVED: { user_name: '홍길동', branch: '의정부', department: '경매사업부1팀', position_title: '사원' },
    MINUTES_SHARED: { author_name: '홍길동', title: '월간 정기 회의록', date: '2026-04-17', link: LINK },
    DEPOSIT_CLAIM: { claimer_name: '홍길동', depositor: '김철수', amount: '1,100,000', deposit_date: '2026-04-17', branch: '의정부', link: LINK },
    LEAVE_REQUEST: { user_name: '홍길동', leave_type: '연차', start_date: '2026-04-20', end_date: '2026-04-20', branch: '의정부', link: LINK },
    LEAVE_APPROVED: { user_name: '홍길동', status: '승인', leave_type: '연차', start_date: '2026-04-20', end_date: '2026-04-20', approver_name: '팀장', link: LINK },
    REFUND_NOTICE: { consultant_name: '홍길동', client_name: '김철수', amount: '1,100,000', branch: '의정부', link: LINK },
    PW_RESET: { verify_code: '654321' },
    SALARY: { user_name: '홍길동', period: '2026년 3월', final_pay: '3,500,000', pay_type: '급여제', link: LINK },
    ACCOUNTING_CONFIRMED: { consultant_name: '홍길동', depositor: '김철수', amount: '1,100,000', confirm_date: '2026-04-17', link: LINK },
  };

  const results: { key: string; code: string; ok: boolean; error?: string }[] = [];
  for (const key of Object.keys(ALIMTALK_TEMPLATES) as (keyof typeof ALIMTALK_TEMPLATES)[]) {
    try {
      const r = await sendAlimtalkByTemplate(
        c.env as unknown as Record<string, unknown>,
        key,
        sampleVars[key] || {},
        [targetPhone],
      );
      results.push({ key, code: ALIMTALK_TEMPLATES[key].code, ok: !!r });
    } catch (err: any) {
      results.push({ key, code: ALIMTALK_TEMPLATES[key].code, ok: false, error: err.message });
    }
  }
  return c.json({ phone: targetPhone, total: results.length, sent: results.filter(r => r.ok).length, results });
});

// Cron 분기:
//   */30 * * * *  → Drive 백업 (5건씩, browser 재사용)
//   0 15 * * *    → 매일 자정 KST: 종합분석 통계 일일 갱신
//   30 15 1 * *   → 매월 1일 00:30 KST: 종합분석 통계 월간 확정 + sales_evaluations 자동 생성
// Slack checklist cron uses UTC: 00:00/06:00 = 09:00/15:00 KST.
async function scheduled(event: ScheduledEvent, env: any, ctx: ExecutionContext) {
  const cron = event.cron;
  if (cron === '*/30 * * * *') {
    const scheduledAt = new Date((event as any).scheduledTime || Date.now());
    if (scheduledAt.getUTCMinutes() === 0 && [0, 3, 6, 9].includes(scheduledAt.getUTCHours())) {
      ctx.waitUntil(import('./lib/lawitgo-progress-cache').then(({ pullLawitgoProgressCache }) =>
        pullLawitgoProgressCache(env).then(
          (r) => console.log('[cron lawitgo-progress-cache] done', r),
          (err) => console.error('[cron lawitgo-progress-cache] error', err),
        ),
      ));
      ctx.waitUntil(import('./lib/lawitgo-winning-delivery').then(({ runLawitgoWinningDelivery }) =>
        runLawitgoWinningDelivery(env, scheduledAt).then(
          (r) => console.log('[cron lawitgo-winning-delivery] done', r),
          (err) => console.error('[cron lawitgo-winning-delivery] error', err),
        ),
      ));
    }
    ctx.waitUntil(runBackupBatch(env, { triggered_by: 'cron', limit: 5 }).then(
      (r) => console.log('[cron drive] done', r),
      (err) => console.error('[cron drive] error', err),
    ));
    ctx.waitUntil(import('./lib/sales-proxy-slack').then(({ sendDueSalesProxySlack }) =>
      sendDueSalesProxySlack(env, scheduledAt).then(
        r => { if (r.sent || r.skipped) console.log('[cron sales-proxy-slack]', r); },
        () => console.error('[cron sales-proxy-slack] failed'),
      ),
    ));
    ctx.waitUntil(import('./lib/accounting-slack-checklist').then(({ sendDueAccountingSlackChecklist }) =>
      sendDueAccountingSlackChecklist(env, new Date((event as any).scheduledTime || Date.now())).then(
        (r) => { if (r.due) console.log('[cron slack-accounting-checklist] done', r); },
        (err) => console.error('[cron slack-accounting-checklist] error', err),
      ),
    ));
    ctx.waitUntil(import('./alimtalk').then(({ refreshRecentAlimtalkDeliveryStatuses }) =>
      refreshRecentAlimtalkDeliveryStatuses(env, env.DB, 50).then(
        (r) => { if (r.checked > 0) console.log('[cron alimtalk-status] done', r); },
        (err) => console.error('[cron alimtalk-status] error', err),
      ),
    ));
    // 승인 대기 알림톡 순차 발송
    // 1) reconcile: submitted 문서 중 alert 행이 없는 것을 찾아 보강 (즉시 INSERT 실패한 케이스 자동복구)
    // 2) dispatch: notification_sent=0 인 alert를 NCP로 발송
    ctx.waitUntil((async () => {
      try {
        const { reconcileSubmittedDocs } = await import('./lib/approval-alerts-reconciler');
        const rec = await reconcileSubmittedDocs(env);
        if (rec.scanned > 0) console.log('[cron alert-reconcile] done', rec);
      } catch (err) {
        console.error('[cron alert-reconcile] error', err);
      }
      try {
        const { dispatchApprovalAlerts } = await import('./lib/approval-alerts-dispatcher');
        const r = await dispatchApprovalAlerts(env);
        console.log('[cron approval-alerts] done', r);
      } catch (err) {
        console.error('[cron approval-alerts] error', err);
      }
    })());
    ctx.waitUntil(import('./lib/auction-bid-result-reminders').then(({ runAuctionBidResultReminders }) =>
      runAuctionBidResultReminders(env, new Date((event as any).scheduledTime || Date.now())).then(
        (r) => { if (r.reminders > 0) console.log('[cron auction-bid-result-reminders] done', r); },
        (err) => console.error('[cron auction-bid-result-reminders] error', err),
      ),
    ));
    ctx.waitUntil(import('./lib/auction-schedule-auto-cancellation').then(({ runAuctionScheduleAutoCancellation }) =>
      runAuctionScheduleAutoCancellation(env, scheduledAt).then(
        (r) => { if (r.cancelled > 0) console.log('[cron auction-schedule-auto-cancellation] done', r); },
        (err) => console.error('[cron auction-schedule-auto-cancellation] error', err),
      ),
    ));
  } else if (cron === '30 0 * * 1-5') {
    ctx.waitUntil(import('./lib/web-push-setup-reminders').then(({ runWebPushSetupReminders }) =>
      runWebPushSetupReminders(env, new Date((event as any).scheduledTime || Date.now())).then(
        (r) => console.log('[cron web-push-setup-reminders] done', r),
        (err) => console.error('[cron web-push-setup-reminders] error', err),
      ),
    ));
  } else if (cron === '0 0,6 * * 1-5') {
    ctx.waitUntil(import('./lib/accounting-slack-checklist').then(({ accountingSlackSlotForTime, sendAccountingSlackChecklist }) => {
      const slot = accountingSlackSlotForTime(new Date((event as any).scheduledTime || Date.now()));
      const runLabel = slot?.runLabel || (new Date().getUTCHours() === 0 ? '오전 9시' : '오후 3시');
      return sendAccountingSlackChecklist(env, runLabel, {
        runKey: slot?.runKey,
        skipSuccessfulGroups: true,
      }).then(
        (r) => console.log('[cron slack-accounting-checklist] done', r),
        (err) => console.error('[cron slack-accounting-checklist] error', err),
      );
    }));
  } else if (cron === '0 15 * * *') {
    ctx.waitUntil(import('./analytics-cron').then(({ runDailyAggregation }) =>
      runDailyAggregation(env).then(
        (r) => console.log('[cron analytics-daily] done', r),
        (err) => console.error('[cron analytics-daily] error', err),
      ),
    ));
    ctx.waitUntil(lockPaidPayrollSaves(env.DB).then(
      (r) => { if (r.locked > 0) console.log('[cron payroll-lock] done', r); },
      (err) => console.error('[cron payroll-lock] error', err),
    ));
    ctx.waitUntil(cleanupExpiredArticlePdfs(env, 100).then(
      (r) => { if (r.scanned > 0 || r.failed > 0) console.log('[cron article-pdf-cleanup] done', r); },
      (err) => console.error('[cron article-pdf-cleanup] error', err),
    ));
    ctx.waitUntil(cleanupNoticePdfObjects(env, 100).then(
      (r) => { if (r.scanned > 0 || r.failed > 0) console.log('[cron notice-pdf-cleanup] done', r); },
      (err) => console.error('[cron notice-pdf-cleanup] error', err),
    ));
    ctx.waitUntil(cleanupOldDocuments(env.DB, { dryRun: false }).then(
      (r) => { if (r.documents > 0 || r.orphan_drive_backup_logs > 0) console.log('[cron document-retention] done', r); },
      (err) => console.error('[cron document-retention] error', err),
    ));
    ctx.waitUntil(cleanupBackedUpBriefingMaterials(env, 100).then(
      (r) => { if (r.archived > 0) console.log('[cron briefing-material-retention] done', r); },
      (err) => console.error('[cron briefing-material-retention] error', err),
    ));
    ctx.waitUntil(createDriveFileVerifier(env)
      .then((verifyDriveFile) => cleanupBackedUpExpenseReceipts(env, 100, verifyDriveFile))
      .then(
        (r) => {
          if (r.purged_documents > 0 || r.drive_unverified > 0 || r.failed_documents > 0) {
            console.log('[cron expense-receipt-retention] done', r);
          }
        },
        (err) => console.error('[cron expense-receipt-retention] Drive verification unavailable; site originals retained', err),
      ));
    ctx.waitUntil(cleanupExpiredPrintRenderSessions(env.DB).then(
      (deleted) => { if (deleted > 0) console.log('[cron print-render-session-cleanup] done', { deleted }); },
      (err) => console.error('[cron print-render-session-cleanup] error', err),
    ));
    ctx.waitUntil(retryExpenseReceiptR2Cleanup(env, 100).then(
      (r) => { if (r.scanned > 0) console.log('[cron expense-receipt-r2-cleanup] done', r); },
      (err) => console.error('[cron expense-receipt-r2-cleanup] error', err),
    ));
  } else if (cron === '30 15 1 * *') {
    ctx.waitUntil(import('./analytics-cron').then(({ runMonthlyAggregation }) =>
      runMonthlyAggregation(env).then(
        (r) => console.log('[cron analytics-monthly] done', r),
        (err) => console.error('[cron analytics-monthly] error', err),
      ),
    ));
    ctx.waitUntil(import('./lib/external-mention-monthly').then(({ runPreviousMonthMentionAggregation }) =>
      runPreviousMonthMentionAggregation(env, new Date(event.scheduledTime)).then(
        (r) => console.log('[cron mention-monthly] done', { month: r.month, mentions: r.stats.unique_mentions }),
        (err) => console.error('[cron mention-monthly] error', err),
      ),
    ));
  } else if (cron === '45 15 1 * *') {
    // 매월 1일 00:45 KST: 전월이 짝수월이면 안건 수당(구 명도성과금) 매출 자동 INSERT
    const nowKst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const prevMonth = nowKst.getUTCMonth(); // 0=1월. 5월 1일 KST면 0-base 4=5월 → prev=3=4월
    // 1일 00:45 KST 시점에선 이미 다음달 1일이므로, "방금 끝난 달" = (현재 - 1달)
    const refDate = new Date(nowKst);
    refDate.setUTCDate(0); // 어제 = 전월 말일
    const py = refDate.getUTCFullYear();
    const pm = refDate.getUTCMonth() + 1; // 1-12
    void prevMonth;
    if (pm % 2 === 0) {
      const m1 = pm - 1;
      const period = `${py}-${String(m1).padStart(2, '0')}_${String(pm).padStart(2, '0')}`;
      ctx.waitUntil(import('./routes/cases').then(({ finalizeCaseAllowance }) =>
        finalizeCaseAllowance(env, period).then(
          (r) => console.log('[cron case-allowance] done', r),
          (err) => console.error('[cron case-allowance] error', err),
        ),
      ));
    } else {
      console.log('[cron case-allowance] skipped (전월이 홀수월)');
    }
  } else {
    console.warn('[scheduled] unknown cron pattern', cron);
  }
}

export default {
  fetch: app.fetch,
  scheduled,
};
