import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../pocketbase/integration/pocketBaseBinary.js';
import {
  createTempDir,
  findFreePort,
  removeTempDir,
  startPocketBase,
} from '../../pocketbase/integration/pocketBaseServer.js';
import type { PocketBaseServer } from '../../pocketbase/integration/pocketBaseServer.js';
import { createSong } from '../../pocketbase/integration/testData.js';
import { getCaddyBinaryPath } from './caddyBinary.js';

const CADDYFILE_PATH = join(REPO_ROOT, 'deploy/Caddyfile');
const CHECK_SITE_PATH = join(REPO_ROOT, 'deploy/check-site.sh');
const OAUTH_PAGE_ROOT = join(REPO_ROOT, 'deploy');
const CADDY_START_TIMEOUT_MS = 30_000;
const CADDY_POLL_INTERVAL_MS = 100;
const BUNDLE_NAME = 'index-caddy-test.js';

interface CaddyServer {
  origin: string;
  stop(): Promise<void>;
}

interface CheckResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => child.once('exit', () => resolve()));
}

async function waitForCaddy(
  origin: string,
  child: ChildProcess,
  output: () => string,
): Promise<void> {
  const deadlineMs = Date.now() + CADDY_START_TIMEOUT_MS;
  while (Date.now() < deadlineMs) {
    if (child.exitCode !== null) {
      throw new Error(`Caddy exited with ${child.exitCode}:\n${output()}`);
    }
    try {
      await fetch(origin);
      return;
    } catch (error) {
      if (!(error instanceof TypeError)) {
        throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, CADDY_POLL_INTERVAL_MS));
  }
  throw new Error(`Caddy did not start in ${CADDY_START_TIMEOUT_MS}ms:\n${output()}`);
}

async function runCheckSite(origin: string, expectedIndex: string): Promise<CheckResult> {
  return new Promise((resolve) => {
    const child = execFile(
      'bash',
      [CHECK_SITE_PATH, origin, '--expect-index', expectedIndex],
      { cwd: REPO_ROOT },
      (_error, stdout, stderr) =>
        resolve({
          code: child.exitCode,
          stdout,
          stderr,
        }),
    );
  });
}

async function post(url: string): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
}

describe('Caddy deployment routing', () => {
  let tempDir: string;
  let siteRoot: string;
  let pocketBase: PocketBaseServer;
  let jacketPath: string;
  let production: CaddyServer;
  const caddyServers: CaddyServer[] = [];

  async function startCaddy(
    environment: 'production' | 'test',
    allowedClientIps = '',
    internalSubnet = '192.0.2.0/24',
  ): Promise<CaddyServer> {
    const port = await findFreePort();
    const origin = `http://127.0.0.1:${port}`;
    const stateRoot = await mkdtemp(join(tempDir, 'caddy-'));
    const child = spawn(
      await getCaddyBinaryPath(),
      ['run', '--config', CADDYFILE_PATH, '--adapter', 'caddyfile'],
      {
        env: {
          ...process.env,
          DAZBEAT_SITE_ADDRESS: origin,
          DAZBEAT_ENVIRONMENT: environment,
          DAZBEAT_ACME_EMAIL: 'caddy-test@example.com',
          DAZBEAT_ALLOWED_CLIENT_IPS: allowedClientIps,
          DAZBEAT_INTERNAL_SUBNET: internalSubnet,
          DAZBEAT_SITE_ROOT: siteRoot,
          DAZBEAT_OAUTH_PAGE_ROOT: OAUTH_PAGE_ROOT,
          DAZBEAT_POCKETBASE_UPSTREAM: pocketBase.url,
          DAZBEAT_CADDY_ADMIN: 'off',
          XDG_DATA_HOME: join(stateRoot, 'data'),
          XDG_CONFIG_HOME: join(stateRoot, 'config'),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    const server = {
      origin,
      stop: async (): Promise<void> => {
        child.kill('SIGTERM');
        await waitForExit(child);
      },
    };
    try {
      await waitForCaddy(origin, child, () => output);
      caddyServers.push(server);
      return server;
    } catch (error) {
      await server.stop();
      throw error;
    }
  }

  beforeAll(async () => {
    tempDir = await createTempDir('caddy');
    siteRoot = join(tempDir, 'site');
    await mkdir(join(siteRoot, 'bundle'), { recursive: true });
    await mkdir(join(siteRoot, 'assets/ui'), { recursive: true });
    await writeFile(
      join(siteRoot, 'index.html'),
      `<!doctype html><script type="module" src="/bundle/${BUNDLE_NAME}"></script>`,
    );
    await writeFile(join(siteRoot, 'bundle', BUNDLE_NAME), 'export {};\n');
    await copyFile(
      join(REPO_ROOT, 'public/assets/ui/google-g.svg'),
      join(siteRoot, 'assets/ui/google-g.svg'),
    );

    pocketBase = await startPocketBase({ dataDir: join(tempDir, 'pb_data') });
    const song = await createSong(pocketBase.superuser, 'caddy');
    jacketPath = `/api/files/${song.collectionId}/${song.id}/${String(song['jacket'])}`;
    production = await startCaddy('production');
  });

  afterAll(async () => {
    await Promise.all(caddyServers.map((server) => server.stop()));
    await pocketBase.stop();
    await removeTempDir(tempDir);
  });

  it('passes the site check and rejects an unexpected bundle name', async () => {
    const passed = await runCheckSite(production.origin, BUNDLE_NAME);
    expect(passed).toMatchObject({ code: 0 });

    const failed = await runCheckSite(production.origin, 'other.js');
    expect(failed.code).toBe(1);
  });

  it('blocks every supported superuser path variant before PocketBase', async () => {
    const paths = [
      '/api/collections/_superusers/auth-with-password',
      '/api/collections/_SUPERUSERS/auth-with-password',
      '/api/collections/%5Fsuperusers/auth-with-password',
      '/api/collections/pbc_3142635823/auth-with-password',
    ];
    for (const path of paths) {
      expect((await post(`${production.origin}${path}`)).status).toBe(404);
      expect((await post(`${pocketBase.url}${path}`)).status).not.toBe(404);
    }
    expect(
      (await post(`${production.origin}/api//collections/_superusers/auth-with-password`)).status,
    ).toBe(404);
  });

  it('sets private cache headers for jacket and API responses', async () => {
    const jacket = await fetch(`${production.origin}${jacketPath}`);
    expect(jacket.status).toBe(200);
    expect(jacket.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable');

    const tokenJacket = await fetch(`${production.origin}${jacketPath}?token=x`);
    expect(tokenJacket.status).toBe(200);
    expect(tokenJacket.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('overwrites spoofed client IP headers for direct requests', async () => {
    const response = await fetch(`${production.origin}/api/dazbeat/diagnostics/client-ip`, {
      headers: {
        Authorization: pocketBase.superuser.authStore.token,
        'X-Real-IP': '198.51.100.7',
        'CF-Connecting-IP': '198.51.100.8',
      },
    });
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      realIP: '127.0.0.1',
      headers: {
        'X-Real-IP': '127.0.0.1',
      },
    });
  });

  it('allows the configured client IP on the test site', async () => {
    const server = await startCaddy('test', '127.0.0.1');
    const statuses = await Promise.all(
      ['/', '/api/health', '/_/'].map(
        async (path) => (await fetch(`${server.origin}${path}`)).status,
      ),
    );
    expect(statuses).toEqual([200, 200, 200]);
  });

  it('rejects other client IPs on the test site', async () => {
    const server = await startCaddy('test', '203.0.113.7');
    const statuses = await Promise.all(
      ['/', '/api/health', '/_/'].map(
        async (path) => (await fetch(`${server.origin}${path}`)).status,
      ),
    );
    expect(statuses).toEqual([403, 403, 403]);
  });
});
