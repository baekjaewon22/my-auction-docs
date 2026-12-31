import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeRuntimeOrigin, runtimeUrl } from '../src/react-app/lib/runtimeUrl.ts';

test('web build preserves same-origin paths', () => {
  assert.equal(runtimeUrl('/api/auth/me', ''), '/api/auth/me');
});

test('mobile build prefixes server routes with the configured origin', () => {
  assert.equal(
    runtimeUrl('/api/auth/me', 'https://my-auction-docs.nic874.workers.dev'),
    'https://my-auction-docs.nic874.workers.dev/api/auth/me',
  );
  assert.equal(
    runtimeUrl('card/manage/profile', 'https://my-auction-docs.nic874.workers.dev'),
    'https://my-auction-docs.nic874.workers.dev/card/manage/profile',
  );
  assert.equal(
    runtimeUrl('/card/consultant', 'https://my-auction-docs.nic874.workers.dev'),
    'https://my-auction-docs.nic874.workers.dev/card/consultant',
  );
});

test('runtime origin rejects paths, insecure HTTP, and malformed values', () => {
  assert.throws(() => normalizeRuntimeOrigin('http://example.com'));
  assert.throws(() => normalizeRuntimeOrigin('https://example.com/path'));
  assert.throws(() => normalizeRuntimeOrigin('not-a-url'));
});

test('absolute and blob URLs are never rewritten', () => {
  assert.equal(runtimeUrl('https://example.com/file', 'https://office.example'), 'https://example.com/file');
  assert.equal(runtimeUrl('blob:test', 'https://office.example'), 'blob:test');
});
