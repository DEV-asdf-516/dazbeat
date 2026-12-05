import type PocketBase from 'pocketbase';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadMaintenanceWindow } from '../../../src/backend/maintenance.js';
import { createClient, createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import { createUser, excludeLoopbackFromRateLimits } from './testData.js';
import type { TestUser } from './testData.js';

const SUPERUSER_ONLY = 403;
const HOUR_MS = 3_600_000;

type Role = 'guest' | 'user';

let dataDir: string;
let server: PocketBaseServer;
let user: TestUser;

function clientFor(role: Role): PocketBase {
  return role === 'guest' ? createClient(server.url) : user.client;
}

function hoursFromNow(hours: number): number {
  return Date.now() + hours * HOUR_MS;
}

async function createWindow(startsAtMs: number, endsAtMs: number): Promise<void> {
  await server.superuser.collection('maintenance_windows').create({
    startsAt: new Date(startsAtMs).toISOString(),
    endsAt: new Date(endsAtMs).toISOString(),
  });
}

beforeAll(async () => {
  dataDir = await createTempDir('maintenance-windows');
  server = await startPocketBase({ dataDir });
  await excludeLoopbackFromRateLimits(server.superuser);
  user = await createUser(server, 'user@example.com');
});

afterEach(async () => {
  const windows = server.superuser.collection('maintenance_windows');
  for (const { id } of await windows.getFullList()) {
    await windows.delete(id);
  }
  vi.restoreAllMocks();
});

afterAll(async () => {
  await server.stop();
  await removeTempDir(dataDir);
});

describe.each<Role>(['guest', 'user'])('%s', (role) => {
  it('loads the earliest window that has not ended', async () => {
    const earliest = {
      startsAtMs: hoursFromNow(-1),
      endsAtMs: hoursFromNow(1),
    };
    await createWindow(hoursFromNow(5), hoursFromNow(6));
    await createWindow(earliest.startsAtMs, earliest.endsAtMs);
    await createWindow(hoursFromNow(-3), hoursFromNow(-2));

    expect(await loadMaintenanceWindow(clientFor(role))).toEqual(earliest);
  });

  it('loads none when every window has ended or none is registered', async () => {
    expect(await loadMaintenanceWindow(clientFor(role))).toBeNull();

    await createWindow(hoursFromNow(-3), hoursFromNow(-2));

    expect(await loadMaintenanceWindow(clientFor(role))).toBeNull();
  });

  it('warns and loads none for a window that ends before it starts', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await createWindow(hoursFromNow(3), hoursFromNow(2));

    expect(await loadMaintenanceWindow(clientFor(role))).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('cannot create a window', async () => {
    await expect(
      clientFor(role)
        .collection('maintenance_windows')
        .create({
          startsAt: new Date(hoursFromNow(1)).toISOString(),
          endsAt: new Date(hoursFromNow(2)).toISOString(),
        }),
    ).rejects.toMatchObject({ status: SUPERUSER_ONLY });
  });
});
