import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canAccountantOffboardRole } from '../src/shared/user-offboarding-access.ts';
import { removeUserFromOrg } from '../src/worker/lib/org-user-removal.ts';

test('총무담당은 일반 직원만 퇴사·조직도 제거 처리한다', () => {
  for (const role of ['member', 'manager', 'director', 'support', 'freelancer', 'resigned']) {
    assert.equal(canAccountantOffboardRole(role), true, role);
  }
  for (const role of ['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst']) {
    assert.equal(canAccountantOffboardRole(role), false, role);
  }
  assert.equal(canAccountantOffboardRole('unknown-role'), false);
});

test('조직도 인원 제거는 하위 조직이 있으면 자리만 비우고 말단이면 노드를 삭제한다', async () => {
  const executed: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      return {
        values: [] as unknown[],
        bind(...values: unknown[]) { this.values = values; return this; },
        async all() {
          return { results: [{ id: 'parent', has_children: 1 }, { id: 'leaf', has_children: 0 }] };
        },
        sql,
      };
    },
    async batch(statements: Array<{ sql: string; values: unknown[] }>) {
      executed.push(...statements);
      return [];
    },
  } as unknown as D1Database;

  assert.equal(await removeUserFromOrg(db, 'user-1', '팀장'), 2);
  assert.match(executed[0].sql, /UPDATE org_nodes SET user_id = NULL/);
  assert.deepEqual(executed[0].values, ['팀장 (미배치)', 'parent', 'user-1']);
  assert.match(executed[1].sql, /DELETE FROM org_nodes/);
  assert.deepEqual(executed[1].values, ['leaf', 'user-1']);
});

test('백엔드·사용자관리·조직도 화면의 총무 권한이 함께 열린다', () => {
  const usersRoute = readFileSync(new URL('../src/worker/routes/users.ts', import.meta.url), 'utf8');
  const orgRoute = readFileSync(new URL('../src/worker/routes/org.ts', import.meta.url), 'utf8');
  const userPage = readFileSync(new URL('../src/react-app/pages/UserManagement.tsx', import.meta.url), 'utf8');
  const orgPage = readFileSync(new URL('../src/react-app/pages/OrgChart.tsx', import.meta.url), 'utf8');

  assert.match(usersRoute, /users\.delete\('\/:id', requireHumanUser\(\), requireRole\('master', 'ceo', 'admin', 'accountant'\)/);
  assert.match(orgRoute, /org\.delete\('\/user\/:userId', requireHumanUser\(\), requireRole\('master', 'ceo', 'admin', 'accountant'\)/);
  assert.match(userPage, /const canArchiveUsers = isAdminPlus \|\| currentUser\?\.role === 'accountant'/);
  assert.match(userPage, /퇴사 처리<\/button>/);
  assert.match(orgPage, /title="조직도에서 인원 제거"/);
  assert.match(orgPage, /currentUser\.role === 'accountant'/);
  assert.match(orgPage, /canChangeUserRole\(currentUser\.role, user\.role\)/);
  assert.match(orgPage, /currentUser\.role !== 'admin' \|\| sameBranchName\(currentUser\.branch, user\.branch\)/);
  assert.match(orgPage, /u\.role !== 'resigned' && !usedIds\.includes\(u\.id\)/);
});
