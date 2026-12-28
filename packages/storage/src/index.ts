export {
  Db,
  TransactionLost,
  beforeUpdatePath,
  forgetBeforeUpdate,
  makePrivateFile,
  restoreIntentPath,
} from './db';
export type { Row, SqlValue } from './db';
export { MIGRATIONS } from './schema';

/** Parse the `doc` column of rows. */
export const docs = <T>(rows: Array<{ doc: unknown }>): T[] =>
  rows.map((r) => JSON.parse(String(r.doc)) as T);
export const doc = <T>(row: { doc: unknown } | undefined): T | undefined =>
  row ? (JSON.parse(String(row.doc)) as T) : undefined;
export * from './context';
export * from './auth';
