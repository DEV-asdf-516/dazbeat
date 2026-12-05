import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isRecord, isString } from '../../src/typeGuards.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const COMMIT = 'a'.repeat(40);

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

describe('release packaging', () => {
  let tempDir: string;
  let repoDir: string;
  let binDir: string;
  let npmLog: string;
  let outputDir: string;

  async function runPackage(
    environment = 'test',
    siteOrigin = 'https://test.dazbeat.dev',
    ref = 'refs/heads/test',
  ): Promise<RunResult> {
    return new Promise((resolve) => {
      const child = execFile(
        'bash',
        ['deploy/package.sh', environment, outputDir],
        {
          cwd: repoDir,
          env: {
            PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
            VITE_POCKETBASE_URL: siteOrigin,
            GITHUB_SHA: COMMIT,
            GITHUB_REF: ref,
            GITHUB_RUN_ID: '12345',
            MOCK_NPM_LOG: npmLog,
          },
        },
        (_error, stdout, stderr) =>
          resolve({
            code: child.exitCode,
            stdout,
            stderr,
          }),
      );
    });
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dazbeat-package-'));
    repoDir = join(tempDir, 'repo');
    binDir = join(tempDir, 'bin');
    npmLog = join(tempDir, 'npm.log');
    outputDir = join(tempDir, 'release');
    await mkdir(join(repoDir, 'deploy'), { recursive: true });
    await mkdir(join(repoDir, 'pocketbase/pb_hooks'), { recursive: true });
    await mkdir(join(repoDir, 'pocketbase/pb_migrations'), { recursive: true });
    await mkdir(binDir, { recursive: true });
    await cp(join(REPO_ROOT, 'deploy/package.sh'), join(repoDir, 'deploy/package.sh'));
    await cp(join(REPO_ROOT, 'deploy/validate.sh'), join(repoDir, 'deploy/validate.sh'));
    await writeFile(join(repoDir, 'deploy/marker.txt'), 'deploy');
    await writeFile(join(repoDir, 'pocketbase/pb_hooks/x.pb.js'), 'hook');
    await writeFile(join(repoDir, 'pocketbase/pb_migrations/1_x.js'), 'migration');
    await writeFile(join(repoDir, 'pocketbase/Dockerfile'), 'FROM scratch\n');
    await writeFile(npmLog, '');
    await writeFile(
      join(binDir, 'npm'),
      `#!/usr/bin/env bash
echo "$*" >> "$MOCK_NPM_LOG"
if [ "$*" = "run build:hooks" ]; then
  mkdir -p pocketbase/pb_hooks/lib
  echo hook-bundle > pocketbase/pb_hooks/lib/x.cjs
elif [ "$*" = "run build" ]; then
  mkdir -p dist
  echo '<script src="/bundle/index-test.js"></script>' > dist/index.html
fi
`,
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await rm(tempDir, {
      recursive: true,
      force: true,
    });
  });

  it.each([
    '',
    'http://test.dazbeat.dev',
    'https://test.dazbeat.dev/path',
    'https://play.example.com',
    'https://203.0.113.7',
  ])('rejects invalid site origin %s before building', async (siteOrigin) => {
    const result = await runPackage('test', siteOrigin);

    expect(result.code).toBe(1);
    expect(await readFile(npmLog, 'utf8')).toBe('');
  });

  it('rejects a production package from a non-main branch before building', async () => {
    const result = await runPackage('production', 'https://play.dazbeat.com', 'refs/heads/test');

    expect(result.code).toBe(1);
    expect(await readFile(npmLog, 'utf8')).toBe('');
  });

  it('rejects a test package from a tag before building', async () => {
    const result = await runPackage('test', 'https://test.dazbeat.dev', 'refs/tags/v0.1.0');

    expect(result.code).toBe(1);
    expect(await readFile(npmLog, 'utf8')).toBe('');
  });

  it('builds a production package from a version tag', async () => {
    const result = await runPackage('production', 'https://play.dazbeat.com', 'refs/tags/v0.1.0');

    expect(result.code).toBe(0);
    expect(await readFile(npmLog, 'utf8')).toBe('run build:hooks\nrun build\n');
  });

  it('builds hooks before the site and creates the complete release layout', async () => {
    const result = await runPackage();

    expect(result.code).toBe(0);
    expect(await readFile(npmLog, 'utf8')).toBe('run build:hooks\nrun build\n');
    await expect(readFile(join(outputDir, 'site/index.html'), 'utf8')).resolves.toContain(
      '/bundle/index-test.js',
    );
    await expect(readFile(join(outputDir, 'pb_hooks/lib/x.cjs'), 'utf8')).resolves.toContain(
      'hook-bundle',
    );
    await expect(readFile(join(outputDir, 'pb_migrations/1_x.js'), 'utf8')).resolves.toBe(
      'migration',
    );
    await expect(readFile(join(outputDir, 'pocketbase/Dockerfile'), 'utf8')).resolves.toContain(
      'FROM scratch',
    );
    await expect(readFile(join(outputDir, 'deploy/marker.txt'), 'utf8')).resolves.toBe('deploy');
    const metadata: unknown = JSON.parse(await readFile(join(outputDir, 'release.json'), 'utf8'));
    expect(metadata).toMatchObject({
      environment: 'test',
      siteOrigin: 'https://test.dazbeat.dev',
      commit: COMMIT,
      ref: 'refs/heads/test',
      runId: '12345',
    });
    if (!isRecord(metadata) || !isString(metadata['releaseId']) || !isString(metadata['builtAt'])) {
      throw new Error('release.json has invalid generated fields');
    }
    expect(metadata['releaseId']).toMatch(/^\d{14}-aaaaaaa$/);
    expect(metadata['builtAt']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});
