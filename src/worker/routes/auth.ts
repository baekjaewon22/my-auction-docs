import { Hono } from 'hono';
import { resolveLoginSessionType } from '../../shared/login-session.ts';
import type { AuthEnv, User } from '../types.ts';
import { createToken, hashPassword, verifyPassword, authMiddleware } from '../middleware/auth.ts';
import { sendAlimtalkByTemplate, normalizePhone } from '../alimtalk.ts';
import { normalizeBranchName } from '../lib/branchAliases.ts';
import {
  MIN_PASSWORD_LENGTH,
  createSecureToken,
  createSixDigitCode,
  hashResetSecret,
  passwordNeedsRehash,
} from '../../shared/password-security.ts';
import { ensurePasswordSecuritySchema } from '../lib/password-security-schema.ts';
import { ensureUserProfileSchema } from '../lib/user-profile-schema.ts';

const auth = new Hono<AuthEnv>();

const RESET_CODE_TTL_MS = 3 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 5 * 60 * 1000;
const RESET_RATE_WINDOW_MS = 15 * 60 * 1000;
const RESET_RATE_LIMIT = 3;
const RESET_MAX_ATTEMPTS = 5;
const FORGOT_RESPONSE = '입력한 정보와 일치하는 계정이 있으면 인증번호가 발송됩니다.';
const LOGIN_FAILURE_LIMIT = 5;
const LOGIN_IP_FAILURE_LIMIT = 25;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const REGISTER_RESPONSE = '회원가입 요청이 접수되었습니다. 관리자 승인 후 로그인할 수 있습니다.';

type AuthUserWithTeamName = User & { team_name?: string };
type LoginRateLimitKey = { hash: string; limit: number };

async function loginRateLimitKeys(c: { req: { header(name: string): string | undefined } }, email: string): Promise<LoginRateLimitKey[]> {
  const ip = c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || 'unknown';
  const [accountHash, ipHash] = await Promise.all([
    hashResetSecret(`login-account:${email.trim().toLowerCase()}`),
    hashResetSecret(`login-ip:${ip}`),
  ]);
  return [
    { hash: accountHash, limit: LOGIN_FAILURE_LIMIT },
    { hash: ipHash, limit: LOGIN_IP_FAILURE_LIMIT },
  ];
}

async function loginLockedUntil(db: D1Database, keys: LoginRateLimitKey[], now: number): Promise<number> {
  const rows = await db.prepare(`
    SELECT locked_until FROM auth_login_rate_limits
    WHERE identifier_hash IN (?, ?) AND locked_until > ?
  `).bind(keys[0].hash, keys[1].hash, now).all<{ locked_until: number }>();
  return Math.max(0, ...(rows.results || []).map((row) => Number(row.locked_until) || 0));
}

async function recordLoginFailure(db: D1Database, keys: LoginRateLimitKey[], now: number): Promise<number> {
  const cutoff = now - LOGIN_FAILURE_WINDOW_MS;
  const statements = keys.map((key) => db.prepare(`
    INSERT INTO auth_login_rate_limits (identifier_hash, failure_count, locked_until, updated_at)
    VALUES (?, 1, 0, ?)
    ON CONFLICT(identifier_hash) DO UPDATE SET
      failure_count = CASE
        WHEN auth_login_rate_limits.updated_at < ? THEN 1
        ELSE auth_login_rate_limits.failure_count + 1
      END,
      locked_until = CASE
        WHEN (CASE
          WHEN auth_login_rate_limits.updated_at < ? THEN 1
          ELSE auth_login_rate_limits.failure_count + 1
        END) >= ? THEN ?
        ELSE auth_login_rate_limits.locked_until
      END,
      updated_at = excluded.updated_at
  `).bind(key.hash, now, cutoff, cutoff, key.limit, now + LOGIN_LOCK_MS));
  await db.batch(statements);
  return loginLockedUntil(db, keys, now);
}

async function clearLoginAccountFailure(db: D1Database, key: LoginRateLimitKey): Promise<void> {
  await db.prepare('DELETE FROM auth_login_rate_limits WHERE identifier_hash = ?')
    .bind(key.hash).run();
}

// POST /api/auth/register
auth.post('/register', async (c) => {
  const { email, password, name, phone, branch, login_type } = await c.req.json<{
    email: string; password: string; name: string; phone: string; branch?: string; login_type?: string;
  }>();

  if (!email || !password || !name || !phone) {
    return c.json({ error: '이메일, 비밀번호, 이름, 전화번호는 필수입니다.' }, 400);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return c.json({ error: `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.` }, 400);
  }

  const db = c.env.DB;

  const id = crypto.randomUUID();
  const password_hash = await hashPassword(password);

  const existing = await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existing) return c.json({ message: REGISTER_RESPONSE }, 201);

  try {
    await db.prepare(
      'INSERT INTO users (id, email, password_hash, name, phone, role, branch, department, login_type, approved, hire_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, email, password_hash, name, phone, 'member', normalizeBranchName(branch), '', login_type || 'employee', 0, '2026-03-01').run();
  } catch (error) {
    if (!/unique|users\.email/i.test(String(error))) throw error;
  }

  return c.json({ message: REGISTER_RESPONSE }, 201);
});

// POST /api/auth/login
auth.post('/login', async (c) => {
  const { email, password, login_type } = await c.req.json<{ email: string; password: string; login_type?: string }>();
  if (!email || !password) return c.json({ error: '이메일과 비밀번호를 입력하세요.' }, 400);

  const db = c.env.DB;
  await ensurePasswordSecuritySchema(db);
  const now = Date.now();
  const rateLimitKeys = await loginRateLimitKeys(c, email);
  const lockedUntil = await loginLockedUntil(db, rateLimitKeys, now);
  if (lockedUntil > now) {
    c.header('Retry-After', String(Math.max(1, Math.ceil((lockedUntil - now) / 1000))));
    return c.json({ error: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해주세요.' }, 429);
  }
  const user = await db.prepare(`
    SELECT u.*, COALESCE(t.name, '') AS team_name
    FROM users u
    LEFT JOIN teams t ON t.id = u.team_id
    WHERE u.email = ?
  `).bind(email).first<AuthUserWithTeamName>();
  const valid = user ? await verifyPassword(password, user.password_hash) : false;
  if (!user || !valid) {
    const nextLockedUntil = await recordLoginFailure(db, rateLimitKeys, now);
    if (nextLockedUntil > now) {
      c.header('Retry-After', String(Math.ceil((nextLockedUntil - now) / 1000)));
      return c.json({ error: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해주세요.' }, 429);
    }
    return c.json({ error: '이메일 또는 비밀번호가 올바르지 않습니다.' }, 401);
  }

  await clearLoginAccountFailure(db, rateLimitKeys[0]);

  if (passwordNeedsRehash(user.password_hash)) {
    return c.json({
      error: '보안 강화를 위해 비밀번호 재설정이 필요합니다.',
      code: 'password_reset_required',
    }, 403);
  }

  if (!user.approved) {
    return c.json({ error: '관리자 승인 대기 중입니다. 승인 후 로그인할 수 있습니다.' }, 403);
  }

  // 로그인 타입 검증 (일반 ↔ 프리랜서 분리, master는 양쪽 모두 허용)
  const userLoginType = (user as any).login_type || 'employee';
  const requestType = login_type || 'employee';
  if (user.role !== 'master' && userLoginType !== requestType) {
    return c.json({ error: requestType === 'freelancer' ? '프리랜서 계정이 아닙니다. 일반 로그인을 이용해주세요.' : '일반 계정이 아닙니다. 프리랜서 로그인을 이용해주세요.' }, 403);
  }
  const sessionLoginType = resolveLoginSessionType(user.role, userLoginType, requestType);

  const token = await createToken({
    sub: user.id, email: user.email, name: user.name, phone: user.phone,
    role: user.role, team_id: user.team_id, branch: user.branch, department: user.department,
    position_title: user.position_title,
    login_type: sessionLoginType,
    auth_version: user.auth_version || 0,
  }, c.env);

  return c.json({
    token,
    user: { id: user.id, email: user.email, name: user.name, phone: user.phone,
      role: user.role, team_id: user.team_id, team_name: user.team_name || '', branch: user.branch, department: user.department,
      position_title: user.position_title,
      login_type: sessionLoginType,
      myauction_id: (user as any).myauction_id || '',
      has_myauction_credentials: (user as any).myauction_id && (user as any).myauction_pw ? 1 : 0,
      report_permission: (user as any).report_permission || 'basic' },
  });
});

// GET /api/auth/me
auth.get('/me', authMiddleware, async (c) => {
  const payload = c.get('user');
  if (payload.auth_type === 'service_token') {
    return c.json({
      user: {
        id: payload.sub,
        email: payload.email,
        name: payload.name,
        role: payload.role,
        team_id: payload.team_id,
        team_name: '',
        branch: payload.branch,
        department: payload.department,
        auth_type: payload.auth_type,
        service_token_id: payload.service_token_id,
        service_token_scope: payload.service_token_scope,
      },
    });
  }

  const db = c.env.DB;
  await ensureUserProfileSchema(db);
  const user = await db.prepare(`
    SELECT u.id, u.email, u.name, u.phone, u.role, u.team_id, COALESCE(t.name, '') AS team_name,
      u.branch, u.department, u.position_title, u.saved_signature, u.login_type, u.created_at,
      COALESCE(u.myauction_id, '') AS myauction_id,
      CASE WHEN COALESCE(u.myauction_id, '') != '' AND COALESCE(u.myauction_pw, '') != '' THEN 1 ELSE 0 END AS has_myauction_credentials,
      COALESCE(u.report_permission, 'basic') AS report_permission
    FROM users u
    LEFT JOIN teams t ON t.id = u.team_id
    WHERE u.id = ?
  `).bind(payload.sub).first();
  if (!user) return c.json({ error: '사용자를 찾을 수 없습니다.' }, 404);
  return c.json({
    user: {
      ...user,
      login_type: payload.login_type || (user as any).login_type || 'employee',
    },
  });
});

// ━━━ 비밀번호 찾기 ━━━

// POST /api/auth/forgot-password/send — 인증코드 발송
auth.post('/forgot-password/send', async (c) => {
  const { email, name, phone } = await c.req.json<{ email: string; name: string; phone: string }>();
  if (!email || !name || !phone) return c.json({ error: '이메일, 이름, 전화번호를 모두 입력하세요.' }, 400);

  const db = c.env.DB;
  await ensurePasswordSecuritySchema(db);
  const user = await db.prepare(
    "SELECT id, name, phone FROM users WHERE email = ? AND approved = 1 AND role != 'resigned'"
  ).bind(email.trim()).first<{ id: string; name: string; phone: string }>();

  // 이름과 전화번호 일치 확인
  const normalizedInput = normalizePhone(phone);
  const normalizedDB = normalizePhone(user?.phone || '');
  if (!user || user.name !== name.trim() || normalizedInput !== normalizedDB) {
    return c.json({ success: true, message: FORGOT_RESPONSE, challenge_id: createSecureToken(18) });
  }

  const now = Date.now();
  await db.prepare('DELETE FROM password_reset_challenges WHERE created_at < ?').bind(now - 24 * 60 * 60 * 1000).run();
  const recent = await db.prepare(
    'SELECT COUNT(*) as cnt FROM password_reset_challenges WHERE user_id = ? AND created_at >= ?'
  ).bind(user.id, now - RESET_RATE_WINDOW_MS).first<{ cnt: number }>();
  if ((recent?.cnt || 0) >= RESET_RATE_LIMIT) {
    return c.json({ success: true, message: FORGOT_RESPONSE, challenge_id: createSecureToken(18) });
  }

  const challengeId = crypto.randomUUID();
  const code = createSixDigitCode();
  const codeHash = await hashResetSecret(`${challengeId}:${code}`);
  await db.prepare(
    `INSERT INTO password_reset_challenges
      (id, user_id, code_hash, expires_at, attempts, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  ).bind(challengeId, user.id, codeHash, now + RESET_CODE_TTL_MS, now).run();

  // 알림톡 발송 (비밀번호 재설정 전용 템플릿)
  try {
    await sendAlimtalkByTemplate(
      c.env as unknown as Record<string, unknown>, 'PW_RESET',
      { verify_code: code },
      [user.phone],
    );
  } catch {
    await db.prepare('DELETE FROM password_reset_challenges WHERE id = ?').bind(challengeId).run();
    return c.json({ error: '인증번호 발송에 실패했습니다. 잠시 후 다시 시도해주세요.' }, 500);
  }

  return c.json({ success: true, message: FORGOT_RESPONSE, challenge_id: challengeId });
});

// POST /api/auth/forgot-password/verify — 인증코드 확인
auth.post('/forgot-password/verify', async (c) => {
  const { challenge_id, code } = await c.req.json<{ challenge_id: string; code: string }>();
  if (!challenge_id || !code) return c.json({ error: '인증 요청과 인증코드를 입력하세요.' }, 400);

  const now = Date.now();
  await ensurePasswordSecuritySchema(c.env.DB);
  const challenge = await c.env.DB.prepare(
    `SELECT id, code_hash, expires_at, attempts, verified_at
     FROM password_reset_challenges WHERE id = ?`
  ).bind(challenge_id).first<{
    id: string; code_hash: string; expires_at: number; attempts: number; verified_at: number | null;
  }>();
  if (!challenge || challenge.expires_at < now || challenge.attempts >= RESET_MAX_ATTEMPTS || challenge.verified_at) {
    return c.json({ error: '유효하지 않거나 만료된 인증 요청입니다. 다시 시도해주세요.' }, 400);
  }

  const submittedHash = await hashResetSecret(`${challenge_id}:${code.trim()}`);
  if (submittedHash !== challenge.code_hash) {
    await c.env.DB.prepare(
      'UPDATE password_reset_challenges SET attempts = attempts + 1 WHERE id = ? AND verified_at IS NULL'
    ).bind(challenge_id).run();
    return c.json({ error: '인증번호가 일치하지 않습니다.' }, 400);
  }

  const resetToken = createSecureToken();
  const resetTokenHash = await hashResetSecret(resetToken);
  const verified = await c.env.DB.prepare(
    `UPDATE password_reset_challenges
     SET verified_at = ?, reset_token_hash = ?, reset_expires_at = ?
     WHERE id = ? AND verified_at IS NULL AND attempts < ? AND expires_at >= ?`
  ).bind(now, resetTokenHash, now + RESET_TOKEN_TTL_MS, challenge_id, RESET_MAX_ATTEMPTS, now).run();
  if ((verified.meta?.changes || 0) !== 1) {
    return c.json({ error: '이미 사용되었거나 만료된 인증 요청입니다.' }, 409);
  }

  return c.json({ success: true, reset_token: resetToken });
});

// POST /api/auth/forgot-password/reset — 비밀번호 재설정
auth.post('/forgot-password/reset', async (c) => {
  const { reset_token, new_password } = await c.req.json<{ reset_token: string; new_password: string }>();
  if (!reset_token || !new_password) return c.json({ error: '토큰과 새 비밀번호를 입력하세요.' }, 400);
  if (new_password.length < MIN_PASSWORD_LENGTH) return c.json({ error: `비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상이어야 합니다.` }, 400);

  const db = c.env.DB;
  await ensurePasswordSecuritySchema(db);
  const now = Date.now();
  const tokenHash = await hashResetSecret(reset_token);
  const stored = await db.prepare(
    `SELECT id, user_id FROM password_reset_challenges
     WHERE reset_token_hash = ? AND verified_at IS NOT NULL AND consumed_at IS NULL AND reset_expires_at >= ?`
  ).bind(tokenHash, now).first<{ id: string; user_id: string }>();
  if (!stored) return c.json({ error: '유효하지 않거나 만료된 재설정 요청입니다.' }, 400);

  const newHash = await hashPassword(new_password);
  const claimed = await db.prepare(
    'UPDATE password_reset_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND reset_token_hash = ?'
  ).bind(now, stored.id, tokenHash).run();
  if ((claimed.meta?.changes || 0) !== 1) return c.json({ error: '이미 사용된 재설정 요청입니다.' }, 409);

  await db.prepare(
    "UPDATE users SET password_hash = ?, auth_version = auth_version + 1, updated_at = datetime('now') WHERE id = ?"
  ).bind(newHash, stored.user_id).run();

  return c.json({ success: true, message: '비밀번호가 변경되었습니다.' });
});

export default auth;
