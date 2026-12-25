import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { SyncDatabase, SyncStatement } from '../../src/server/accountSync';

// Asked of Node itself: Vitest refuses to bundle this module for a jsdom test on Node 22.
const { DatabaseSync: Sqlite } = process.getBuiltinModule('node:sqlite');

/** D1 for tests: the real schema in an in-memory SQLite, with `batch` as one transaction. */
export function syncDatabase(): SyncDatabase & { sqlite: DatabaseSync } {
  const sqlite = new Sqlite(':memory:');
  sqlite.exec(readFileSync('cloudflare/migrations/0001_account_sync.sql', 'utf8'));
  type Bound = SyncStatement & { run: () => unknown[] };
  const statement = (sql: string, values: unknown[]): Bound => ({
    bind: (...next) => statement(sql, next),
    run: () => sqlite.prepare(sql).all(...(values as string[]))
  });
  return {
    sqlite,
    prepare: (sql) => statement(sql, []),
    batch: async (statements) => {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((one) => ({ results: (one as Bound).run() }));
        sqlite.exec('COMMIT');
        return out;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    }
  };
}
