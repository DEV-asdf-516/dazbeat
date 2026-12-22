import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface IndexStatistics {
  readonly table: string;
  readonly index: string;
  readonly stat: string;
}

export function writeStatistics(dataDir: string, statistics: readonly IndexStatistics[]): void {
  const db = new DatabaseSync(join(dataDir, 'data.db'));
  try {
    db.exec('ANALYZE; DELETE FROM sqlite_stat1;');
    const insert = db.prepare('INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES (?, ?, ?)');
    statistics.forEach(({ table, index, stat }) => insert.run(table, index, stat));
  } finally {
    db.close();
  }
}

export const EXPLAIN_STATEMENTS_SOURCE = `
    const explainStatements = (run) => {
      const statements = [];
      const recordingApp = (app) => ({
        findCachedCollectionByNameOrId: (name) => app.findCachedCollectionByNameOrId(name),
        save: (record) => app.save(record),
        delete: (record) => app.delete(record),
        runInTransaction: (runTx) => app.runInTransaction((tx) => runTx(recordingApp(tx))),
        findAllRecords: (name, ...conditions) => {
          const query = conditions.reduce(
            (filtered, condition) => filtered.andWhere(condition),
            app.recordQuery(name),
          ).build();
          statements.push({ sql: query.sql(), params: query.params() });
          return app.findAllRecords(name, ...conditions);
        },
        findRecordsByIds: (name, ids) => {
          const query = app.recordQuery(name).andWhere($dbx.hashExp({ [name + '.id']: ids })).build();
          statements.push({ sql: query.sql(), params: query.params() });
          return app.findRecordsByIds(name, ids);
        },
        db: () => ({
          newQuery: (sql) => ({
            bind: (params) => {
              statements.push({ sql, params });
              return app.db().newQuery(sql).bind(params);
            },
          }),
        }),
      });
      run(recordingApp($app));
      return statements.map(({ sql, params }) => {
        const rows = arrayOf(new DynamicModel({ detail: '' }));
        $app.db().newQuery('EXPLAIN QUERY PLAN ' + sql).bind(params).all(rows);
        return rows.map((row) => row.detail);
      });
    };
`;
