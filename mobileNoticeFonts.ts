import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Blob as HarfBuzzBlob, Face } from 'harfbuzzjs';
import subsetFont from 'subset-font';
import { requireDefined } from './src/invariant.js';
import { parseJson } from './src/json.js';
import { isInRange } from './src/range.js';
import { isRecord, isString } from './src/typeGuards.js';

const PRETENDARD_FILE = 'node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2';
const NOTO_SANS_JP_DIR = 'node_modules/@fontsource/noto-sans-jp';
const PRETENDARD_FAMILY = 'Mobile Notice Pretendard';
const NOTO_SANS_JP_FAMILY = 'Mobile Notice Noto Sans JP';
const FONT_WEIGHT = 500;
const NUMBERED_SLICE_KEY = /^\[(\d+)\]$/;
const FILE_HASH_LENGTH = 8;

export interface MobileNoticeFontFace {
  readonly family: string;
  readonly weight: number;
  readonly unicodeRange: string | null;
  readonly fileName: string;
  readonly source: Uint8Array;
}

async function subsetFace(
  font: Buffer,
  codePoints: readonly number[],
  variationAxes: Record<string, number>,
): Promise<{ readonly source: Uint8Array; readonly coveredCodePoints: ReadonlySet<number> }> {
  const text = String.fromCodePoint(...codePoints);
  const source = await subsetFont(font, text, {
    targetFormat: 'woff2',
    variationAxes,
  });
  const sfnt = await subsetFont(font, text, {
    targetFormat: 'sfnt',
    variationAxes,
  });
  return {
    source,
    coveredCodePoints: new Set(new Face(new HarfBuzzBlob(sfnt), 0).collectUnicodes()),
  };
}

function createFace(
  family: string,
  unicodeRange: string | null,
  name: string,
  source: Uint8Array,
): MobileNoticeFontFace {
  const hash = createHash('sha256').update(source).digest('hex').slice(0, FILE_HASH_LENGTH);
  return {
    family,
    weight: FONT_WEIGHT,
    unicodeRange,
    fileName: `bundle/mobile-notice-${name}-${hash}.woff2`,
    source,
  };
}

function isInUnicodeRanges(codePoint: number, ranges: string): boolean {
  return ranges.split(',').some((range) => {
    const [start = '', end = start] = range.trim().replace(/^U\+/i, '').split('-');
    return isInRange(codePoint, Number.parseInt(start, 16), Number.parseInt(end, 16));
  });
}

export async function buildMobileNoticeFonts(
  text: string,
): Promise<readonly MobileNoticeFontFace[]> {
  const codePoints = [...new Set(text)].map((character) =>
    requireDefined(character.codePointAt(0), 'Empty character'),
  );
  const pretendard = await subsetFace(await readFile(PRETENDARD_FILE), codePoints, {
    wght: FONT_WEIGHT,
  });
  const faces = [createFace(PRETENDARD_FAMILY, null, 'pretendard', pretendard.source)];
  let missingCodePoints = codePoints.filter(
    (codePoint) => !pretendard.coveredCodePoints.has(codePoint),
  );
  if (missingCodePoints.length === 0) {
    return faces;
  }
  const slices = parseJson(await readFile(`${NOTO_SANS_JP_DIR}/unicode.json`, 'utf8'));
  if (!isRecord(slices)) {
    throw new Error('Noto Sans JP unicode.json must be an object');
  }
  for (const [key, ranges] of Object.entries(slices)) {
    const slice = NUMBERED_SLICE_KEY.exec(key)?.[1];
    if (slice === undefined) {
      continue;
    }
    if (!isString(ranges)) {
      throw new Error(`Noto Sans JP unicode.json ${key} must be a string`);
    }
    const sliceCodePoints = missingCodePoints.filter((codePoint) =>
      isInUnicodeRanges(codePoint, ranges),
    );
    if (sliceCodePoints.length === 0) {
      continue;
    }
    const noto = await subsetFace(
      await readFile(`${NOTO_SANS_JP_DIR}/files/noto-sans-jp-${slice}-${FONT_WEIGHT}-normal.woff2`),
      sliceCodePoints,
      {},
    );
    faces.push(
      createFace(
        NOTO_SANS_JP_FAMILY,
        sliceCodePoints.map((codePoint) => `U+${codePoint.toString(16)}`).join(','),
        `noto-sans-jp-${slice}`,
        noto.source,
      ),
    );
    missingCodePoints = missingCodePoints.filter(
      (codePoint) => !noto.coveredCodePoints.has(codePoint),
    );
  }
  if (missingCodePoints.length > 0) {
    throw new Error(
      `Mobile notice fonts have no glyph for: ${String.fromCodePoint(...missingCodePoints)}`,
    );
  }
  return faces;
}
