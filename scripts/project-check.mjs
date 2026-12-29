import { execFileSync } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const read = (file) => readFileSync(file, 'utf8');
const fail = (file, message) => {
  console.error(file + ': ' + message);
  process.exitCode = 1;
};

function walk(file, visit) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
  function scan(node) {
    visit(node);
    ts.forEachChild(node, scan);
  }
  scan(source);
}

function moduleSpecifier(node, includeTypes) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (!includeTypes && (node.importClause?.isTypeOnly || node.isTypeOnly)) return;
    return node.moduleSpecifier?.text;
  }
  if (includeTypes && ts.isImportTypeNode(node)) return node.argument.literal?.text;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.text === 'require')
  ) {
    return node.arguments[0]?.text;
  }
}

function checkCycles(imports) {
  const visited = new Set();
  const stack = [];
  function visit(file) {
    const start = stack.indexOf(file);
    if (start !== -1) {
      fail(file, 'Circular import: ' + [...stack.slice(start), file].join(' -> '));
      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    stack.push(file);
    for (const dep of imports.get(file) ?? []) visit(dep);
    stack.pop();
  }
  for (const file of imports.keys()) visit(file);
}

function exampleKeys(path) {
  const keys = new Set();
  for (const [i, line] of read(path).split(/\r?\n/).entries()) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const match = /^\s*([A-Za-z_]\w*)\s*=\s*$/.exec(line);
    if (match) keys.add(match[1]);
    else fail(path + ':' + (i + 1), 'Environment examples must contain names with empty values.');
  }
  return keys;
}

const localExample = '.env.example';
const deployExample = 'deploy/.env.example';
const examples = new Map([localExample, deployExample].map((path) => [path, exampleKeys(path)]));
function checkKey(path, key) {
  if (!examples.get(path).has(key)) fail(path, 'Declare ' + key + ' with an empty value.');
}

const files = new Set(globSync(['src/**/*.ts', 'pocketbase/{lib,seed}/**/*.ts']));
const imports = new Map();
for (const file of files) {
  if (file.endsWith('.d.ts') || file === 'src/pbSchema.ts') continue;
  const dependencies = new Set();
  imports.set(file, dependencies);
  walk(file, (node) => {
    const target = moduleSpecifier(node, !file.startsWith('pocketbase/seed/'));
    if (target?.startsWith('.'))
      dependencies.add(join(dirname(file), target.replace(/\.js$/, '.ts')));
    if (
      ts.isPropertyAccessExpression(node) &&
      node.expression.name?.text === 'env' &&
      /^(?:VITE_|PB_)/.test(node.name.text)
    )
      checkKey(localExample, node.name.text);
    if (
      ts.isElementAccessExpression(node) &&
      node.expression.text === 'env' &&
      /^(?:VITE_|PB_)/.test(node.argumentExpression.text)
    )
      checkKey(localExample, node.argumentExpression.text);
  });
}
checkCycles(imports);

for (const file of globSync('tests/**/*.ts')) {
  if (file.endsWith('.spec.ts')) fail(file, 'Use .test.ts so Vitest includes this file.');
  if (!file.endsWith('.test.ts') || /^tests\/(?:lint|deploy|pocketbase)\//.test(file)) continue;
  const source = file.replace(/^tests\//, 'src/').replace(/\.test\.ts$/, '.ts');
  if (!files.has(source)) fail(file, 'Mirror the source module path. Missing ' + source);
}

const { scripts } = JSON.parse(read('package.json'));
for (const [name, command] of Object.entries(scripts)) {
  if (/--passWithNoTests\b(?![= ]false\b)/.test(command))
    fail('package.json', name + ' must fail when no tests run.');
}
if (!/\bvitest\s+run\b/.test(scripts.test)) fail('package.json', 'npm test must run Vitest once.');
if (!existsSync('package-lock.json'))
  fail('package-lock.json', 'Keep the npm lockfile in the repository.');

const clientCollections = new Set([
  'achievements',
  'albums',
  'charts',
  'maintenance_windows',
  'songs',
  'users',
]);
const schema = 'pocketbase/pb_schema.json';
for (const collection of JSON.parse(read(schema))) {
  if (collection.system || clientCollections.has(collection.name)) continue;
  const rules =
    collection.type === 'view'
      ? ['listRule', 'viewRule']
      : ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule'];
  for (const key of rules) {
    if (collection[key] !== null)
      fail(schema, collection.name + '.' + key + ' must be null for server-only collections.');
  }
}

if (existsSync('.git')) {
  const tracked = execFileSync('git', ['ls-files', '-z', '--cached', '--', '.env*', '**/.env*'], {
    encoding: 'utf8',
  });
  for (const file of tracked.split('\0')) {
    if (/(^|\/)\.env(\.|$)/.test(file) && !file.endsWith('.env.example'))
      fail(file, 'Keep private environment files out of Git.');
  }
}

const hooks = new Set();
for (const path of globSync('pocketbase/pb_hooks/**/*.js', {
  exclude: ['pocketbase/pb_hooks/lib/**'],
})) {
  walk(path, (node) => {
    if (
      !ts.isCallExpression(node) ||
      node.expression.expression?.text !== '$os' ||
      node.expression.name?.text !== 'getenv'
    )
      return;
    const key = node.arguments[0];
    if (key && ts.isStringLiteralLike(key) && key.text.startsWith('DAZBEAT_')) hooks.add(key.text);
  });
}
for (const [compose, example] of [
  ['docker-compose.yml', localExample],
  ['deploy/compose.yml', deployExample],
]) {
  const environment = new Map();
  for (const [, name, raw] of read(compose).matchAll(
    /^[ \t]*(?:- +)?(DAZBEAT_\w+)[ \t]*[:=][ \t]*(.*)$/gm,
  )) {
    environment.set(
      name,
      raw
        .replace(/\s+#.*$/, '')
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2'),
    );
  }
  for (const name of hooks) {
    const value = environment.get(name);
    if (value === undefined) {
      fail(compose, 'Missing hook variable ' + name);
      continue;
    }
    for (const [, key] of value.matchAll(/\$\{(\w+)/g)) checkKey(example, key);
    if (
      /(?:SECRET|PASSWORD|TOKEN|KEYS?)$/.test(name) &&
      !/^\$\{\w+(?::-|:\?[^}]*)?\}$/.test(value)
    ) {
      fail(compose, 'Pass ' + name + ' from the environment without a default value.');
    }
  }
}
