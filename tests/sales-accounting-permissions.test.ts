import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const route = readFileSync(new URL('../src/worker/routes/sales.ts', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/react-app/pages/Sales.tsx', import.meta.url), 'utf8');

test('총무담당과 총무보조는 업무성과 일반 수정·삭제 권한을 화면과 서버에서 동일하게 가진다', () => {
  assert.match(
    page,
    /const canModifyAccounting = \['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'\]\.includes\(role\)/,
  );
  assert.match(
    page,
    /const canDeleteAccounting = \['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'\]\.includes\(role\)/,
  );
  assert.match(
    route,
    /const isAdminPlus = \['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'\]\.includes\(user\.role\)/,
  );
  assert.match(
    route,
    /sales\.delete\('\/:id', requireRole\('master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'\)/,
  );
});

test('확정 급여·회수 완료 보호는 유지하고 Lawitgo 강제 삭제는 마스터와 총무담당만 허용한다', () => {
  assert.match(route, /확정 급여에 반영된 매출은 삭제할 수 없습니다/);
  assert.match(route, /급여에서 회수 완료된 환불 건은 매출 내역을 삭제할 수 없습니다/);
  assert.match(route, /if \(!\['master', 'accountant'\]\.includes\(user\.role\)\)/);
});
