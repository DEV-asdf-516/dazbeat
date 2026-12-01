import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build, defineConfig } from 'vite';
import { buildMobileNoticeFonts } from './mobileNoticeFonts.js';
import { readPublicAssetVersions } from './publicAssetVersions.js';
import { en } from './src/i18n/messages/en.js';
import { ja } from './src/i18n/messages/ja.js';
import { ko } from './src/i18n/messages/ko.js';
import { requireDefined } from './src/invariant.js';
import { isRecord, isString } from './src/typeGuards.js';

const LOADING_SHELL_CSS = 'src/game/boot/view/loadingShell.css';
const BOOT_SCRIPT = 'src/game/boot/view/bootEntry.ts';
const GAME_ENTRY = 'src/main.ts';
const MOBILE_NOTICE_IMAGE = '/assets/ui/boot/dazbee-sorry.webp';

const PUBLIC_ASSET_VERSIONS = await readPublicAssetVersions();
const MOBILE_NOTICE_IMAGE_VERSION = requireDefined(
  PUBLIC_ASSET_VERSIONS[MOBILE_NOTICE_IMAGE],
  'Missing public asset',
  MOBILE_NOTICE_IMAGE,
);
const MOBILE_NOTICE_FONTS = await buildMobileNoticeFonts(
  ko.boot.mobileUnsupported + ja.boot.mobileUnsupported + en.boot.mobileUnsupported,
);

async function bundleBootScript(gameEntryUrl: string): Promise<string> {
  const output = await build({
    configFile: false,
    logLevel: 'silent',
    define: {
      __BOOT_MESSAGES__: JSON.stringify({
        ko: {
          loading: ko.boot.loading,
          mobileUnsupported: ko.boot.mobileUnsupported,
        },
        ja: {
          loading: ja.boot.loading,
          mobileUnsupported: ja.boot.mobileUnsupported,
        },
        en: {
          loading: en.boot.loading,
          mobileUnsupported: en.boot.mobileUnsupported,
        },
      }),
      __GAME_ENTRY_URL__: JSON.stringify(gameEntryUrl),
      __MOBILE_NOTICE_IMAGE__: JSON.stringify(MOBILE_NOTICE_IMAGE),
      __PUBLIC_ASSET_VERSIONS__: JSON.stringify({
        [MOBILE_NOTICE_IMAGE]: MOBILE_NOTICE_IMAGE_VERSION,
      }),
    },
    build: {
      write: false,
      rolldownOptions: {
        input: BOOT_SCRIPT,
        output: { format: 'iife' },
      },
    },
  });
  const [chunk] = (Array.isArray(output) ? output : [output]).flatMap((result) =>
    'output' in result ? result.output : [],
  );
  if (chunk?.type !== 'chunk') {
    throw new Error(`Failed to bundle ${BOOT_SCRIPT}`);
  }
  return chunk.code;
}

// 메인 화면 버전 표시는 package.json 하나를 출처로 삼는다.
const packageJson: unknown = JSON.parse(await readFile('package.json', 'utf8'));
if (!isRecord(packageJson) || !isString(packageJson.version)) {
  throw new Error('package.json version must be a string');
}
const APP_VERSION = packageJson.version;

// 로딩 화면은 번들 전에 그려지므로 스타일과 문구 스크립트를 index.html 에 인라인으로 넣는다.
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __PUBLIC_ASSET_VERSIONS__: JSON.stringify(PUBLIC_ASSET_VERSIONS),
  },
  build: {
    assetsDir: 'bundle',
    rolldownOptions: {
      input: {
        index: 'index.html',
        game: GAME_ENTRY,
      },
    },
  },
  // 내부망 기기가 IP 가 바뀌어도 접속하도록 PocketBase 를 같은 출처로 넘긴다.
  // Host 를 유지해야 출처 검사가 같은 호스트로 본다.
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8090',
        changeOrigin: false,
      },
      // OAuth 가 끝나면 PocketBase 가 팝업을 대시보드(/_/)의 성공 페이지로 보낸다.
      '/_': {
        target: 'http://127.0.0.1:8090',
        changeOrigin: false,
      },
    },
  },
  plugins: [
    {
      name: 'loading-shell',
      generateBundle() {
        for (const face of MOBILE_NOTICE_FONTS) {
          this.emitFile({
            type: 'asset',
            fileName: face.fileName,
            source: face.source,
          });
        }
      },
      transformIndexHtml: {
        order: 'post',
        handler: async (html, ctx) => {
          let gameEntryUrl = `/${GAME_ENTRY}`;
          if (ctx.server === undefined) {
            const gameEntryPath = resolve(GAME_ENTRY);
            const gameChunk = requireDefined(
              Object.values(ctx.bundle ?? {}).find(
                (output) =>
                  output.type === 'chunk' &&
                  output.isEntry &&
                  output.facadeModuleId === gameEntryPath,
              ),
              'Missing entry chunk',
              GAME_ENTRY,
            );
            gameEntryUrl = `/${gameChunk.fileName}`;
          }
          const fontFaces = MOBILE_NOTICE_FONTS.map((face) => {
            const url =
              ctx.server === undefined
                ? `/${face.fileName}`
                : `data:font/woff2;base64,${Buffer.from(face.source).toString('base64')}`;
            const unicodeRange =
              face.unicodeRange === null ? '' : ` unicode-range: ${face.unicodeRange};`;
            return `@font-face { font-family: '${face.family}'; font-weight: ${face.weight}; src: url(${url}) format('woff2');${unicodeRange} }\n`;
          }).join('');
          const css = await readFile(LOADING_SHELL_CSS, 'utf8');
          const script = await bundleBootScript(gameEntryUrl);
          return html
            .replace('<!-- loading-shell-style -->', () => `<style>\n${fontFaces}${css}</style>`)
            .replace('<!-- boot-script -->', () => `<script>\n${script}</script>`);
        },
      },
    },
  ],
});
