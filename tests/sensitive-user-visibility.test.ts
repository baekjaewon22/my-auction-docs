import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canAccessPayrollTarget,
  canAccountantAsstAccessTarget,
  canViewLeaveFinancialFields,
  shouldHideMasterAccount,
} from '../src/shared/sensitive-user-visibility.ts';

test('마스터 계정은 사람 마스터에게만 노출한다', () => {
  assert.equal(shouldHideMasterAccount({ role: 'master', auth_type: 'user' }), false);
  assert.equal(shouldHideMasterAccount({ role: 'ceo', auth_type: 'user' }), true);
  assert.equal(shouldHideMasterAccount({ role: 'admin', auth_type: 'user' }), true);
  assert.equal(shouldHideMasterAccount({ role: 'master', auth_type: 'service_token' }), true);
});

test('연차 금액과 총무보조 급여 접근은 민감 역할을 제한한다', () => {
  assert.equal(canViewLeaveFinancialFields({ role: 'admin' }, 'member'), false);
  assert.equal(canViewLeaveFinancialFields({ role: 'ceo' }, 'member'), false);
  assert.equal(canViewLeaveFinancialFields({ role: 'accountant' }, 'ceo'), true);
  assert.equal(canViewLeaveFinancialFields({ role: 'accountant_asst' }, 'member'), true);
  assert.equal(canViewLeaveFinancialFields({ role: 'accountant_asst' }, 'manager'), false);
  assert.equal(canAccountantAsstAccessTarget('admin'), false);
});

test('급여 대상 접근은 마스터와 상위 직책을 별도로 보호한다', () => {
  assert.equal(canAccessPayrollTarget({ role: 'master' }, 'master'), true);
  assert.equal(canAccessPayrollTarget({ role: 'accountant' }, 'master'), false);
  assert.equal(canAccessPayrollTarget({ role: 'ceo' }, 'member'), true);
  assert.equal(canAccessPayrollTarget({ role: 'accountant_asst' }, 'member'), true);
  assert.equal(canAccessPayrollTarget({ role: 'accountant_asst' }, 'manager'), false);
  assert.equal(canAccessPayrollTarget({ role: 'admin' }, 'member', true), true);
});

test('사용자·조직도·팀·서명·일지 조회가 마스터 노출 방어를 사용한다', () => {
  const users = readFileSync(new URL('../src/worker/routes/users.ts', import.meta.url), 'utf8');
  const org = readFileSync(new URL('../src/worker/routes/org.ts', import.meta.url), 'utf8');
  const teams = readFileSync(new URL('../src/worker/routes/teams.ts', import.meta.url), 'utf8');
  const signatures = readFileSync(new URL('../src/worker/routes/signatures.ts', import.meta.url), 'utf8');
  const journal = readFileSync(new URL('../src/worker/routes/journal.ts', import.meta.url), 'utf8');

  assert.match(users, /shouldHideMasterAccount\(user\)[\s\S]*?role != 'master'/);
  assert.match(org, /label: '비공개'[\s\S]*?user_role: null/);
  assert.match(org, /row\.approver_role !== 'master'/);
  assert.match(org, /row\.cc_user_role !== 'master'/);
  assert.match(teams, /masterFilter = shouldHideMasterAccount\(user\)/);
  assert.match(signatures, /signer_role === 'master' \? '서명자'/);
  assert.match(journal, /\(u\.role IS NULL OR u\.role != 'master'\)/);
  assert.match(journal, /\['support', 'accountant', 'accountant_asst', 'director'\][\s\S]*?j\.user_id = \?/);
});

test('연차·급여 API가 금액 필드와 지급완료 수정을 보호한다', () => {
  const leave = readFileSync(new URL('../src/worker/routes/leave.ts', import.meta.url), 'utf8');
  const payroll = readFileSync(new URL('../src/worker/routes/payroll.ts', import.meta.url), 'utf8');
  assert.match(leave, /canViewFinancials \? \{ salary, refund_amount: refundAmount \} : \{\}/);
  assert.match(leave, /leave\.get\('\/user\/:userId', requireHumanUser\(\), requireRole/);
  assert.match(leave, /viewer\.role === 'admin'[\s\S]*?sameBranchName/);
  assert.match(leave, /leave\.get\('\/refund\/:userId', requireHumanUser\(\), requireRole\('master', 'accountant', 'accountant_asst'\)/);
  assert.match(leave, /const target = await loadLeaveMutationTarget\(db, viewer, userId\)/);
  assert.match(payroll, /return canAccessPayrollTarget\(viewer, target\.role/);
  assert.match(payroll, /UPDATE payroll_saves SET locked = 1/);
  assert.match(payroll, /지급일이 지난 급여정산은 확정 취소할 수 없습니다/);
});
