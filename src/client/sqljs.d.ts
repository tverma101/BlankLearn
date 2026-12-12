/**
 * Minimal types for sql.js (which ships no TypeScript declarations).
 * Only the surface the Anki exporter uses is declared.
 */
declare module 'sql.js' {
  export type SqlValue = number | string | Uint8Array | null;

  export interface QueryExecResult {
    columns: string[];
    values: SqlValue[][];
  }

  export class Database {
    constructor(data?: Uint8Array | ArrayLike<number>);
    run(sql: string, params?: SqlValue[]): Database;
    exec(sql: string): QueryExecResult[];
    export(): Uint8Array;
    close(): void;
  }

  export interface SqlJsStatic {
    Database: typeof Database;
  }

  export interface InitSqlJsConfig {
    locateFile?: (file: string, prefix: string) => string;
  }

  export default function initSqlJs(config?: InitSqlJsConfig): Promise<SqlJsStatic>;
}

/** The default (Node and browser) build, imported by path; see exportApkg.ts. */
declare module 'sql.js/dist/sql-wasm.js' {
  export * from 'sql.js';
  export { default } from 'sql.js';
}
