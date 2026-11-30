import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const accountingSession = readFileSync(
  new URL('../src/react-app/pages/AccountingSessionOne.tsx', import.meta.url),
  'utf8',
);

function section(start: string, end: string) {
  const startIndex = accountingSession.indexOf(start);
  const endIndex = accountingSession.indexOf(end, startIndex + start.length);
  assert.notEqual(startIndex, -1, `missing section start: ${start}`);
  assert.notEqual(endIndex, -1, `missing section end: ${end}`);
  return accountingSession.slice(startIndex, endIndex);
}

test('restricted-branch accounting assistants do not receive report navigation', () => {
  const accessHelper = section(
    'function canAccessAccountingReportsForUser',
    'function canAccessAccountingReportKindForUser',
  );
  const workflow = section('function AccountingWorkflowNav', 'function UploadBox');

  assert.match(accessHelper, /!!user && isAccountingAsstAllowedBranch\(user\)/);
  assert.match(
    workflow,
    /\.filter\(\(step\) => step\.id !== 'reports' \|\| canAccessAccountingReportsForUser\(user\)\)/,
  );
  assert.match(workflow, /const next = steps\[index \+ 1\]/);
});

test('report cards are filtered by the shared per-user access helper', () => {
  const review = section('export function AccountingSessionTwo', 'export function AccountingReportsHub');
  const hub = section('export function AccountingReportsHub', 'export function AccountingSalesLedgerReport');

  assert.match(review, /if \(card\.kind\) return canAccessAccountingReportKindForUser\(card\.kind, user\)/);
  assert.match(review, /if \(!canAccessAccountingReportsForUser\(user\)\) return false/);
  assert.match(review, /api\.accounting\.commitSession2/);
  assert.match(review, /crypto\.subtle\.digest\('SHA-256'/);
  assert.match(review, /onClick=\{commitToLedger\}/);
  assert.match(review, /source_key: sourceKey/);
  assert.match(hub, /if \(!canAccessAccountingReportsForUser\(user\)\) \{\s*return <Navigate to="\/accounting-session2" replace \/>/);
  assert.match(hub, /reportKinds\.map\(\(kind\) =>/);
});

test('check-card parser creates the source key required by the session2 commit API', () => {
  const parser = section('async function parseWorkbook', 'function AccountingWorkflowNav');

  assert.match(parser, /source_key: `checkCard:/);
  assert.match(parser, /transaction_at: transactionAt/);
  assert.match(parser, /Number\(row\.amount \|\| 0\) !== 0/);
  assert.match(parser, /유효한 체크카드 거래를 찾지 못했습니다/);
  assert.match(parser, /detectWorkbookKind\(rawRows\)/);
  assert.match(parser, /통장 거래내역으로 감지됐습니다/);
});

test('upload zones support real drag-and-drop, repeat selection, and automatic engine import', () => {
  const upload = section('function UploadBox', 'function PreviewTable');
  const engine = section('export function AccountingClassificationEngine', 'export function AccountingSessionRules');

  assert.match(upload, /onDrop=\{\(event\) =>/);
  assert.match(upload, /event\.dataTransfer\.files\?\.\[0\]/);
  assert.match(upload, /input\.value = ''/);
  assert.match(engine, /const importIntoEngine = async/);
  assert.match(engine, /const parsed = await parseWorkbook\(file\)/);
  assert.match(engine, /onDrop=\{handleEngineDrop\}/);
  assert.match(engine, /통장\/체크카드를 자동으로 구분합니다/);
});

test('direct report URLs normalize before loading or rendering a forbidden report kind', () => {
  const reportPage = section('function AccountingLedgerReportPage', 'function statementMoney');

  assert.match(reportPage, /const canAccessRequestedReport = visibleReportKinds\.includes\(reportType\)/);
  assert.match(
    reportPage,
    /if \(!canAccessRequestedReport\) \{\s*setData\(\{ rows: \[\], summary: \{\}, months: \[\] \}\)/,
  );
  assert.match(
    reportPage,
    /if \(!canAccessRequestedReport\) \{[\s\S]*?return <Navigate to=\{fallbackPath\} replace \/>/,
  );
  assert.match(reportPage, /visibleReportKinds\.map\(\(kind\) =>/);
});
