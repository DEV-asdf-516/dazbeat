import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { requireDefined } from '../../../src/invariant.js';
import {
  REPO_ROOT,
  download,
  findChecksum,
} from '../../pocketbase/integration/pocketBaseBinary.js';

const execFileAsync = promisify(execFile);
const COMPOSE_PATH = join(REPO_ROOT, 'deploy/compose.yml');
const CACHE_ROOT = join(REPO_ROOT, 'node_modules/.cache/caddy');
const RELEASE_BASE_URL = 'https://github.com/caddyserver/caddy/releases/download';

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'mac',
  linux: 'linux',
};
const ARCH_NAMES: Partial<Record<NodeJS.Architecture, string>> = {
  arm64: 'arm64',
  x64: 'amd64',
};

async function readCaddyVersion(): Promise<string> {
  const compose = await readFile(COMPOSE_PATH, 'utf8');
  const match = /^\s*image:\s*caddy:(\S+)-alpine\s*$/m.exec(compose);
  return requireDefined(match?.[1], 'Caddy image version not found', COMPOSE_PATH);
}

function getReleaseAssetName(version: string): string {
  const os = OS_NAMES[process.platform];
  const arch = ARCH_NAMES[process.arch];
  if (os === undefined || arch === undefined) {
    throw new Error(`No Caddy release for ${process.platform}/${process.arch}`);
  }
  return `caddy_${version}_${os}_${arch}.tar.gz`;
}

export async function getCaddyBinaryPath(): Promise<string> {
  return join(CACHE_ROOT, await readCaddyVersion(), 'caddy');
}

export async function ensureCaddyBinary(): Promise<string> {
  const binaryPath = await getCaddyBinaryPath();
  if (existsSync(binaryPath)) {
    return binaryPath;
  }

  const version = await readCaddyVersion();
  const assetName = getReleaseAssetName(version);
  const checksumsName = `caddy_${version}_checksums.txt`;
  const releaseUrl = `${RELEASE_BASE_URL}/v${version}`;
  const [archive, checksums] = await Promise.all([
    download(`${releaseUrl}/${assetName}`),
    download(`${releaseUrl}/${checksumsName}`),
  ]);
  const actual = createHash('sha512').update(archive).digest('hex');
  const expected = findChecksum(checksums.toString('utf8'), assetName);
  if (actual !== expected) {
    throw new Error(`${assetName} SHA-512 mismatch: expected ${expected}, got ${actual}`);
  }

  await mkdir(CACHE_ROOT, { recursive: true });
  const workDir = await mkdtemp(join(CACHE_ROOT, 'download-'));
  try {
    const archivePath = join(workDir, assetName);
    await writeFile(archivePath, archive);
    await execFileAsync('tar', ['-xzf', archivePath, '-C', workDir, 'caddy']);
    await mkdir(join(CACHE_ROOT, version), { recursive: true });
    await rename(join(workDir, 'caddy'), binaryPath);
  } finally {
    await rm(workDir, {
      recursive: true,
      force: true,
    });
  }
  return binaryPath;
}
