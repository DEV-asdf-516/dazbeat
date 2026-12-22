import { createAuth, createRecords } from 'pb-query/sdk';
import PocketBase from 'pocketbase';
import { requireDefined } from '../../src/invariant.js';
import { ALBUMS, CHARTS, SONGS, SUPERUSERS } from '../../src/pbSchema.js';
import { DEFAULT_SEED_DATA_DIR, loadSeedManifest, type SeedManifest } from './seedManifest.js';

const REQUIRED_ENV = [
  'VITE_POCKETBASE_URL',
  'PB_SUPERUSER_EMAIL',
  'PB_SUPERUSER_PASSWORD',
] as const;

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopbackUrl(url: string): boolean {
  if (!URL.canParse(url)) {
    return false;
  }
  const { protocol, hostname } = new URL(url);
  return (protocol === 'http:' || protocol === 'https:') && LOOPBACK_HOSTNAMES.has(hostname);
}

export async function seedPocketBase(pb: PocketBase, manifest: SeedManifest): Promise<void> {
  // 있는 앨범은 대시보드에서 고쳤을 수 있어 갱신하지 않는다.
  const records = createRecords(pb);
  const albumIds = new Map<string, string>();
  for (const album of manifest.albums) {
    const storedAlbum =
      (await records.from(ALBUMS).where(ALBUMS.key.eq(album.key)).fetchFirst()) ??
      (await records.create(ALBUMS, {
        key: album.key,
        name: album.name,
        sortOrder: album.sortOrder,
      }));
    albumIds.set(album.key, storedAlbum.id);
  }

  for (const song of manifest.songs) {
    // 새 곡은 비공개로 만들어지고, 채보를 다 만든 뒤에 공개한다.
    const storedSong =
      (await records.from(SONGS).where(SONGS.key.eq(song.key)).fetchFirst()) ??
      (await records.create(SONGS, {
        key: song.key,
        title: song.title,
        category: song.category,
        youtubeVideoId: song.youtubeVideoId,
        accentColor: song.accentColor,
        constellation: song.constellation,
        ...(song.album === undefined
          ? {}
          : { album: requireDefined(albumIds.get(song.album), 'Unknown seed album', song.album) }),
        releasedOn: song.releasedOn,
        gameStartMs: song.gameStartMs,
        gameEndMs: song.gameEndMs,
        ...(song.previewStartMs === undefined ? {} : { previewStartMs: song.previewStartMs }),
        ...(song.credit === undefined ? {} : { credit: song.credit }),
        jacket: new File([song.jacket.bytes], song.jacket.fileName, { type: song.jacket.type }),
      }));
    const songId = storedSong.id;

    const existingCharts = await records
      .select(CHARTS.difficulty, CHARTS.laneCount)
      .from(CHARTS)
      .where(CHARTS.song.eq(songId))
      .fetchAll();
    for (const chart of song.charts) {
      if (
        existingCharts.some(
          (existing) =>
            existing.difficulty === chart.difficulty && existing.laneCount === chart.laneCount,
        )
      ) {
        continue;
      }
      await records.create(CHARTS, {
        song: songId,
        difficulty: chart.difficulty,
        laneCount: chart.laneCount,
        level: chart.level,
        data: chart.data,
      });
    }
    if (!storedSong.isPublished) {
      await records.update(SONGS, songId, { isPublished: true });
    }
  }
}

export function readLocalTarget(env: Readonly<Record<string, string | undefined>>): {
  url: string;
  email: string;
  password: string;
} {
  const missing = REQUIRED_ENV.filter((name) => (env[name] ?? '') === '');
  const url = env['VITE_POCKETBASE_URL'];
  const email = env['PB_SUPERUSER_EMAIL'];
  const password = env['PB_SUPERUSER_PASSWORD'];
  if (missing.length > 0 || url === undefined || email === undefined || password === undefined) {
    throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  }
  if (!isLoopbackUrl(url)) {
    throw new Error(
      `Refusing to seed ${url}: seed only targets a local loopback PocketBase (localhost, 127.0.0.1, [::1]). Enter production data through the PocketBase admin UI.`,
    );
  }
  return {
    url,
    email,
    password,
  };
}

export async function runSeed(
  env: Readonly<Record<string, string | undefined>>,
  dataDir: URL = DEFAULT_SEED_DATA_DIR,
): Promise<void> {
  const { url, email, password } = readLocalTarget(env);
  const manifest = await loadSeedManifest(dataDir);
  const pb = new PocketBase(url);
  await createAuth(pb).authWithPassword(SUPERUSERS, email, password);
  await seedPocketBase(pb, manifest);
}

if (import.meta.main) {
  runSeed(process.env).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
