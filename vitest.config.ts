import { configDefaults, defineConfig } from 'vitest/config';
import { readPublicAssetVersions } from './publicAssetVersions.js';

export default defineConfig({
  define: {
    __PUBLIC_ASSET_VERSIONS__: JSON.stringify(await readPublicAssetVersions()),
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Integration tests need real server binaries; npm test stays offline.
    exclude: [
      ...configDefaults.exclude,
      'tests/pocketbase/integration/**',
      'tests/deploy/integration/**',
    ],
    passWithNoTests: false,
    clearMocks: true,
    restoreMocks: true,
  },
});
