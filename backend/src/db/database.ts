import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

export type Database = NodePgDatabase;

/** Walks wrapped Drizzle/pg errors to match a PostgreSQL SQLSTATE code (e.g. '23505'). */
export function hasPgErrorCode(error: unknown, code: string): boolean {
  for (
    let e = error as { code?: string; cause?: unknown } | undefined;
    e;
    e = e.cause as typeof e
  ) {
    if (e.code === code) return true;
  }
  return false;
}

export function isUniqueViolation(error: unknown): boolean {
  return hasPgErrorCode(error, '23505');
}

export function isCheckViolation(error: unknown): boolean {
  return hasPgErrorCode(error, '23514');
}
