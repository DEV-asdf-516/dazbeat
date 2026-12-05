import { describe, expect, it } from 'vitest';
import { deleteExpiredFeedback } from '../../../pocketbase/lib/feedback/service.js';
import type { DbApp, DbxExpression, JsvmRuntime } from '../../../pocketbase/lib/jsvm.js';

const DAY_MS = 86_400_000;

interface FakeBetween {
  readonly column: string;
  readonly from: unknown;
  readonly to: unknown;
}

const unused = () => {
  throw new Error('Unexpected dbx call');
};

const runtime: Pick<JsvmRuntime, 'dbx'> = {
  dbx: {
    exp: unused,
    hashExp: unused,
    not: unused,
    and: unused,
    or: unused,
    in: unused,
    between: (column, from, to) =>
      ({
        column,
        from,
        to,
      }) as unknown as DbxExpression,
  },
};

function recordingApp(): { app: DbApp; deletes: { table: string; where: FakeBetween }[] } {
  const deletes: { table: string; where: FakeBetween }[] = [];
  const app = {
    db: () => ({
      delete: (table: string, where: DbxExpression) => ({
        execute: () => {
          deletes.push({
            table,
            where: where as unknown as FakeBetween,
          });
        },
      }),
    }),
  } as unknown as DbApp;
  return {
    app,
    deletes,
  };
}

describe('deleteExpiredFeedback', () => {
  it('deletes the feedback received 365 days or more before now once', () => {
    const { app, deletes } = recordingApp();
    const nowMs = Date.UTC(2027, 11, 3, 19, 30);

    deleteExpiredFeedback(runtime, app, nowMs);

    expect(deletes).toEqual([
      {
        table: 'feedback',
        where: {
          column: 'feedback.created',
          from: '',
          to: new Date(nowMs - 365 * DAY_MS).toISOString().replace('T', ' '),
        },
      },
    ]);
  });
});
