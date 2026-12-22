import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';

const SCANNED_DIRS = ['src', 'pocketbase/lib'];
const CONTROLLER_FILE = /Controller\.ts$/;
const SCREEN_FILE = /^src\/game\/([^/]+)\//;
const SCENE_FILE = /Scene\.ts$/;
const EFFECT_FUNCTION = /Sound|Effect/;
const LOGICAL_OPERATORS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
]);
const EQUALITY_OPERATORS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

const isFailOnly = process.argv.includes('--fail-only');
const changedFiles = new Set(process.argv.slice(2).filter((arg) => !arg.startsWith('--')));
const files = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', ...SCANNED_DIRS],
  {
    encoding: 'utf8',
  },
)
  .split('\n')
  .filter((path) => path.endsWith('.ts') && !path.endsWith('.d.ts') && existsSync(path));

const isLogical = (node) =>
  ts.isParenthesizedExpression(node)
    ? isLogical(node.expression)
    : ts.isBinaryExpression(node) && LOGICAL_OPERATORS.has(node.operatorToken.kind);

const normalize = (node) => {
  if (ts.isPropertyAccessExpression(node)) {
    return `.${node.name.text}`;
  }
  if (ts.isParenthesizedExpression(node)) {
    return normalize(node.expression);
  }
  if (ts.isBinaryExpression(node)) {
    return `(${normalize(node.left)} ${node.operatorToken.getText()} ${normalize(node.right)})`;
  }
  if (ts.isPrefixUnaryExpression(node)) {
    return `${ts.tokenToString(node.operator)}${normalize(node.operand)}`;
  }
  if (ts.isCallExpression(node)) {
    return `${normalize(node.expression)}(${node.arguments.map(normalize).join(', ')})`;
  }
  return node.getText().replace(/\s+/g, ' ');
};

const getConditionRoot = (node) => {
  if (ts.isIfStatement(node)) {
    return node.expression;
  }
  if (ts.isConditionalExpression(node)) {
    return node.condition;
  }
  if (!isLogical(node) || ts.isParenthesizedExpression(node)) {
    return null;
  }
  const { parent } = node;
  const isNested =
    isLogical(parent) ||
    ts.isParenthesizedExpression(parent) ||
    (ts.isIfStatement(parent) && parent.expression === node) ||
    (ts.isConditionalExpression(parent) && parent.condition === node);
  return isNested ? null : node;
};

const getFunctionName = (node) => {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if ((ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)) && current.name) {
      return current.name.getText();
    }
    if (
      ts.isVariableDeclaration(current) &&
      current.initializer &&
      ts.isArrowFunction(current.initializer)
    ) {
      return current.name.getText();
    }
  }
  return '';
};

const isPropertyRead = (node) => {
  const { parent } = node;
  if (ts.isCallExpression(parent) && parent.expression === node) {
    return false;
  }
  return !(
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
};

const conditions = new Map();
const literalComparisons = new Map();
const propertyReads = new Map();
const addTo = (map, key, value) => {
  const values = map.get(key) ?? [];
  values.push(value);
  map.set(key, values);
};

for (const path of files) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const screen = SCREEN_FILE.exec(path)?.[1];
  const isStateFile = path.includes('/state/');
  const isSceneFile = SCENE_FILE.test(path);
  const locate = (node) =>
    `${path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const visit = (node) => {
    const condition = getConditionRoot(node);
    if (condition !== null && isLogical(condition) && !CONTROLLER_FILE.test(path)) {
      addTo(conditions, normalize(condition), {
        path,
        at: locate(condition),
        functionName: getFunctionName(condition),
      });
    }
    if (screen !== undefined && ts.isPropertyAccessExpression(node) && isPropertyRead(node)) {
      addTo(propertyReads, `${screen} .${node.name.text}`, {
        path,
        at: locate(node),
        functionName: getFunctionName(node),
      });
    }
    if (
      screen !== undefined &&
      (isStateFile || isSceneFile) &&
      ts.isBinaryExpression(node) &&
      EQUALITY_OPERATORS.has(node.operatorToken.kind) &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text !== 'kind' &&
      ts.isStringLiteral(node.right)
    ) {
      addTo(literalComparisons, `${screen} .${node.left.name.text} === '${node.right.text}'`, {
        path,
        at: locate(node),
        side: isStateFile ? 'state' : 'scene',
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

const isReported = (sites) =>
  changedFiles.size === 0 || sites.some(({ path }) => changedFiles.has(path));
const failures = [];
for (const [condition, sites] of conditions) {
  const sitesByPath = new Map();
  sites.forEach((site) => addTo(sitesByPath, site.path, site));
  for (const pathSites of sitesByPath.values()) {
    if (
      new Set(pathSites.map(({ functionName }) => functionName)).size > 1 &&
      isReported(pathSites)
    ) {
      failures.push(
        `same condition in several functions of one file ${condition}: ${pathSites.map(({ at, functionName }) => `${functionName} ${at}`).join(', ')}`,
      );
    }
  }
}
const findings = [];
for (const [condition, sites] of conditions) {
  if (new Set(sites.map(({ path }) => path)).size > 1 && isReported(sites)) {
    findings.push(
      `same condition in several files ${condition}: ${sites.map(({ at }) => at).join(', ')}`,
    );
  }
}
for (const [comparison, sites] of literalComparisons) {
  const sides = new Set(sites.map(({ side }) => side));
  if (sides.size > 1 && isReported(sites)) {
    findings.push(
      `same comparison in state and scene ${comparison}: ${sites.map(({ at }) => at).join(', ')}`,
    );
  }
}
for (const [property, sites] of propertyReads) {
  if (sites.every(({ functionName }) => EFFECT_FUNCTION.test(functionName)) && isReported(sites)) {
    findings.push(
      `field read only by effect decisions ${property}: ${sites.map(({ at, functionName }) => `${functionName} ${at}`).join(', ')}`,
    );
  }
}

if (failures.length > 0) {
  console.log('smell-check: name the repeated condition once and reuse it:');
  for (const failure of failures) {
    console.log(`  ${failure}`);
  }
  process.exitCode = 1;
}

if (findings.length > 0 && !isFailOnly) {
  console.log('smell-check (advisory, does not fail the check):');
  for (const finding of findings) {
    console.log(`  ${finding}`);
  }
}
