#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const SOURCE_FILE = /\.(ts|js|mjs)$/;
const IGNORED_DIRS = [
  'pocketbase/pb_hooks/lib/',
  'tests/lint/fixtures/',
  'node_modules/',
  'dist/',
  'src/pbSchema.ts',
];
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;
const LINT_DIRECTIVE = /^\s*\/\/\/ <reference |eslint-disable|@ts-expect-error/;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

const untracked = new Set(git(['ls-files', '--others', '--exclude-standard']).split('\n'));
const listed = process.argv.slice(2);
const files = (
  listed.length > 0
    ? listed
    : [...git(['diff', 'HEAD', '--name-only', '--diff-filter=AM']).split('\n'), ...untracked]
).filter(
  (path) =>
    path !== '' &&
    SOURCE_FILE.test(path) &&
    !IGNORED_DIRS.some((dir) => path.startsWith(dir)) &&
    existsSync(path),
);

const removedComments = new Set();
for (const line of git(['diff', 'HEAD', '-U0']).split('\n')) {
  if (line.startsWith('-') && !line.startsWith('---') && COMMENT_LINE.test(line.slice(1))) {
    removedComments.add(line.slice(1).trim());
  }
}

const violations = [];
function inspect(path, lineNumber, text) {
  if (COMMENT_LINE.test(text) && !LINT_DIRECTIVE.test(text) && !removedComments.has(text.trim())) {
    violations.push(`${path}:${lineNumber}: ${text.trim()}`);
  }
}

for (const path of new Set(files)) {
  if (untracked.has(path)) {
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((text, index) => inspect(path, index + 1, text));
    continue;
  }
  let lineNumber = 0;
  for (const line of git(['diff', 'HEAD', '-U0', '--', path]).split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk !== null) {
      lineNumber = Number(hunk[1]);
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      inspect(path, lineNumber, line.slice(1));
      lineNumber++;
    }
  }
}

if (violations.length > 0) {
  console.error('new-comment-check: add comments only when the user asks for them; remove these:');
  for (const violation of violations) {
    console.error(`  ${violation}`);
  }
  process.exit(1);
}
