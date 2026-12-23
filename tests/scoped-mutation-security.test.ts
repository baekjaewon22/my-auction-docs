import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('연차 변경 API는 대상 사용자 범위와 숫자 값을 검증한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/leave.ts', import.meta.url), 'utf8');

  assert.match(source, /async function loadLeaveMutationTarget/);
  assert.match(source, /actor\.role === 'admin'[\s\S]*?sameBranchName\(actor\.branch, target\.branch\)/);
  assert.match(source, /leave\.post\('\/init'[\s\S]*?loadLeaveMutationTarget[\s\S]*?validLeaveDayValue/);
  assert.match(source, /leave\.put\('\/:userId'[\s\S]*?loadLeaveMutationTarget[\s\S]*?\['total_days', 'used_days', 'monthly_days', 'monthly_used'\]/);
  assert.match(source, /leave\.put\('\/hire-date\/:userId'[\s\S]*?loadLeaveMutationTarget/);
  assert.match(source, /leave\.delete\('\/requests\/:id'[\s\S]*?loadLeaveMutationTarget/);
});

test('매출 수정과 환불 신청은 목록 조회와 같은 레코드 범위를 적용한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/sales.ts', import.meta.url), 'utf8');

  assert.match(source, /async function canAccessSalesRecordMutation[\s\S]*?resolveSalesRecordSqlScope/);
  assert.match(source, /sales\.put\('\/:id'[\s\S]*?canAccessSalesRecordMutation\(db, user, id\)/);
  assert.match(source, /sales\.post\('\/:id\/refund-request'[\s\S]*?canAccessSalesRecordMutation\(db, user, id\)/);
});

test('문서 수정·삭제는 관할 지사를 확인하고 제출 문서 직접 수정을 막는다', () => {
  const source = readFileSync(new URL('../src/worker/routes/documents.ts', import.meta.url), 'utf8');

  assert.match(source, /async function canMutateDocument[\s\S]*?canReadDocument/);
  assert.match(source, /user\.role === 'cc_ref'[\s\S]*?sameBranchName\(user\.branch, doc\.branch\)/);
  assert.match(source, /user\.role === 'admin'[\s\S]*?getAdminVisibleBranches/);
  assert.match(source, /documents\.put\('\/:id'[\s\S]*?관할 지사의 문서만 수정/);
  assert.match(source, /doc\.status === 'submitted'[\s\S]*?제출된 문서는 직접 수정할 수 없습니다/);
  assert.match(source, /documents\.delete\('\/:id'[\s\S]*?관할 지사의 문서만 삭제/);
});
