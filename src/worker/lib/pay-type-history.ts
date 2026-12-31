import { ensureDatabaseTask } from './ensure-once.ts';

export type PayType = 'salary' | 'commission';

export type PayTypeHistorySnapshot = {
  pay_type: PayType;
  commission_rate: number;
  salary: number;
  net_salary?: number | null;
  standard_sales: number;
  grade: string;
  position_allowance: number;
  effective_month?: string;
};

export async function ensurePayTypeHistoryTable(db: D1Database): Promise<void> {
  return ensureDatabaseTask(db, 'pay-type-history-schema-v1', async () => {
    await db.prepare(`
    CREATE TABLE IF NOT EXISTS user_pay_type_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      effective_month TEXT NOT NULL,
      pay_type TEXT NOT NULL CHECK (pay_type IN ('salary', 'commission')),
      commission_rate REAL NOT NULL DEFAULT 0,
      salary INTEGER NOT NULL DEFAULT 0,
      net_salary INTEGER,
      standard_sales INTEGER NOT NULL DEFAULT 0,
      grade TEXT NOT NULL DEFAULT '',
      position_allowance INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT '',
      changed_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, effective_month, source)
    )
  `).run();
    await db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_user_pay_type_history_user_month
    ON user_pay_type_history(user_id, effective_month)
    `).run();
  });
}

export function ensureNetSalaryColumn(db: D1Database): Promise<void> {
  return ensureDatabaseTask(db, 'pay-type-history-net-salary', async () => {
    await ensurePayTypeHistoryTable(db);
    const columns = await db.prepare('PRAGMA table_info(user_pay_type_history)').all<{ name: string }>();
    if (columns.results.some(column => column.name === 'net_salary')) return;
    try {
      await db.prepare('ALTER TABLE user_pay_type_history ADD COLUMN net_salary INTEGER').run();
    } catch (error) {
      if (!/duplicate column name: net_salary/i.test(String(error))) throw error;
    }
  });
}

export function normalizeYearMonth(value: unknown): string {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})$/);
  return match ? text : '';
}

export function currentKstMonth(): string {
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function previousMonth(month: string): string {
  const normalized = normalizeYearMonth(month);
  if (!normalized) return '';
  const [yearText, monthText] = normalized.split('-');
  let year = Number(yearText);
  let m = Number(monthText) - 1;
  if (m === 0) {
    year -= 1;
    m = 12;
  }
  return `${year}-${String(m).padStart(2, '0')}`;
}

export async function getPayTypeSnapshotForMonth(
  db: D1Database,
  userId: string,
  month: string,
  fallback: Partial<PayTypeHistorySnapshot> = {},
): Promise<PayTypeHistorySnapshot> {
  await ensureNetSalaryColumn(db);
  const row = await db.prepare(`
    SELECT pay_type, commission_rate, salary, standard_sales, grade, position_allowance, effective_month
    FROM user_pay_type_history
    WHERE user_id = ? AND effective_month <= ?
    ORDER BY effective_month DESC, created_at DESC, rowid DESC
    LIMIT 1
  `).bind(userId, month).first<any>();
  const earliestRow = row ? null : await db.prepare(`
    SELECT pay_type, commission_rate, salary, standard_sales, grade, position_allowance, effective_month
    FROM user_pay_type_history
    WHERE user_id = ?
    ORDER BY effective_month ASC, created_at ASC, rowid ASC
    LIMIT 1
  `).bind(userId).first<any>();
  const resolved = row || earliestRow;
  // NULL inherits the last explicit setting. Zero explicitly restores gross payroll.
  const netSalarySetting = row?.pay_type === 'salary' ? await db.prepare(`
    SELECT CASE WHEN pay_type = 'commission' OR source = 'employee_conversion' THEN 0 ELSE net_salary END AS amount
    FROM user_pay_type_history
    WHERE user_id = ? AND effective_month <= ?
      AND (net_salary IS NOT NULL OR pay_type = 'commission' OR source = 'employee_conversion')
    ORDER BY effective_month DESC, created_at DESC, rowid DESC
    LIMIT 1
  `).bind(userId, month).first<{ amount: number }>() : null;

  return {
    pay_type: (resolved?.pay_type || fallback.pay_type || 'salary') as PayType,
    commission_rate: Number(resolved?.commission_rate ?? fallback.commission_rate ?? 0),
    salary: Number(resolved?.salary ?? fallback.salary ?? 0),
    net_salary: netSalarySetting?.amount || null,
    standard_sales: Number(resolved?.standard_sales ?? fallback.standard_sales ?? 0),
    grade: String(resolved?.grade ?? fallback.grade ?? ''),
    position_allowance: Number(resolved?.position_allowance ?? fallback.position_allowance ?? 0),
    effective_month: resolved?.effective_month,
  };
}

export async function getPayTypeHistoryRows(db: D1Database, userId: string): Promise<PayTypeHistorySnapshot[]> {
  await ensurePayTypeHistoryTable(db);
  const result = await db.prepare(`
    SELECT pay_type, commission_rate, salary, standard_sales, grade, position_allowance, effective_month
    FROM user_pay_type_history
    WHERE user_id = ?
    ORDER BY effective_month ASC, created_at ASC, rowid ASC
  `).bind(userId).all<any>();
  return (result.results || []).map((row: any) => ({
    pay_type: (row.pay_type || 'salary') as PayType,
    commission_rate: Number(row.commission_rate || 0),
    salary: Number(row.salary || 0),
    standard_sales: Number(row.standard_sales || 0),
    grade: String(row.grade || ''),
    position_allowance: Number(row.position_allowance || 0),
    effective_month: String(row.effective_month || ''),
  }));
}

export function resolvePayTypeFromHistory(
  rows: PayTypeHistorySnapshot[],
  month: string,
  fallback: PayType,
): PayType {
  return resolvePayTypeSnapshotFromHistory(rows, month, { pay_type: fallback }).pay_type;
}

export function resolvePayTypeSnapshotFromHistory(
  rows: PayTypeHistorySnapshot[],
  month: string,
  fallback: Partial<PayTypeHistorySnapshot> = {},
): PayTypeHistorySnapshot {
  let resolved: Partial<PayTypeHistorySnapshot> = rows[0] || fallback;
  for (const row of rows) {
    if ((row.effective_month || '') <= month) resolved = row;
    else break;
  }
  return {
    pay_type: (resolved.pay_type || fallback.pay_type || 'salary') as PayType,
    commission_rate: Number(resolved.commission_rate ?? fallback.commission_rate ?? 0),
    salary: Number(resolved.salary ?? fallback.salary ?? 0),
    standard_sales: Number(resolved.standard_sales ?? fallback.standard_sales ?? 0),
    grade: String(resolved.grade ?? fallback.grade ?? ''),
    position_allowance: Number(resolved.position_allowance ?? fallback.position_allowance ?? 0),
    effective_month: resolved.effective_month,
  };
}

export function payTypeAtMonthSql(userIdExpr: string, monthExpr: string, fallbackExpr: string): string {
  return payTypeValueAtMonthSql(userIdExpr, monthExpr, 'pay_type', `COALESCE(${fallbackExpr}, 'salary')`);
}

type PayTypeHistoryValueField =
  | 'pay_type'
  | 'commission_rate'
  | 'salary'
  | 'standard_sales'
  | 'grade'
  | 'position_allowance';

export function payTypeValueAtMonthSql(
  userIdExpr: string,
  monthExpr: string,
  field: PayTypeHistoryValueField,
  fallbackExpr: string,
): string {
  return `COALESCE(
    (
      SELECT h.${field}
      FROM user_pay_type_history h
      WHERE h.user_id = ${userIdExpr}
        AND h.effective_month <= ${monthExpr}
      ORDER BY h.effective_month DESC, h.created_at DESC, h.rowid DESC
      LIMIT 1
    ),
    (
      SELECT h.${field}
      FROM user_pay_type_history h
      WHERE h.user_id = ${userIdExpr}
      ORDER BY h.effective_month ASC, h.created_at ASC, h.rowid ASC
      LIMIT 1
    ),
    ${fallbackExpr}
  )`;
}
