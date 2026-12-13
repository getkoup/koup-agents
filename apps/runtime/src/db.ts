// The single seam to packages/db (agent A). Everything else imports the database from here.
import { apiDb, withActingUser, issueRunToken, revokeRunToken } from '@koup-agents/db';
import type { Sql as DbSql, TransactionSql, Db } from '@koup-agents/db';

export { entityRecords, creativeReport, metaReportScope, metaSpendCurrency, MetaSpendError, uploadOverview, uploadRecords, bookingOverview, bookingRecords } from '@koup-agents/db';
export { withActingUser, issueRunToken, revokeRunToken };
export type Sql = DbSql;
export type Tx = TransactionSql;
/** Anything that can run a tagged-template query: the pool or a transaction. */
export type Q = Db;

let _sql: Sql | null = null;
export function db(): Sql {
  if (!_sql) _sql = apiDb();
  return _sql;
}
export function setDbForTests(s: Sql): void { _sql = s; }
