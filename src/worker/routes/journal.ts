import { Hono } from 'hono';
import type { AuthEnv } from '../types';
import { authMiddleware, requireRole } from '../middleware/auth';
import { recheckAlertsForJournalEntry, recheckAlertsAfterEntryDelete } from '../lib/journal-alerts';
import { deleteBidAnalysisForJournal, upsertBidAnalysisFromJournal } from '../lib/bid-analysis';
import { isHeadOfficeBranch, sameBranchName } from '../lib/branchAliases';
import { getAdminVisibleBranches } from '../lib/branch-approval-overrides';
import { isNonWorkingDate, previousWorkDate } from '../../shared/work-calendar';
import { loadSystemHolidayDates } from '../lib/system-holidays';
import { canViewSuggestedBidPrice, redactSuggestedBidPrice } from '../../shared/auction-schedule';
import { canDismissDashboardAlertItems } from '../../shared/dashboard-alert-dismiss';
import { DUPLICATE_INSPECTIONS_QUERY } from '../lib/duplicate-inspections';
import { shouldHideMasterAccount } from '../../shared/sensitive-user-visibility';

function fmtDate(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

async function getKSTToday(db: D1Database): Promise<string> {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const dateText = fmtDate(kst);
  const extraHolidays = await loadSystemHolidayDates(db, [String(kst.getUTCFullYear())], 'journal');
  return isNonWorkingDate(dateText, extraHolidays) ? previousWorkDate(dateText, extraHolidays) : dateText;
}

interface JournalEntry {
  id: string;
  user_id: string;
  target_date: string;
  activity_type: string;
  activity_subtype: string;
  data: string;
  completed: number;
  fail_reason: string;
  branch: string;
  department: string;
  created_at: string;
  updated_at: string;
}

interface JournalAssignee {
  id: string;
  role: string;
  branch: string;
  department: string;
  approved: number;
}

const journal = new Hono<AuthEnv>();
journal.use('*', authMiddleware);
journal.use('*', async (c, next) => {
  const user = c.get('user');
  if (user.login_type === 'freelancer' && user.role !== 'master') {
    const supervisorMemberLookup = user.role === 'manager' && c.req.path.endsWith('/members');
    if (!supervisorMemberLookup) {
      return c.json({ error: '프리랜서는 컨설턴트 일지·근태 기능을 사용할 수 없습니다.' }, 403);
    }
  }
  await next();
});

const canManageJournalAssignees = (role: string) => ['master', 'ceo', 'cc_ref', 'admin'].includes(role);
const FIELD_ACTIVITY_TYPES = new Set(['입찰', '미팅', '임장']);

journal.get('/holidays', async (c) => {
  const year = String(c.req.query('year') || new Date(Date.now() + 9 * 60 * 60 * 1000).getUTCFullYear()).slice(0, 4);
  const holidays = await loadSystemHolidayDates(c.env.DB, [year], 'journal');
  return c.json({ holidays: [...holidays].sort().map((holiday_date) => ({ holiday_date })) });
});

async function getJournalAssignee(db: D1Database, userId: string) {
  return db.prepare('SELECT id, role, branch, department, approved FROM users WHERE id = ?')
    .bind(userId)
    .first<JournalAssignee>();
}

async function canUseAssignee(db: D1Database, currentUser: { role: string; branch: string; sub: string }, assignee: JournalAssignee) {
  if (assignee.approved !== 1 || assignee.role === 'master') return false;
  if (assignee.id === currentUser.sub) return true;
  if (!canManageJournalAssignees(currentUser.role)) return false;
  if (currentUser.role === 'admin') {
    const branches = await getAdminVisibleBranches(db, currentUser);
    return branches.some((branch) => sameBranchName(assignee.branch, branch));
  }
  return true;
}

function normalizeJournalData(activityType: string, data: Record<string, unknown>): Record<string, unknown> {
  const isFieldType = FIELD_ACTIVITY_TYPES.has(activityType);
  const isExcluded = !!data.companion || !!data.bidProxy || !!data.internalMeeting;
  return {
    ...data,
    fieldCheckIn: isFieldType && !isExcluded && data.timeFrom === '09:00',
    fieldCheckOut: isFieldType && !isExcluded && data.timeTo === '18:00',
  };
}

function parseJournalData(data: string): Record<string, unknown> {
  try {
    return JSON.parse(data || '{}');
  } catch {
    return {};
  }
}

function redactSuggestedPrice<T extends { activity_type?: string; data?: string }>(entry: T, canView: boolean): T {
  if (!entry.data) return entry;
  const data = parseJournalData(entry.data);
  const redacted = redactSuggestedBidPrice(String(entry.activity_type || ''), data, canView);
  return redacted === data ? entry : { ...entry, data: JSON.stringify(redacted) };
}

function preserveSuggestedPriceForRestrictedUpdate(entry: JournalEntry, nextData: Record<string, unknown>, canView: boolean): Record<string, unknown> {
  if (canView || entry.activity_type !== '입찰') return nextData;
  const existingData = parseJournalData(entry.data);
  if (!Object.prototype.hasOwnProperty.call(existingData, 'suggestedPrice')) return nextData;
  return { ...nextData, suggestedPrice: existingData.suggestedPrice };
}

function mergeBidFieldOnlyData(entry: JournalEntry, data: Record<string, unknown> | undefined): Record<string, unknown> {
  const existingData = parseJournalData(entry.data);
  const nextData = data || {};
  return {
    ...existingData,
    ...(Object.prototype.hasOwnProperty.call(nextData, 'bidPrice') ? { bidPrice: nextData.bidPrice } : {}),
    ...(Object.prototype.hasOwnProperty.call(nextData, 'winPrice') ? { winPrice: nextData.winPrice } : {}),
    ...(Object.prototype.hasOwnProperty.call(nextData, 'bidWon') ? { bidWon: nextData.bidWon } : {}),
    ...(Object.prototype.hasOwnProperty.call(nextData, 'bidCancelled') ? { bidCancelled: nextData.bidCancelled } : {}),
    ...(Object.prototype.hasOwnProperty.call(nextData, 'deviationReason') ? { deviationReason: nextData.deviationReason } : {}),
  };
}

// GET /api/journal?date=2026-03-30&range=all
journal.get('/', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const date = c.req.query('date');
  const range = c.req.query('range');
  const from = c.req.query('from');
  const to = c.req.query('to');

  let query = 'SELECT j.*, u.name as user_name, u.role as user_role, u.login_type as user_login_type FROM journal_entries j LEFT JOIN users u ON j.user_id = u.id';
  const conditions: string[] = [];
  const params: string[] = [];

  if (shouldHideMasterAccount(user)) {
    conditions.push("(u.role IS NULL OR u.role != 'master')");
  }

  // Permission filter: member는 같은 지사 전체 일지 열람 가능
  if (user.role === 'member') {
    conditions.push('j.branch = ?');
    params.push(user.branch);
  } else if (user.role === 'manager') {
    conditions.push('j.branch = ?');
    params.push(user.branch);
  } else if (user.role === 'admin' && isHeadOfficeBranch(user.branch)) {
    // 의정부 관리자: 전체 열람
  } else if (user.role === 'admin') {
    const allBranches = await getAdminVisibleBranches(db, user);
    const placeholders = allBranches.map(() => '?').join(',');
    conditions.push(`j.branch IN (${placeholders})`);
    params.push(...allBranches);
  } else if (['support', 'accountant', 'accountant_asst', 'director'].includes(user.role)) {
    conditions.push('j.user_id = ?');
    params.push(user.sub);
  }

  if (date) {
    conditions.push('j.target_date = ?');
    params.push(date);
  } else if (from || to) {
    if (from) {
      conditions.push('j.target_date >= ?');
      params.push(from);
    }
    if (to) {
      conditions.push('j.target_date <= ?');
      params.push(to);
    }
  } else if (range === 'today') {
    conditions.push("j.target_date = date('now')");
  } else if (range === 'week') {
    conditions.push("j.target_date >= date('now', '-7 days')");
  } else if (range === 'month') {
    conditions.push("j.target_date >= date('now', '-30 days')");
  }

  if (conditions.length > 0) query += ' WHERE ' + conditions.join(' AND ');
  query += ' ORDER BY j.target_date DESC, j.created_at DESC';

  const stmt = db.prepare(query);
  const result = params.length > 0 ? await stmt.bind(...params).all() : await stmt.all();
  const entries = (result.results || []).map((entry: any) => redactSuggestedPrice(entry, canViewSuggestedBidPrice(user.role)));
  return c.json({ entries });
});

// GET /api/journal/members - 권한 범위 내 전체 사용자 목록 (팀/지사별)
journal.get('/members', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;

  let query = "SELECT id, name, role, branch, department, position_title, login_type FROM users WHERE approved = 1 AND role != 'master'";
  const params: string[] = [];

  if (user.role === 'member') {
    query += ' AND branch = ?';
    params.push(user.branch);
  } else if (user.role === 'manager') {
    query += ' AND branch = ?';
    params.push(user.branch);
  } else if (user.role === 'admin' && isHeadOfficeBranch(user.branch)) {
    // 의정부 관리자: 전체 열람
  } else if (user.role === 'admin') {
    const allBranches = await getAdminVisibleBranches(db, user);
    const placeholders = allBranches.map(() => '?').join(',');
    query += ` AND branch IN (${placeholders})`;
    params.push(...allBranches);
  }

  query += " ORDER BY branch, department, CASE role WHEN 'master' THEN 1 WHEN 'ceo' THEN 2 WHEN 'cc_ref' THEN 2 WHEN 'admin' THEN 3 WHEN 'manager' THEN 4 WHEN 'member' THEN 5 END, name";
  const stmt = db.prepare(query);
  const result = params.length > 0 ? await stmt.bind(...params).all() : await stmt.all();
  return c.json({ members: result.results });
});

// POST /api/journal
journal.post('/', async (c) => {
  const user = c.get('user');
  const body = await c.req.json<{
    target_date: string;
    activity_type: string;
    activity_subtype?: string;
    data: Record<string, unknown>;
    user_id?: string;
  }>();

  if (!body.target_date || !body.activity_type) {
    return c.json({ error: '날짜와 활동 유형은 필수입니다.' }, 400);
  }
  if (body.activity_type === '입찰' && !String(body.data?.propertyType || '').trim()) {
    return c.json({ error: '물건종류를 선택하세요.' }, 400);
  }

  const db = c.env.DB;
  const today = await getKSTToday(db);
  // 과거 날짜 등록 불가 (master/ceo/cc_ref 제외)
  if (body.target_date < today && !canManageJournalAssignees(user.role)) {
    return c.json({ error: '과거 날짜에는 일정을 등록할 수 없습니다.' }, 400);
  }
  // 오늘 일정은 18시 이후 등록 불가 (ceo/cc_ref/master 제외)
  if (body.target_date === today && !canManageJournalAssignees(user.role)) {
    const hour = new Date(Date.now() + 9 * 60 * 60 * 1000).getUTCHours();
    if (hour >= 18) {
      return c.json({ error: '오늘 일정은 18시 이후 등록할 수 없습니다.' }, 400);
    }
  }

  const id = crypto.randomUUID();
  const assigneeId = body.user_id || user.sub;
  const assignee = assigneeId === user.sub
    ? { id: user.sub, role: user.role, branch: user.branch, department: user.department, approved: 1 }
    : await getJournalAssignee(db, assigneeId);

  if (!assignee || !(await canUseAssignee(db, user, assignee))) {
    return c.json({ error: '담당자를 선택할 권한이 없습니다.' }, 403);
  }

  await db.prepare(
    'INSERT INTO journal_entries (id, user_id, target_date, activity_type, activity_subtype, data, branch, department) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, assignee.id, body.target_date, body.activity_type, body.activity_subtype || '', JSON.stringify(normalizeJournalData(body.activity_type, body.data || {})), assignee.branch, assignee.department).run();

  // 영속 알림 재계산 (개인/입찰/출장/일정공백)
  if (body.activity_type === '입찰') {
    const inserted = await db.prepare(`
      SELECT j.*, u.name as user_name
      FROM journal_entries j
      LEFT JOIN users u ON u.id = j.user_id
      WHERE j.id = ?
    `).bind(id).first<any>();
    if (inserted) await upsertBidAnalysisFromJournal(db, inserted).catch((err) => console.error('[bid analysis sync on insert]', err));
  }

  await recheckAlertsForJournalEntry(db, id).catch((err) => console.error('[recheckAlerts on insert]', err));

  return c.json({ entry: { id, target_date: body.target_date, activity_type: body.activity_type } }, 201);
});

// PUT /api/journal/:id
journal.put('/:id', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const entry = await db.prepare('SELECT * FROM journal_entries WHERE id = ?').bind(id).first<JournalEntry>();
  if (!entry) return c.json({ error: '일지를 찾을 수 없습니다.' }, 404);
  let canEditAssignedEntry = canManageJournalAssignees(user.role);
  if (canEditAssignedEntry && user.role === 'admin') {
    const branches = await getAdminVisibleBranches(db, user);
    canEditAssignedEntry = branches.some((branch) => sameBranchName(entry.branch, branch));
  }
  if (entry.user_id !== user.sub && !canEditAssignedEntry) return c.json({ error: '권한이 없습니다.' }, 403);

  const today = await getKSTToday(db);
  const isTopRole = ['master', 'ceo', 'cc_ref'].includes(user.role);
  const isAdminPlus = ['master', 'ceo', 'cc_ref', 'admin'].includes(user.role);
  const isBidEntry = entry.activity_type === '입찰';

  const body = await c.req.json<{
    activity_subtype?: string; data?: Record<string, unknown>; completed?: number; fail_reason?: string;
    bid_field_only?: boolean; // 낙찰가/입찰가만 수정하는 경우
    user_id?: string;
  }>();

  const isRestrictedBidFieldUpdate = !isAdminPlus && isBidEntry && body.bid_field_only === true
    && (entry.target_date < today || (entry.target_date === today && new Date(Date.now() + 9 * 60 * 60 * 1000).getUTCHours() >= 18));

  // 시간 제한 체크 (admin 이상은 모든 날짜 수정 가능)
  if (!isTopRole && !isAdminPlus) {
    if (entry.target_date < today) {
      // 과거 일지: 입찰의 낙찰가/입찰가만 허용
      if (isBidEntry && body.bid_field_only) {
        // 허용: 입찰 필드만 수정
      } else {
        return c.json({ error: '지난 일정은 수정할 수 없습니다.' }, 400);
      }
    } else if (entry.target_date === today) {
      const hour = new Date(Date.now() + 9 * 60 * 60 * 1000).getUTCHours();
      if (hour >= 18) {
        // 오늘 18시 이후: 입찰 낙찰가/입찰가만 허용
        if (isBidEntry && body.bid_field_only) {
          // 허용
        } else {
          return c.json({ error: '오늘 일정은 18시 이후 수정할 수 없습니다.' }, 400);
        }
      }
    }
    // 내일 일지: 언제든 수정 가능 (제한 없음)
  }

  let assignee: JournalAssignee | null = null;
  if (body.user_id && body.user_id !== entry.user_id) {
    if (isRestrictedBidFieldUpdate) {
      return c.json({ error: '지난 일정에서는 담당자를 변경할 수 없습니다.' }, 400);
    }
    assignee = await getJournalAssignee(db, body.user_id);
    if (!assignee || !(await canUseAssignee(db, user, assignee))) {
      return c.json({ error: '담당자를 변경할 권한이 없습니다.' }, 403);
    }
  }

  const normalizedData = normalizeJournalData(
    entry.activity_type,
    isRestrictedBidFieldUpdate
      ? mergeBidFieldOnlyData(entry, body.data)
      : body.data || parseJournalData(entry.data),
  );
  const nextData = preserveSuggestedPriceForRestrictedUpdate(entry, normalizedData, canViewSuggestedBidPrice(user.role));

  await db.prepare(
    "UPDATE journal_entries SET user_id = ?, activity_subtype = ?, data = ?, completed = ?, fail_reason = ?, branch = ?, department = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(
    assignee?.id || entry.user_id,
    isRestrictedBidFieldUpdate ? entry.activity_subtype : body.activity_subtype ?? entry.activity_subtype,
    JSON.stringify(nextData),
    isRestrictedBidFieldUpdate ? entry.completed : body.completed ?? entry.completed,
    isRestrictedBidFieldUpdate ? entry.fail_reason : body.fail_reason ?? entry.fail_reason,
    assignee?.branch || entry.branch,
    assignee?.department || entry.department,
    id
  ).run();

  // 영속 알림 재계산
  const synced = await db.prepare(`
    SELECT j.*, u.name as user_name
    FROM journal_entries j
    LEFT JOIN users u ON u.id = j.user_id
    WHERE j.id = ?
  `).bind(id).first<any>();
  if (synced?.activity_type === '입찰') {
    await upsertBidAnalysisFromJournal(db, synced).catch((err) => console.error('[bid analysis sync on update]', err));
  } else {
    await deleteBidAnalysisForJournal(db, id).catch((err) => console.error('[bid analysis delete on update]', err));
  }

  await recheckAlertsForJournalEntry(db, id).catch((err) => console.error('[recheckAlerts on update]', err));

  return c.json({ success: true });
});

// DELETE /api/journal/:id
journal.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  const entry = await db.prepare('SELECT * FROM journal_entries WHERE id = ?').bind(id).first<JournalEntry>();
  if (!entry) return c.json({ error: '일지를 찾을 수 없습니다.' }, 404);
  if (entry.user_id !== user.sub && !['master', 'ceo', 'cc_ref'].includes(user.role)) return c.json({ error: '권한이 없습니다.' }, 403);

  const today = await getKSTToday(db);
  if (entry.target_date < today && !['master', 'ceo', 'cc_ref'].includes(user.role)) return c.json({ error: '지난 일정은 삭제할 수 없습니다.' }, 400);

  await db.prepare('DELETE FROM journal_entries WHERE id = ?').bind(id).run();
  await deleteBidAnalysisForJournal(db, id).catch((err) => console.error('[bid analysis delete on journal delete]', err));

  // FK CASCADE로 entry-level alert 자동 삭제됨. day-level 알림(일정공백)은 재계산 필요.
  await recheckAlertsAfterEntryDelete(db, entry.user_id, entry.target_date)
    .catch((err) => console.error('[recheckAlerts on delete]', err));

  return c.json({ success: true });
});

// POST /api/journal/dismiss-alert — 대시보드 개별 알림 삭제
journal.post('/dismiss-alert', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const { alert_type, alert_key } = await c.req.json<{ alert_type: string; alert_key: string }>();
  const canDismiss = canDismissDashboardAlertItems(user)
    || (user.role === 'admin' && alert_type === 'schedule_gap');
  if (!canDismiss) return c.json({ error: '대시보드 알림 삭제 권한이 없습니다.' }, 403);
  const id = crypto.randomUUID();
  await db.prepare('INSERT OR IGNORE INTO dismissed_alerts (id, alert_type, alert_key, dismissed_by) VALUES (?, ?, ?, ?)')
    .bind(id, alert_type, alert_key, user.sub).run();
  return c.json({ success: true });
});

// POST /api/journal/dismiss-alerts-bulk — 알림 일괄 삭제 (마스터/관리자)
journal.post('/dismiss-alerts-bulk', requireRole('master', 'admin'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const { keys } = await c.req.json<{ keys: { alert_type: string; alert_key: string }[] }>();
  const validKeys = (Array.isArray(keys) ? keys : []).slice(0, 500).filter((key) => key?.alert_type && key?.alert_key);
  if (validKeys.length > 0) {
    await db.batch(validKeys.map((key) => db.prepare(
      'INSERT OR IGNORE INTO dismissed_alerts (id, alert_type, alert_key, dismissed_by) VALUES (?, ?, ?, ?)'
    ).bind(crypto.randomUUID(), key.alert_type, key.alert_key, user.sub)));
  }
  return c.json({ success: true, count: validKeys.length });
});

// GET /api/journal/dismissed-alerts — 삭제된 알림 목록
journal.get('/dismissed-alerts', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  const canSeeAll = canDismissDashboardAlertItems(user);
  const result = canSeeAll
    ? await db.prepare("SELECT alert_key FROM dismissed_alerts WHERE dismissed_at >= datetime('now', '-2 years') ORDER BY dismissed_at DESC LIMIT 5000").all()
    : await db.prepare("SELECT alert_key FROM dismissed_alerts WHERE dismissed_by = ? AND dismissed_at >= datetime('now', '-2 years') ORDER BY dismissed_at DESC LIMIT 1000").bind(user.sub).all();
  return c.json({ keys: (result.results || []).map((r: any) => r.alert_key) });
});

function filterDuplicateActivityRows(
  rows: any[],
  options: {
    isTopRole: boolean;
    isManager: boolean;
    canSeeIfInvolved: boolean;
    userId: string;
    branch: string;
    department: string;
  },
) {
  let results = rows;
  const involvedOnly = !options.isTopRole && !options.isManager && options.canSeeIfInvolved;

  if (involvedOnly) {
    results = results.filter((r: any) => {
      const ids = (r.user_ids || '').split(',');
      return ids.includes(options.userId);
    });
  }

  if (options.isManager) {
    results = results.filter((r: any) => {
      const ids = (r.user_ids || '').split(',');
      if (ids.includes(options.userId)) return true;
      const branches = (r.branch || '').split(',').map((b: string) => b.trim());
      const depts = (r.user_departments || '').split(',').map((d: string) => d.trim());
      return branches.some((b: string) => sameBranchName(b, options.branch)) && depts.includes(options.department);
    });
  }

  if (!options.isTopRole && !options.isManager && !options.canSeeIfInvolved) {
    results = [];
  }

  return results;
}

// GET /api/journal/duplicate-inspections — 중복 임장 법원+사건번호+물건번호 조회
// 열람 권한:
//   - master/ceo/cc_ref/admin/director: 전체 열람 가능
//   - manager (팀장): 본인 팀에 관련된 중복건만
//   - member 등 일반 팀원: 본인이 관련된 중복건만
//   - accountant/총무 계열: 열람 없음
journal.get('/duplicate-inspections', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;

  // 사용자 지사 확인
  const profile = await db.prepare('SELECT branch, department FROM users WHERE id = ?').bind(user.sub).first<{ branch: string; department: string }>();
  const branch = profile?.branch || '';
  const department = profile?.department || '';

  const isTopRole = ['master', 'ceo', 'cc_ref', 'admin', 'director'].includes(user.role);
  const isManager = user.role === 'manager';
  const canSeeIfInvolved = ['member', 'manager', 'accountant', 'accountant_asst', 'support'].includes(user.role);

  // 알림 종료 조건:
  //   1) 첫 임장 등록일 기준 1개월(30일) 경과 → 알림 제외
  // 입찰 등록 여부와 무관하게 동일 사건 임장은 계속 알려야 한다.
  const rows = await db.prepare(DUPLICATE_INSPECTIONS_QUERY).all();

  const results = filterDuplicateActivityRows(rows.results || [], {
    isTopRole,
    isManager,
    canSeeIfInvolved,
    userId: user.sub,
    branch,
    department,
  });

  return c.json({ duplicates: results });
});

// GET /api/journal/check-case-no?case_no=xxx&court=yyy — 특정 사건번호+법원 중복 체크 (같은 지사)
journal.get('/check-case-no', async (c) => {
  const caseNo = c.req.query('case_no');
  const court = c.req.query('court');
  const itemNo = c.req.query('item_no');
  if (!caseNo) return c.json({ exists: false, entries: [] });

  const user = c.get('user');
  const db = c.env.DB;
  const requestedOwnerId = String(c.req.query('owner_id') || '').trim();
  const canCheckForAssignee = ['master', 'ceo', 'cc_ref', 'admin', 'director', 'manager'].includes(user.role);
  const ownerId = canCheckForAssignee && requestedOwnerId ? requestedOwnerId : user.sub;

  let query = `
    SELECT j.id, j.user_id, u.name as user_name, j.target_date, json_extract(j.data, '$.court') as court
    FROM journal_entries j
    LEFT JOIN users u ON j.user_id = u.id
    WHERE j.activity_type = '임장'
      AND j.activity_subtype = ?
      AND j.user_id != ?
      AND j.branch = ?
      AND COALESCE(json_extract(j.data, '$.companion'), 0) != 1
  `;
  const params: string[] = [caseNo, ownerId, user.branch];

  if (court) {
    query += ' AND json_extract(j.data, \'$.court\') = ?';
    params.push(court);
  }
  if (itemNo !== undefined) {
    query += " AND REPLACE(REPLACE(TRIM(COALESCE(json_extract(j.data, '$.itemNo'), '')), ' ', ''), '번', '') = ?";
    params.push(String(itemNo).trim().replace(/\s+/g, '').replace(/번/g, ''));
  }
  query += ' ORDER BY j.target_date DESC';

  const rows = await db.prepare(query).bind(...params).all();
  return c.json({ exists: (rows.results || []).length > 0, entries: rows.results || [] });
});

export default journal;
