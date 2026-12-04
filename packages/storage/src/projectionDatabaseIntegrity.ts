import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

/** 候选和活动投影均执行完整 SQLite 页面核查。 */
export function checkProjectionIntegrity(database: DatabaseSync, label: string): void {
  const rows = database.prepare('PRAGMA quick_check').all();
  const values = rows.flatMap((row) => Object.values(row)).map(String);
  if (values.length !== 1 || values[0] !== 'ok') throw new Error(`${label} quick_check 失败：${values.join('; ')}`);
}

// 只有独立的完整性核查线程持有此输入，原连接依然由投影运行时负责。
if (parentPort && workerData?.kind === 'projectionIntegrity') {
  const database = new DatabaseSync(workerData.path, { readOnly: true });
  try {
    checkProjectionIntegrity(database, 'index.db');
  } finally {
    database.close();
  }
  parentPort.postMessage(true);
}
