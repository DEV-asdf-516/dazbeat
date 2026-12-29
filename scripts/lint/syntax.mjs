import { matchesGlob } from 'node:path';

export const FOR_EACH_BLOCK_RULE = {
  selector:
    "CallExpression[callee.property.name='forEach'] > :matches(ArrowFunctionExpression, FunctionExpression)[body.type='BlockStatement']",
  message: 'Use for...of when the forEach callback needs a block body.',
};

export const FOR_OF_SINGLE_EXPRESSION_RULE = {
  selector: [
    'ForOfStatement[await=false] > BlockStatement.body[body.length=1] > ExpressionStatement:not(:has(AwaitExpression, YieldExpression))',
    'ForOfStatement[await=false] > ExpressionStatement.body:not(:has(AwaitExpression, YieldExpression))',
  ].join(', '),
  message: 'Use forEach when the for...of body is a single expression.',
};

export const AWAIT_LOG_ONLY_CATCH_RULE = {
  selector:
    "TryStatement:has(AwaitExpression)[block.body.length=1] > CatchClause > BlockStatement[body.length=1] > ExpressionStatement > CallExpression[callee.object.name='console']",
  message:
    'Use .catch((error: unknown) => ...) on the promise when one awaited step is only logged; keep try-catch for several steps or a catch that changes flow.',
};

export const ENGLISH_MESSAGES_RULE = {
  selector: [
    'NewExpression[callee.name=/Error$/]',
    'CallExpression[callee.name=/Error$/]',
    "CallExpression[callee.object.name='console']",
    'ThrowStatement',
  ]
    .flatMap((target) => [
      target + ' > Literal[value=/[가-힣ㄱ-ㅣぁ-ヿ一-龯]/]',
      target + ' > TemplateLiteral > TemplateElement[value.cooked=/[가-힣ㄱ-ㅣぁ-ヿ一-龯]/]',
    ])
    .join(', '),
  message: 'Write throw and log messages in English.',
};

const SYNTAX_RULES = [
  {
    selector: "Property[key.name='passWithNoTests']:not([value.value=false])",
    message: 'Fail when no tests are collected.',
  },
  {
    selector:
      ":matches(Program > VariableDeclaration, Program > ExportNamedDeclaration > VariableDeclaration) > VariableDeclarator > NewExpression:matches([callee.name=/^(EventEmitter|EventTarget)$/], [callee.property.name='EventEmitter'])",
    message: 'Do not create a global event bus.',
  },
  {
    selector: 'ExportDefaultDeclaration',
    message: 'Use named exports only.',
    exempt: ['*.config.ts'],
  },
  {
    selector: 'TSEnumDeclaration',
    message: 'Use a union type instead of enum.',
  },
  {
    // no-nested-ternary 는 콜백 안으로 숨은 중첩을 보지 못한다.
    selector: 'ConditionalExpression :function ConditionalExpression',
    message:
      'Split the outer ternary into branches instead of nesting a ternary inside its callback.',
  },
  {
    selector:
      "CallExpression[callee.name='clamp'][arguments.length=3][arguments.0.type!='Identifier'][arguments.1.value=0][arguments.2.value=1]",
    message: 'Use getProgress from range.ts for a 0..1 ratio.',
    exempt: ['src/range.ts'],
  },
  {
    selector:
      "BinaryExpression[operator='/'][left.type='BinaryExpression'][left.operator='-'][right.type='BinaryExpression'][right.operator='-']",
    message: 'Use getFraction or getProgress from range.ts for a ratio.',
    exempt: ['src/range.ts'],
  },
  {
    selector: "CallExpression[callee.name='requireDefined'][arguments.1.type='TemplateLiteral']",
    message: 'Pass the changing value as the subject argument, not in a template message.',
  },
  {
    selector:
      "TryStatement > BlockStatement CallExpression[callee.object.name='JSON'][callee.property.name='parse']",
    message: 'Use parseJson from json.ts instead of wrapping JSON.parse in try-catch.',
    exempt: ['src/json.ts'],
  },
  {
    selector:
      "BinaryExpression[operator='/'][right.type='Literal'][right.value=1000], BinaryExpression[operator='*'][right.type='Literal'][right.value=1000][left.name=/Sec/]",
    message: 'Use msToSec or secToMs from time.ts.',
    exempt: ['src/time.ts'],
  },
  {
    selector:
      "IfStatement[test.operator='==='][test.left.type='Identifier'][test.right.type='Identifier'][test.right.name='undefined'] > BlockStatement.consequent[body.length=1] > ThrowStatement > NewExpression[callee.name='Error']",
    message: 'Use requireDefined from invariant.ts.',
    exempt: ['src/invariant.ts'],
  },
  {
    selector:
      "NewExpression[callee.name='Record'], NewExpression[callee.property.name='Record'], CallExpression[callee.property.name=/^(newQuery|recordQuery|findRecordById|findRecordsByIds|findRecordsByFilter|findFirstRecordByFilter|findFirstRecordByData|findAllRecords|countRecords)$/]",
    message: 'Read and write records through createContext from pb-query.',
  },
  ENGLISH_MESSAGES_RULE,
  {
    selector:
      "CallExpression[callee.object.property.name='add'][callee.property.name=/^(graphics|circle|arc|ellipse|star|polygon|triangle|line|curve|isobox|isotriangle|grid)$/], CallExpression[callee.property.name=/^(setRounded|setStrokeStyle)$/] CallExpression[callee.object.property.name='add'][callee.property.name='rectangle']",
    message:
      'Bake Graphics and path Shapes into a texture instead of adding them to the display list.',
  },
  FOR_EACH_BLOCK_RULE,
  FOR_OF_SINGLE_EXPRESSION_RULE,
  AWAIT_LOG_ONLY_CATCH_RULE,
  {
    selector:
      "CallExpression[callee.property.name='send']:matches([callee.object.name='pb'], [callee.object.property.name='pb'])",
    message: 'Call PocketBase API routes through sendApiRequest from apiRequest.ts.',
    only: ['src/**/*.ts'],
    exempt: ['src/backend/apiRequest.ts'],
  },
  {
    selector:
      'TemplateLiteral[expressions.length=1][expressions.0.name=/_PATH$/], Literal[value=/^\\/api\\//]:not(Program > VariableDeclaration > VariableDeclarator > Literal)',
    message: 'Declare each fixed API route as its own *_PATH constant at the top of the module.',
    only: ['src/backend/**/*.ts'],
  },
  {
    selector:
      "IfStatement:has(CallExpression[callee.name='toParseIssue']):has(ThrowStatement > NewExpression[callee.name='Error'])",
    message:
      'Use parseOrThrow from data/parseIssue.ts for a schema check that throws a plain Error.',
    exempt: ['src/data/parseIssue.ts'],
  },
  {
    selector: 'ObjectPattern > Property[key.name=/^(db|records)$/]',
    message: 'Use ctx.db and tx.records directly instead of destructuring the JsvmContext.',
    only: ['pocketbase/lib/**/*.ts'],
  },
];

// 같은 규칙 이름을 여러 블록에 두면 뒤 블록이 덮어쓰므로, 예외 파일마다 그 항목만 뺀 목록을 만든다.
export function syntaxRuleBlocks() {
  const exemptFiles = [...new Set(SYNTAX_RULES.flatMap(({ exempt = [] }) => exempt))];
  const scopedFiles = [...new Set(SYNTAX_RULES.flatMap(({ only = [] }) => only))];
  const blockFor = (files, skipped) => ({
    files,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...SYNTAX_RULES.filter(
          ({ exempt = [], only }) =>
            !exempt.some((file) => skipped.includes(file)) &&
            (only === undefined ||
              only.some((pattern) => files.some((file) => matchesGlob(file, pattern)))),
        ).map(({ selector, message }) => ({
          selector,
          message,
        })),
      ],
    },
  });
  return [
    blockFor(['**/*.ts'], []),
    ...scopedFiles.map((file) => blockFor([file], [])),
    ...exemptFiles.map((file) => blockFor([file], [file])),
  ];
}
