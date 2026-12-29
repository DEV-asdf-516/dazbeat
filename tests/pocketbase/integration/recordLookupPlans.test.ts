import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  REPO_HOOKS_DIR,
  createTempDir,
  removeTempDir,
  startPocketBase,
} from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import { EXPLAIN_STATEMENTS_SOURCE, writeStatistics } from './queryPlans.js';
import { createChart, createSong, createUser, fakeChartData } from './testData.js';

const PLANS_ROUTE = '/api/test/record-lookup-plans';
const PLANS_ROUTE_HOOK = `/// <reference path="../pb_data/types.d.ts" />
routerAdd(
  'POST',
  '${PLANS_ROUTE}',
  (e) => {
    const { createContext } = require(\`\${__hooks}/lib/context.cjs\`);
    const { loadSessionChart, issuePlaySession } = require(
      \`\${__hooks}/lib/session/service/issue.cjs\`,
    );
    const { recordGuestPlayer } = require(\`\${__hooks}/lib/ranking/service.cjs\`);
    const { applyPlayDecision } = require(\`\${__hooks}/lib/review/service/moderate.cjs\`);
    const { deleteAccount } = require(\`\${__hooks}/lib/account/service.cjs\`);
    ${EXPLAIN_STATEMENTS_SOURCE}
    const { userId, partition, playId } = e.requestInfo().body;
    const { chart } = loadSessionChart(createContext($app), {
      chartId: partition.chart,
      chartRevision: partition.chartRevision,
    });
    const auth = $app.findRecordById('users', userId);
    return e.json(200, {
      issue: explainStatements((app) => issuePlaySession(app, auth, chart)).flat(),
      guest: explainStatements((app) => recordGuestPlayer(app, partition)).flat(),
      decide: explainStatements((app) =>
        applyPlayDecision(createContext(app), {
          playId,
          decision: 'approved',
          note: '',
          reviewer: { id: 'reviewer', email: 'reviewer@example.com' },
        }),
      ).flat(),
      deletion: explainStatements((app) =>
        deleteAccount({ security: $security }, app, { current: 'key', retired: [] }, userId),
      ).flat(),
    });
  },
  $apis.requireSuperuserAuth(),
);
`;

const PRODUCTION_STATISTICS = [
  {
    table: 'play_session_quotas',
    index: 'idx_play_session_quotas_user',
    stat: '5000 1',
  },
  {
    table: 'play_session_quotas',
    index: 'sqlite_autoindex_play_session_quotas_1',
    stat: '5000 1',
  },
  {
    table: 'guest_player_counts',
    index: 'idx_guest_player_counts_chart_revision',
    stat: '3000 2 1',
  },
  {
    table: 'guest_player_counts',
    index: 'sqlite_autoindex_guest_player_counts_1',
    stat: '3000 1',
  },
  {
    table: 'play_results',
    index: 'sqlite_autoindex_play_results_1',
    stat: '500000 1',
  },
  {
    table: 'users',
    index: 'sqlite_autoindex_users_1',
    stat: '5000 1',
  },
  {
    table: 'scores',
    index: 'idx_scores_user_chart_revision',
    stat: '200000 3000 1 1',
  },
  {
    table: 'scores',
    index: 'idx_scores_chart_revision_rank',
    stat: '200000 70 70 2 1 1 1',
  },
  {
    table: 'scores',
    index: 'idx_scores_user_chart_best_fields',
    stat: '200000 3000 1 1 1 1',
  },
];

describe('record lookup plans', () => {
  const dirs: string[] = [];
  let server: PocketBaseServer | undefined;

  afterAll(async () => {
    await server?.stop();
    await Promise.all(dirs.map((dir) => removeTempDir(dir)));
  });

  it('finds the records to save or delete on their unique indexes with production statistics', async () => {
    const dataDir = await createTempDir('lookup-plans');
    const hooksDir = await createTempDir('hooks-lookup-plans');
    dirs.push(dataDir, hooksDir);
    await cp(REPO_HOOKS_DIR, hooksDir, { recursive: true });
    await writeFile(join(hooksDir, 'testLookupPlans.pb.js'), PLANS_ROUTE_HOOK);
    const start = async () => {
      server = await startPocketBase({
        dataDir,
        hooksDir,
      });
      return server;
    };
    const seeded = await start();
    const player = await createUser(seeded, 'lookup@example.com');
    const song = await createSong(seeded.superuser, 'lookup');
    const chart = await createChart(
      seeded.superuser,
      song.id,
      'easy',
      fakeChartData('lookup', 'easy'),
    );
    const partition = {
      chart: chart.id,
      chartRevision: String(chart['revision']),
    };
    const play = await seeded.superuser.collection('play_results').create({
      user: player.id,
      session: 'lookupsession01',
      song: song.id,
      ...partition,
      difficulty: 'easy',
      laneCount: 4,
      constellation: 'gemini',
      score: 900_000,
      accuracy: 0.95,
      maxCombo: 4,
      counts: {
        perfect: 4,
        great: 0,
        good: 0,
        bad: 0,
        miss: 0,
      },
      autoplayCheck: 'suspicious',
      reviewStatus: 'pending',
      achievedAt: '2026-03-01T00:00:00.000Z',
    });
    await seeded.stop();
    writeStatistics(dataDir, PRODUCTION_STATISTICS);
    const { superuser } = await start();

    const plans = await superuser.send<Record<string, string[]>>(PLANS_ROUTE, {
      method: 'POST',
      body: {
        userId: player.id,
        partition,
        playId: play.id,
      },
    });

    const expectedLookups = {
      issue: 'SEARCH play_session_quotas USING INDEX idx_play_session_quotas_user (user=?)',
      guest:
        'SEARCH guest_player_counts USING INDEX idx_guest_player_counts_chart_revision (chart=? AND chartRevision=?)',
      decide: 'SEARCH play_results USING INDEX sqlite_autoindex_play_results_1 (id=?)',
      deletion: 'SEARCH users USING INDEX sqlite_autoindex_users_1 (id=?)',
    };
    Object.entries(expectedLookups).forEach(([name, lookup]) =>
      expect(plans[name], name).toContain(lookup),
    );
    expect(plans['decide']).toContain(
      'SEARCH scores USING INDEX idx_scores_user_chart_revision (user=? AND chart=? AND chartRevision=?)',
    );
    Object.entries(plans).forEach(([name, plan]) =>
      expect(plan.join('\n'), name).not.toMatch(
        /SCAN (play_session_quotas|guest_player_counts|play_results|users|scores)/,
      ),
    );
  });
});
