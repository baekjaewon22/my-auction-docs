import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decryptCredential, encryptCredential, isEncryptedCredential } from '../src/worker/lib/credential-encryption.ts';

test('외부 자격증명은 AES-GCM 암호문으로 저장하고 필요할 때만 복호화한다', async () => {
  const env = { CREDENTIAL_ENCRYPTION_KEY: 'test-credential-key-with-sufficient-entropy' } as unknown as Env;
  const encrypted = await encryptCredential('secret-password', env);
  assert.equal(isEncryptedCredential(encrypted), true);
  assert.notEqual(encrypted.includes('secret-password'), true);
  assert.deepEqual(await decryptCredential(encrypted, env), {
    value: 'secret-password', legacyPlaintext: false,
  });
  assert.deepEqual(await decryptCredential('legacy-password', env), {
    value: 'legacy-password', legacyPlaintext: true,
  });
});

test('회의록 다운로드는 쿼리 토큰 없이 표준 인증만 사용한다', () => {
  const source = readFileSync(new URL('../src/worker/routes/minutes.ts', import.meta.url), 'utf8');
  assert.match(source, /minutes\.use\('\*', authMiddleware\)/);
  assert.doesNotMatch(source, /c\.req\.query\('token'\)/);
  assert.doesNotMatch(source, /verifyToken/);
});

test('Claude 키는 Worker secret을 사용하고 사용자 테이블에서 조회하지 않는다', () => {
  const source = readFileSync(new URL('../src/worker/routes/minutes.ts', import.meta.url), 'utf8');
  const profile = readFileSync(new URL('../src/react-app/pages/Profile.tsx', import.meta.url), 'utf8');
  assert.match(source, /ANTHROPIC_API_KEY/);
  assert.doesNotMatch(source, /SELECT api_key FROM users/);
  assert.doesNotMatch(profile, /Claude API Key/);
});

test('운영 보안 헤더·동일출처 CORS·일반화된 오류 응답을 적용한다', () => {
  const worker = readFileSync(new URL('../src/worker/index.ts', import.meta.url), 'utf8');
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const wrangler = JSON.parse(readFileSync(new URL('../wrangler.json', import.meta.url), 'utf8'));
  assert.match(worker, /object-src 'none'/);
  assert.match(worker, /corsAllowedOrigins/);
  assert.match(worker, /request_id: requestId/);
  assert.doesNotMatch(worker, /return c\.json\(\{ error: err\.message/);
  assert.match(headers, /Strict-Transport-Security/);
  assert.equal(wrangler.vars.ALL_FOR_ONE_FRAME_ANCESTORS, '');
  assert.equal(wrangler.vars.CORS_ALLOWED_ORIGINS, 'https://localhost');
  assert.match(worker, /app\.use\('\/card\/\*', cors\(\{/);
  assert.match(worker, /app\.use\('\/api\/\*', cors\(\{[^}]*allowHeaders:\s*\[[^\]]*'X-Source-Page'/);
  assert.match(worker, /corsAllowedOrigins\(c\)\.includes\(origin\) \? origin : ''/);
});

test('중간 위험 API는 당사자·지사·사용자 범위를 강제한다', () => {
  const cooperation = readFileSync(new URL('../src/worker/routes/cooperation.ts', import.meta.url), 'utf8');
  const users = readFileSync(new URL('../src/worker/routes/users.ts', import.meta.url), 'utf8');
  const teams = readFileSync(new URL('../src/worker/routes/teams.ts', import.meta.url), 'utf8');
  const journal = readFileSync(new URL('../src/worker/routes/journal.ts', import.meta.url), 'utf8');
  const notes = readFileSync(new URL('../src/worker/routes/admin-notes.ts', import.meta.url), 'utf8');

  assert.match(cooperation, /요청 당사자만 완료 처리/);
  assert.match(cooperation, /INNER JOIN cooperation_requests[\s\S]*?요청 당사자만 사진을 조회/);
  assert.match(users, /본인 지사의 가입 요청만 승인/);
  assert.match(users, /users\.post\('\/:id\/reject', requireHumanUser\(\)[\s\S]*?본인 지사의 가입 요청만 거절/);
  assert.match(users, /users\.get\('\/:id\/alimtalk-settings'[\s\S]*?currentUser\.sub !== id/);
  assert.match(teams, /user\.role === 'manager'[\s\S]*?본인 팀만 변경/);
  assert.match(teams, /teams\.post\('\/', requireHumanUser\(\)/);
  assert.match(teams, /teams\.post\('\/:id\/members', requireHumanUser\(\)/);
  assert.match(teams, /teams\.delete\('\/:id\/members\/:userId', requireHumanUser\(\)/);
  assert.match(teams, /canChangeUserRole\(user\.role, target\.role\)/);
  assert.match(teams, /user\.role === 'admin' && !sameBranchName\(user\.branch, target\.branch\)/);
  assert.match(journal, /journal\.get\('\/dismissed-alerts'[\s\S]*?dismissed_by = \?/);
  assert.match(notes, /delete note\.author_branch;[\s\S]*?delete note\.author_department/);
});

test('내부 수동 엔드포인트와 외부 cases 경로를 정확히 인증한다', () => {
  const worker = readFileSync(new URL('../src/worker/index.ts', import.meta.url), 'utf8');
  const cases = readFileSync(new URL('../src/worker/routes/cases.ts', import.meta.url), 'utf8');
  for (const route of [
    '_manual-community-alimtalk-resend',
    '_manual-alimtalk-refresh-status',
    '_manual-alimtalk-templates',
  ]) {
    assert.match(worker, new RegExp(`${route}', authMiddleware, requireHumanMaster`));
  }
  assert.match(worker, /_test-slack-sales-proxy', authMiddleware, requireHumanMaster/);
  assert.match(worker, /테스트 수신 전화번호를 명시해주세요/);
  assert.match(cases, /path === '\/api\/cases'/);
  assert.match(cases, /secureTextEqual/);
});

test('HTML·SVG 다운로드는 실행 불가 형식과 nosniff로 제공한다', () => {
  const briefing = readFileSync(new URL('../src/worker/routes/briefing-materials.ts', import.meta.url), 'utf8');
  const notes = readFileSync(new URL('../src/worker/routes/admin-notes.ts', import.meta.url), 'utf8');
  for (const source of [briefing, notes]) {
    assert.match(source, /storedType\.includes\('text\/html'\)/);
    assert.match(source, /storedType\.includes\('image\/svg'\)/);
    assert.match(source, /X-Content-Type-Options': 'nosniff'/);
  }
});

test('JWT 검증 알고리즘을 HS256으로 제한하고 OAuth 토큰을 로그에 남기지 않는다', () => {
  const auth = readFileSync(new URL('../src/worker/middleware/auth.ts', import.meta.url), 'utf8');
  const printSession = readFileSync(new URL('../src/worker/lib/print-render-session.ts', import.meta.url), 'utf8');
  const driveClient = readFileSync(new URL('../src/react-app/lib/drive.ts', import.meta.url), 'utf8');

  assert.match(auth, /jwtVerify\(token, jwtSecret\(env\), \{ algorithms: \['HS256'\] \}\)/);
  assert.match(printSession, /algorithms: \['HS256'\]/);
  assert.doesNotMatch(driveClient, /token response/);
  assert.doesNotMatch(driveClient, /console\.log\([^\n]*resp/);
});

test('관리 API 오류는 전역 일반화 오류 처리기로 전달한다', () => {
  const worker = readFileSync(new URL('../src/worker/index.ts', import.meta.url), 'utf8');
  const alimtalk = readFileSync(new URL('../src/worker/routes/alimtalk.ts', import.meta.url), 'utf8');
  const drive = readFileSync(new URL('../src/worker/routes/drive.ts', import.meta.url), 'utf8');

  assert.match(worker, /서버 오류가 발생했습니다/);
  assert.doesNotMatch(alimtalk, /c\.json\(\{ error: err\.message \}, 500\)/);
  assert.doesNotMatch(drive, /c\.json\(\{ error: err\.message \|\| String\(err\) \}, 500\)/);
});
