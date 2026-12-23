import { ensureDatabaseTask } from './ensure-once.ts';

const USER_PROFILE_COLUMNS = [
  { name: 'resigned_at', definition: 'TEXT' },
  { name: 'myauction_id', definition: "TEXT NOT NULL DEFAULT ''" },
  { name: 'myauction_pw', definition: "TEXT NOT NULL DEFAULT ''" },
  { name: 'report_permission', definition: "TEXT NOT NULL DEFAULT 'basic'" },
] as const;

async function userColumnNames(db: D1Database): Promise<Set<string>> {
  const columns = await db.prepare('PRAGMA table_info(users)').all<{ name: string }>();
  return new Set((columns.results || []).map((column) => column.name));
}

/** 사용자 프로필 호환 열을 DB별 한 번만 확인하고, 실패 시 다음 요청에서 재시도한다. */
export function ensureUserProfileSchema(db: D1Database): Promise<void> {
  return ensureDatabaseTask(db, 'user-profile-schema-v2', async () => {
    const names = await userColumnNames(db);
    for (const column of USER_PROFILE_COLUMNS) {
      if (names.has(column.name)) continue;
      try {
        await db.prepare(`ALTER TABLE users ADD COLUMN ${column.name} ${column.definition}`).run();
        names.add(column.name);
      } catch (error) {
        // 다른 Worker가 동시에 같은 열을 추가한 경우만 성공으로 간주한다.
        const refreshed = await userColumnNames(db);
        if (!refreshed.has(column.name)) throw error;
        for (const name of refreshed) names.add(name);
      }
    }
  });
}
