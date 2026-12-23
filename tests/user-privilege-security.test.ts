import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canChangeUserRole,
  userProfileEditDenial,
} from '../src/shared/user-privilege-security.ts';

test('타인 비밀번호와 상위 계정 프로필 변경 정책을 차단한다', () => {
  assert.equal(userProfileEditDenial({
    actorId: 'admin', actorRole: 'admin', targetId: 'master', targetRole: 'master',
    sameBranch: true, changesPassword: true, changesApiKey: false,
  }), 'master_self_only');
  assert.equal(userProfileEditDenial({
    actorId: 'ceo', actorRole: 'ceo', targetId: 'master', targetRole: 'master',
    sameBranch: true, changesPassword: true, changesApiKey: false,
  }), 'master_self_only');
  assert.equal(userProfileEditDenial({
    actorId: 'admin', actorRole: 'admin', targetId: 'member', targetRole: 'member',
    sameBranch: false, changesPassword: false, changesApiKey: false,
  }), 'same_branch_required');
  assert.equal(userProfileEditDenial({
    actorId: 'master', actorRole: 'master', targetId: 'member', targetRole: 'member',
    sameBranch: false, changesPassword: true, changesApiKey: false,
  }), null);
  assert.equal(userProfileEditDenial({
    actorId: 'accountant', actorRole: 'accountant', targetId: 'member', targetRole: 'member',
    sameBranch: false, changesPassword: true, changesApiKey: false,
  }), null);
  assert.equal(userProfileEditDenial({
    actorId: 'accountant', actorRole: 'accountant', targetId: 'admin', targetRole: 'admin',
    sameBranch: true, changesPassword: true, changesApiKey: false,
  }), 'lower_role_required');
  assert.equal(userProfileEditDenial({
    actorId: 'accountant', actorRole: 'accountant', targetId: 'member', targetRole: 'member',
    sameBranch: false, changesPassword: false, changesApiKey: true,
  }), 'master_required_for_credentials');
});

test('본인 프로필 수정은 허용하되 상위 역할 강등은 차단한다', () => {
  assert.equal(userProfileEditDenial({
    actorId: 'member', actorRole: 'member', targetId: 'member', targetRole: 'member',
    sameBranch: true, changesPassword: true, changesApiKey: false,
  }), null);
  assert.equal(canChangeUserRole('admin', 'ceo'), false);
  assert.equal(canChangeUserRole('ceo', 'master'), false);
  assert.equal(canChangeUserRole('master', 'master'), false);
  assert.equal(canChangeUserRole('master', 'member'), true);
  assert.equal(canChangeUserRole('accountant', 'member'), true);
  assert.equal(canChangeUserRole('accountant', 'admin'), false);
});

test('사용자 라우트가 사람 사용자와 현재 비밀번호를 강제한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/users.ts', import.meta.url), 'utf8');
  const userPage = readFileSync(new URL('../src/react-app/pages/UserManagement.tsx', import.meta.url), 'utf8');
  assert.match(source, /users\.put\('\/:id\/role', requireHumanUser\(\)/);
  assert.match(source, /users\.put\('\/:id\/convert-to-employee', requireHumanUser\(\)/);
  assert.match(source, /users\.put\('\/:id\/convert-to-freelancer', requireHumanUser\(\)/);
  assert.match(source, /users\.put\('\/:id', requireHumanUser\(\)/);
  assert.match(source, /users\.delete\('\/:id', requireHumanUser\(\)/);
  assert.match(source, /verifyPassword\(current_password, existing\.password_hash\)/);
  assert.match(source, /revokeServiceTokensForUser\(db, id\)/);
  assert.match(source, /총무담당은 하위 직급의 지사·부서·보직·비밀번호만 변경할 수 있습니다/);
  assert.match(source, /userRoleLevel\(existing\.role\) <= userRoleLevel\(currentUser\.role\)/);
  assert.match(source, /currentUser\.role === 'accountant'[\s\S]*?userRoleLevel\(newRole\) <= userRoleLevel\(currentUser\.role\)/);
  assert.match(userPage, /\['master', 'accountant'\]\.includes\(currentUser\.role\)/);
  assert.match(userPage, /currentUser\?\.role === 'accountant'[\s\S]*?userRoleLevel\(r\.value\) > myLevel/);
  assert.match(userPage, /const canChangeOrganization = [\s\S]*?accountantCanEditLower/);
});

test('서비스 토큰은 마스터 권한으로 매핑되거나 관리 API를 호출할 수 없다', () => {
  const auth = readFileSync(new URL('../src/worker/middleware/auth.ts', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../src/worker/routes/service-tokens.ts', import.meta.url), 'utf8');
  const developerSettings = readFileSync(new URL('../src/worker/routes/developer-settings.ts', import.meta.url), 'utf8');
  assert.match(auth, /admin: 'admin'/);
  assert.doesNotMatch(auth, /admin: 'master'/);
  assert.match(route, /serviceTokens\.use\('\*', requireHumanMaster\(\)\)/);
  assert.doesNotMatch(developerSettings, /token_hash = \? OR token_hash = \?/);
});
