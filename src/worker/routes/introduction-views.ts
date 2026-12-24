import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AuthEnv } from '../types';
import { authMiddleware, requireRole } from '../middleware/auth';
import { kstViewDate, validIntroductionEvent, validViewRange } from '../../shared/introduction-views';

const route = new Hono<AuthEnv>();
route.post('/view', bodyLimit({ maxSize: 512 }), async c => {
  const origin = new URL(c.req.url).origin;
  if (c.req.header('Origin') !== origin || c.req.header('Sec-Fetch-Site') === 'cross-site') return c.json({ error: 'Forbidden' }, 403);
  if (!c.req.header('Content-Type')?.startsWith('application/json')) return c.json({ error: 'JSON required' }, 415);
  if (/bot|crawler|spider|headless|preview/i.test(c.req.header('User-Agent') || '')) return c.body(null, 204);
  const body = await c.req.json().catch(() => null);
  if (!validIntroductionEvent(body)) return c.json({ error: 'Invalid view' }, 400);
  const day = kstViewDate();
  // Anonymous event IDs only. No IP address, user ID or browser identifier is stored.
  // The trigger increments the aggregate only when the event is first inserted.
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM introduction_view_events WHERE view_date < ?').bind(kstViewDate(Date.now() - 7 * 86400000)),
    c.env.DB.prepare('INSERT OR IGNORE INTO introduction_view_events(event_id, page, view_date) VALUES (?, ?, ?)').bind(body.eventId, body.page, day),
  ]);
  return c.body(null, 204);
});

route.get('/report', authMiddleware, requireRole('master', 'ceo', 'admin'), async c => {
  const user = c.get('user');
  if (user.login_type === 'freelancer' && user.role !== 'master') return c.json({ error: 'Forbidden' }, 403);
  const to = c.req.query('to') || kstViewDate();
  const from = c.req.query('from') || kstViewDate(Date.now() - 29 * 86400000);
  if (!validViewRange(from, to)) return c.json({ error: '조회 기간은 올바른 날짜로 최대 366일을 선택해 주세요.' }, 400);
  const [daily, totals, first] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT view_date, page, views FROM introduction_view_daily WHERE view_date BETWEEN ? AND ? ORDER BY view_date').bind(from, to),
    c.env.DB.prepare('SELECT page, SUM(views) AS views FROM introduction_view_daily GROUP BY page'),
    c.env.DB.prepare('SELECT MIN(view_date) AS first_date FROM introduction_view_daily'),
  ]);
  c.header('Cache-Control', 'no-store');
  return c.json({ from, to, daily: daily.results, totals: totals.results, firstDate: (first.results[0] as { first_date: string | null })?.first_date || null });
});
export default route;
