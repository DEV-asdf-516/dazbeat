import { createContext } from 'pb-query/jsvm';
import type { JsvmApp } from 'pb-query/jsvm';
import { describe, expect, it } from 'vitest';
import { deleteExpiredFeedback } from '../../../pocketbase/lib/feedback/service.js';

const DAY_MS = 86_400_000;

interface ExecutedStatement {
  readonly sql: string;
  readonly params: Readonly<Record<string, unknown>>;
}

function recordingApp(): { app: JsvmApp; executed: ExecutedStatement[] } {
  const executed: ExecutedStatement[] = [];
  const app = {
    db: () => ({
      newQuery: (sql: string) => ({
        bind: (params: Readonly<Record<string, unknown>>) => ({
          execute: () => {
            executed.push({
              sql,
              params,
            });
          },
        }),
      }),
    }),
  } as unknown as JsvmApp;
  return {
    app,
    executed,
  };
}

describe('deleteExpiredFeedback', () => {
  it('deletes the feedback received 365 days or more before now once', () => {
    const { app, executed } = recordingApp();
    const nowMs = Date.UTC(2027, 11, 3, 19, 30);

    deleteExpiredFeedback(createContext(app), nowMs);

    expect(executed).toHaveLength(1);
    const [statement] = executed;
    expect(statement?.sql).toMatch(
      /^DELETE FROM \{\{feedback\}\} WHERE \[\[feedback\.created\]\] <= \{:(\w+)\}$/,
    );
    expect(Object.values(statement?.params ?? {})).toEqual([
      new Date(nowMs - 365 * DAY_MS).toISOString().replace('T', ' '),
    ]);
  });
});
