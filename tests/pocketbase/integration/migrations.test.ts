import { copyFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type PocketBase from 'pocketbase';
import type { CollectionModel, RecordModel } from 'pocketbase';
import { afterEach, describe, expect, it } from 'vitest';
import { requireDefined } from '../../../src/invariant.js';
import { isRecord } from '../../../src/typeGuards.js';
import {
  REPO_MIGRATIONS_DIR,
  createClient,
  createTempDir,
  migrateDown,
  removeTempDir,
  startPocketBase,
} from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import {
  createChart,
  createSong,
  createUser,
  excludeLoopbackFromRateLimits,
  fakeChartData,
} from './testData.js';

const PRE_FEATURE_MIGRATIONS = [
  '1791331200_create_songs_and_charts.js',
  '1791347685_add_users_is_editor.js',
  '1791350301_updated_users.js',
  '1791436800_add_songs_constellation.js',
];

const RELEASED_ON_MIGRATION = '1792554600_add_songs_released_on.js';
const ALBUM_MIGRATION = '1793412000_add_songs_album.js';
const ACHIEVEMENT_DEFINITIONS_MIGRATION = '1793498400_create_achievements.js';
const PUBLIC_READ_RULES = {
  listRule: '',
  viewRule: '',
  createRule: null,
  updateRule: null,
  deleteRule: null,
};
const ALBUMS = [
  {
    key: 'remindfulOne',
    name: 'Remindful.One',
    sortOrder: 10,
  },
  {
    key: 'remindfulTwo',
    name: 'Remindful.Two',
    sortOrder: 20,
  },
  {
    key: 'orbit',
    name: 'orbit',
    sortOrder: 30,
  },
  {
    key: 'newtroWave',
    name: 'NEWTRO WAVE',
    sortOrder: 40,
  },
  {
    key: 'nemuranaiYume',
    name: '眠らない夢',
    sortOrder: 50,
  },
  {
    key: 'nostalzia',
    name: 'Nostalzia',
    sortOrder: 60,
  },
];
// 컬렉션 이전 코드 정의와 i18n 이름에서 옮긴 표본. album 은 albums 의 key 다.
const ACHIEVEMENT_SAMPLES = [
  {
    key: 'PLAY_3',
    achievementSet: 'rhythm',
    category: 'play',
    sortOrder: 70,
    kind: 'plays',
    target: 3,
    mark: '',
    difficulty: '',
    zodiac: '',
    album: '',
    retired: false,
    nameKo: '세 번의 울림',
    nameJa: '三度の響き',
    nameEn: 'Three Echoes',
  },
  {
    key: 'EXPERT_CLEAR',
    achievementSet: 'rhythm',
    category: 'skill',
    sortOrder: 220,
    kind: 'charts',
    target: 1,
    mark: 'clear',
    difficulty: 'expert',
    zodiac: '',
    album: '',
    retired: false,
    nameKo: '별 너머로',
    nameJa: '星の彼方へ',
    nameEn: 'Beyond the Stars',
  },
  {
    key: 'ZODIAC_ARIES_S',
    achievementSet: 'zodiac',
    category: 'zodiacAllS',
    sortOrder: 480,
    kind: 'zodiacComplete',
    target: 0,
    mark: 's',
    difficulty: '',
    zodiac: 'aries',
    album: '',
    retired: false,
    nameKo: '양자리의 광휘',
    nameJa: '牡羊座の光輝',
    nameEn: 'Radiance of Aries',
  },
  {
    key: 'ALBUM_NEMURANAI_YUME_FC',
    achievementSet: 'discography',
    category: 'album',
    sortOrder: 1140,
    kind: 'album',
    target: 0,
    mark: 'fc',
    difficulty: '',
    zodiac: '',
    album: 'nemuranaiYume',
    retired: false,
    nameKo: '眠らない夢의 사슬',
    nameJa: '眠らない夢の鎖',
    nameEn: 'Chain of 眠らない夢',
  },
  {
    key: 'EXPERT_FC_5_CHARTS',
    achievementSet: 'rhythm',
    category: 'expert',
    sortOrder: 1200,
    kind: 'charts',
    target: 5,
    mark: 'fc',
    difficulty: 'expert',
    zodiac: '',
    album: '',
    retired: true,
    nameKo: '빛나는 손끝',
    nameJa: '輝く指先',
    nameEn: 'Shining Fingertips',
  },
];
// The migrations not deployed yet; reverting them must restore the deployed schema.
const FEATURE_MIGRATIONS = [
  RELEASED_ON_MIGRATION,
  '1792554700_add_query_indexes.js',
  '1792641600_add_song_title_search.js',
];
const QUERY_INDEXES = [
  {
    collection: 'songs',
    name: 'idx_songs_released_on_id',
  },
  {
    collection: 'songs',
    name: 'idx_songs_title_nocase',
  },
  {
    collection: 'scores',
    name: 'idx_scores_chart_revision_score',
  },
  {
    collection: 'play_sessions',
    name: 'idx_play_sessions_chart',
  },
];
const CATEGORY_INDEX_MIGRATION = '1792901100_add_songs_category_index.js';
const ACHIEVEMENT_MIGRATIONS = [
  '1792900800_create_achievement_records.js',
  '1792900900_backfill_achievement_marks.js',
  '1792901000_add_users_profile_fields.js',
];
const ACHIEVEMENT_COLLECTIONS = [
  'play_results',
  'earned_chart_marks',
  'earned_song_marks',
  'earned_achievements',
];
const MARK_FIELDS = [
  'user',
  'kind',
  'song',
  'difficulty',
  'chart',
  'chartRevision',
  'constellation',
  'source',
];
const PROFILE_FIELDS = ['nickname', 'featuredAchievement'];
const PROFILE_UPDATE_MIGRATION = '1793152800_allow_users_profile_updates.js';
const AUTOPLAY_CHECK_MIGRATION = '1793239200_add_play_results_autoplay_check.js';
const EARNED_MARKS_RENAME_MIGRATION = '1793757600_rename_earned_marks.js';
const AUTOPLAY_CHECK_FIELDS = ['autoplayCheck', 'autoplayReasons', 'inputStats'];
const GUEST_PLAY_SESSIONS_MIGRATION = '1795140400_allow_guest_play_sessions.js';
const RENAME_SONG_KEYS_MIGRATION = '1795140600_rename_legacy_song_keys.js';
const GUEST_EXPIRES_INDEX =
  "CREATE INDEX idx_play_sessions_guest_expires ON play_sessions (expiresAt) WHERE user = ''";
const GUEST_PLAY_SESSION_INDEXES = [
  "CREATE UNIQUE INDEX idx_play_sessions_user ON play_sessions (user) WHERE user != ''",
  'CREATE INDEX `idx_play_sessions_chart` ON `play_sessions` (chart)',
  GUEST_EXPIRES_INDEX,
];
const SESSION_SNAPSHOT_MIGRATION = '1793930400_add_play_sessions_verification_snapshot.js';
const SESSION_SNAPSHOT_FIELDS = [
  {
    name: 'songKey',
    type: 'text',
    required: true,
  },
  {
    name: 'gameStartMs',
    type: 'number',
    required: false,
  },
  {
    name: 'gameEndMs',
    type: 'number',
    required: true,
  },
  {
    name: 'difficulty',
    type: 'select',
    required: true,
  },
  {
    name: 'laneCount',
    type: 'number',
    required: true,
  },
];
const PROFILE_PASSWORD = 'profile-password';
const DEFAULT_NICKNAME = /^과즙이\d{4}$/;
const PUBLISH_MIGRATION = '1793239200_add_songs_is_published.js';
const EDITOR_RULE = '@request.auth.id != "" && @request.auth.isEditor = true';
const READ_RULES_BEFORE_PUBLISH = {
  songs: '',
  charts: '',
  scores: 'chartRevision = chart.revision',
};
const READ_RULES_AFTER_PUBLISH = {
  songs: `isPublished = true || (${EDITOR_RULE})`,
  charts: `song.isPublished = true || (${EDITOR_RULE})`,
  scores: 'chartRevision = chart.revision && chart.song.isPublished = true',
};
const ACCOUNT_DELETION_MIGRATION = '1794103200_add_account_deletion.js';
const PLAY_REVIEWS_MIGRATION = '1794016800_add_play_reviews.js';
const REVIEW_EXISTING_PLAYS_MIGRATION = '1794016900_review_existing_plays.js';
const REVIEW_MIGRATIONS = [PLAY_REVIEWS_MIGRATION, REVIEW_EXISTING_PLAYS_MIGRATION];
const RANKING_INDEXES_MIGRATION = '1794189600_add_ranking_indexes.js';
const REVIEW_PAGE_INDEXES_MIGRATION = '1794276000_add_review_page_indexes.js';
const REVIEW_NOTE_MIGRATION = '1794362400_add_review_note.js';
const MY_RANKING_INDEXES_MIGRATION = '1794448800_denormalize_score_chart_fields.js';
const COVERING_INDEXES_MIGRATION = '1794535200_add_covering_indexes.js';
const CLOSE_SONG_LISTS_MIGRATION = '1794621600_close_song_list_apis.js';
const CHARTS_LEVEL_MIGRATION = '1794708000_add_charts_level.js';
const CHARTS_LEVEL_FILTER_INDEX_MIGRATION = '1794794400_add_charts_level_filter_index.js';
const REMOVE_CLEARED_MIGRATION = '1794880800_remove_cleared.js';
const SHARED_IP_RATE_LIMITS_MIGRATION = '1795140200_raise_shared_ip_rate_limits.js';
const PLAY_INPUTS_MIGRATION = '1795140300_add_play_inputs.js';
// 순위·검토 페이지 인덱스와 검토 사유 칸은 검토 마이그레이션이 더한 열과 컬렉션에 얹고, 곡 목록 닫기는 공개 규칙을 바꾼다.
// cleared 제거는 커버링 인덱스를 바꾸고, 앞선 마이그레이션들이 읽는 cleared 를 지운다.
const REVIEW_DEPENDENT_MIGRATIONS = [
  ...REVIEW_MIGRATIONS,
  RANKING_INDEXES_MIGRATION,
  REVIEW_PAGE_INDEXES_MIGRATION,
  REVIEW_NOTE_MIGRATION,
  MY_RANKING_INDEXES_MIGRATION,
  COVERING_INDEXES_MIGRATION,
  CLOSE_SONG_LISTS_MIGRATION,
  REMOVE_CLEARED_MIGRATION,
  PLAY_INPUTS_MIGRATION,
];
const RANKING_INDEXES = {
  scores:
    'CREATE INDEX idx_scores_chart_revision_rank ON scores (chart, chartRevision, score DESC, accuracy DESC, achievedAt, id)',
  playResults: 'CREATE INDEX idx_play_results_user_review ON play_results (user, reviewStatus)',
};
const MY_RANKING_INDEXES = {
  scores: [
    'CREATE INDEX idx_scores_user_score_chart_lane_difficulty ON scores (user, score DESC, chart, laneCount, difficulty)',
    'CREATE INDEX idx_scores_user_achieved_chart_lane_difficulty ON scores (user, achievedAt DESC, chart, laneCount, difficulty)',
  ],
  charts: 'CREATE INDEX idx_charts_id_revision_song ON charts (id, revision, song)',
};
// 커버링 인덱스 마이그레이션이 cleared 를 담아 만들고, cleared 제거 마이그레이션이 빼고 다시 만든다.
const BEST_FIELDS_INDEXES = {
  withCleared:
    'CREATE INDEX idx_scores_user_chart_best_fields ON scores (user, chart, score, accuracy, maxCombo, cleared)',
  withoutCleared:
    'CREATE INDEX idx_scores_user_chart_best_fields ON scores (user, chart, score, accuracy, maxCombo)',
};
const COVERING_INDEXES = {
  charts: [
    'CREATE INDEX idx_charts_song_difficulty_lane_count_id ON charts (song, difficulty, laneCount, id)',
    'CREATE INDEX idx_charts_id_revision_song_lane_difficulty ON charts (id, revision, song, laneCount, difficulty)',
  ],
};
const CHARTS_LEVEL_FILTER_INDEX =
  'CREATE INDEX idx_charts_song_lane_count_level ON charts (song, laneCount, level)';
const LOOKUP_INDEXES_MIGRATION = '1795140900_replace_lookup_indexes.js';
const LOOKUP_INDEXES = {
  feedback: 'CREATE INDEX idx_feedback_user ON feedback (user)',
  playSessions: 'CREATE INDEX idx_play_sessions_user_expires ON play_sessions (user, expiresAt)',
  users: 'CREATE INDEX idx_users_email ON users (email)',
};
const LOOKUP_PLAY_SESSION_INDEXES = [
  ...GUEST_PLAY_SESSION_INDEXES.filter((index) => index !== GUEST_EXPIRES_INDEX),
  LOOKUP_INDEXES.playSessions,
];
const REVIEW_PAGE_INDEXES = {
  oldPlayResults:
    'CREATE INDEX `idx_play_results_review_status_created` ON `play_results` (reviewStatus, created)',
  playResults:
    'CREATE INDEX idx_play_results_review_status_created_id ON play_results (reviewStatus, created, id)',
  playReviews: 'CREATE INDEX idx_play_reviews_created_id ON play_reviews (created, id)',
};
// 검토 상태 마이그레이션이 scores 를 서버 전용으로 닫는다.
const READ_RULES_AFTER_PLAY_REVIEWS = {
  ...READ_RULES_AFTER_PUBLISH,
  scores: null,
};
// 곡 목록 닫기 마이그레이션이 곡 목록을 에디터 전용으로, 곡 단건과 채보 목록을 서버 전용으로 닫는다.
const READ_RULES_AFTER_CLOSING_SONG_LISTS = {
  ...READ_RULES_AFTER_PLAY_REVIEWS,
  songs: {
    listRule: EDITOR_RULE,
    viewRule: null,
  },
  charts: {
    listRule: null,
    viewRule: READ_RULES_AFTER_PUBLISH.charts,
  },
};
const DAZBEAT_LABELS = ['POST /api/dazbeat/play', 'POST /api/dazbeat/play/'];

const tempDirs: string[] = [];
const servers: PocketBaseServer[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await createTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

async function start(...args: Parameters<typeof startPocketBase>): Promise<PocketBaseServer> {
  const server = await startPocketBase(...args);
  servers.push(server);
  return server;
}

function fieldSummary(collection: CollectionModel) {
  return collection.fields
    .filter((field) => !field.system)
    .map((field) => ({
      name: field.name,
      type: field.type,
      required: field.required === true,
    }));
}

async function albumIdOf(superuser: PocketBase, key: string): Promise<string> {
  return (await superuser.collection('albums').getFirstListItem(`key = "${key}"`)).id;
}

async function hasCollection(superuser: PocketBase, name: string): Promise<boolean> {
  return (await superuser.collections.getFullList()).some((collection) => collection.name === name);
}

type ReadRule = string | null;

/** 목록과 단건 규칙이 같으면 규칙 하나로 적는다. */
async function expectReadRules(
  superuser: PocketBase,
  rules: Record<string, ReadRule | { listRule: ReadRule; viewRule: ReadRule }>,
): Promise<void> {
  for (const [name, rule] of Object.entries(rules)) {
    expect(await superuser.collections.getOne(name)).toMatchObject(
      rule === null || typeof rule === 'string'
        ? {
            listRule: rule,
            viewRule: rule,
          }
        : rule,
    );
  }
}

async function expectDazbeatRules(superuser: PocketBase, maxRequests: number): Promise<void> {
  const settings: unknown = await superuser.settings.getAll();
  expect(settings).toHaveProperty(
    'rateLimits.rules',
    expect.arrayContaining(
      DAZBEAT_LABELS.map((label) => ({
        label,
        audience: '',
        maxRequests,
        duration: 60,
      })),
    ),
  );
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  await Promise.all(tempDirs.splice(0).map((dir) => removeTempDir(dir)));
});

describe('migrations', () => {
  it('apply to an empty database', async () => {
    const server = await start({ dataDir: await tempDir('migrations-empty') });
    await excludeLoopbackFromRateLimits(server.superuser);
    const collections = server.superuser.collections;

    const songs = await collections.getOne('songs');
    expect(fieldSummary(songs)).toContainEqual({
      name: 'releasedOn',
      type: 'date',
      required: true,
    });
    expect(fieldSummary(songs)).toContainEqual({
      name: 'isPublished',
      type: 'bool',
      required: false,
    });
    expect(fieldSummary(songs)).toContainEqual({
      name: 'previewStartMs',
      type: 'number',
      required: false,
    });
    expect(songs.indexes).toEqual([
      'CREATE UNIQUE INDEX idx_songs_key ON songs (key)',
      'CREATE INDEX `idx_songs_released_on_id` ON `songs` (releasedOn DESC, id DESC)',
      'CREATE INDEX `idx_songs_title_nocase` ON `songs` (title COLLATE NOCASE)',
      'CREATE INDEX `idx_songs_category_released_on_id` ON `songs` (category, releasedOn DESC, id DESC)',
    ]);

    const charts = await collections.getOne('charts');
    expect(fieldSummary(charts)).toContainEqual({
      name: 'revision',
      type: 'text',
      required: false,
    });

    const playSessions = await collections.getOne('play_sessions');
    expect(fieldSummary(playSessions)).toEqual([
      {
        name: 'user',
        type: 'relation',
        required: false,
      },
      {
        name: 'chart',
        type: 'relation',
        required: true,
      },
      {
        name: 'chartRevision',
        type: 'text',
        required: true,
      },
      {
        name: 'issuedAt',
        type: 'date',
        required: true,
      },
      {
        name: 'expiresAt',
        type: 'date',
        required: true,
      },
      {
        name: 'chartData',
        type: 'json',
        required: true,
      },
      ...SESSION_SNAPSHOT_FIELDS,
    ]);
    expect(playSessions.fields.find((field) => field.name === 'chartData')?.['maxSize']).toBe(
      charts.fields.find((field) => field.name === 'data')?.['maxSize'],
    );
    expect(playSessions).toMatchObject({
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      indexes: LOOKUP_PLAY_SESSION_INDEXES,
    });

    const scores = await collections.getOne('scores');
    expect(fieldSummary(scores)).toEqual([
      {
        name: 'user',
        type: 'relation',
        required: true,
      },
      {
        name: 'chart',
        type: 'relation',
        required: true,
      },
      {
        name: 'chartRevision',
        type: 'text',
        required: true,
      },
      {
        name: 'score',
        type: 'number',
        required: false,
      },
      {
        name: 'accuracy',
        type: 'number',
        required: false,
      },
      {
        name: 'maxCombo',
        type: 'number',
        required: false,
      },
      {
        name: 'counts',
        type: 'json',
        required: false,
      },
      {
        name: 'created',
        type: 'autodate',
        required: false,
      },
      {
        name: 'updated',
        type: 'autodate',
        required: false,
      },
      {
        name: 'achievedAt',
        type: 'date',
        required: true,
      },
      {
        name: 'laneCount',
        type: 'number',
        required: true,
      },
      {
        name: 'difficulty',
        type: 'select',
        required: true,
      },
    ]);
    expect(scores).toMatchObject({
      createRule: null,
      updateRule: null,
      deleteRule: null,
      indexes: [
        'CREATE UNIQUE INDEX idx_scores_user_chart_revision ON scores (user, chart, chartRevision)',
        RANKING_INDEXES.scores,
        ...MY_RANKING_INDEXES.scores,
        BEST_FIELDS_INDEXES.withoutCleared,
      ],
    });

    const quotas = await collections.getOne('play_session_quotas');
    expect(fieldSummary(quotas)).toEqual([
      {
        name: 'user',
        type: 'relation',
        required: true,
      },
      {
        name: 'windowStartedAt',
        type: 'date',
        required: true,
      },
      {
        name: 'issuedCount',
        type: 'number',
        required: true,
      },
    ]);
    expect(quotas).toMatchObject({
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      indexes: ['CREATE UNIQUE INDEX idx_play_session_quotas_user ON play_session_quotas (user)'],
    });
    const guestPlayerCounts = await collections.getOne('guest_player_counts');
    expect(fieldSummary(guestPlayerCounts)).toEqual([
      {
        name: 'chart',
        type: 'relation',
        required: true,
      },
      {
        name: 'chartRevision',
        type: 'text',
        required: true,
      },
      {
        name: 'playerCount',
        type: 'number',
        required: true,
      },
    ]);
    expect(guestPlayerCounts).toMatchObject({
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      indexes: [
        'CREATE UNIQUE INDEX idx_guest_player_counts_chart_revision ON guest_player_counts (chart, chartRevision)',
      ],
    });
    const feedback = await collections.getOne('feedback');
    expect(fieldSummary(feedback)).toEqual(
      [
        ['kind', 'select', true],
        ['body', 'text', true],
        ['appVersion', 'text', true],
        ['userAgent', 'text', false],
        ['renderer', 'select', true],
        ['user', 'relation', false],
        ['created', 'autodate', false],
      ].map(([name, type, required]) => ({
        name,
        type,
        required,
      })),
    );
    expect(
      feedback.fields
        .filter((field) => field.type === 'text' && !field.system)
        .map((field) => [field.name, field['max'] as unknown]),
    ).toEqual([
      ['body', 1000],
      ['appVersion', 40],
      ['userAgent', 512],
    ]);
    expect(feedback.fields.find((field) => field.name === 'user')).toMatchObject({
      collectionId: (await collections.getOne('users')).id,
      maxSelect: 1,
      cascadeDelete: true,
    });
    expect(feedback).toMatchObject({
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      indexes: ['CREATE INDEX idx_feedback_created ON feedback (created)', LOOKUP_INDEXES.feedback],
    });
    const albums = await collections.getOne('albums');
    expect(fieldSummary(albums)).toEqual([
      {
        name: 'key',
        type: 'text',
        required: true,
      },
      {
        name: 'name',
        type: 'text',
        required: true,
      },
      {
        name: 'sortOrder',
        type: 'number',
        required: false,
      },
    ]);
    expect(albums).toMatchObject({
      ...PUBLIC_READ_RULES,
      indexes: ['CREATE UNIQUE INDEX idx_albums_key ON albums (key)'],
    });
    expect(
      (await server.superuser.collection('albums').getFullList({ sort: 'sortOrder' })).map(
        (record) => ({
          key: record['key'] as unknown,
          name: record['name'] as unknown,
          sortOrder: record['sortOrder'] as unknown,
        }),
      ),
    ).toEqual(ALBUMS);
    expect(songs.fields.find((field) => field.name === 'album')).toMatchObject({
      type: 'relation',
      required: false,
      collectionId: albums.id,
      maxSelect: 1,
      cascadeDelete: false,
    });

    const achievements = await collections.getOne('achievements');
    expect(fieldSummary(achievements)).toEqual(
      [
        ['key', 'text', true],
        ['achievementSet', 'select', true],
        ['category', 'select', true],
        ['sortOrder', 'number', false],
        ['kind', 'select', true],
        ['target', 'number', false],
        ['mark', 'select', false],
        ['difficulty', 'select', false],
        ['zodiac', 'select', false],
        ['album', 'relation', false],
        ['retired', 'bool', false],
        ['nameKo', 'text', true],
        ['nameJa', 'text', true],
        ['nameEn', 'text', true],
      ].map(([name, type, required]) => ({
        name,
        type,
        required,
      })),
    );
    expect(achievements.fields.find((field) => field.name === 'album')).toMatchObject({
      collectionId: albums.id,
      maxSelect: 1,
      cascadeDelete: false,
    });
    expect(achievements).toMatchObject({
      ...PUBLIC_READ_RULES,
      indexes: [
        'CREATE UNIQUE INDEX idx_achievements_key ON achievements (key)',
        'CREATE INDEX `idx_achievements_sort_order_key` ON `achievements` (sortOrder, key)',
      ],
    });
    const definitions = await server.superuser
      .collection('achievements')
      .getFullList({ sort: 'sortOrder,key' });
    expect(definitions).toHaveLength(135);
    expect(definitions.filter((record) => record['retired'] === false)).toHaveLength(117);
    expect(new Set(definitions.map((record) => String(record['key']))).size).toBe(135);
    expect(definitions.map((record) => record['sortOrder'] as unknown)).toEqual(
      Array.from({ length: 135 }, (_, index) => (index + 1) * 10),
    );
    for (const sample of ACHIEVEMENT_SAMPLES) {
      expect(definitions.find((record) => record['key'] === sample.key)).toMatchObject({
        ...sample,
        album: sample.album === '' ? '' : await albumIdOf(server.superuser, sample.album),
      });
    }
    await expectReadRules(server.superuser, READ_RULES_AFTER_CLOSING_SONG_LISTS);
    await expectDazbeatRules(server.superuser, 30);
  });

  // 이 피처의 laneCount 훅은 laneCount 필드가 생기기 전 revision 백필에서 저장을 거부하므로,
  // 미배포 정책대로 채보가 있는 옛 DB 는 재생성하고 여기서는 채보 없이 기존 데이터 보존만 본다.
  it('keep existing users and songs', async () => {
    const dataDir = await tempDir('migrations-existing');
    const oldMigrationsDir = await tempDir('migrations-old');
    const emptyHooksDir = await tempDir('hooks-empty');
    await Promise.all(
      PRE_FEATURE_MIGRATIONS.map((file) =>
        copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file)),
      ),
    );

    const oldServer = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(oldServer.superuser);
    const user = await createUser(oldServer, 'existing@example.com', true);
    const song = await createSong(oldServer.superuser, 'existing');
    await oldServer.stop();

    const server = await start({ dataDir });
    const { superuser } = server;
    await excludeLoopbackFromRateLimits(superuser);
    const storedUser = await superuser.collection('users').getOne(user.id);
    expect(storedUser).toMatchObject({
      email: 'existing@example.com',
      isEditor: true,
    });
    const storedSong = await superuser.collection('songs').getOne(song.id);
    expect(storedSong.id).toBe(song.id);
    expect(storedSong['key']).toBe('existing');
    expect(storedSong['jacket']).toBe(song['jacket']);
  });

  it('allow one chart per song, difficulty and lane count', async () => {
    const { superuser } = await start({ dataDir: await tempDir('migrations-lane-count') });
    await excludeLoopbackFromRateLimits(superuser);
    const charts = await superuser.collections.getOne('charts');
    expect(fieldSummary(charts)).toContainEqual({
      name: 'laneCount',
      type: 'number',
      required: true,
    });
    expect(charts.indexes).toContain(
      'CREATE UNIQUE INDEX `idx_charts_song_difficulty_lane_count` ON `charts` (song, difficulty, laneCount)',
    );
    const song = await createSong(superuser, 'lanes');

    await createChart(superuser, song.id, 'easy', fakeChartData('lanes', 'easy'));
    const fiveLane = await createChart(
      superuser,
      song.id,
      'easy',
      fakeChartData('lanes', 'easy', 1_000, 5),
      5,
    );
    expect(fiveLane['laneCount']).toBe(5);
    await expect(
      createChart(superuser, song.id, 'easy', fakeChartData('lanes', 'easy', 1_500)),
    ).rejects.toMatchObject({ status: 400 });
    expect(await superuser.collection('charts').getFullList()).toHaveLength(2);
  });

  it('backfill the release dates of the seeded songs only', async () => {
    const dataDir = await tempDir('migrations-released-on');
    const oldMigrationsDir = await tempDir('migrations-before-released-on');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < RELEASED_ON_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const oldServer = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(oldServer.superuser);
    const karma = await createSong(oldServer.superuser, 'karma');
    const unknown = await createSong(oldServer.superuser, 'unknown');
    await oldServer.stop();

    const { superuser } = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect((await superuser.collection('songs').getOne(karma.id))['releasedOn']).toBe(
      '2026-05-01 00:00:00.000Z',
    );
    expect((await superuser.collection('songs').getOne(unknown.id))['releasedOn']).toBe('');
  });

  it('backfill the albums of the seeded songs only', async () => {
    const dataDir = await tempDir('migrations-album');
    const oldMigrationsDir = await tempDir('migrations-before-album');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < ALBUM_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const oldServer = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(oldServer.superuser);
    const albumSong = await createSong(oldServer.superuser, 'yt-5A-ei_hKwH4');
    const unknown = await createSong(oldServer.superuser, 'unknown');
    await oldServer.stop();

    const { superuser } = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect((await superuser.collection('songs').getOne(albumSong.id))['album']).toBe(
      await albumIdOf(superuser, 'nemuranaiYume'),
    );
    expect((await superuser.collection('songs').getOne(unknown.id))['album']).toBe('');
  });

  it('remove the albums and achievements on rollback and restore them again', async () => {
    const dataDir = await tempDir('migrations-achievement-definitions');
    const oldMigrationsDir = await tempDir('migrations-before-albums');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < ALBUM_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(upgraded.superuser);
    const albumSong = await createSong(upgraded.superuser, 'yt-5A-ei_hKwH4', 5_000, {
      album: await albumIdOf(upgraded.superuser, 'nemuranaiYume'),
    });
    await upgraded.stop();

    await migrateDown(dataDir, repoMigrations.filter((file) => file >= ALBUM_MIGRATION).length);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await hasCollection(rolledBack.superuser, 'albums')).toBe(false);
    expect(await hasCollection(rolledBack.superuser, 'achievements')).toBe(false);
    const rolledBackSong = await rolledBack.superuser.collection('songs').getOne(albumSong.id);
    expect(rolledBackSong['key']).toBe('yt-5A-ei_hKwH4');
    expect(rolledBackSong).not.toHaveProperty('album');
    await rolledBack.stop();

    const restored = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await restored.superuser.collection('albums').getFullList()).toHaveLength(6);
    expect(await restored.superuser.collection('achievements').getFullList()).toHaveLength(135);
    expect((await restored.superuser.collection('songs').getOne(albumSong.id))['album']).toBe(
      await albumIdOf(restored.superuser, 'nemuranaiYume'),
    );
  });

  it('keep earned achievements and featured achievements through the achievements migration', async () => {
    const dataDir = await tempDir('migrations-earned-kept');
    const oldMigrationsDir = await tempDir('migrations-before-achievements');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < ACHIEVEMENT_DEFINITIONS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const oldServer = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(oldServer.superuser);
    // With empty hooks no hook fills the default nickname, so it is given here.
    const user = await oldServer.superuser.collection('users').create({
      email: 'earned@example.com',
      password: PROFILE_PASSWORD,
      passwordConfirm: PROFILE_PASSWORD,
      nickname: 'Earned',
      featuredAchievement: 'S_20_CHARTS',
    });
    const earned = await oldServer.superuser.collection('earned_achievements').create({
      user: user.id,
      achievement: 'S_20_CHARTS',
    });
    await oldServer.stop();

    const { superuser } = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await superuser.collection('achievements').getFullList()).toHaveLength(135);
    expect((await superuser.collection('users').getOne(user.id))['featuredAchievement']).toBe(
      'S_20_CHARTS',
    );
    expect(await superuser.collection('earned_achievements').getOne(earned.id)).toMatchObject({
      user: user.id,
      achievement: 'S_20_CHARTS',
      earnedAt: earned['earnedAt'] as unknown,
    });
  });

  it("apply and roll back this feature's migrations on existing data", async () => {
    // The category index is built on releasedOn, so it cannot exist before this feature either.
    const rolledBackMigrations = [...FEATURE_MIGRATIONS, CATEGORY_INDEX_MIGRATION];
    const dataDir = await tempDir('migrations-rollback');
    const oldMigrationsDir = await tempDir('migrations-before-feature');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => !rolledBackMigrations.includes(file))
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });

    const oldServer = await startOld();
    await excludeLoopbackFromRateLimits(oldServer.superuser);
    const song = await createSong(oldServer.superuser, 'rollback');
    await oldServer.stop();

    const hasReleasedOn = async (superuser: PocketBase): Promise<boolean> =>
      fieldSummary(await superuser.collections.getOne('songs')).some(
        (field) => field.name === 'releasedOn',
      );
    const findQueryIndexes = async (superuser: PocketBase): Promise<string[]> => {
      const found = await Promise.all(
        QUERY_INDEXES.map(async ({ collection, name }) =>
          (await superuser.collections.getOne(collection)).indexes.some((index) =>
            index.includes(name),
          )
            ? [name]
            : [],
        ),
      );
      return found.flat();
    };
    const allIndexNames = QUERY_INDEXES.map(({ name }) => name);
    const expectExistingSong = async (superuser: PocketBase): Promise<void> => {
      expect((await superuser.collection('songs').getOne(song.id))['key']).toBe('rollback');
    };

    const upgraded = await start({ dataDir });
    expect(await hasReleasedOn(upgraded.superuser)).toBe(true);
    expect(await findQueryIndexes(upgraded.superuser)).toEqual(allIndexNames);
    await expectExistingSong(upgraded.superuser);
    await upgraded.stop();

    await migrateDown(dataDir, rolledBackMigrations.length);
    // The repository directory would re-apply the reverted migrations on serve.
    const rolledBack = await startOld();
    expect(await hasReleasedOn(rolledBack.superuser)).toBe(false);
    expect(await findQueryIndexes(rolledBack.superuser)).toEqual([]);
    await expectExistingSong(rolledBack.superuser);
    await rolledBack.stop();

    const reapplied = await start({ dataDir });
    expect(await hasReleasedOn(reapplied.superuser)).toBe(true);
    expect(await findQueryIndexes(reapplied.superuser)).toEqual(allIndexNames);
  });

  it('backfill marks and default nicknames for existing data and roll them back', async () => {
    const dataDir = await tempDir('migrations-achievements');
    const oldMigrationsDir = await tempDir('migrations-before-achievements');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        // The profile update migration edits the rule the profile fields migration adds, the
        // autoplay check and review migrations change play_results, and the rename migration
        // renames the mark collections, all of which the old server lacks.
        .filter(
          (file) =>
            ![
              ...ACHIEVEMENT_MIGRATIONS,
              PROFILE_UPDATE_MIGRATION,
              AUTOPLAY_CHECK_MIGRATION,
              EARNED_MARKS_RENAME_MIGRATION,
              ...REVIEW_DEPENDENT_MIGRATIONS,
            ].includes(file),
        )
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    // The review migrations isolate scores without plays, which every score here is, so the
    // backfill is checked without them.
    const upgradeMigrationsDir = await tempDir('migrations-achievements-upgrade');
    await Promise.all(
      repoMigrations
        .filter((file) => !REVIEW_DEPENDENT_MIGRATIONS.includes(file))
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(upgradeMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });

    const oldServer = await startOld();
    const { superuser: oldSuperuser } = oldServer;
    await excludeLoopbackFromRateLimits(oldSuperuser);
    const user = await createUser(oldServer, 'scorer@example.com');
    const otherUser = await createUser(oldServer, 'other@example.com');
    const oldUsers = await oldSuperuser.collections.getOne('users');
    const song = await createSong(oldSuperuser, 'backfill');
    const easy = await createChart(
      oldSuperuser,
      song.id,
      'easy',
      fakeChartData('backfill', 'easy'),
    );
    const expert = await createChart(
      oldSuperuser,
      song.id,
      'expert',
      fakeChartData('backfill', 'expert'),
    );
    const counts = (great: number, good: number) => ({
      perfect: 10,
      great,
      good,
      bad: 0,
      miss: 0,
    });
    const scores = [
      {
        chart: easy,
        chartRevision: 'all',
        accuracy: 0.97,
        cleared: true,
        counts: counts(0, 0),
      },
      {
        chart: easy,
        chartRevision: 'fc',
        accuracy: 0.9,
        cleared: true,
        counts: counts(2, 0),
      },
      {
        chart: expert,
        chartRevision: 's',
        accuracy: 0.95,
        cleared: true,
        counts: counts(1, 1),
      },
      {
        chart: expert,
        chartRevision: 'failed',
        accuracy: 0.5,
        cleared: false,
        counts: counts(0, 0),
      },
    ];
    for (const { chart, ...score } of scores) {
      await oldSuperuser.collection('scores').create({
        user: user.id,
        chart: chart.id,
        score: 900_000,
        maxCombo: 10,
        ...score,
      });
    }
    await oldServer.stop();

    const mark = (kind: string, chart: RecordModel, chartRevision: string) => ({
      user: user.id,
      kind,
      song: song.id,
      difficulty: String(chart['difficulty']),
      chart: chart.id,
      chartRevision,
      constellation: '',
      source: 'backfill',
    });
    const expectedMarks = [
      mark('clear', easy, 'all'),
      mark('s', easy, 'all'),
      mark('fc', easy, 'all'),
      mark('ap', easy, 'all'),
      mark('clear', easy, 'fc'),
      mark('fc', easy, 'fc'),
      mark('clear', expert, 's'),
      mark('s', expert, 's'),
    ];
    // Rolling back the rename migration moves the marks back to their first collection name.
    const findMarks = async (superuser: PocketBase, collection = 'earned_chart_marks') =>
      (await superuser.collection(collection).getFullList()).map((record) =>
        Object.fromEntries(MARK_FIELDS.map((field) => [field, String(record[field])])),
      );
    const findCollectionNames = async (superuser: PocketBase): Promise<string[]> =>
      (await superuser.collections.getFullList())
        .map(({ name }) => name)
        .filter((name) => ACHIEVEMENT_COLLECTIONS.includes(name))
        .sort();

    const upgraded = await start({
      dataDir,
      migrationsDir: upgradeMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await findMarks(upgraded.superuser)).toEqual(expect.arrayContaining(expectedMarks));
    expect(await findMarks(upgraded.superuser)).toHaveLength(expectedMarks.length);
    expect(await upgraded.superuser.collection('play_results').getFullList()).toEqual([]);
    const nicknames = await Promise.all(
      [user, otherUser].map(async ({ id }) =>
        String((await upgraded.superuser.collection('users').getOne(id))['nickname']),
      ),
    );
    nicknames.forEach((nickname) => expect(nickname).toMatch(DEFAULT_NICKNAME));
    expect(new Set(nicknames).size).toBe(nicknames.length);
    const upgradedUsers = await upgraded.superuser.collections.getOne('users');
    expect(fieldSummary(upgradedUsers)).toEqual(
      expect.arrayContaining([
        {
          name: 'nickname',
          type: 'text',
          required: true,
        },
        {
          name: 'featuredAchievement',
          type: 'text',
          required: false,
        },
      ]),
    );
    expect(upgradedUsers.indexes).toContain(
      'CREATE UNIQUE INDEX `idx_users_nickname_nocase` ON `users` (nickname COLLATE NOCASE)',
    );
    await upgraded.stop();

    await migrateDown(dataDir, 4);
    const withoutProfile = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    const rolledBackUsers = await withoutProfile.superuser.collections.getOne('users');
    expect(
      fieldSummary(rolledBackUsers).filter(({ name }) => PROFILE_FIELDS.includes(name)),
    ).toEqual([]);
    expect(rolledBackUsers.indexes).toEqual(oldUsers.indexes);
    expect(rolledBackUsers).toMatchObject({
      createRule: oldUsers.createRule,
      updateRule: oldUsers.updateRule,
    });
    await withoutProfile.stop();

    await migrateDown(dataDir, 1);
    const withoutBackfill = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await findMarks(withoutBackfill.superuser, 'achievement_marks')).toEqual([]);
    await withoutBackfill.stop();

    await migrateDown(dataDir, 1);
    const rolledBack = await startOld();
    expect(await findCollectionNames(rolledBack.superuser)).toEqual([]);
    await rolledBack.stop();

    const reapplied = await start({
      dataDir,
      migrationsDir: upgradeMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await findCollectionNames(reapplied.superuser)).toEqual(
      [...ACHIEVEMENT_COLLECTIONS].sort(),
    );
    expect(await findMarks(reapplied.superuser)).toHaveLength(expectedMarks.length);
  });

  it('let users change their own profile fields and forbid it again on rollback', async () => {
    const dataDir = await tempDir('migrations-profile-updates');
    const oldMigrationsDir = await tempDir('migrations-before-profile-updates');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file !== PROFILE_UPDATE_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    const signIn = async (server: PocketBaseServer, email: string): Promise<PocketBase> => {
      const client = createClient(server.url);
      await client.collection('users').authWithPassword(email, PROFILE_PASSWORD);
      return client;
    };

    const oldServer = await startOld();
    await excludeLoopbackFromRateLimits(oldServer.superuser);
    const createProfileUser = async (email: string, nickname: string) => {
      const record = await oldServer.superuser.collection('users').create({
        email,
        password: PROFILE_PASSWORD,
        passwordConfirm: PROFILE_PASSWORD,
        nickname,
        featuredAchievement: 'FIRST_CLEAR',
      });
      return {
        id: record.id,
        email,
      };
    };
    const owner = await createProfileUser('owner@example.com', 'Owner');
    const other = await createProfileUser('other@example.com', 'Other');
    const oldUsers = await oldServer.superuser.collections.getOne('users');
    await expect(
      (await signIn(oldServer, owner.email)).collection('users').update(owner.id, {
        nickname: 'Polaris',
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await oldServer.superuser.collection('users').getOne(owner.id))['nickname']).toBe(
      'Owner',
    );
    await oldServer.stop();

    const expectSchemaKept = (users: CollectionModel): void => {
      expect(users.createRule).toBe(oldUsers.createRule);
      expect(users.indexes).toEqual(oldUsers.indexes);
      expect(fieldSummary(users)).toEqual(fieldSummary(oldUsers));
    };
    const expectUsersKept = async (superuser: PocketBase, ownerNickname: string) => {
      const stored = await Promise.all(
        [owner, other].map((user) => superuser.collection('users').getOne(user.id)),
      );
      expect(
        stored.map((record) => ({
          id: record.id,
          email: String(record['email']),
          nickname: String(record['nickname']),
          featuredAchievement: String(record['featuredAchievement']),
        })),
      ).toEqual([
        {
          id: owner.id,
          email: owner.email,
          nickname: ownerNickname,
          featuredAchievement: 'FIRST_CLEAR',
        },
        {
          id: other.id,
          email: other.email,
          nickname: 'Other',
          featuredAchievement: 'FIRST_CLEAR',
        },
      ]);
    };

    const upgraded = await start({ dataDir });
    const upgradedUsers = await upgraded.superuser.collections.getOne('users');
    expect(upgradedUsers.updateRule).toBe(
      '(id = @request.auth.id) && @request.body.isEditor:changed = false',
    );
    expectSchemaKept(upgradedUsers);
    const ownerClient = await signIn(upgraded, owner.email);
    await expect(
      ownerClient.collection('users').update(owner.id, { nickname: 'Polaris' }),
    ).resolves.toMatchObject({ nickname: 'Polaris' });
    await expect(
      ownerClient.collection('users').update(other.id, { nickname: 'Forged' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      ownerClient.collection('users').update(owner.id, {
        nickname: 'Forged',
        isEditor: true,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expectUsersKept(upgraded.superuser, 'Polaris');
    await upgraded.stop();

    await migrateDown(dataDir, 1);
    const rolledBack = await startOld();
    const rolledBackUsers = await rolledBack.superuser.collections.getOne('users');
    expect(rolledBackUsers.updateRule).toBe(oldUsers.updateRule);
    expectSchemaKept(rolledBackUsers);
    await expect(
      (await signIn(rolledBack, owner.email)).collection('users').update(owner.id, {
        nickname: 'Vega',
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expectUsersKept(rolledBack.superuser, 'Polaris');
  });

  it('add the songs category index and remove it on rollback', async () => {
    const dataDir = await tempDir('migrations-category-index');
    const oldMigrationsDir = await tempDir('migrations-before-category-index');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file !== CATEGORY_INDEX_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const hasCategoryIndex = async (superuser: PocketBase): Promise<boolean> =>
      (await superuser.collections.getOne('songs')).indexes.some((index) =>
        index.includes('idx_songs_category_released_on_id'),
      );

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await hasCategoryIndex(upgraded.superuser)).toBe(true);
    await upgraded.stop();

    // A new database applies every migration at once, so the ones after the index are reverted
    // first and reapplied by the old directory.
    const laterMigrations = repoMigrations.filter((file) => file > CATEGORY_INDEX_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await hasCategoryIndex(rolledBack.superuser)).toBe(false);
  });

  it('add the play_results autoplay check fields and remove only them on rollback', async () => {
    const dataDir = await tempDir('migrations-autoplay-check');
    const oldMigrationsDir = await tempDir('migrations-before-autoplay-check');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file !== AUTOPLAY_CHECK_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const autoplayFields = (collection: CollectionModel) =>
      fieldSummary(collection).filter(({ name }) => AUTOPLAY_CHECK_FIELDS.includes(name));
    const playedFields = {
      session: 'session-1',
      song: 'song-1',
      chart: 'chart-1',
      difficulty: 'easy',
      laneCount: 4,
      chartRevision: 'rev-1',
      constellation: 'leo',
      score: 900_000,
      accuracy: 0.9,
      maxCombo: 12,
      counts: {
        perfect: 10,
        great: 2,
        good: 0,
        bad: 0,
        miss: 1,
      },
    };

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(upgraded.superuser);
    const upgradedPlayResults = await upgraded.superuser.collections.getOne('play_results');
    expect(autoplayFields(upgradedPlayResults)).toEqual([
      {
        name: 'autoplayCheck',
        type: 'select',
        required: false,
      },
      {
        name: 'autoplayReasons',
        type: 'select',
        required: false,
      },
      {
        name: 'inputStats',
        type: 'json',
        required: false,
      },
    ]);
    expect(upgradedPlayResults).toMatchObject({
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    // With empty hooks no hook fills the default nickname, so it is given here.
    const user = await upgraded.superuser.collection('users').create({
      email: 'autoplay@example.com',
      password: PROFILE_PASSWORD,
      passwordConfirm: PROFILE_PASSWORD,
      nickname: 'Autoplay',
    });
    const playResult = await upgraded.superuser.collection('play_results').create({
      user: user.id,
      ...playedFields,
      reviewStatus: 'pending',
      achievedAt: new Date().toISOString(),
      autoplayCheck: 'suspicious',
      autoplayReasons: ['low_std_dev'],
      inputStats: {
        sampleCount: 50,
        chordCount: 0,
        meanOffsetMs: 5,
        stdDevMs: 0,
        nearZeroRatio: 0,
        syncedChordRatio: null,
      },
    });
    await upgraded.stop();

    // A new database applies every migration at once, so the ones after this migration are
    // reverted first and reapplied by the old directory.
    const laterMigrations = repoMigrations.filter((file) => file > AUTOPLAY_CHECK_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(autoplayFields(await rolledBack.superuser.collections.getOne('play_results'))).toEqual(
      [],
    );
    const stored = await rolledBack.superuser.collection('play_results').getOne(playResult.id);
    expect(stored).toMatchObject({
      user: user.id,
      ...playedFields,
    });
    AUTOPLAY_CHECK_FIELDS.forEach((field) => expect(stored).not.toHaveProperty(field));
  });

  it('expire existing play sessions, add the snapshot fields and remove only them on rollback', async () => {
    const dataDir = await tempDir('migrations-session-snapshot');
    const oldMigrationsDir = await tempDir('migrations-before-session-snapshot');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < SESSION_SNAPSHOT_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const snapshotFieldNames = SESSION_SNAPSHOT_FIELDS.map(({ name }) => name);
    const snapshotFields = (collection: CollectionModel) =>
      fieldSummary(collection).filter(({ name }) => snapshotFieldNames.includes(name));

    const old = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(old.superuser);
    // With empty hooks no hook fills the default nickname or chart revision, so they are given here.
    const user = await old.superuser.collection('users').create({
      email: 'snapshot@example.com',
      password: PROFILE_PASSWORD,
      passwordConfirm: PROFILE_PASSWORD,
      nickname: 'Snapshot',
    });
    const song = await createSong(old.superuser, 'snapshot');
    const chartData = fakeChartData('snapshot', 'easy');
    const chart = await old.superuser.collection('charts').create({
      song: song.id,
      difficulty: 'easy',
      laneCount: 4,
      data: chartData,
      revision: 'rev-1',
    });
    const nowMs = Date.now();
    await old.superuser.collection('play_sessions').create({
      user: user.id,
      chart: chart.id,
      chartRevision: 'rev-1',
      chartData,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 60_000).toISOString(),
    });
    const oldSessions = await old.superuser.collections.getOne('play_sessions');
    expect(snapshotFields(oldSessions)).toEqual([]);
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await upgraded.superuser.collection('play_sessions').getFullList()).toEqual([]);
    const upgradedSessions = await upgraded.superuser.collections.getOne('play_sessions');
    expect(snapshotFields(upgradedSessions)).toEqual(SESSION_SNAPSHOT_FIELDS);
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > SESSION_SNAPSHOT_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(fieldSummary(await rolledBack.superuser.collections.getOne('play_sessions'))).toEqual(
      fieldSummary(oldSessions),
    );
  });

  it('add the deleted account identities and close users delete and sign-up until rollback', async () => {
    const dataDir = await tempDir('migrations-account-deletion');
    const oldMigrationsDir = await tempDir('migrations-before-account-deletion');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file !== ACCOUNT_DELETION_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });

    const old = await startOld();
    const oldUsers = await old.superuser.collections.getOne('users');
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    const identities = await upgraded.superuser.collections.getOne('deleted_account_identities');
    expect(identities).toMatchObject({
      type: 'base',
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    });
    expect(fieldSummary(identities)).toEqual([
      {
        name: 'provider',
        type: 'text',
        required: true,
      },
      {
        name: 'identityDigest',
        type: 'text',
        required: true,
      },
      {
        name: 'keyId',
        type: 'text',
        required: true,
      },
      {
        name: 'deletedAt',
        type: 'autodate',
        required: false,
      },
    ]);
    expect(identities.fields.find((field) => field.name === 'deletedAt')).toMatchObject({
      onCreate: true,
      onUpdate: false,
    });
    expect(identities.indexes).toEqual([
      'CREATE UNIQUE INDEX idx_deleted_account_identities_identity ON deleted_account_identities (provider, identityDigest)',
      'CREATE INDEX idx_deleted_account_identities_key ON deleted_account_identities (keyId)',
    ]);
    const upgradedUsers = await upgraded.superuser.collections.getOne('users');
    expect(upgradedUsers.deleteRule).toBeNull();
    expect(upgradedUsers.createRule).toContain('@request.context = "oauth2"');
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > ACCOUNT_DELETION_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    expect(await hasCollection(rolledBack.superuser, 'deleted_account_identities')).toBe(false);
    expect(await rolledBack.superuser.collections.getOne('users')).toMatchObject({
      createRule: oldUsers.createRule,
      deleteRule: oldUsers.deleteRule,
    });
  });

  it('publish existing songs and restore the rules on rollback', async () => {
    const dataDir = await tempDir('migrations-publish');
    const oldMigrationsDir = await tempDir('migrations-before-publish');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        // The play review migration closes the scores rules this migration expects to replace.
        .filter((file) => file !== PUBLISH_MIGRATION && !REVIEW_DEPENDENT_MIGRATIONS.includes(file))
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    const hasIsPublished = async (superuser: PocketBase): Promise<boolean> =>
      fieldSummary(await superuser.collections.getOne('songs')).some(
        (field) => field.name === 'isPublished',
      );

    const oldServer = await startOld();
    await excludeLoopbackFromRateLimits(oldServer.superuser);
    const existing = await createSong(oldServer.superuser, 'existing');
    await oldServer.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    const { superuser } = upgraded;
    await excludeLoopbackFromRateLimits(superuser);
    expect((await superuser.collection('songs').getOne(existing.id))['isPublished']).toBe(true);
    // createSong 은 공개 곡을 만들므로, 기본값을 보려고 isPublished 없이 만든다.
    const created = await superuser.collection('songs').create({
      key: 'created',
      title: 'Song created',
      category: 'original',
      youtubeVideoId: 'video-created',
      accentColor: 0x123456,
      constellation: 'gemini',
      releasedOn: '2026-01-01',
      gameStartMs: 0,
      gameEndMs: 5_000,
      jacket: new File(
        [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
        'created.png',
        { type: 'image/png' },
      ),
    });
    expect(created['isPublished']).toBe(false);
    await expectReadRules(superuser, READ_RULES_AFTER_CLOSING_SONG_LISTS);
    await upgraded.stop();

    await migrateDown(dataDir, REVIEW_DEPENDENT_MIGRATIONS.length + 1);
    const rolledBack = await startOld();
    await expectReadRules(rolledBack.superuser, READ_RULES_BEFORE_PUBLISH);
    expect(await hasIsPublished(rolledBack.superuser)).toBe(false);
    const songs = await rolledBack.superuser.collection('songs').getFullList();
    expect(songs.map((record) => record.id).sort()).toEqual([existing.id, created.id].sort());
  });

  it('add the review fields and play_reviews, close scores and restore them on rollback', async () => {
    const dataDir = await tempDir('migrations-play-reviews');
    const oldMigrationsDir = await tempDir('migrations-before-play-reviews');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < PLAY_REVIEWS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    const serverOnlyRules = {
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    };

    const old = await startOld();
    await excludeLoopbackFromRateLimits(old.superuser);
    const oldPlayResults = await old.superuser.collections.getOne('play_results');
    const oldScores = await old.superuser.collections.getOne('scores');
    expect(await hasCollection(old.superuser, 'play_reviews')).toBe(false);
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    const { collections } = upgraded.superuser;
    const playResults = await collections.getOne('play_results');
    // 뒤의 cleared 제거 마이그레이션이 지운다.
    const withoutCleared = (collection: CollectionModel) =>
      fieldSummary(collection).filter(({ name }) => name !== 'cleared');
    expect(fieldSummary(playResults)).toEqual([
      ...withoutCleared(oldPlayResults),
      {
        name: 'reviewStatus',
        type: 'select',
        required: true,
      },
      {
        name: 'achievedAt',
        type: 'date',
        required: true,
      },
      // 뒤의 검토 사유 마이그레이션이 더한다.
      {
        name: 'reviewNote',
        type: 'text',
        required: false,
      },
      {
        name: 'inputSignals',
        type: 'json',
        required: false,
      },
    ]);
    expect(playResults.fields.find(({ name }) => name === 'reviewStatus')).toMatchObject({
      values: ['approved', 'pending', 'rejected'],
    });
    expect(playResults.fields.find(({ name }) => name === 'reviewNote')).toMatchObject({
      max: 500,
    });
    expect(playResults).toMatchObject(serverOnlyRules);
    // 뒤의 순위 인덱스 마이그레이션이 사용자 인덱스와 점수 인덱스를, 검토 페이지 인덱스 마이그레이션이
    // 검토 상태 인덱스를 바꾼다.
    expect(playResults.indexes).toEqual([
      'CREATE UNIQUE INDEX idx_play_results_session ON play_results (session)',
      RANKING_INDEXES.playResults,
      REVIEW_PAGE_INDEXES.playResults,
    ]);
    const scores = await collections.getOne('scores');
    expect(fieldSummary(scores)).toEqual([
      ...withoutCleared(oldScores),
      {
        name: 'achievedAt',
        type: 'date',
        required: true,
      },
      {
        name: 'laneCount',
        type: 'number',
        required: true,
      },
      {
        name: 'difficulty',
        type: 'select',
        required: true,
      },
    ]);
    expect(scores).toMatchObject(serverOnlyRules);
    expect(scores.indexes).toEqual([
      'CREATE UNIQUE INDEX idx_scores_user_chart_revision ON scores (user, chart, chartRevision)',
      RANKING_INDEXES.scores,
      ...MY_RANKING_INDEXES.scores,
      BEST_FIELDS_INDEXES.withoutCleared,
    ]);
    const playReviews = await collections.getOne('play_reviews');
    expect(fieldSummary(playReviews)).toEqual(
      [
        ['playResult', 'text', true],
        ['decision', 'select', true],
        ['reviewerId', 'text', true],
        ['reviewerEmail', 'text', true],
        ['note', 'text', false],
        ['created', 'autodate', false],
      ].map(([name, type, required]) => ({
        name,
        type,
        required,
      })),
    );
    expect(playReviews.fields.find(({ name }) => name === 'decision')).toMatchObject({
      values: ['approved', 'rejected'],
    });
    expect(playReviews.fields.find(({ name }) => name === 'note')).toMatchObject({ max: 500 });
    expect(playReviews).toMatchObject({
      ...serverOnlyRules,
      indexes: [
        'CREATE UNIQUE INDEX idx_play_reviews_play_result ON play_reviews (playResult)',
        REVIEW_PAGE_INDEXES.playReviews,
      ],
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > PLAY_REVIEWS_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    expect(await hasCollection(rolledBack.superuser, 'play_reviews')).toBe(false);
    const rolledBackPlayResults = await rolledBack.superuser.collections.getOne('play_results');
    expect(fieldSummary(rolledBackPlayResults)).toEqual(fieldSummary(oldPlayResults));
    expect(rolledBackPlayResults.indexes).toEqual(oldPlayResults.indexes);
    const rolledBackScores = await rolledBack.superuser.collections.getOne('scores');
    expect(fieldSummary(rolledBackScores)).toEqual(fieldSummary(oldScores));
    expect(rolledBackScores).toMatchObject({
      listRule: oldScores.listRule,
      viewRule: oldScores.viewRule,
    });
    await expectReadRules(rolledBack.superuser, READ_RULES_AFTER_PUBLISH);
  });

  it('review existing plays and roll them back', async () => {
    const dataDir = await tempDir('migrations-review-existing');
    const oldMigrationsDir = await tempDir('migrations-before-review-existing');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < PLAY_REVIEWS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    const counts = (great: number, miss: number) => ({
      perfect: 10,
      great,
      good: 0,
      bad: 0,
      miss,
    });

    const old = await startOld();
    const { superuser: oldSuperuser } = old;
    await excludeLoopbackFromRateLimits(oldSuperuser);
    // With empty hooks no hook fills the default nickname or chart revision, so they are given here.
    const createReviewUser = (name: string) =>
      oldSuperuser.collection('users').create({
        email: `${name}@example.com`,
        password: PROFILE_PASSWORD,
        passwordConfirm: PROFILE_PASSWORD,
        nickname: name,
      });
    const player = await createReviewUser('Reviewed');
    const other = await createReviewUser('Earlier');
    const song = await createSong(oldSuperuser, 'review');
    const createReviewChart = (difficulty: string) =>
      oldSuperuser.collection('charts').create({
        song: song.id,
        difficulty,
        laneCount: 4,
        data: fakeChartData('review', difficulty),
        revision: 'rev-1',
      });
    const easy = await createReviewChart('easy');
    const expert = await createReviewChart('expert');
    let sessionCount = 0;
    const createPlay = (fields: {
      user: string;
      chart: RecordModel;
      chartRevision: string;
      score: number;
      accuracy: number;
      counts: ReturnType<typeof counts>;
      autoplayCheck: string;
    }) => {
      sessionCount += 1;
      const { chart, ...played } = fields;
      return oldSuperuser.collection('play_results').create({
        ...played,
        session: `review-session-${sessionCount}`,
        song: song.id,
        chart: chart.id,
        difficulty: String(chart['difficulty']),
        laneCount: 4,
        constellation: 'leo',
        maxCombo: 10,
        cleared: true,
      });
    };
    const clearPlay = await createPlay({
      user: player.id,
      chart: easy,
      chartRevision: 'rev-1',
      score: 800_000,
      accuracy: 0.96,
      counts: counts(2, 0),
      autoplayCheck: 'clear',
    });
    const suspiciousPlay = await createPlay({
      user: player.id,
      chart: easy,
      chartRevision: 'rev-1',
      score: 950_000,
      accuracy: 0.99,
      counts: counts(0, 0),
      autoplayCheck: 'suspicious',
    });
    const lowerPlay = await createPlay({
      user: player.id,
      chart: expert,
      chartRevision: 'rev-1',
      score: 700_000,
      accuracy: 0.9,
      counts: counts(1, 1),
      autoplayCheck: 'unjudged',
    });
    // Recorded on the revision issued before the chart changed.
    const earlierPlay = await createPlay({
      user: other.id,
      chart: easy,
      chartRevision: 'rev-0',
      score: 600_000,
      accuracy: 0.92,
      counts: counts(3, 0),
      autoplayCheck: 'unjudged',
    });
    const createScore = (fields: {
      user: string;
      chart: RecordModel;
      score: number;
      accuracy: number;
      counts: ReturnType<typeof counts>;
    }) =>
      oldSuperuser.collection('scores').create({
        ...fields,
        chart: fields.chart.id,
        chartRevision: 'rev-1',
        maxCombo: 10,
        cleared: true,
      });
    await createScore({
      user: player.id,
      chart: easy,
      score: 950_000,
      accuracy: 0.99,
      counts: counts(0, 0),
    });
    // Saved on the current revision when the play was submitted.
    await createScore({
      user: other.id,
      chart: easy,
      score: 600_000,
      accuracy: 0.92,
      counts: counts(3, 0),
    });
    const createMark = (fields: {
      user: string;
      kind: string;
      chart: RecordModel;
      chartRevision: string;
      constellation: string;
      source: string;
    }) =>
      oldSuperuser.collection('earned_chart_marks').create({
        ...fields,
        song: song.id,
        difficulty: String(fields.chart['difficulty']),
        chart: fields.chart.id,
      });
    const suspiciousMark = await createMark({
      user: player.id,
      kind: 'ap',
      chart: easy,
      chartRevision: 'rev-1',
      constellation: 'leo',
      source: 'play',
    });
    const provenMark = await createMark({
      user: player.id,
      kind: 'clear',
      chart: easy,
      chartRevision: 'rev-1',
      constellation: 'leo',
      source: 'play',
    });
    const unprovenMark = await createMark({
      user: other.id,
      kind: 'fc',
      chart: expert,
      chartRevision: 'rev-9',
      constellation: '',
      source: 'backfill',
    });
    await oldSuperuser.collection('earned_achievements').create({
      user: player.id,
      achievement: 'FIRST_AP',
    });
    const oldAchievements = await oldSuperuser.collection('earned_achievements').getFullList();
    const oldPlayResultFields = fieldSummary(await oldSuperuser.collections.getOne('play_results'));
    const oldScoreFields = fieldSummary(await oldSuperuser.collections.getOne('scores'));
    await old.stop();

    const listScores = async (superuser: PocketBase) =>
      (await superuser.collection('scores').getFullList()).map((record) => ({
        user: record['user'] as unknown,
        chart: record['chart'] as unknown,
        chartRevision: record['chartRevision'] as unknown,
        score: record['score'] as unknown,
      }));
    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    const { superuser } = upgraded;
    const plays = await superuser.collection('play_results').getFullList();
    const playOf = (id: string) =>
      requireDefined(
        plays.find((play) => play.id === id),
        'Missing play',
        id,
      );
    (
      [
        [clearPlay, 'approved'],
        [suspiciousPlay, 'pending'],
        [lowerPlay, 'approved'],
        [earlierPlay, 'approved'],
      ] as const
    ).forEach(([play, reviewStatus]) =>
      expect(playOf(play.id)).toMatchObject({
        reviewStatus,
        achievedAt: play['created'] as unknown,
      }),
    );
    expect(await listScores(superuser)).toEqual(
      expect.arrayContaining([
        {
          user: player.id,
          chart: easy.id,
          chartRevision: 'rev-1',
          score: 800_000,
        },
        {
          user: player.id,
          chart: expert.id,
          chartRevision: 'rev-1',
          score: 700_000,
        },
        {
          user: other.id,
          chart: easy.id,
          chartRevision: 'rev-0',
          score: 600_000,
        },
      ]),
    );
    expect(await superuser.collection('scores').getFullList()).toHaveLength(3);
    // 다시 만든 최고 점수는 고른 플레이의 달성 시각을 그대로 갖는다.
    expect(
      (await superuser.collection('scores').getFullList()).map((record) => ({
        user: record['user'] as unknown,
        chart: record['chart'] as unknown,
        achievedAt: record['achievedAt'] as unknown,
      })),
    ).toEqual(
      expect.arrayContaining(
        [clearPlay, lowerPlay, earlierPlay].map((play) => ({
          user: play['user'] as unknown,
          chart: play['chart'] as unknown,
          achievedAt: play['created'] as unknown,
        })),
      ),
    );
    const marks = await superuser.collection('earned_chart_marks').getFullList();
    expect(marks.map(({ id }) => id).sort()).toEqual([provenMark.id, unprovenMark.id].sort());
    expect(await superuser.collection('earned_achievements').getFullList()).toEqual(
      oldAchievements,
    );
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > REVIEW_EXISTING_PLAYS_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + REVIEW_MIGRATIONS.length);
    const rolledBack = await startOld();
    const { superuser: rolledBackSuperuser } = rolledBack;
    expect(
      (await rolledBackSuperuser.collection('play_results').getFullList())
        .map(({ id }) => id)
        .sort(),
    ).toEqual([clearPlay.id, suspiciousPlay.id, lowerPlay.id, earlierPlay.id].sort());
    expect(await listScores(rolledBackSuperuser)).toEqual(
      expect.arrayContaining([
        {
          user: player.id,
          chart: easy.id,
          chartRevision: 'rev-1',
          score: 950_000,
        },
        {
          user: player.id,
          chart: expert.id,
          chartRevision: 'rev-1',
          score: 700_000,
        },
      ]),
    );
    const restoredMarks = await rolledBackSuperuser.collection('earned_chart_marks').getFullList();
    expect(restoredMarks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user: player.id,
          kind: suspiciousMark['kind'] as unknown,
          chart: easy.id,
          chartRevision: 'rev-1',
          constellation: 'leo',
          source: 'play',
        }),
      ]),
    );
    expect(fieldSummary(await rolledBackSuperuser.collections.getOne('play_results'))).toEqual(
      oldPlayResultFields,
    );
    expect(fieldSummary(await rolledBackSuperuser.collections.getOne('scores'))).toEqual(
      oldScoreFields,
    );
  });

  it('replace the ranking indexes and restore them on rollback', async () => {
    const dataDir = await tempDir('migrations-ranking-indexes');
    const oldMigrationsDir = await tempDir('migrations-before-ranking-indexes');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < RANKING_INDEXES_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    // 되돌린 인덱스는 목록 끝에 붙으므로 순서는 보지 않는다.
    const readIndexes = async (superuser: PocketBase) => ({
      scores: (await superuser.collections.getOne('scores')).indexes.sort(),
      playResults: (await superuser.collections.getOne('play_results')).indexes.sort(),
    });

    const old = await startOld();
    const oldIndexes = await readIndexes(old.superuser);
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readIndexes(upgraded.superuser)).toEqual({
      scores: [
        ...oldIndexes.scores.filter((index) => !index.includes('idx_scores_chart_revision_score')),
        RANKING_INDEXES.scores,
        ...MY_RANKING_INDEXES.scores,
        BEST_FIELDS_INDEXES.withoutCleared,
      ].sort(),
      // 뒤의 검토 페이지 인덱스 마이그레이션이 검토 상태 인덱스를 바꾼다.
      playResults: [
        ...oldIndexes.playResults.filter(
          (index) =>
            !index.includes('idx_play_results_user ON') &&
            index !== REVIEW_PAGE_INDEXES.oldPlayResults,
        ),
        RANKING_INDEXES.playResults,
        REVIEW_PAGE_INDEXES.playResults,
      ].sort(),
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > RANKING_INDEXES_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    expect(await readIndexes(rolledBack.superuser)).toEqual(oldIndexes);
  });

  it('replace the review page indexes and restore them on rollback', async () => {
    const dataDir = await tempDir('migrations-review-page-indexes');
    const oldMigrationsDir = await tempDir('migrations-before-review-page-indexes');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < REVIEW_PAGE_INDEXES_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    // 되돌린 인덱스는 목록 끝에 붙으므로 순서는 보지 않는다.
    const readIndexes = async (superuser: PocketBase) => ({
      playResults: (await superuser.collections.getOne('play_results')).indexes.sort(),
      playReviews: (await superuser.collections.getOne('play_reviews')).indexes.sort(),
    });

    const old = await startOld();
    const oldIndexes = await readIndexes(old.superuser);
    await old.stop();
    expect(oldIndexes.playResults).toContain(REVIEW_PAGE_INDEXES.oldPlayResults);

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readIndexes(upgraded.superuser)).toEqual({
      playResults: [
        ...oldIndexes.playResults.filter((index) => index !== REVIEW_PAGE_INDEXES.oldPlayResults),
        REVIEW_PAGE_INDEXES.playResults,
      ].sort(),
      playReviews: [...oldIndexes.playReviews, REVIEW_PAGE_INDEXES.playReviews].sort(),
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > REVIEW_PAGE_INDEXES_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    expect(await readIndexes(rolledBack.superuser)).toEqual(oldIndexes);
  });

  it('add my ranking indexes and remove them on rollback', async () => {
    const dataDir = await tempDir('my-ranking-indexes-data');
    const oldMigrationsDir = await tempDir('my-ranking-indexes-migrations');
    const emptyHooksDir = await tempDir('my-ranking-indexes-hooks');
    const repoMigrations = (await readdir(REPO_MIGRATIONS_DIR)).filter((file) =>
      file.endsWith('.js'),
    );
    await Promise.all(
      repoMigrations
        .filter((file) => file < MY_RANKING_INDEXES_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    const readIndexes = async (superuser: PocketBase) => ({
      scores: (await superuser.collections.getOne('scores')).indexes.sort(),
      charts: (await superuser.collections.getOne('charts')).indexes.sort(),
    });

    const old = await startOld();
    const oldIndexes = await readIndexes(old.superuser);
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readIndexes(upgraded.superuser)).toEqual({
      scores: [
        ...oldIndexes.scores,
        ...MY_RANKING_INDEXES.scores,
        BEST_FIELDS_INDEXES.withoutCleared,
      ].sort(),
      // 뒤의 커버링 인덱스 마이그레이션이 채보 인덱스를 바꾸고, 레벨 필터 인덱스 마이그레이션이 하나를 더한다.
      charts: [...oldIndexes.charts, ...COVERING_INDEXES.charts, CHARTS_LEVEL_FILTER_INDEX].sort(),
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > MY_RANKING_INDEXES_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    expect(await readIndexes(rolledBack.superuser)).toEqual(oldIndexes);
  });

  it('add the covering indexes and restore them on rollback', async () => {
    const dataDir = await tempDir('covering-indexes-data');
    const oldMigrationsDir = await tempDir('covering-indexes-migrations');
    const emptyHooksDir = await tempDir('covering-indexes-hooks');
    const repoMigrations = (await readdir(REPO_MIGRATIONS_DIR)).filter((file) =>
      file.endsWith('.js'),
    );
    await Promise.all(
      repoMigrations
        .filter((file) => file < COVERING_INDEXES_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    const readIndexes = async (superuser: PocketBase) => ({
      scores: (await superuser.collections.getOne('scores')).indexes.sort(),
      charts: (await superuser.collections.getOne('charts')).indexes.sort(),
    });

    const old = await startOld();
    const oldIndexes = await readIndexes(old.superuser);
    await old.stop();
    expect(oldIndexes.charts).toContain(MY_RANKING_INDEXES.charts);

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readIndexes(upgraded.superuser)).toEqual({
      scores: [...oldIndexes.scores, BEST_FIELDS_INDEXES.withoutCleared].sort(),
      charts: [
        ...oldIndexes.charts.filter((index) => index !== MY_RANKING_INDEXES.charts),
        ...COVERING_INDEXES.charts,
        // 뒤의 레벨 필터 인덱스 마이그레이션이 더한다.
        CHARTS_LEVEL_FILTER_INDEX,
      ].sort(),
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > COVERING_INDEXES_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    expect(await readIndexes(rolledBack.superuser)).toEqual(oldIndexes);
  });

  it('close the song lists and reopen them on rollback', async () => {
    const dataDir = await tempDir('close-song-lists-data');
    const oldMigrationsDir = await tempDir('close-song-lists-migrations');
    const emptyHooksDir = await tempDir('close-song-lists-hooks');
    const repoMigrations = (await readdir(REPO_MIGRATIONS_DIR)).filter((file) =>
      file.endsWith('.js'),
    );
    await Promise.all(
      repoMigrations
        .filter((file) => file < CLOSE_SONG_LISTS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });

    const old = await startOld();
    await expectReadRules(old.superuser, READ_RULES_AFTER_PLAY_REVIEWS);
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    await expectReadRules(upgraded.superuser, READ_RULES_AFTER_CLOSING_SONG_LISTS);
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > CLOSE_SONG_LISTS_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    await expectReadRules(rolledBack.superuser, READ_RULES_AFTER_PLAY_REVIEWS);
  });

  it('add the required charts level as 0 for existing charts and remove it on rollback', async () => {
    const dataDir = await tempDir('charts-level-data');
    const oldMigrationsDir = await tempDir('charts-level-migrations');
    const emptyHooksDir = await tempDir('charts-level-hooks');
    const repoMigrations = (await readdir(REPO_MIGRATIONS_DIR)).filter((file) =>
      file.endsWith('.js'),
    );
    await Promise.all(
      repoMigrations
        .filter((file) => file < CHARTS_LEVEL_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const startOld = () =>
      start({
        dataDir,
        migrationsDir: oldMigrationsDir,
        hooksDir: emptyHooksDir,
      });
    const findLevelField = async (superuser: PocketBase) =>
      (await superuser.collections.getOne('charts')).fields.find(({ name }) => name === 'level');

    const old = await startOld();
    const song = await createSong(old.superuser, 'leveled');
    const chart = await createChart(
      old.superuser,
      song.id,
      'easy',
      fakeChartData('leveled', 'easy'),
    );
    expect(await findLevelField(old.superuser)).toBeUndefined();
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await findLevelField(upgraded.superuser)).toMatchObject({
      type: 'number',
      min: 1,
      max: 5,
      onlyInt: false,
      required: true,
    });
    expect((await upgraded.superuser.collection('charts').getOne(chart.id))['level']).toBe(0);
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > CHARTS_LEVEL_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await startOld();
    expect(await findLevelField(rolledBack.superuser)).toBeUndefined();
    expect(await rolledBack.superuser.collection('charts').getOne(chart.id)).not.toHaveProperty(
      'level',
    );
  });

  it('add the charts level filter index and remove it on rollback', async () => {
    const dataDir = await tempDir('migrations-level-filter-index');
    const oldMigrationsDir = await tempDir('migrations-before-level-filter-index');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file !== CHARTS_LEVEL_FILTER_INDEX_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const hasLevelFilterIndex = async (superuser: PocketBase): Promise<boolean> =>
      (await superuser.collections.getOne('charts')).indexes.includes(CHARTS_LEVEL_FILTER_INDEX);

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await hasLevelFilterIndex(upgraded.superuser)).toBe(true);
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter(
      (file) => file > CHARTS_LEVEL_FILTER_INDEX_MIGRATION,
    );
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await hasLevelFilterIndex(rolledBack.superuser)).toBe(false);
  });

  it('remove cleared from scores and play_results and restore it on rollback', async () => {
    const dataDir = await tempDir('migrations-remove-cleared');
    const oldMigrationsDir = await tempDir('migrations-before-remove-cleared');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < REMOVE_CLEARED_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const readCleared = async (superuser: PocketBase) => {
      const scores = await superuser.collections.getOne('scores');
      const playResults = await superuser.collections.getOne('play_results');
      return {
        scoresField: scores.fields.find(({ name }) => name === 'cleared')?.type,
        playResultsField: playResults.fields.find(({ name }) => name === 'cleared')?.type,
        bestFieldsIndex: scores.indexes.find((index) =>
          index.includes('idx_scores_user_chart_best_fields'),
        ),
      };
    };
    const withCleared = {
      scoresField: 'bool',
      playResultsField: 'bool',
      bestFieldsIndex: BEST_FIELDS_INDEXES.withCleared,
    };

    const old = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readCleared(old.superuser)).toEqual(withCleared);
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readCleared(upgraded.superuser)).toEqual({
      scoresField: undefined,
      playResultsField: undefined,
      bestFieldsIndex: BEST_FIELDS_INDEXES.withoutCleared,
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > REMOVE_CLEARED_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readCleared(rolledBack.superuser)).toEqual(withCleared);
  });

  it('raise the shared IP rate limits and restore them on rollback', async () => {
    const dataDir = await tempDir('migrations-shared-ip-rate-limits');
    const oldMigrationsDir = await tempDir('migrations-before-shared-ip-rate-limits');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < SHARED_IP_RATE_LIMITS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const fileLabel = '*:file';
    const guestPlayersLabel = 'POST /api/dazbeat/charts/';
    const feedbackLabel = 'POST /api/dazbeat/feedback';
    const readRateLimitRules = async (superuser: PocketBase) => {
      const settings: unknown = await superuser.settings.getAll();
      const rules =
        isRecord(settings) && isRecord(settings['rateLimits'])
          ? settings['rateLimits']['rules']
          : undefined;
      if (!Array.isArray(rules)) {
        throw new Error('Settings have no rate limit rules');
      }
      return rules.filter(isRecord);
    };
    const guestPlayersRule = (maxRequests: number) => ({
      label: guestPlayersLabel,
      audience: '',
      maxRequests,
      duration: 60,
    });

    const old = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    const oldRules = await readRateLimitRules(old.superuser);
    expect(oldRules.some(({ label }) => label === fileLabel)).toBe(false);
    expect(oldRules.find(({ label }) => label === guestPlayersLabel)).toEqual(guestPlayersRule(10));
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    const upgradedRules = await readRateLimitRules(upgraded.superuser);
    expect(upgradedRules.find(({ label }) => label === fileLabel)).toEqual({
      label: fileLabel,
      audience: '',
      maxRequests: 600,
      duration: 10,
    });
    expect(upgradedRules.find(({ label }) => label === guestPlayersLabel)).toEqual(
      guestPlayersRule(20),
    );
    expect(
      upgradedRules.filter(
        ({ label }) =>
          label !== fileLabel && label !== guestPlayersLabel && label !== feedbackLabel,
      ),
    ).toEqual(oldRules.filter(({ label }) => label !== guestPlayersLabel));
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > SHARED_IP_RATE_LIMITS_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readRateLimitRules(rolledBack.superuser)).toEqual(oldRules);
  });

  it('add the play inputs and chart snapshots and the input signals and remove only them on rollback', async () => {
    const dataDir = await tempDir('migrations-play-inputs');
    const oldMigrationsDir = await tempDir('migrations-before-play-inputs');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < PLAY_INPUTS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const serverOnlyRules = {
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
    };

    const old = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    const oldPlayResultFields = fieldSummary(
      await old.superuser.collections.getOne('play_results'),
    );
    expect(await hasCollection(old.superuser, 'play_inputs')).toBe(false);
    expect(await hasCollection(old.superuser, 'chart_snapshots')).toBe(false);
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    const { collections } = upgraded.superuser;
    const playResults = await collections.getOne('play_results');
    const playInputs = await collections.getOne('play_inputs');
    const chartSnapshots = await collections.getOne('chart_snapshots');
    expect(fieldSummary(playResults)).toEqual([
      ...oldPlayResultFields,
      {
        name: 'inputSignals',
        type: 'json',
        required: false,
      },
    ]);
    expect(playInputs).toMatchObject(serverOnlyRules);
    expect(fieldSummary(playInputs)).toEqual([
      {
        name: 'playResult',
        type: 'relation',
        required: true,
      },
      {
        name: 'submission',
        type: 'json',
        required: true,
      },
      {
        name: 'songKey',
        type: 'text',
        required: true,
      },
      {
        name: 'gameStartMs',
        type: 'number',
        required: false,
      },
      {
        name: 'gameEndMs',
        type: 'number',
        required: false,
      },
    ]);
    expect(playInputs.fields.find(({ name }) => name === 'playResult')).toMatchObject({
      collectionId: playResults.id,
      maxSelect: 1,
      cascadeDelete: true,
    });
    expect(playInputs.fields.find(({ name }) => name === 'submission')).toMatchObject({
      maxSize: 2097152,
    });
    expect(playInputs.indexes).toEqual([
      'CREATE UNIQUE INDEX idx_play_inputs_play_result ON play_inputs (playResult)',
    ]);
    expect(chartSnapshots).toMatchObject(serverOnlyRules);
    expect(fieldSummary(chartSnapshots)).toEqual([
      {
        name: 'revision',
        type: 'text',
        required: true,
      },
      {
        name: 'data',
        type: 'json',
        required: true,
      },
    ]);
    expect(chartSnapshots.indexes).toEqual([
      'CREATE UNIQUE INDEX idx_chart_snapshots_revision ON chart_snapshots (revision)',
    ]);
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > PLAY_INPUTS_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(fieldSummary(await rolledBack.superuser.collections.getOne('play_results'))).toEqual(
      oldPlayResultFields,
    );
    expect(await hasCollection(rolledBack.superuser, 'play_inputs')).toBe(false);
    expect(await hasCollection(rolledBack.superuser, 'chart_snapshots')).toBe(false);
  });
  it('allow guest play sessions and restore the required user on rollback', async () => {
    const dataDir = await tempDir('migrations-guest-play-sessions');
    const oldMigrationsDir = await tempDir('migrations-before-guest-play-sessions');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < GUEST_PLAY_SESSIONS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );

    const old = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    const oldSessions = await old.superuser.collections.getOne('play_sessions');
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    const upgradedSessions = await upgraded.superuser.collections.getOne('play_sessions');
    expect(fieldSummary(upgradedSessions)).toEqual(
      fieldSummary(oldSessions).map((field) =>
        field.name === 'user'
          ? {
              ...field,
              required: false,
            }
          : field,
      ),
    );
    expect(upgradedSessions.indexes).toEqual(LOOKUP_PLAY_SESSION_INDEXES);
    const song = await createSong(upgraded.superuser, 'guest');
    const chartData = fakeChartData('guest', 'easy');
    const chart = await upgraded.superuser.collection('charts').create({
      song: song.id,
      difficulty: 'easy',
      laneCount: 4,
      level: 1,
      data: chartData,
      revision: 'rev-1',
    });
    const nowMs = Date.now();
    await upgraded.superuser.collection('play_sessions').create({
      chart: chart.id,
      chartRevision: 'rev-1',
      chartData,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      songKey: 'guest',
      gameStartMs: 0,
      gameEndMs: 30_000,
      difficulty: 'easy',
      laneCount: 4,
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > GUEST_PLAY_SESSIONS_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    const rolledBackSessions = await rolledBack.superuser.collections.getOne('play_sessions');
    expect(fieldSummary(rolledBackSessions)).toEqual(fieldSummary(oldSessions));
    expect(rolledBackSessions.indexes).toEqual(oldSessions.indexes);
    expect(await rolledBack.superuser.collection('play_sessions').getFullList()).toEqual([]);
  });

  it('rename the legacy song keys and their chart song ids and restore them on rollback', async () => {
    const dataDir = await tempDir('migrations-rename-song-keys');
    const oldMigrationsDir = await tempDir('migrations-before-rename-song-keys');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file < RENAME_SONG_KEYS_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );

    const old = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    await excludeLoopbackFromRateLimits(old.superuser);
    const lucy = await createSong(old.superuser, 'lucy');
    const unknown = await createSong(old.superuser, 'unknown');
    const createChartOf = (song: RecordModel, key: string) =>
      old.superuser.collection('charts').create({
        song: song.id,
        difficulty: 'easy',
        laneCount: 4,
        level: 1,
        data: fakeChartData(key, 'easy'),
        revision: 'rev-1',
      });
    const lucyChart = await createChartOf(lucy, 'lucy');
    const unknownChart = await createChartOf(unknown, 'unknown');
    await old.stop();

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect((await upgraded.superuser.collection('songs').getOne(lucy.id))['key']).toBe(
      'yt-kxi2-AJx5QM',
    );
    const renamedChart = await upgraded.superuser.collection('charts').getOne(lucyChart.id);
    expect(renamedChart['data']).toEqual(fakeChartData('yt-kxi2-AJx5QM', 'easy'));
    expect(renamedChart['revision']).toMatch(/^[0-9a-f]{64}$/);
    expect((await upgraded.superuser.collection('songs').getOne(unknown.id))['key']).toBe(
      'unknown',
    );
    expect(await upgraded.superuser.collection('charts').getOne(unknownChart.id)).toMatchObject({
      data: fakeChartData('unknown', 'easy'),
      revision: 'rev-1',
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > RENAME_SONG_KEYS_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect((await rolledBack.superuser.collection('songs').getOne(lucy.id))['key']).toBe('lucy');
    expect((await rolledBack.superuser.collection('charts').getOne(lucyChart.id))['data']).toEqual(
      fakeChartData('lucy', 'easy'),
    );
  });

  it('replace the lookup indexes and restore them on rollback', async () => {
    const dataDir = await tempDir('migrations-lookup-indexes');
    const oldMigrationsDir = await tempDir('migrations-before-lookup-indexes');
    const emptyHooksDir = await tempDir('hooks-empty');
    const repoMigrations = await readdir(REPO_MIGRATIONS_DIR);
    await Promise.all(
      repoMigrations
        .filter((file) => file !== LOOKUP_INDEXES_MIGRATION)
        .map((file) => copyFile(join(REPO_MIGRATIONS_DIR, file), join(oldMigrationsDir, file))),
    );
    const hasIndex = async (superuser: PocketBase, collection: string, index: string) =>
      (await superuser.collections.getOne(collection)).indexes.includes(index);
    const readLookupIndexes = async (superuser: PocketBase) => ({
      feedback: await hasIndex(superuser, 'feedback', LOOKUP_INDEXES.feedback),
      playSessions: await hasIndex(superuser, 'play_sessions', LOOKUP_INDEXES.playSessions),
      guestExpires: await hasIndex(superuser, 'play_sessions', GUEST_EXPIRES_INDEX),
      users: await hasIndex(superuser, 'users', LOOKUP_INDEXES.users),
    });

    const upgraded = await start({
      dataDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readLookupIndexes(upgraded.superuser)).toEqual({
      feedback: true,
      playSessions: true,
      guestExpires: false,
      users: true,
    });
    await upgraded.stop();

    const laterMigrations = repoMigrations.filter((file) => file > LOOKUP_INDEXES_MIGRATION);
    await migrateDown(dataDir, laterMigrations.length + 1);
    const rolledBack = await start({
      dataDir,
      migrationsDir: oldMigrationsDir,
      hooksDir: emptyHooksDir,
    });
    expect(await readLookupIndexes(rolledBack.superuser)).toEqual({
      feedback: false,
      playSessions: false,
      guestExpires: true,
      users: false,
    });
  });
});
