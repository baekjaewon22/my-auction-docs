import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canManageOwnedBusinessWrite } from '../src/shared/owned-write-access.ts';

test('일반 사용자는 본인 쓰기만 가능하고 지정 관리 역할은 관리할 수 있다', () => {
  assert.equal(canManageOwnedBusinessWrite({ sub: 'member-1', role: 'member' }, 'member-1'), true);
  assert.equal(canManageOwnedBusinessWrite({ sub: 'member-1', role: 'member' }, 'member-2'), false);
  assert.equal(canManageOwnedBusinessWrite({ sub: 'admin-1', role: 'admin' }, 'member-2'), true);
  assert.equal(canManageOwnedBusinessWrite({ sub: 'accountant-1', role: 'accountant' }, 'member-2'), true);
  assert.equal(canManageOwnedBusinessWrite({ sub: 'manager-1', role: 'manager' }, 'member-2'), false);
});

test('계약 상태와 일지 연동 매출 삭제가 소유권을 확인한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/sales.ts', import.meta.url), 'utf8');
  const contractStart = source.indexOf("sales.put('/:id/contract-check'");
  const contractEnd = source.indexOf("sales.put('/:id/contract-not-approve'", contractStart);
  const contractRoute = source.slice(contractStart, contractEnd);
  assert.match(contractRoute, /SELECT id, user_id FROM sales_records WHERE id = \?/);
  assert.match(contractRoute, /canManageOwnedBusinessWrite\(user, record\.user_id\)/);
  assert.doesNotMatch(contractRoute, /sets\.push\('contract_not_approved = \?'/);

  const deleteStart = source.indexOf("sales.delete('/by-entry/:entryId'");
  const deleteEnd = source.indexOf("sales.get('/dashboard/pending'", deleteStart);
  const deleteRoute = source.slice(deleteStart, deleteEnd);
  assert.match(deleteRoute, /SELECT id, user_id FROM journal_entries WHERE id = \?/);
  assert.match(deleteRoute, /canManageOwnedBusinessWrite\(user, journalEntry\.user_id\)/);
});

test('수수료 생성·삭제는 일지 소유권을 확인하고 신원 값을 서버에서 도출한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/commissions.ts', import.meta.url), 'utf8');
  const createStart = source.indexOf("commissions.post('/',");
  const deleteStart = source.indexOf("commissions.delete('/by-entry/:entryId'", createStart);
  const createRoute = source.slice(createStart, deleteStart);
  const deleteRoute = source.slice(deleteStart);

  assert.match(createRoute, /SELECT j\.id, j\.user_id, j\.data, u\.name AS user_name/);
  assert.match(createRoute, /canManageOwnedBusinessWrite\(user, entry\.user_id\)/);
  assert.match(createRoute, /entry\.user_id, userName, clientName, caseNo, winPrice/);
  assert.doesNotMatch(createRoute, /const \{ journal_entry_id, user_id/);
  assert.match(deleteRoute, /canManageOwnedBusinessWrite\(user, entry\.user_id\)/);
});

test('전체 조직도 동기화는 사람 마스터·대표만 허용한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/org.ts', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../src/react-app/pages/OrgChart.tsx', import.meta.url), 'utf8');
  assert.match(source, /org\.put\('\/sync', requireHumanUser\(\), requireRole\('master', 'ceo'\)/);
  assert.doesNotMatch(source, /org\.put\('\/sync',[\s\S]{0,100}'admin'/);
  assert.match(source, /actor\.role !== 'master' && actor\.role !== 'ceo'/);
  assert.match(page, /const canEdit = currentUser && \['master', 'ceo'\]\.includes\(currentUser\.role\)/);
});

test('조직도 변경 API는 역할과 함께 사람 로그인을 강제한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/org.ts', import.meta.url), 'utf8');
  for (const route of [
    "org.post('/node'",
    "org.delete('/node/:id'",
    "org.delete('/user/:userId'",
    "org.put('/branch-approvers'",
    "org.post('/cc'",
    "org.delete('/cc/:id'",
  ]) {
    const start = source.indexOf(route);
    assert.notEqual(start, -1);
    assert.match(source.slice(start, start + 180), /requireHumanUser\(\)/);
  }
  assert.match(source, /org\.post\('\/node', requireHumanUser\(\), requireRole\('master', 'ceo'\)/);
  assert.match(source, /org\.delete\('\/node\/:id', requireHumanUser\(\), requireRole\('master', 'ceo'\)/);
  assert.match(source, /currentUser\.role !== 'accountant' && !canChangeUserRole\(currentUser\.role, target\.role\)/);
  assert.match(source, /currentUser\.role === 'admin' && !sameBranchName\(currentUser\.branch, target\.branch\)/);
});
