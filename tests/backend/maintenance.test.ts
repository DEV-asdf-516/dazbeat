import PocketBase from 'pocketbase';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadMaintenanceWindow } from '../../src/backend/maintenance.js';

const MAINTENANCE_WINDOWS_PATH = '/api/collections/maintenance_windows/records';

function stubFetch(items: readonly unknown[]) {
  const fetchMock = vi.fn<(input: string) => Promise<Response>>(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          page: 1,
          perPage: 1,
          totalItems: -1,
          totalPages: -1,
          items,
        }),
      ),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('loadMaintenanceWindow', () => {
  it('reads only the earliest window in one request without counting the total', async () => {
    const fetchMock = stubFetch([]);

    await loadMaintenanceWindow(new PocketBase('http://pb.test'));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(fetchMock.mock.calls[0]?.[0] ?? '');
    expect(url.pathname).toBe(MAINTENANCE_WINDOWS_PATH);
    expect(url.searchParams.get('fields')?.split(',')).toEqual(['startsAt', 'endsAt']);
    expect(url.searchParams.get('sort')).toBe('startsAt');
    expect(url.searchParams.get('perPage')).toBe('1');
    expect(url.searchParams.get('skipTotal')).toBe('true');
  });

  it('returns null when no window is scheduled', async () => {
    stubFetch([]);

    await expect(loadMaintenanceWindow(new PocketBase('http://pb.test'))).resolves.toBeNull();
  });

  it('reads the PocketBase date format as UTC milliseconds', async () => {
    stubFetch([
      {
        id: 'window_a',
        startsAt: '2026-12-05 15:00:00.000Z',
        endsAt: '2026-12-05 17:30:00.000Z',
      },
    ]);

    await expect(loadMaintenanceWindow(new PocketBase('http://pb.test'))).resolves.toEqual({
      startsAtMs: Date.UTC(2026, 11, 5, 15),
      endsAtMs: Date.UTC(2026, 11, 5, 17, 30),
    });
  });

  it('ignores a window that does not end after it starts', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubFetch([
      {
        id: 'window_a',
        startsAt: '2026-12-05 15:00:00.000Z',
        endsAt: '2026-12-05 15:00:00.000Z',
      },
    ]);

    await expect(loadMaintenanceWindow(new PocketBase('http://pb.test'))).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      'Ignoring maintenance window that ends before it starts',
      'window_a',
    );
  });

  it('rejects a record whose date cannot be read', async () => {
    stubFetch([
      {
        id: 'window_a',
        startsAt: 'soon',
        endsAt: '2026-12-05 17:30:00.000Z',
      },
    ]);

    await expect(loadMaintenanceWindow(new PocketBase('http://pb.test'))).rejects.toThrow(
      'Invalid maintenance_windows record window_a: startsAt',
    );
  });
});
