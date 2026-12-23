import { Hono } from 'hono';
import type { AuthEnv, Team } from '../types';
import { authMiddleware, requireHumanUser, requireRole } from '../middleware/auth';
import { shouldHideMasterAccount } from '../../shared/sensitive-user-visibility';
import { canChangeUserRole } from '../../shared/user-privilege-security';
import { sameBranchName } from '../lib/branchAliases';

const teams = new Hono<AuthEnv>();
teams.use('*', authMiddleware);

// GET /api/teams - list teams
teams.get('/', async (c) => {
  const user = c.get('user');
  const db = c.env.DB;

  let result;
  if (user.role === 'master' || user.role === 'ceo' || user.role === 'cc_ref' || user.role === 'admin') {
    result = await db.prepare('SELECT * FROM teams ORDER BY created_at DESC').all<Team>();
  } else {
    result = await db.prepare('SELECT * FROM teams WHERE id = ?').bind(user.team_id).all<Team>();
  }

  return c.json({ teams: result.results });
});

// POST /api/teams - create team (admin only)
teams.post('/', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const { name, description } = await c.req.json<{ name: string; description?: string }>();
  if (!name) return c.json({ error: '팀 이름은 필수입니다.' }, 400);

  const db = c.env.DB;
  const id = crypto.randomUUID();

  await db.prepare(
    'INSERT INTO teams (id, name, description) VALUES (?, ?, ?)'
  ).bind(id, name, description || '').run();

  return c.json({ team: { id, name, description: description || '' } }, 201);
});

// PUT /api/teams/:id - update team
teams.put('/:id', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const id = c.req.param('id');
  const { name, description } = await c.req.json<{ name?: string; description?: string }>();
  const db = c.env.DB;

  const team = await db.prepare('SELECT * FROM teams WHERE id = ?').bind(id).first<Team>();
  if (!team) return c.json({ error: '팀을 찾을 수 없습니다.' }, 404);

  await db.prepare(
    "UPDATE teams SET name = ?, description = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(name || team.name, description ?? team.description, id).run();

  return c.json({ success: true });
});

// DELETE /api/teams/:id
teams.delete('/:id', requireHumanUser(), requireRole('master', 'ceo'), async (c) => {
  const id = c.req.param('id');
  const db = c.env.DB;

  await db.prepare('UPDATE users SET team_id = NULL WHERE team_id = ?').bind(id).run();
  await db.prepare('DELETE FROM teams WHERE id = ?').bind(id).run();

  return c.json({ success: true });
});

// GET /api/teams/:id/members
teams.get('/:id/members', async (c) => {
  const id = c.req.param('id');
  const user = c.get('user');
  const db = c.env.DB;

  if (user.login_type === 'freelancer' && user.role !== 'master') {
    return c.json({ error: '프리랜서 계정은 직원 팀 명단을 조회할 수 없습니다.' }, 403);
  }

  if (user.role === 'member' && user.team_id !== id) {
    return c.json({ error: '권한이 없습니다.' }, 403);
  }

  const masterFilter = shouldHideMasterAccount(user) ? " AND role != 'master'" : '';
  const result = await db.prepare(
    `SELECT id, email, name, role, created_at FROM users WHERE team_id = ?${masterFilter}`
  ).bind(id).all();

  return c.json({ members: result.results });
});

// POST /api/teams/:id/members - add member to team
teams.post('/:id/members', requireHumanUser(), requireRole('master', 'ceo', 'admin', 'manager'), async (c) => {
  const user = c.get('user');
  if (user.login_type === 'freelancer' && user.role !== 'master') return c.json({ error: '프리랜서 계정은 직원 팀 구성을 변경할 수 없습니다.' }, 403);
  const teamId = c.req.param('id');
  const { user_id } = await c.req.json<{ user_id: string }>();
  const db = c.env.DB;
  const target = await db.prepare('SELECT team_id, branch, department, role FROM users WHERE id = ? AND approved = 1')
    .bind(user_id).first<{ team_id: string | null; branch: string; department: string; role: string }>();
  if (!target) return c.json({ error: '사용자를 찾을 수 없습니다.' }, 404);

  if (user.role === 'manager') {
    if (!user.team_id || user.team_id !== teamId) return c.json({ error: '본인 팀만 변경할 수 있습니다.' }, 403);
    if (!['member', 'support'].includes(target.role)
      || target.branch !== user.branch || target.department !== user.department
      || (target.team_id && target.team_id !== user.team_id)) {
      return c.json({ error: '본인 부서의 미배정 직원만 팀에 추가할 수 있습니다.' }, 403);
    }
  } else {
    if (!canChangeUserRole(user.role, target.role)) {
      return c.json({ error: '본인과 같거나 상위 직급의 팀 소속은 변경할 수 없습니다.' }, 403);
    }
    if (user.role === 'admin' && !sameBranchName(user.branch, target.branch)) {
      return c.json({ error: '본인 지사의 사용자만 팀에 추가할 수 있습니다.' }, 403);
    }
  }

  await db.prepare(
    "UPDATE users SET team_id = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(teamId, user_id).run();

  return c.json({ success: true });
});

// DELETE /api/teams/:id/members/:userId - remove member from team
teams.delete('/:id/members/:userId', requireHumanUser(), requireRole('master', 'ceo', 'admin', 'manager'), async (c) => {
  const user = c.get('user');
  if (user.login_type === 'freelancer' && user.role !== 'master') return c.json({ error: '프리랜서 계정은 직원 팀 구성을 변경할 수 없습니다.' }, 403);
  const userId = c.req.param('userId');
  const db = c.env.DB;
  const target = await db.prepare('SELECT team_id, branch, department, role FROM users WHERE id = ? AND approved = 1')
    .bind(userId).first<{ team_id: string | null; branch: string; department: string; role: string }>();
  if (!target) return c.json({ error: '사용자를 찾을 수 없습니다.' }, 404);

  if (user.role === 'manager') {
    if (!user.team_id || user.team_id !== c.req.param('id')) return c.json({ error: '본인 팀만 변경할 수 있습니다.' }, 403);
    if (target.team_id !== user.team_id || target.branch !== user.branch
      || target.department !== user.department || !['member', 'support'].includes(target.role)) {
      return c.json({ error: '본인 팀의 일반 직원만 제외할 수 있습니다.' }, 403);
    }
  } else {
    if (!canChangeUserRole(user.role, target.role)) {
      return c.json({ error: '본인과 같거나 상위 직급의 팀 소속은 변경할 수 없습니다.' }, 403);
    }
    if (user.role === 'admin' && !sameBranchName(user.branch, target.branch)) {
      return c.json({ error: '본인 지사의 사용자만 팀에서 제외할 수 있습니다.' }, 403);
    }
  }

  await db.prepare(
    "UPDATE users SET team_id = NULL, updated_at = datetime('now') WHERE id = ?"
  ).bind(userId).run();

  return c.json({ success: true });
});

export default teams;
