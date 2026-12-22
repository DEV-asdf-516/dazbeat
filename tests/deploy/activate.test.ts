import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ACTIVATE_PATH = join(REPO_ROOT, 'deploy/activate.sh');
const OLD_RELEASE_ID = '20261125010101-bbbbbbb';
const NEW_RELEASE_ID = '20261126010101-aaaaaaa';

interface ServerEnvironment {
  environment: 'test' | 'production';
  siteAddress: string;
  acmeEmail: string;
  googleClientId: string;
  googleClientSecret: string;
  rejoinKey: string;
  allowedClientIps: string;
  signInAllowedEmails: string;
}

interface RunOptions {
  dockerFailure?: string;
  healthFailureRelease?: string;
  isFailedDataWriteEnabled?: boolean;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const TEST_ENVIRONMENT: ServerEnvironment = {
  environment: 'test',
  siteAddress: 'test.dazbeat.dev',
  acmeEmail: 'admin@dazbeat.dev',
  googleClientId: 'google-client-id',
  googleClientSecret: 'google-client-secret',
  rejoinKey: 'r'.repeat(64),
  allowedClientIps: '203.0.113.7',
  signInAllowedEmails: 'player@dazbeat.dev',
};

describe('release activation', () => {
  let tempDir: string;
  let deployRoot: string;
  let dataRoot: string;
  let envPath: string;
  let binDir: string;
  let dockerLog: string;

  async function writeServerEnvironment(overrides: Partial<ServerEnvironment> = {}): Promise<void> {
    const environment = {
      ...TEST_ENVIRONMENT,
      ...overrides,
    };
    await writeFile(
      envPath,
      [
        `DAZBEAT_ENVIRONMENT=${environment.environment}`,
        `DAZBEAT_SITE_ADDRESS=${environment.siteAddress}`,
        `DAZBEAT_ACME_EMAIL=${environment.acmeEmail}`,
        `DAZBEAT_GOOGLE_CLIENT_ID=${environment.googleClientId}`,
        `DAZBEAT_GOOGLE_CLIENT_SECRET=${environment.googleClientSecret}`,
        `DAZBEAT_REJOIN_BLOCK_HMAC_KEY=${environment.rejoinKey}`,
        `DAZBEAT_ALLOWED_CLIENT_IPS=${environment.allowedClientIps}`,
        `DAZBEAT_SIGN_IN_ALLOWED_EMAILS=${environment.signInAllowedEmails}`,
        '',
      ].join('\n'),
    );
  }

  async function createRelease(
    releaseId: string,
    environment: 'test' | 'production' = 'test',
    siteOrigin = 'https://test.dazbeat.dev',
    migrations: readonly string[] = ['1_initial.js'],
  ): Promise<void> {
    const releaseDir = join(deployRoot, 'releases', releaseId);
    await mkdir(join(releaseDir, 'deploy'), { recursive: true });
    await mkdir(join(releaseDir, 'pb_migrations'), { recursive: true });
    await writeFile(
      join(releaseDir, 'release.json'),
      `${JSON.stringify(
        {
          environment,
          siteOrigin,
          releaseId,
        },
        null,
        2,
      )}\n`,
    );
    await writeFile(join(releaseDir, 'deploy/compose.yml'), 'services: {}\n');
    await writeFile(join(releaseDir, 'deploy/Caddyfile'), '{}\n');
    for (const migration of migrations) {
      await writeFile(join(releaseDir, 'pb_migrations', migration), '');
    }
  }

  async function runActivate(argument: string, options: RunOptions = {}): Promise<RunResult> {
    return new Promise((resolve) => {
      const child = execFile(
        'bash',
        [ACTIVATE_PATH, argument],
        {
          cwd: REPO_ROOT,
          env: {
            PATH: `${binDir}:/usr/bin:/bin`,
            DAZBEAT_DEPLOY_ROOT: deployRoot,
            DAZBEAT_DATA_ROOT: dataRoot,
            DAZBEAT_ENV_FILE: envPath,
            DAZBEAT_HEALTH_TIMEOUT_SEC: '0',
            DAZBEAT_HEALTH_INTERVAL_SEC: '0',
            MOCK_DOCKER_LOG: dockerLog,
            MOCK_DOCKER_FAIL: options.dockerFailure ?? '',
            MOCK_CURL_FAIL_RELEASE: options.healthFailureRelease ?? '',
            MOCK_CURL_WRITE_FAILED_DATA: options.isFailedDataWriteEnabled === true ? '1' : '0',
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

  async function backupNames(): Promise<string[]> {
    return readdir(join(dataRoot, 'backups'));
  }

  async function dataState(): Promise<string> {
    return readFile(join(dataRoot, 'pb_data/state'), 'utf8');
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dazbeat-activate-'));
    deployRoot = join(tempDir, 'deploy-root');
    dataRoot = join(tempDir, 'data-root');
    envPath = join(tempDir, 'server.env');
    binDir = join(tempDir, 'bin');
    dockerLog = join(tempDir, 'docker.log');
    await mkdir(join(deployRoot, 'releases'), { recursive: true });
    await mkdir(join(dataRoot, 'pb_data'), { recursive: true });
    await mkdir(join(dataRoot, 'backups'), { recursive: true });
    await mkdir(binDir, { recursive: true });
    await writeFile(join(dataRoot, 'pb_data/state'), 'original');
    await writeFile(dockerLog, '');
    await writeFile(
      join(binDir, 'docker'),
      `#!/usr/bin/env bash
echo "$*" >> "$MOCK_DOCKER_LOG"
if [ -n "$MOCK_DOCKER_FAIL" ] && [[ "$*" == *"$MOCK_DOCKER_FAIL"* ]]; then
  exit 1
fi
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(binDir, 'curl'),
      `#!/usr/bin/env bash
target="$(readlink "$DAZBEAT_DEPLOY_ROOT/current" 2>/dev/null || true)"
if [ -n "$MOCK_CURL_FAIL_RELEASE" ] && [ "$target" = "releases/$MOCK_CURL_FAIL_RELEASE" ]; then
  if [ "$MOCK_CURL_WRITE_FAILED_DATA" = 1 ]; then
    echo -n failed > "$DAZBEAT_DATA_ROOT/pb_data/state"
  fi
  exit 1
fi
`,
      { mode: 0o755 },
    );
    await writeServerEnvironment();
    await createRelease(OLD_RELEASE_ID);
    await createRelease(NEW_RELEASE_ID);
    await symlink(`releases/${OLD_RELEASE_ID}`, join(deployRoot, 'current'));
  });

  afterEach(async () => {
    await rm(tempDir, {
      recursive: true,
      force: true,
    });
  });

  it.each([
    'environment mismatch',
    'origin mismatch',
    'example domain',
    'empty test allowlist',
    'production allowlist',
    'missing credential',
  ])('rejects %s before changing server state', async (caseName) => {
    if (caseName === 'environment mismatch') {
      await createRelease(NEW_RELEASE_ID, 'production');
    } else if (caseName === 'origin mismatch') {
      await createRelease(NEW_RELEASE_ID, 'test', 'https://other.dazbeat.dev');
    } else if (caseName === 'example domain') {
      await writeServerEnvironment({ siteAddress: 'play.example.com' });
      await createRelease(NEW_RELEASE_ID, 'test', 'https://play.example.com');
    } else if (caseName === 'empty test allowlist') {
      await writeServerEnvironment({ allowedClientIps: '' });
    } else if (caseName === 'production allowlist') {
      await writeServerEnvironment({
        environment: 'production',
        siteAddress: 'play.dazbeat.com',
        signInAllowedEmails: '',
      });
      await createRelease(NEW_RELEASE_ID, 'production', 'https://play.dazbeat.com');
    } else {
      await writeServerEnvironment({ googleClientSecret: '' });
    }

    const result = await runActivate(NEW_RELEASE_ID);

    expect(result.code).toBe(1);
    expect(await readlink(join(deployRoot, 'current'))).toBe(`releases/${OLD_RELEASE_ID}`);
    expect(await dataState()).toBe('original');
    expect(await backupNames()).toEqual([]);
    expect(await readFile(dockerLog, 'utf8')).not.toContain('stop pocketbase');
  });

  it('leaves an existing deployment lock untouched', async () => {
    await mkdir(join(deployRoot, '.deploy.lock'));

    const result = await runActivate(NEW_RELEASE_ID);

    expect(result.code).toBe(1);
    expect(existsSync(join(deployRoot, '.deploy.lock'))).toBe(true);
    expect(await readFile(dockerLog, 'utf8')).toBe('');
  });

  it('rejects an image build failure before stopping services', async () => {
    const result = await runActivate(NEW_RELEASE_ID, { dockerFailure: 'build pocketbase' });

    expect(result.code).toBe(1);
    expect(await readlink(join(deployRoot, 'current'))).toBe(`releases/${OLD_RELEASE_ID}`);
    expect(await dataState()).toBe('original');
    expect(await backupNames()).toEqual([]);
    expect(await readFile(dockerLog, 'utf8')).not.toContain('stop pocketbase');
  });

  it('backs up data and atomically records the previous release on success', async () => {
    const result = await runActivate(NEW_RELEASE_ID);

    expect(result.code).toBe(0);
    expect(await readlink(join(deployRoot, 'current'))).toBe(`releases/${NEW_RELEASE_ID}`);
    expect(await readlink(join(deployRoot, 'previous'))).toBe(`releases/${OLD_RELEASE_ID}`);
    const backups = await backupNames();
    expect(backups).toHaveLength(1);
    expect(
      await readFile(join(dataRoot, 'backups', backups[0] ?? '', 'pb_data/state'), 'utf8'),
    ).toBe('original');
    expect(existsSync(join(deployRoot, '.deploy.lock'))).toBe(false);
  });

  it('activates a test release that allows every Google account to sign in', async () => {
    await writeServerEnvironment({ signInAllowedEmails: '' });

    const result = await runActivate(NEW_RELEASE_ID);

    expect(result.code).toBe(0);
    expect(await readlink(join(deployRoot, 'current'))).toBe(`releases/${NEW_RELEASE_ID}`);
  });

  it('does not create another backup when the release is already active', async () => {
    expect((await runActivate(NEW_RELEASE_ID)).code).toBe(0);
    const backupsBefore = await backupNames();

    const result = await runActivate(NEW_RELEASE_ID);

    expect(result.code).toBe(0);
    expect(await backupNames()).toEqual(backupsBefore);
  });

  it('restores the previous release without replacing data when migrations match', async () => {
    const result = await runActivate(NEW_RELEASE_ID, {
      healthFailureRelease: NEW_RELEASE_ID,
    });

    expect(result.code).toBe(2);
    expect(await readlink(join(deployRoot, 'current'))).toBe(`releases/${OLD_RELEASE_ID}`);
    expect(await dataState()).toBe('original');
    expect((await readdir(dataRoot)).some((name) => name.startsWith('pb_data.failed-'))).toBe(
      false,
    );
  });

  it('restores the backup and preserves failed data when migrations differ', async () => {
    await createRelease(NEW_RELEASE_ID, 'test', 'https://test.dazbeat.dev', [
      '1_initial.js',
      '2_new.js',
    ]);

    const result = await runActivate(NEW_RELEASE_ID, {
      healthFailureRelease: NEW_RELEASE_ID,
      isFailedDataWriteEnabled: true,
    });

    expect(result.code).toBe(2);
    expect(await readlink(join(deployRoot, 'current'))).toBe(`releases/${OLD_RELEASE_ID}`);
    expect(await dataState()).toBe('original');
    const failedData = (await readdir(dataRoot)).find((name) => name.startsWith('pb_data.failed-'));
    expect(failedData).toBeDefined();
    expect(await readFile(join(dataRoot, failedData ?? '', 'state'), 'utf8')).toBe('failed');
  });

  it('prints recovery steps when a first deployment fails health checks', async () => {
    await rm(join(deployRoot, 'current'));

    const result = await runActivate(NEW_RELEASE_ID, {
      healthFailureRelease: NEW_RELEASE_ID,
    });

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('Manual recovery is required');
    expect(result.stderr).toContain('docker compose -p dazbeat');
  });

  it('swaps current and previous without changing data on manual rollback', async () => {
    expect((await runActivate(NEW_RELEASE_ID)).code).toBe(0);
    const stateBefore = await dataState();

    const result = await runActivate('--rollback');

    expect(result.code).toBe(0);
    expect(await readlink(join(deployRoot, 'current'))).toBe(`releases/${OLD_RELEASE_ID}`);
    expect(await readlink(join(deployRoot, 'previous'))).toBe(`releases/${NEW_RELEASE_ID}`);
    expect(await dataState()).toBe(stateBefore);
  });
});
