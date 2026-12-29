import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import pb from 'pb-eslint';
import tseslint from 'typescript-eslint';
import {
  manualRange,
  nestedTry,
  requiredTestCall,
  siblingTry,
  twoWaySwitch,
} from './scripts/lint/flow.mjs';
import { gameBoundaries, openGuard, sceneLifetime } from './scripts/lint/game.mjs';
import { importBoundaries } from './scripts/lint/imports.mjs';
import { modelShape } from './scripts/lint/model.mjs';
import { directiveReason, moduleLayout } from './scripts/lint/modules.mjs';
import { bareUnitName, booleanName, controllerMethodName } from './scripts/lint/names.mjs';
import { paintOnly } from './scripts/lint/paint.mjs';
import { pocketBaseFlows, repositoryQueries, sdkAccess } from './scripts/lint/pocketbase.mjs';
import { boundaryLiterals, sharedHelpers } from './scripts/lint/shared.mjs';
import {
  AWAIT_LOG_ONLY_CATCH_RULE,
  ENGLISH_MESSAGES_RULE,
  FOR_EACH_BLOCK_RULE,
  FOR_OF_SINGLE_EXPRESSION_RULE,
  syntaxRuleBlocks,
} from './scripts/lint/syntax.mjs';

const SOURCE_FILES = ['src/**/*.ts', 'pocketbase/lib/**/*.ts', 'pocketbase/seed/**/*.ts'];

const MIGRATIONS_BEFORE_FOR_EACH_RULE = [
  'pocketbase/pb_migrations/1791436800_add_songs_constellation.js',
  'pocketbase/pb_migrations/1791532200_add_charts_revision.js',
  'pocketbase/pb_migrations/1792122000_add_play_sessions_chart_data.js',
  'pocketbase/pb_migrations/1792554600_add_songs_released_on.js',
  'pocketbase/pb_migrations/1792554700_add_query_indexes.js',
  'pocketbase/pb_migrations/1792728000_normalize_song_titles.js',
  'pocketbase/pb_migrations/1792900800_create_achievement_records.js',
  'pocketbase/pb_migrations/1792900900_backfill_achievement_marks.js',
  'pocketbase/pb_migrations/1792901000_add_users_profile_fields.js',
  'pocketbase/pb_migrations/1793239200_add_songs_is_published.js',
  'pocketbase/pb_migrations/1793412000_add_songs_album.js',
  'pocketbase/pb_migrations/1793498400_create_achievements.js',
  'pocketbase/pb_migrations/1793844000_rename_masteries_rule_kind.js',
  'pocketbase/pb_migrations/1793930400_add_play_sessions_verification_snapshot.js',
  'pocketbase/pb_migrations/1794016800_add_play_reviews.js',
  'pocketbase/pb_migrations/1794016900_review_existing_plays.js',
  'pocketbase/pb_migrations/1794448800_denormalize_score_chart_fields.js',
  'pocketbase/pb_migrations/1794535200_add_covering_indexes.js',
  'pocketbase/pb_migrations/1794621600_close_song_list_apis.js',
];

const NO_VI_MOCK = {
  object: 'vi',
  property: 'mock',
  message: 'Pass a hand-written double instead of vi.mock.',
};
const NO_FAKE_TIMERS = {
  object: 'vi',
  property: 'useFakeTimers',
  message: 'Inject time as a value instead of fake timers.',
};
const NO_SKIPPED_TESTS = ['describe', 'it', 'test'].flatMap((object) =>
  ['skip', 'skipIf', 'runIf', 'only', 'todo'].map((property) => ({
    object,
    property,
    message: 'Run every test; do not skip, focus or leave tests as todo.',
  })),
);

// state/ 와 순수 모듈은 DOM·I/O·시계를 직접 쓰지 않고 Controller 가 주입한 값으로 계산한다.
const PURE_MODULE_FILES = [
  'src/*.ts',
  'src/rhythm/**/*.ts',
  'src/data/**/*.ts',
  'src/i18n/language.ts',
  'src/game/**/state/**/*.ts',
];
const PURE_MODULE_GLOBAL_MESSAGE =
  'State and pure modules must not use DOM, I/O or the clock; receive values from the caller.';
const PURE_MODULE_GLOBALS = [
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'fetch',
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
  'performance',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'indexedDB',
  'cancelAnimationFrame',
  'clearInterval',
  'clearTimeout',
].map((name) => ({
  name,
  message: PURE_MODULE_GLOBAL_MESSAGE,
}));

// 서버 lib 의 export 함수 이름은 파일 종류마다 정한 동사로 시작한다.
const LIB_FUNCTION_VERBS = {
  service: [
    'apply',
    'check',
    'consume',
    'decide',
    'delete',
    'evaluate',
    'fill',
    'get',
    'grant',
    'issue',
    'load',
    'pick',
    'record',
  ],
  repository: ['build', 'delete', 'find', 'has', 'is', 'parse', 'read', 'save'],
};
// Controller 비공개 메서드 이름은 이 동사로 시작한다.
const CONTROLLER_METHOD_VERBS = [
  'apply',
  'attach',
  'await',
  'begin',
  'check',
  'create',
  'enter',
  'fail',
  'finish',
  'focus',
  'get',
  'handle',
  'load',
  'play',
  'refresh',
  'report',
  'request',
  'retry',
  'run',
  'sign',
  'start',
  'stop',
  'switch',
  'with',
];
const ROLE_SUFFIX = '(Manager|Service|Helper|Util|Utils)$';

const TYPE_NAMES = {
  selector: ['class', 'interface', 'typeAlias'],
  format: ['PascalCase'],
  custom: {
    regex: ROLE_SUFFIX,
    match: false,
  },
};

// UPPER_SNAKE_CASE 는 전역 상수만 쓴다. 이름을 바꾸지 않은 구조 분해는 값을 준 쪽이 이름을 정한다.
// PascalCase 가 ITEM 같은 대문자 한 단어도 통과시키므로 정규식으로 따로 막는다.
const VARIABLE_NAMES = [
  {
    selector: ['function', 'classMethod', 'typeMethod'],
    format: ['camelCase'],
  },
  {
    selector: 'variable',
    types: ['function'],
    format: ['camelCase'],
  },
  {
    selector: 'variable',
    modifiers: ['global', 'const'],
    format: null,
  },
  {
    selector: 'variable',
    modifiers: ['destructured'],
    format: null,
  },
  {
    selector: 'variable',
    format: ['camelCase', 'PascalCase'],
    leadingUnderscore: 'allow',
    custom: {
      regex: '^[A-Z][A-Z0-9]+$',
      match: false,
    },
  },
];

function libVerbBlock(files, verbs) {
  // naming-convention 은 이름마다 가장 구체적인 항목 하나만 보므로, 함수 이름의 역할 접미사 금지도 이 정규식에 넣는다.
  const verbName = {
    regex: `^(?!.*${ROLE_SUFFIX})(${verbs.join('|')})[A-Z]`,
    match: true,
  };
  return {
    files,
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        TYPE_NAMES,
        ...VARIABLE_NAMES,
        {
          selector: 'function',
          modifiers: ['exported'],
          format: ['camelCase'],
          custom: verbName,
        },
        {
          selector: 'variable',
          types: ['function'],
          modifiers: ['exported'],
          format: ['camelCase'],
          custom: verbName,
        },
      ],
    },
  };
}

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'coverage/**',
      '.agent-work/**',
      'audio-check/**',
      '.claude/**',
      '.codex/**',
      'pocketbase/pb_hooks/lib/**',
      'pocketbase/pb_data/**',
      'src/pbSchema.ts',
      // paint-only 규칙의 위반 예시라 tests/lint/paintOnlyRule.test.ts 가 직접 검사한다.
      'tests/lint/fixtures/**',
    ],
  },
  {
    files: ['**/*.{ts,js,mjs}'],
    plugins: {
      dazbeat: {
        rules: {
          'import-boundaries': importBoundaries,
          'paint-only': paintOnly,
          'boolean-name': booleanName,
          'bare-unit-name': bareUnitName,
          'required-test-call': requiredTestCall,
          'two-way-switch': twoWaySwitch,
          'nested-try': nestedTry,
          'sibling-try': siblingTry,
          'manual-range': manualRange,
          'module-layout': moduleLayout,
          'controller-method-name': controllerMethodName,
          'game-boundaries': gameBoundaries,
          'scene-lifetime': sceneLifetime,
          'open-guard': openGuard,
          'directive-reason': directiveReason,
          'shared-helpers': sharedHelpers,
          'boundary-literals': boundaryLiterals,
          'model-shape': modelShape,
          'pocketbase-flows': pocketBaseFlows,
          'repository-queries': repositoryQueries,
          'sdk-access': sdkAccess,
        },
      },
    },
    rules: { 'dazbeat/directive-reason': 'error' },
  },
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/prefer-optional-chain': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/consistent-type-definitions': ['error', 'interface'],
      '@typescript-eslint/no-extraneous-class': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      eqeqeq: 'error',
      'prefer-const': 'error',
      'prefer-exponentiation-operator': 'error',
      'no-nested-ternary': 'error',
      'no-console': [
        'error',
        {
          allow: ['warn', 'error'],
        },
      ],
      'dazbeat/import-boundaries': 'error',
      'dazbeat/paint-only': 'error',
      'dazbeat/boolean-name': 'error',
      'dazbeat/bare-unit-name': 'error',
      'dazbeat/two-way-switch': 'error',
      'dazbeat/nested-try': 'error',
      'dazbeat/sibling-try': 'error',
      'dazbeat/manual-range': 'error',
      '@typescript-eslint/naming-convention': ['error', TYPE_NAMES, ...VARIABLE_NAMES],
      '@typescript-eslint/use-unknown-in-catch-callback-variable': 'error',
    },
  },
  ...syntaxRuleBlocks(),
  {
    files: ['src/game/**/*.ts'],
    rules: { 'dazbeat/game-boundaries': 'error' },
  },
  {
    files: ['src/game/*/*Scene.ts'],
    rules: { 'dazbeat/scene-lifetime': 'error' },
  },
  {
    files: ['src/game/**/*Controller.ts'],
    rules: {
      'dazbeat/open-guard': 'error',
      'dazbeat/controller-method-name': ['error', { verbs: CONTROLLER_METHOD_VERBS }],
    },
  },
  {
    files: SOURCE_FILES,
    rules: {
      'dazbeat/module-layout': 'error',
      'dazbeat/shared-helpers': 'error',
    },
  },
  {
    files: ['src/**/*.ts', 'pocketbase/lib/**/*.ts'],
    rules: { 'dazbeat/model-shape': 'error' },
  },
  {
    files: [...SOURCE_FILES, 'pocketbase/pb_hooks/**/*.js'],
    rules: { 'dazbeat/boundary-literals': 'error' },
  },
  {
    files: ['src/backend/**/*.ts', 'src/audio/**/*.ts', 'src/storage/**/*.ts'],
    rules: { '@typescript-eslint/no-unsafe-type-assertion': 'error' },
  },
  {
    files: [
      'src/*.ts',
      'src/data/**/*.ts',
      'src/backend/**/*.ts',
      'src/audio/**/*.ts',
      'src/i18n/**/*.ts',
      'src/game/**/state/**/*.ts',
      'pocketbase/lib/**/*.ts',
      'pocketbase/seed/**/*.ts',
      'tests/**/*.ts',
    ],
    rules: { '@typescript-eslint/no-unnecessary-condition': 'error' },
  },
  {
    files: ['src/*.ts', 'src/data/**/*.ts', 'src/i18n/language.ts', 'src/game/**/state/**/*.ts'],
    ignores: ['src/main.ts'],
    rules: { 'no-param-reassign': ['error', { props: true }] },
  },
  {
    files: PURE_MODULE_FILES,
    ignores: ['src/main.ts'],
    rules: {
      'no-restricted-globals': ['error', ...PURE_MODULE_GLOBALS],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message: PURE_MODULE_GLOBAL_MESSAGE,
        },
        {
          object: 'Date',
          property: 'now',
          message: PURE_MODULE_GLOBAL_MESSAGE,
        },
      ],
    },
  },
  libVerbBlock(
    ['pocketbase/lib/*/service.ts', 'pocketbase/lib/*/service/*.ts'],
    LIB_FUNCTION_VERBS.service,
  ),
  libVerbBlock(['pocketbase/lib/*/repository.ts'], LIB_FUNCTION_VERBS.repository),
  {
    files: ['pocketbase/lib/*/repository.ts'],
    rules: { 'dazbeat/repository-queries': 'error' },
  },
  {
    files: ['pocketbase/lib/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['pb-query/jsvm'],
              importNames: ['createDbx', 'createRecords'],
              message: 'Use db and records of the JsvmContext from createContext.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['pocketbase/lib/*/service.ts', 'pocketbase/lib/*/service/*.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          property: 'db',
          message: 'Read rows through a repository function.',
        },
        {
          property: 'records',
          message: 'Write records through a repository save function.',
        },
      ],
    },
  },
  {
    files: ['tests/**/*.ts'],
    rules: {
      'no-restricted-properties': ['error', NO_VI_MOCK, NO_FAKE_TIMERS, ...NO_SKIPPED_TESTS],
      'dazbeat/required-test-call': 'error',
    },
  },
  {
    files: ['deploy/**/*.{js,mjs}'],
    rules: { 'dazbeat/import-boundaries': 'error' },
  },
  {
    files: ['src/range.ts'],
    rules: {
      'dazbeat/manual-range': 'off',
    },
  },
  {
    // PocketBase JSVM 이 정한 이름(getBool, offset, time)을 그대로 옮긴 타입 선언이다.
    files: ['pocketbase/lib/jsvm.ts'],
    rules: {
      'dazbeat/boolean-name': 'off',
      'dazbeat/bare-unit-name': 'off',
    },
  },
  {
    // 브라우저 타이머를 직접 쓰는 I/O 경계는 시간을 주입받지 않으므로 fake timer 로 검증한다.
    files: ['tests/backend/**/*.ts', 'tests/audio/**/*.ts', 'tests/storage/**/*.ts'],
    rules: {
      'no-restricted-properties': ['error', NO_VI_MOCK, ...NO_SKIPPED_TESTS],
    },
  },
  {
    files: ['pocketbase/pb_migrations/**/*.js'],
    ignores: MIGRATIONS_BEFORE_FOR_EACH_RULE,
    rules: {
      'no-restricted-syntax': [
        'error',
        FOR_EACH_BLOCK_RULE,
        FOR_OF_SINGLE_EXPRESSION_RULE,
        AWAIT_LOG_ONLY_CATCH_RULE,
      ],
    },
  },
  {
    files: ['pocketbase/pb_hooks/**/*.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ENGLISH_MESSAGES_RULE,
        {
          selector: [
            "CallExpression[callee.name='routerAdd'][arguments.1.type='Literal']:not([arguments.1.value=/^\\/api\\/dazbeat\\//])",
            "CallExpression[callee.name='routerAdd'][arguments.1.type='TemplateLiteral']:not([arguments.1.quasis.0.value.raw=/^\\/api\\/dazbeat\\//])",
          ].join(', '),
          message: 'Add custom routes under /api/dazbeat/.',
        },
        {
          selector:
            "CallExpression[callee.property.name='json']:not(VariableDeclarator[id.name='fail'] *) > ObjectExpression > Property[key.name='code']",
          message:
            "Build rejection bodies with the handler's fail(status, code, message) = e.json(status, { status, code, message }).",
        },
        FOR_EACH_BLOCK_RULE,
        FOR_OF_SINGLE_EXPRESSION_RULE,
        AWAIT_LOG_ONLY_CATCH_RULE,
      ],
    },
  },
  {
    files: ['pocketbase/pb_hooks/**/*.js', 'pocketbase/pb_migrations/**/*.js'],
    rules: {
      'dazbeat/nested-try': 'error',
      'dazbeat/sibling-try': 'error',
    },
  },
  ...pb.configs.recommended,
  ...pb.configs.jsvm(['pocketbase/pb_hooks/**/*.js', 'pocketbase/pb_migrations/**/*.js']),
  ...pb.configs.migrations(['pocketbase/pb_migrations/**/*.js']),
  {
    files: ['src/backend/**/*.ts', 'pocketbase/seed/**/*.ts'],
    rules: {
      'dazbeat/sdk-access': 'error',
      'pb/prefer-typed-fields': 'error',
    },
  },
  {
    files: ['src/backend/**/*.ts'],
    rules: { 'pb/no-query-in-loop': 'error' },
  },
  {
    files: ['pocketbase/lib/**/*.ts', 'pocketbase/pb_hooks/**/*.js'],
    settings: {
      'pb-eslint': {
        appTypes: ['JsvmApp', 'TransactionalApp'],
        modules: [
          {
            require: '/lib/context.cjs',
            exports: { createContext: { source: 'pb-query/jsvm', name: 'createContext' } },
          },
        ],
      },
    },
    rules: {
      'dazbeat/pocketbase-flows': 'error',
      'pb/prefer-typed-fields': 'error',
      'pb/layer-boundaries': [
        'error',
        {
          layers: [
            { name: 'collectionSettings', files: ['pocketbase/pb_hooks/googleAuth.pb.js'] },
            { name: 'hook', files: ['pocketbase/pb_hooks/**/*.js'] },
            { name: 'dto', files: ['pocketbase/lib/*/dto.ts'] },
            {
              name: 'service',
              files: ['pocketbase/lib/*/service.ts', 'pocketbase/lib/*/service/*.ts'],
            },
            { name: 'repository', files: ['pocketbase/lib/*/repository.ts'] },
          ],
          allow: [
            { from: 'hook', to: ['dto', 'service', 'repository'] },
            { from: 'service', to: ['dto', 'repository'] },
            { from: 'repository', to: ['dto', 'service'] },
          ],
          dbAccess: ['repository', 'collectionSettings'],
          transactionControl: ['service', 'hook'],
        },
      ],
      'pb/no-query-in-loop': 'error',
      'pb/no-unsafe-bulk-write': 'error',
      'pb/prefer-query-builder': 'error',
    },
  },
  prettier,
  {
    // eslint-config-prettier 가 끄는 규칙을 다시 켠다. Prettier 는 첫 키 앞에 줄바꿈이 있으면
    // 객체를 여러 줄로 유지하므로(objectWrap: preserve) 두 도구가 충돌하지 않는다.
    files: ['**/*.ts'],
    rules: {
      'object-curly-newline': [
        'error',
        {
          ObjectExpression: { minProperties: 2, consistent: true },
        },
      ],
      'object-property-newline': 'error',
    },
  },
);
