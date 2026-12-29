import { dirname, posix, relative, resolve } from 'node:path';
import { isScreen } from './modules.mjs';

const ROOT = resolve(import.meta.dirname, '../..');

// conventions.md 2장의 폴더 의존 방향. 경로를 실제 위치로 풀어 비교하므로 폴더를 옮겨도 그대로 맞는다.
function toArea(path) {
  const [top, second, third] = path.split('/');
  if (top === 'pocketbase') {
    return second === 'lib' ? 'pocketbase/lib' : null;
  }
  if (top !== 'src') {
    return null;
  }
  if (third === undefined) {
    return second === 'main.ts' ? 'entry' : 'root';
  }
  if (second === 'game' && isScreen(third) && path.split('/').length > 3) {
    return `game/${third}`;
  }
  return second;
}

function getImportViolation(fromPath, targetPath, isTypeOnly) {
  const from = toArea(fromPath);
  const target = toArea(targetPath);
  if (fromPath.startsWith('src/') && targetPath.startsWith('pocketbase/')) {
    return 'Do not bundle PocketBase server modules into the client.';
  }
  if (fromPath.startsWith('deploy/') && /^(src|pocketbase)\//.test(targetPath)) {
    return 'Deployment scripts must not import application code.';
  }
  // language.ts 는 지원 언어만 담은 순수 모듈이라 어느 폴더에서든 import 할 수 있다.
  if (from === null || target === null || targetPath === 'src/i18n/language.ts') {
    return null;
  }
  const allowed = {
    root: ['root'],
    rhythm: ['root', 'rhythm'],
    data: ['root', 'rhythm', 'data'],
    backend: ['root', 'rhythm', 'data', 'backend'],
    audio: ['root', 'audio'],
    i18n: ['root', 'i18n'],
    storage: ['root', 'rhythm', 'storage'],
    'pocketbase/lib': ['root', 'rhythm', 'data', 'pocketbase/lib'],
  }[from];
  if (allowed !== undefined && !allowed.includes(target)) {
    return `${from} must not import ${target}`;
  }
  if (targetPath === 'src/i18n/createI18n.ts' && from !== 'entry') {
    return 'Instantiate i18n in src/main.ts only.';
  }
  const isGame = from === 'game' || from.startsWith('game/');
  if (isGame && target === 'backend') {
    return 'game receives backend and i18n instances from src/main.ts';
  }
  if (isGame && target.startsWith('game/') && from !== target) {
    return 'Move shared screen code to game/app, game/ui or game/celestial.';
  }
  if (fromPath.includes('/view/') && !isTypeOnly && /(?:Scene|Controller)\.ts$/.test(targetPath)) {
    return 'Views receive input callbacks and values from their screen.';
  }
  const isGameState = fromPath.startsWith('src/game/') && fromPath.split('/').includes('state');
  if (isGameState && !isTypeOnly && targetPath.startsWith('src/game/')) {
    const segments = targetPath.split('/');
    if (segments.includes('view') || (segments.length === 4 && isScreen(segments[2]))) {
      return 'state modules must not import Controllers, Scenes or view modules at runtime';
    }
  }
  if (fromPath.endsWith('/repository.ts') && !isTypeOnly && /\/service[./]/.test(targetPath)) {
    return 'Repositories must not depend on services at runtime.';
  }
  if (isGame && !isTypeOnly && targetPath.startsWith('src/i18n/messages/')) {
    return 'Use the injected translator instead of importing message dictionaries.';
  }
  if (
    fromPath.endsWith('Controller.ts') &&
    (targetPath.includes('/view/') || targetPath.endsWith('Scene.ts')) &&
    !isTypeOnly
  ) {
    return 'Controllers receive a Screen interface instead of importing views.';
  }
  if (!isTypeOnly && targetPath.endsWith('/index.ts')) {
    return 'import modules directly instead of index barrels';
  }
  return null;
}

function getPackageViolation(fromPath, name, isTypeOnly) {
  const from = toArea(fromPath);
  if (from === null) {
    return null;
  }
  if (from === 'root' || fromPath === 'src/i18n/language.ts') {
    return 'Shared root modules must not depend on packages.';
  }
  if (
    name.startsWith('node:') &&
    (fromPath.includes('/state/') || ['rhythm', 'data', 'pocketbase/lib'].includes(from))
  ) {
    return 'Pure modules and JSVM code must not depend on Node.js.';
  }
  if (name === 'pocketbase' && from !== 'backend' && from !== 'entry') {
    return 'pocketbase is imported only by src/backend and src/main.ts';
  }
  if (
    name === 'i18next' &&
    ((!isTypeOnly && fromPath !== 'src/i18n/createI18n.ts') || from === 'audio')
  ) {
    return 'i18next runtime is created only in src/i18n/createI18n.ts';
  }
  const isPure = ['root', 'rhythm', 'data', 'storage'].includes(from);
  if (isPure && ['phaser', 'pocketbase', 'i18next'].includes(name)) {
    return `${from} must not depend on ${name}`;
  }
  if (name === 'phaser' && (fromPath.includes('/state/') || fromPath.endsWith('Controller.ts'))) {
    return 'Keep Phaser in scenes and views.';
  }
  return null;
}

export const importBoundaries = {
  meta: {
    type: 'problem',
    schema: [],
  },
  create(context) {
    const fromPath = relative(ROOT, context.filename).split('\\').join('/');
    const check = (node, source, isTypeOnly) => {
      if (typeof source !== 'string') {
        return;
      }
      const message = source.startsWith('.')
        ? getImportViolation(
            fromPath,
            posix.normalize(
              relative(ROOT, resolve(dirname(context.filename), source))
                .split('\\')
                .join('/')
                .replace(/\.js$/, '.ts'),
            ),
            isTypeOnly,
          )
        : getPackageViolation(fromPath, source.split('/')[0], isTypeOnly);
      if (message !== null) {
        context.report({
          node,
          message,
        });
      }
    };
    return {
      ImportDeclaration: (node) =>
        check(
          node,
          node.source.value,
          node.importKind === 'type' ||
            (node.specifiers.length > 0 &&
              node.specifiers.every((specifier) => specifier.importKind === 'type')),
        ),
      ExportNamedDeclaration: (node) => check(node, node.source?.value, node.exportKind === 'type'),
      ExportAllDeclaration: (node) => check(node, node.source.value, node.exportKind === 'type'),
      ImportExpression: (node) => check(node, node.source.value, false),
      TSImportType: (node) => check(node, node.source.value, true),
      "CallExpression[callee.name='require']": (node) =>
        check(node, node.arguments[0]?.value, false),
    };
  },
};
