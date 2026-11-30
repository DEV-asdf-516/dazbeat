import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const PUBLIC_ASSETS_DIR = 'public/assets';

export async function readPublicAssetVersions(): Promise<Record<string, string>> {
  const files = (
    await readdir(PUBLIC_ASSETS_DIR, {
      recursive: true,
      withFileTypes: true,
    })
  )
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const versions = await Promise.all(
    files.map(async (file) => {
      const path = relative(PUBLIC_ASSETS_DIR, file).split(sep).join('/');
      const version = createHash('sha256')
        .update(await readFile(file))
        .digest('hex')
        .slice(0, 12);
      return [`/assets/${path}`, version] as const;
    }),
  );
  return Object.fromEntries(versions);
}
