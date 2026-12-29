import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../../scripts/folder-rules.mjs');
const CONVENTIONS = `# Conventions

## 1. Common

- common rule

### 1.1 \`src/game/\`

- game layout rule

### 1.2 \`deploy/\`

- deploy rule

## 2. Server (\`pocketbase/\`)

### 2.1 Reads

- server rule

## 3. Safety

- safety rule
`;

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'dazbeat-rules-'));
  writeFileSync(join(cwd, 'conventions.md'), CONVENTIONS);
});

afterEach(() => {
  rmSync(cwd, {
    recursive: true,
    force: true,
  });
});

const run = (...args: string[]) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
  });
const rulesIn = (path: string) =>
  readFileSync(join(cwd, path), 'utf8')
    .split('\n')
    .filter((line) => line.endsWith(' rule'));

describe('folder rules', () => {
  it('puts each section in the folder its heading names and the rest at the root', () => {
    expect(run().status).toBe(0);

    expect(rulesIn('CLAUDE.md')).toEqual(['- common rule', '- deploy rule', '- safety rule']);
    expect(rulesIn('src/game/CLAUDE.md')).toEqual(['- game layout rule']);
    expect(rulesIn('pocketbase/CLAUDE.md')).toEqual(['- server rule']);
    expect(run('--check').status).toBe(0);
  });

  it('fails the check when the source changed after generation', () => {
    run();
    writeFileSync(
      join(cwd, 'conventions.md'),
      CONVENTIONS.replace('server rule', 'new server rule'),
    );

    const result = run('--check');

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('pocketbase/CLAUDE.md');
    expect(result.stderr).not.toContain('src/game/CLAUDE.md');
  });

  it('fails when no heading names a folder', () => {
    writeFileSync(join(cwd, 'conventions.md'), CONVENTIONS.replace('`src/game/`', 'Game'));

    const result = run();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('src/game/CLAUDE.md');
  });
});
