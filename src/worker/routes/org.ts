import { Hono } from 'hono';
import type { AuthEnv, OrgNode } from '../types';
import { authMiddleware, requireHumanUser, requireRole } from '../middleware/auth';
import { branchAliases, normalizeBranchName, sameBranchName } from '../lib/branchAliases';
import { applyBranchApprovalOverride, ensureBranchApprovalOverridesTable } from '../lib/branch-approval-overrides';
import { recreateAlertsForDoc } from '../lib/approval-alerts';
import { dispatchApprovalAlerts } from '../lib/approval-alerts-dispatcher';
import { EXPENSE_RECEIPT_TEMPLATE_ID } from '../../shared/expense-receipt';
import { canAccountantOffboardRole } from '../../shared/user-offboarding-access';
import { removeUserFromOrg } from '../lib/org-user-removal';
import { shouldHideMasterAccount } from '../../shared/sensitive-user-visibility';
import { canChangeUserRole } from '../../shared/user-privilege-security';

const org = new Hono<AuthEnv>();
org.use('*', authMiddleware);

async function backfillBranchApproverForSubmittedDocs(
  db: D1Database,
  branch: string,
  approverId: string,
): Promise<number> {
  const aliases = branchAliases(branch);
  const placeholders = aliases.map(() => '?').join(',');
  const docsRes = await db.prepare(`
    SELECT id, author_id
    FROM documents
    WHERE status = 'submitted'
      AND COALESCE(cancelled, 0) = 0
      AND COALESCE(template_id, '') != ?
      AND branch IN (${placeholders})
      AND author_id != ?
      AND NOT EXISTS (
        SELECT 1 FROM approval_steps s
        WHERE s.document_id = documents.id
          AND s.approver_id = ?
      )
  `).bind(EXPENSE_RECEIPT_TEMPLATE_ID, ...aliases, approverId, approverId).all<{ id: string; author_id: string }>();

  let repaired = 0;
  for (const doc of docsRes.results || []) {
    const stepsRes = await db.prepare(`
      SELECT s.step_order, s.approver_id, s.status, u.role
      FROM approval_steps s
      LEFT JOIN users u ON u.id = s.approver_id
      WHERE s.document_id = ?
      ORDER BY s.step_order ASC
    `).bind(doc.id).all<{ step_order: number; approver_id: string; status: string; role: string }>();
    const steps = stepsRes.results || [];
    const topRoleIndex = steps.findIndex((step) => ['master', 'ceo', 'cc_ref'].includes(step.role || ''));
    const insertOrder = topRoleIndex >= 0 ? steps[topRoleIndex].step_order : steps.length + 1;

    await db.prepare(`
      UPDATE approval_steps
      SET step_order = step_order + 1
      WHERE document_id = ? AND step_order >= ?
    `).bind(doc.id, insertOrder).run();

    await db.prepare(`
      INSERT INTO approval_steps (id, document_id, step_order, approver_id, status, comment, signed_at)
      VALUES (?, ?, ?, ?, 'pending', NULL, NULL)
    `).bind(crypto.randomUUID(), doc.id, insertOrder, approverId).run();

    const firstPending = await db.prepare(`
      SELECT approver_id
      FROM approval_steps
      WHERE document_id = ? AND status = 'pending'
      ORDER BY step_order ASC
      LIMIT 1
    `).bind(doc.id).first<{ approver_id: string }>();

    const cycle = await db.prepare(`
      SELECT COALESCE(MAX(cycle_no), 1) as cycle_no
      FROM alert_approval_pending
      WHERE document_id = ?
    `).bind(doc.id).first<{ cycle_no: number }>();

    if (firstPending?.approver_id) {
      await db.prepare(`
        UPDATE alert_approval_pending
        SET status = 'cancelled',
            acted_at = datetime('now'),
            acted_action = 'superseded',
            last_checked_at = datetime('now')
        WHERE document_id = ?
          AND cycle_no = ?
          AND status = 'open'
          AND my_status = 'need_approve'
          AND approver_id != ?
      `).bind(doc.id, cycle?.cycle_no || 1, firstPending.approver_id).run();
    }

    await recreateAlertsForDoc(db, doc.id).catch((err) => {
      console.error('[branch approver backfill] recreate alerts failed', { docId: doc.id, err: String(err) });
    });
    repaired++;
  }

  return repaired;
}

// GET /api/org — 전체 조직도 노드 조회
org.get('/', async (c) => {
  const viewer = c.get('user');
  const db = c.env.DB;
  const result = await db.prepare(
    'SELECT o.*, u.name as user_name, u.role as user_role, u.position_title FROM org_nodes o LEFT JOIN users u ON o.user_id = u.id ORDER BY o.tier, o.sort_order'
  ).all<any>();
  const nodes = (result.results || []).map((node) => shouldHideMasterAccount(viewer) && node.user_role === 'master'
    ? { ...node, label: '비공개', user_id: null, user_name: null, user_role: null, position_title: null }
    : node);
  return c.json({ nodes });
});

// PUT /api/org/sync — 전체 조직도 동기화 (localStorage → DB 일괄 저장)
org.put('/sync', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const actor = c.get('user');
  if (actor.role !== 'master' && actor.role !== 'ceo') {
    return c.json({ error: '전체 조직도 동기화는 마스터와 대표만 가능합니다.' }, 403);
  }
  const { nodes } = await c.req.json<{ nodes: { id: string; label: string; user_id?: string; parent_id?: string; tier: number; sort_order: number }[] }>();
  const db = c.env.DB;

  // 기존 전체 삭제 후 재삽입
  await db.prepare('DELETE FROM org_nodes').run();

  for (const n of nodes) {
    await db.prepare(
      'INSERT INTO org_nodes (id, label, user_id, parent_id, tier, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(n.id, n.label, n.user_id || null, n.parent_id || null, n.tier, n.sort_order).run();
  }

  // 사용자 레코드 자동 동기화: 조직도 배치 기반으로 부서/지사/보직 업데이트
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  for (const n of nodes) {
    if (!n.user_id) continue;

    // 위로 올라가며 부서명과 지사명 추출
    let department = '';
    let branch = '';

    // 자기 자신의 노드 라벨 분석
    const ownLabel = n.label.replace(/ — .+$/, '').trim();
    if (n.tier === 2) {
      // tier 2 = 지사 레벨 → 자기 자신을 branch로
      branch = ownLabel.replace(/지사|지점|본부/g, '').trim() || ownLabel;
    } else if (n.tier === 3) {
      // tier 3 = 부서 레벨 → 자기 자신을 department로
      department = ownLabel;
    }

    let currentId: string | undefined = n.parent_id;

    while (currentId) {
      const parent = nodeMap.get(currentId);
      if (!parent) break;
      const parentLabel = parent.label.replace(/ — .+$/, '').trim();

      // 지사 추출: tier 2 또는 라벨에 "지사/지점/본부" 포함
      const isbranchNode = parent.tier <= 2 && parent.parent_id && (
        parentLabel.includes('지사') || parentLabel.includes('지점') || parentLabel.includes('본부') || parent.tier === 2
      );
      if (!branch && isbranchNode) {
        branch = parentLabel.replace(/지사|지점|본부/g, '').trim() || parentLabel;
      }
      // 부서 추출: 지사가 아닌 상위 노드 (팀/부서 레벨)
      if (!department && !isbranchNode && parent.tier >= 2 && parent.tier <= 3) {
        department = parentLabel;
      }

      currentId = parent.parent_id;
    }

    // 조직도는 지사/부서만 설정, 보직(position_title)은 건드리지 않음
    branch = normalizeBranchName(branch);
    await db.prepare(
      "UPDATE users SET department = ?, branch = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(department, branch, n.user_id).run();
  }

  return c.json({ success: true, count: nodes.length });
});

// POST /api/org/node — 단일 노드 추가
org.post('/node', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const { id, label, user_id, parent_id, tier, sort_order } = await c.req.json<{
    id: string; label: string; user_id?: string; parent_id?: string; tier: number; sort_order?: number;
  }>();
  const db = c.env.DB;

  await db.prepare(
    'INSERT INTO org_nodes (id, label, user_id, parent_id, tier, sort_order) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(id, label, user_id || null, parent_id || null, tier, sort_order || 0).run();

  return c.json({ success: true });
});

// DELETE /api/org/node/:id — 노드 삭제 (하위도 CASCADE)
org.delete('/node/:id', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  await db.prepare('DELETE FROM org_nodes WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

// DELETE /api/org/user/:userId — 조직 구조는 유지하고 특정 인원만 제거
org.delete('/user/:userId', requireHumanUser(), requireRole('master', 'ceo', 'admin', 'accountant'), async (c) => {
  const userId = c.req.param('userId')!;
  const currentUser = c.get('user');
  const db = c.env.DB;
  if (userId === currentUser.sub) return c.json({ error: '본인은 조직도에서 제거할 수 없습니다.' }, 400);

  const target = await db.prepare(
    'SELECT id, role, branch, position_title FROM users WHERE id = ? AND approved = 1'
  ).bind(userId).first<{ id: string; role: string; branch: string; position_title: string }>();
  if (!target) return c.json({ error: '사용자를 찾을 수 없습니다.' }, 404);
  if (currentUser.role === 'accountant' && !canAccountantOffboardRole(target.role)) {
    return c.json({ error: '총무담당은 관리자·대표·총무 계정을 조직도에서 제거할 수 없습니다.' }, 403);
  }
  if (currentUser.role !== 'accountant' && !canChangeUserRole(currentUser.role, target.role)) {
    return c.json({ error: '본인과 같거나 상위 직급은 조직도에서 제거할 수 없습니다.' }, 403);
  }
  if (currentUser.role === 'admin' && !sameBranchName(currentUser.branch, target.branch)) {
    return c.json({ error: '본인 지사의 사용자만 조직도에서 제거할 수 있습니다.' }, 403);
  }

  const removed = await removeUserFromOrg(db, userId, target.position_title || '');
  return c.json({ success: true, removed });
});

// GET /api/org/chain/:userId — 특정 유저의 결재선 계산
org.get('/branch-approvers', async (c) => {
  const viewer = c.get('user');
  const db = c.env.DB;
  await ensureBranchApprovalOverridesTable(db);
  const result = await db.prepare(`
    SELECT bao.*, u.name as approver_name, u.email as approver_email, u.role as approver_role, u.position_title as approver_title
    FROM branch_approval_overrides bao
    JOIN users u ON u.id = bao.approver_id
    ORDER BY bao.branch
  `).all<any>();
  const overrides = (result.results || []).filter((row) => !shouldHideMasterAccount(viewer) || row.approver_role !== 'master');
  return c.json({ overrides });
});

org.put('/branch-approvers', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const user = c.get('user');
  const db = c.env.DB;
  await ensureBranchApprovalOverridesTable(db);
  const { overrides } = await c.req.json<{ overrides: Array<{ branch: string; approver_id?: string | null }> }>();
  const rows = Array.isArray(overrides) ? overrides : [];
  let repairedDocuments = 0;

  for (const row of rows) {
    const branch = normalizeBranchName(row.branch);
    const approverId = String(row.approver_id || '').trim();
    if (!branch) continue;

    if (!approverId) {
      await db.prepare('DELETE FROM branch_approval_overrides WHERE branch = ?').bind(branch).run();
      continue;
    }

    const approver = await db.prepare(`
      SELECT id
      FROM users
      WHERE id = ? AND approved = 1 AND role != 'resigned'
      LIMIT 1
    `).bind(approverId).first<{ id: string }>();
    if (!approver) continue;

    const existing = await db.prepare('SELECT id FROM branch_approval_overrides WHERE branch = ?').bind(branch).first<{ id: string }>();
    if (existing) {
      await db.prepare(`
        UPDATE branch_approval_overrides
        SET approver_id = ?, updated_at = datetime('now', '+9 hours')
        WHERE branch = ?
      `).bind(approverId, branch).run();
    } else {
      await db.prepare(`
        INSERT INTO branch_approval_overrides (id, branch, approver_id, created_by)
        VALUES (?, ?, ?, ?)
      `).bind(crypto.randomUUID(), branch, approverId, user.sub).run();
    }
    repairedDocuments += await backfillBranchApproverForSubmittedDocs(db, branch, approverId);
  }

  if (repairedDocuments > 0) {
    c.executionCtx.waitUntil(
      dispatchApprovalAlerts(c.env as unknown as { DB: D1Database } & Record<string, unknown>)
        .catch((err) => console.error('[branch approver backfill] dispatch failed', err))
    );
  }

  return c.json({ success: true, repaired_documents: repairedDocuments });
});

org.get('/chain/:userId', async (c) => {
  const userId = c.req.param('userId');
  const db = c.env.DB;

  // 1) 해당 유저의 org_node 찾기
  const userNode = await db.prepare(
    'SELECT * FROM org_nodes WHERE user_id = ?'
  ).bind(userId).first<OrgNode>();

  if (!userNode) {
    return c.json({ chain: [], error: '조직도에 배치되지 않은 사용자입니다.' });
  }

  // 2) 위로 올라가며 승인자 수집 (본인 제외, 최대 2단계)
  const chainOwner = await db.prepare('SELECT role, branch FROM users WHERE id = ?').bind(userId).first<{ role: string; branch: string }>();
  const chain: { user_id: string; name: string; tier: number; label: string }[] = [];
  let currentParentId = userNode.parent_id;
  let steps = 0;
  const maxSteps = 2; // 본인 포함 3단계 → 승인자 최대 2명

  while (currentParentId && steps < maxSteps) {
    const parentNode = await db.prepare(
      'SELECT o.*, u.name as user_name FROM org_nodes o LEFT JOIN users u ON o.user_id = u.id WHERE o.id = ?'
    ).bind(currentParentId).first<OrgNode & { user_name: string }>();

    if (!parentNode) break;

    if (parentNode.user_id) {
      chain.push({
        user_id: parentNode.user_id,
        name: parentNode.user_name || parentNode.label,
        tier: parentNode.tier,
        label: parentNode.label,
      });
      steps++;
    }

    // 팀장(manager)은 1단계만
    if (chainOwner?.role === 'manager') break;

    currentParentId = parentNode.parent_id;
  }

  // 3) 최상위급(지사장/본부장 등)이고 chain이 비었거나 위에 대표뿐이면 → CC 사용
  const overrideResult = await applyBranchApprovalOverride(
    db,
    chain.map((item) => item.user_id),
    userId,
    chainOwner?.branch,
  );
  if (overrideResult.addedApproverId) {
    const overrideUser = await db.prepare('SELECT name, position_title FROM users WHERE id = ?')
      .bind(overrideResult.addedApproverId).first<{ name: string; position_title: string }>();
    const overrideItem = {
      user_id: overrideResult.addedApproverId,
      name: overrideUser?.name || '상위승인자',
      tier: 0,
      label: overrideUser?.position_title || '지사 상위승인자',
    };
    const existingById = new Map(chain.map((item) => [item.user_id, item]));
    const orderedChain = overrideResult.chain.map((id) => existingById.get(id) || (id === overrideResult.addedApproverId ? overrideItem : null)).filter(Boolean) as typeof chain;
    chain.splice(0, chain.length, ...orderedChain);
  }

  if (chain.length === 0 || (userNode.tier <= 2 && !currentParentId)) {
    const ccList = await db.prepare(
      'SELECT ac.*, u.name as cc_user_name FROM approval_cc ac JOIN users u ON ac.cc_user_id = u.id'
    ).all<{ cc_user_id: string; cc_user_name: string }>();

    if (ccList.results && ccList.results.length > 0) {
      // 기존 chain 대신 CC 승인자 사용
      return c.json({
        chain: ccList.results.map((cc) => ({
          user_id: cc.cc_user_id,
          name: cc.cc_user_name,
          tier: 0,
          label: 'CC',
        })),
        type: 'cc',
      });
    }
  }

  return c.json({ chain, type: chain.length <= 1 ? 'direct' : 'hierarchical' });
});

// === CC 설정 ===

// GET /api/org/cc — CC 목록 조회
org.get('/cc', async (c) => {
  const viewer = c.get('user');
  const db = c.env.DB;
  const result = await db.prepare(
    'SELECT ac.*, u.name as cc_user_name, u.email as cc_user_email, u.role as cc_user_role FROM approval_cc ac JOIN users u ON ac.cc_user_id = u.id ORDER BY ac.created_at'
  ).all<any>();
  const ccList = (result.results || [])
    .filter((row) => !shouldHideMasterAccount(viewer) || row.cc_user_role !== 'master')
    .map(({ cc_user_role: _role, ...row }) => row);
  return c.json({ ccList });
});

// POST /api/org/cc — CC 추가
org.post('/cc', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const user = c.get('user');
  const { cc_user_id } = await c.req.json<{ cc_user_id: string }>();
  const db = c.env.DB;

  // 중복 체크
  const exists = await db.prepare('SELECT id FROM approval_cc WHERE cc_user_id = ?').bind(cc_user_id).first();
  if (exists) return c.json({ error: '이미 CC로 등록된 사용자입니다.' }, 400);

  const id = crypto.randomUUID();
  await db.prepare(
    'INSERT INTO approval_cc (id, cc_user_id, created_by) VALUES (?, ?, ?)'
  ).bind(id, cc_user_id, user.sub).run();

  return c.json({ success: true, id });
});

// DELETE /api/org/cc/:id — CC 삭제
org.delete('/cc/:id', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;
  await db.prepare('DELETE FROM approval_cc WHERE id = ?').bind(id).run();
  return c.json({ success: true });
});

export default org;
