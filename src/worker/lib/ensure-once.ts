const tasksByDatabase = new WeakMap<object, Map<string, Promise<void>>>();

/** 같은 Worker isolate와 D1 바인딩에서 스키마 보정 작업을 한 번만 수행한다. */
export function ensureDatabaseTask(
  db: object,
  taskKey: string,
  task: () => Promise<void>,
): Promise<void> {
  const databaseKey = db;
  let tasks = tasksByDatabase.get(databaseKey);
  if (!tasks) {
    tasks = new Map();
    tasksByDatabase.set(databaseKey, tasks);
  }
  const existing = tasks.get(taskKey);
  if (existing) return existing;

  const pending = task().catch((error) => {
    tasks?.delete(taskKey);
    throw error;
  });
  tasks.set(taskKey, pending);
  return pending;
}
