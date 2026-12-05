import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const RELEASE_ID = '20261126010101-aaaaaaa';

interface RunOptions {
  conclusion?: string;
  branch?: string;
  workflow?: string;
  isRemoteReleasePresent?: boolean;
  activationCode?: number;
  confirmation?: string;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

describe('local deployment CLI', () => {
  let tempDir: string;
  let deployDir: string;
  let binDir: string;
  let releaseSource: string;
  let envPath: string;
  let commandLog: string;

  async function writeRelease(environment = 'test', siteOrigin = 'https://test.dazbeat.dev') {
    await mkdir(join(releaseSource, 'site'), { recursive: true });
    await writeFile(
      join(releaseSource, 'release.json'),
      `${JSON.stringify(
        {
          environment,
          siteOrigin,
          releaseId: RELEASE_ID,
        },
        null,
        2,
      )}\n`,
    );
    await writeFile(
      join(releaseSource, 'site/index.html'),
      '<script src="/bundle/index-release.js"></script>\n',
    );
  }

  async function writeDeploymentEnvironment(
    testTarget = 'deploy@test-server',
    testAddress = 'test.dazbeat.dev',
  ): Promise<void> {
    await writeFile(
      envPath,
      [
        `DEPLOY_TEST_SSH_TARGET=${testTarget}`,
        `DEPLOY_TEST_SITE_ADDRESS=${testAddress}`,
        'DEPLOY_PRODUCTION_SSH_TARGET=deploy@production-server',
        'DEPLOY_PRODUCTION_SITE_ADDRESS=play.dazbeat.com',
        '',
      ].join('\n'),
    );
  }

  async function runDeploy(
    environment: 'test' | 'production' = 'test',
    options: RunOptions = {},
  ): Promise<RunResult> {
    return new Promise((resolve) => {
      const child = execFile(
        'bash',
        [join(deployDir, 'deploy.sh'), environment, '12345'],
        {
          cwd: tempDir,
          env: {
            PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
            DEPLOY_ENV_FILE: envPath,
            MOCK_COMMAND_LOG: commandLog,
            MOCK_RELEASE_SOURCE: releaseSource,
            MOCK_GH_CONCLUSION: options.conclusion ?? 'success',
            MOCK_GH_BRANCH: options.branch ?? (environment === 'production' ? 'main' : 'test'),
            MOCK_GH_WORKFLOW: options.workflow ?? 'build',
            MOCK_REMOTE_EXISTS: options.isRemoteReleasePresent === true ? '0' : '1',
            MOCK_ACTIVATION_CODE: String(options.activationCode ?? 0),
          },
        },
        (_error, stdout, stderr) =>
          resolve({
            code: child.exitCode,
            stdout,
            stderr,
          }),
      );
      if (environment === 'production') {
        child.stdin?.end(`${options.confirmation ?? 'play.dazbeat.com'}\n`);
      }
    });
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'dazbeat-deploy-'));
    deployDir = join(tempDir, 'deploy');
    binDir = join(tempDir, 'bin');
    releaseSource = join(tempDir, 'artifact');
    envPath = join(tempDir, '.env');
    commandLog = join(tempDir, 'commands.log');
    await mkdir(deployDir, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await cp(join(REPO_ROOT, 'deploy/deploy.sh'), join(deployDir, 'deploy.sh'));
    await cp(join(REPO_ROOT, 'deploy/validate.sh'), join(deployDir, 'validate.sh'));
    await cp(join(REPO_ROOT, 'deploy/upload.sh'), join(deployDir, 'upload.sh'));
    await writeFile(
      join(deployDir, 'check-site.sh'),
      `#!/usr/bin/env bash
echo "check $*" >> "$MOCK_COMMAND_LOG"
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(binDir, 'gh'),
      `#!/usr/bin/env bash
echo "gh $*" >> "$MOCK_COMMAND_LOG"
if [ "$1 $2" = "run view" ]; then
  printf '%s\t%s\t%s\n' "$MOCK_GH_CONCLUSION" "$MOCK_GH_BRANCH" "$MOCK_GH_WORKFLOW"
elif [ "$1 $2" = "run download" ]; then
  while [ "$#" -gt 0 ]; do
    if [ "$1" = -D ]; then
      mkdir -p "$2"
      cp -R "$MOCK_RELEASE_SOURCE/." "$2"
      break
    fi
    shift
  done
fi
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(binDir, 'ssh'),
      `#!/usr/bin/env bash
target="$1"
shift
echo "ssh $target $*" >> "$MOCK_COMMAND_LOG"
if [ "$1" = test ]; then
  exit "$MOCK_REMOTE_EXISTS"
fi
case "$*" in
  *deploy/activate.sh*) exit "$MOCK_ACTIVATION_CODE" ;;
esac
`,
      { mode: 0o755 },
    );
    await writeFile(
      join(binDir, 'rsync'),
      `#!/usr/bin/env bash
echo "rsync $*" >> "$MOCK_COMMAND_LOG"
`,
      { mode: 0o755 },
    );
    await writeFile(commandLog, '');
    await writeDeploymentEnvironment();
    await writeRelease();
  });

  afterEach(async () => {
    await rm(tempDir, {
      recursive: true,
      force: true,
    });
  });

  it.each([
    ['failure', 'test', { conclusion: 'failure' }],
    ['wrong workflow', 'test', { workflow: 'other' }],
    ['non-main production run', 'production', { branch: 'test' }],
  ] as const)('rejects %s before remote access', async (_name, environment, options) => {
    const result = await runDeploy(environment, options);

    expect(result.code).toBe(1);
    const log = await readFile(commandLog, 'utf8');
    expect(log).not.toContain('rsync ');
    expect(log).not.toContain('ssh ');
  });

  it.each([
    ['environment', 'production', 'https://test.dazbeat.dev'],
    ['origin', 'test', 'https://other.dazbeat.dev'],
  ])('rejects a release with mismatched %s before remote access', async (_name, env, origin) => {
    await writeRelease(env, origin);

    const result = await runDeploy();

    expect(result.code).toBe(1);
    const log = await readFile(commandLog, 'utf8');
    expect(log).not.toContain('rsync ');
    expect(log).not.toContain('ssh ');
  });

  it.each([
    ['', 'test.dazbeat.dev'],
    ['deploy@test-server', 'play.example.com'],
  ])('rejects invalid local settings before reading GitHub', async (target, address) => {
    await writeDeploymentEnvironment(target, address);

    const result = await runDeploy();

    expect(result.code).toBe(1);
    expect(await readFile(commandLog, 'utf8')).toBe('');
  });

  it('requires the production site address as confirmation before upload', async () => {
    await writeRelease('production', 'https://play.dazbeat.com');

    const result = await runDeploy('production', { confirmation: 'wrong.dazbeat.com' });

    expect(result.code).toBe(1);
    const log = await readFile(commandLog, 'utf8');
    expect(log).not.toContain('rsync ');
    expect(log).not.toContain('ssh ');
  });

  it('accepts a production run built from a version tag', async () => {
    await writeRelease('production', 'https://play.dazbeat.com');

    const result = await runDeploy('production', { branch: 'v0.1.0' });

    expect(result.code).toBe(0);
    expect(await readFile(commandLog, 'utf8')).toContain(
      `ssh deploy@production-server bash /srv/dazbeat/releases/${RELEASE_ID}/deploy/activate.sh`,
    );
  });

  it('uploads, finalizes, activates and checks a new release in order', async () => {
    const result = await runDeploy();

    expect(result.code).toBe(0);
    const log = await readFile(commandLog, 'utf8');
    const upload = log.indexOf('rsync ');
    const finalize = log.indexOf(`mv /srv/dazbeat/releases/${RELEASE_ID}.partial`);
    const activate = log.indexOf(`bash /srv/dazbeat/releases/${RELEASE_ID}/deploy/activate.sh`);
    const check = log.indexOf('check https://test.dazbeat.dev --expect-index index-release.js');
    expect(upload).toBeGreaterThan(-1);
    expect(finalize).toBeGreaterThan(upload);
    expect(activate).toBeGreaterThan(finalize);
    expect(check).toBeGreaterThan(activate);
  });

  it('skips upload when the remote release already exists', async () => {
    const result = await runDeploy('test', { isRemoteReleasePresent: true });

    expect(result.code).toBe(0);
    const log = await readFile(commandLog, 'utf8');
    expect(log).not.toContain('rsync ');
    expect(log).toContain(`deploy/activate.sh ${RELEASE_ID}`);
    expect(log).toContain('check https://test.dazbeat.dev');
  });

  it('returns activation code 2 without running the site check', async () => {
    const result = await runDeploy('test', { activationCode: 2 });

    expect(result.code).toBe(2);
    expect(await readFile(commandLog, 'utf8')).not.toContain('check ');
  });
});
