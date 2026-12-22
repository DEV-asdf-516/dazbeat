import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = process.cwd();
const SCANNED_DIRS = ['src', 'pocketbase/lib'];

const relativePath = (fileName) => path.relative(ROOT, fileName).split(path.sep).join('/');

function collectFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return collectFiles(entryPath);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [entryPath] : [];
  });
}

function unwrap(expression) {
  let current = expression;
  while (
    ts.isAwaitExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function soleExpression(body) {
  if (!ts.isBlock(body)) {
    return body;
  }
  if (body.statements.length !== 1) {
    return undefined;
  }
  const [statement] = body.statements;
  if (ts.isReturnStatement(statement)) {
    return statement.expression;
  }
  return ts.isExpressionStatement(statement) ? statement.expression : undefined;
}

const isOwnCallee = (callee, fn) =>
  ts.isIdentifier(callee) ||
  (!ts.isArrowFunction(fn) &&
    ts.isPropertyAccessExpression(callee) &&
    callee.expression.kind === ts.SyntaxKind.ThisKeyword);

function isPassThrough(fn) {
  if (fn.body === undefined) {
    return false;
  }
  const expression = soleExpression(fn.body);
  if (expression === undefined) {
    return false;
  }
  const call = unwrap(expression);
  if (!ts.isCallExpression(call) || !isOwnCallee(call.expression, fn)) {
    return false;
  }
  const parameterNames = fn.parameters.map((parameter) =>
    ts.isIdentifier(parameter.name) && parameter.dotDotDotToken === undefined
      ? parameter.name.text
      : undefined,
  );
  const argumentNames = call.arguments.map((argument) =>
    ts.isIdentifier(argument) ? argument.text : undefined,
  );
  return (
    parameterNames.length === argumentNames.length &&
    parameterNames.every((name, index) => name !== undefined && name === argumentNames[index])
  );
}

function namedFunctionsOf(sourceFile) {
  const found = [];
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      found.push({ name: node.name.text, fn: node });
    } else if (ts.isMethodDeclaration(node) && ts.isClassLike(node.parent)) {
      found.push({ name: `${node.parent.name?.text ?? 'class'}.${node.name.getText()}`, fn: node });
    } else if (
      ((ts.isVariableDeclaration(node) && ts.isSourceFile(node.parent.parent.parent)) ||
        ts.isPropertyDeclaration(node)) &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      found.push({ name: node.name.getText(), fn: node.initializer });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

const violations = SCANNED_DIRS.flatMap((dir) => collectFiles(path.join(ROOT, dir))).flatMap(
  (fileName) => {
    const sourceFile = ts.createSourceFile(
      fileName,
      fs.readFileSync(fileName, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    return namedFunctionsOf(sourceFile)
      .filter(({ fn }) => isPassThrough(fn))
      .map(({ name, fn }) => {
        const { line } = sourceFile.getLineAndCharacterOfPosition(fn.getStart());
        return `${relativePath(fileName)}:${line + 1} ${name} only forwards its parameters to ${fn.body.getText().replace(/\s+/g, ' ').slice(0, 80)}`;
      });
  },
);

violations.forEach((violation) => process.stdout.write(`pass-through: ${violation}\n`));
if (violations.length > 0) {
  process.stdout.write(
    `${violations.length} pass-through function(s): call the target directly instead\n`,
  );
  process.exitCode = 1;
}
