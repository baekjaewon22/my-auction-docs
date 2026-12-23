import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  sanitizeDocumentContent,
  sanitizeInlineStyle,
  sanitizeStoredHtml,
} from '../src/shared/html.ts';

test('저장 HTML에서 실행 가능한 태그·이벤트·URL을 제거한다', () => {
  const sanitized = sanitizeStoredHtml(`
    <script>alert(1)</script>
    <img src=x onerror="alert(1)">
    <a href="javascript:alert(1)" onclick="alert(2)">링크</a>
    <a href="javascript&#58;alert(3)">인코딩 링크</a>
  `);
  assert.doesNotMatch(sanitized, /script|onerror|onclick|javascript|alert\(/i);
  assert.match(sanitized, /<img>/);
  assert.match(sanitized, /<a>링크<\/a>/);
});

test('문서 서식과 표는 유지하고 위험한 CSS만 제거한다', () => {
  const sanitized = sanitizeStoredHtml(`
    <table style="width:100%;border-collapse:collapse"><tbody><tr>
      <td style="color:#123456;font-weight:700;background:url(javascript:alert(1))">내용</td>
    </tr></tbody></table>
  `);
  assert.match(sanitized, /<table style="width:100%;border-collapse:collapse">/);
  assert.match(sanitized, /<td style="color:#123456;font-weight:700">내용<\/td>/);
  assert.doesNotMatch(sanitized, /url\(|javascript/i);
  assert.equal(sanitizeInlineStyle('color:red;position:fixed;font-weight:600'), 'color:red;font-weight:600');
});

test('JSON 문서 내부의 HTML 필드도 재귀적으로 정제한다', () => {
  const content = JSON.stringify({
    extinguish: '<b style="color:red">유지</b><img src=x onerror=alert(1)>',
    nested: { special: '<a href="javascript:alert(1)">차단</a>' },
    amount: 100,
  });
  const parsed = JSON.parse(sanitizeDocumentContent(content));
  assert.match(parsed.extinguish, /<b style="color:red">유지<\/b><img>/);
  assert.doesNotMatch(parsed.extinguish, /onerror/i);
  assert.equal(parsed.nested.special, '<a>차단</a>');
  assert.equal(parsed.amount, 100);
});

test('위험한 렌더 지점과 저장 경로가 공통 정제기를 사용한다', () => {
  const property = readFileSync(new URL('../src/react-app/pages/PropertyReport.tsx', import.meta.url), 'utf8');
  const print = readFileSync(new URL('../src/react-app/pages/Print.tsx', import.meta.url), 'utf8');
  const minutesPage = readFileSync(new URL('../src/react-app/pages/MeetingMinutes.tsx', import.meta.url), 'utf8');
  const minutesRoute = readFileSync(new URL('../src/worker/routes/minutes.ts', import.meta.url), 'utf8');
  const documentsRoute = readFileSync(new URL('../src/worker/routes/documents.ts', import.meta.url), 'utf8');

  for (const source of [property, print, minutesPage]) {
    const unsafeAssignments = [...source.matchAll(/dangerouslySetInnerHTML=\{\{ __html: ([^}]+) \}\}/g)]
      .map((match) => match[1]);
    assert.ok(unsafeAssignments.length > 0);
    assert.ok(unsafeAssignments.every((assignment) => /sanitizeHtml|cleanHtml/.test(assignment)));
  }
  assert.match(minutesRoute, /escapeHtml\(d\.content\)/);
  assert.match(minutesRoute, /converted = sanitizeStoredHtml\(converted\)/);
  assert.match(documentsRoute, /initialContent = sanitizeDocumentContent\(initialContent\)/);
  assert.match(documentsRoute, /nextContent = sanitizeDocumentContent\(nextContent\)/);
});
