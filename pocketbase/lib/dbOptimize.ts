import { createSchemaSql } from 'pb-query/jsvm';
import { pragmaSet } from 'pb-query/sql';
import type { TransactionalApp } from './jsvm.js';

const ANALYSIS_LIMIT_ROWS = 1000;
const OPTIMIZE_ALL_TABLES_MASK = 0x10002;

export function optimizeDatabase(app: TransactionalApp): void {
  app.runInTransaction((txApp) => {
    const schemaSql = createSchemaSql(txApp);
    schemaSql.execute(pragmaSet('analysis_limit', ANALYSIS_LIMIT_ROWS).allowAdmin());
    schemaSql.execute(pragmaSet('optimize', OPTIMIZE_ALL_TABLES_MASK).allowAdmin());
  });
}
