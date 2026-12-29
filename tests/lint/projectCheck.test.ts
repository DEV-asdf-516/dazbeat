import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const CHECK = resolve(import.meta.dirname, '../../scripts/project-check.mjs');
const COMPOSE =
  'services:\n  pocketbase:\n    environment:\n      DAZBEAT_SECRET: ${DAZBEAT_SECRET:-}\n';
const EXAMPLE = 'DAZBEAT_SECRET=\nVITE_API=\n';
const APP = "import { value } from './data/item.js'; export const output = value;";
const COLLECTION = {
  name: 'internal',
  type: 'base',
  listRule: null,
  viewRule: null,
  createRule: null,
  updateRule: null,
  deleteRule: null,
};
const PROJECT = {
  'src/main.ts': APP,
  'src/data/item.ts': 'export const value = import.meta.env.VITE_API;',
  'tests/data/item.test.ts': '',
  'tests/pocketbase/integration/api.test.ts': '',
  'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
  'package-lock.json': '{}',
  'pocketbase/pb_schema.json': JSON.stringify([COLLECTION]),
  'pocketbase/pb_hooks/account.pb.js':
    "$os.getenv('DAZBEAT_SECRET'); // $os.getenv('DAZBEAT_UNUSED')",
  'docker-compose.yml': COMPOSE,
  'deploy/compose.yml': COMPOSE,
  '.env.example': EXAMPLE,
  'deploy/.env.example': EXAMPLE,
};

function check(changes: Record<string, string>) {
  const cwd = mkdtempSync(join(tmpdir(), 'dazbeat-lint-'));
  try {
    for (const [path, source] of Object.entries({
      ...PROJECT,
      ...changes,
    })) {
      const target = join(cwd, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    }
    return spawnSync(process.execPath, [CHECK], {
      cwd,
      encoding: 'utf8',
    });
  } finally {
    rmSync(cwd, {
      recursive: true,
      force: true,
    });
  }
}

describe('project conventions', () => {
  it('allows shared dependencies, mirrored tests, locked collections and empty environment examples', () => {
    const result = check({ 'src/data/other.ts': "export {value} from './item.js';" });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('reports a cycle through a type import, a re-export and a dynamic import', () => {
    const result = check({
      'src/main.ts': "import type { Item } from './data/item.js';",
      'src/data/item.ts': "export { Item } from './other.js';",
      'src/data/other.ts': "void import('../main.js');",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Circular import');
    ['src/main.ts', 'src/data/item.ts', 'src/data/other.ts'].forEach((file) =>
      expect(result.stderr).toContain(file),
    );
  });

  it('rejects misplaced and undiscovered tests and scripts that pass without tests', () => {
    const result = check({
      'tests/other/item.test.ts': '',
      'tests/data/item.spec.ts': '',
      'package.json': JSON.stringify({ scripts: { test: 'vitest --passWithNoTests' } }),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('src/other/item.ts');
    expect(result.stderr).toContain('tests/data/item.spec.ts');
    expect(result.stderr).toContain('must fail when no tests run');
    expect(result.stderr).toContain('must run Vitest once');
  });

  it('rejects an open rule on a server-only collection', () => {
    const result = check({
      'pocketbase/pb_schema.json': JSON.stringify([
        {
          ...COLLECTION,
          viewRule: '',
        },
      ]),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('internal.viewRule must be null');
  });

  it('checks both Compose files and never prints values in diagnostics', () => {
    const result = check({
      '.env.example': 'DAZBEAT_SECRET=sample',
      'deploy/.env.example': '',
      'docker-compose.yml': '',
      'deploy/compose.yml': '      DAZBEAT_SECRET: ${DAZBEAT_SECRET:-sample}',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.env.example:1');
    expect(result.stderr).toContain('VITE_API');
    expect(result.stderr).toContain('deploy/.env.example: Declare DAZBEAT_SECRET');
    expect(result.stderr).toContain('docker-compose.yml: Missing hook variable DAZBEAT_SECRET');
    expect(result.stderr).toContain('deploy/compose.yml: Pass DAZBEAT_SECRET');
    expect(result.stderr).not.toContain('sample');
    expect(result.stdout).toBe('');
  });
});
