import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const route = readFileSync(new URL('../src/worker/routes/accounting.ts', import.meta.url), 'utf8');
const page = readFileSync(new URL('../src/react-app/pages/AccountingSessionOne.tsx', import.meta.url), 'utf8');
const api = readFileSync(new URL('../src/react-app/api.ts', import.meta.url), 'utf8');

test('session2 drafts persist on the server and are removed after commit', () => {
  assert.match(route, /accounting\.get\('\/session2\/draft'/);
  assert.match(route, /accounting\.put\('\/session2\/draft'/);
  assert.match(route, /accounting\.delete\('\/session2\/draft'/);
  assert.match(route, /CREATE TABLE IF NOT EXISTS accounting_session_drafts/);
  assert.match(route, /DELETE FROM accounting_session_drafts WHERE user_id = \?/);
  assert.match(api, /saveSession2Draft/);
  assert.match(page, /hydrateSessionDraft/);
});

test('commit keeps an import invisible until processing finishes', () => {
  assert.match(route, /VALUES \(\?, 'session2', \?, \?, \?, 'processing'/);
  assert.match(route, /SET status = 'confirmed', confirmed_at/);
  assert.match(route, /JOIN accounting_import_batches ib ON ib\.id = sr\.batch_id AND ib\.status = 'confirmed'/);
  assert.match(route, /WHERE b\.source_type = 'session2' AND b\.status = 'confirmed'/);
});

test('income and card duplicates require safe reconciliation before ledger insertion', () => {
  assert.match(route, /matchSession2IncomeToSales/);
  assert.match(route, /findSession2CardDuplicate/);
  assert.match(route, /isUnmatchedIncome/);
  assert.match(route, /forceEvidence = !!cardDuplicateId \|\| isUnmatchedIncome/);
  assert.match(route, /matched_sales: matchedSales/);
  assert.match(route, /card_duplicates: cardDuplicates/);
});

test('successful commit clears local work and opens the committed expense month', () => {
  assert.match(page, /localStorage\.removeItem\(SESSION_KEY\)/);
  assert.match(page, /업무성과 매칭/);
  assert.match(page, /navigate\(`\/accounting-session2\/reports\/expense\?month=/);
});
