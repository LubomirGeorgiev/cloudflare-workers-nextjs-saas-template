import { sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

/**
 * One value of an INSERT ... SELECT, encoded as its column stores it. Such an insert skips the
 * schema defaults, so the caller binds every column, also `id`.
 */
export function insertSelectValue({ column, value }: { column: SQLiteColumn; value: unknown }): SQL.Aliased {
  return sql`${sql.param(value, column)}`.as(column.name);
}
