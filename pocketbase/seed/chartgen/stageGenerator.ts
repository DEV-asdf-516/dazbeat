import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseChart } from '../../../src/data/chartSchema.js';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { manifestSchema, resolveDataPath } from '../seedManifest.js';
import { buildChartTimeline } from './beatGrid.js';
import { parseCalibration } from './calibration.js';
import { parseChartFeatures } from './chartFeatures.js';
import { parseOnsetEnvelope } from './chartMetrics.js';
import { formatChartFile } from './generationTables.js';
import { planPhrases } from './phrasePlan.js';
import { composeStage } from './stageScore.js';

export interface StageOptions {
  readonly data: string;
  readonly features: string;
  readonly calibration: string;
  readonly envelopes: string;
  readonly out: string;
  readonly songs: readonly string[];
}

async function jsonFile(path: string): Promise<unknown> {
  return parseJson(await readFile(path, 'utf8'));
}

async function emit(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { flag: 'wx' });
}

// Read metadata and audio evidence only. No chart, model, rating or previous
// arrangement is opened. A generation owns a fresh directory. Its manifest
// is written last, once every exported file has passed the game parser.
export async function generateStage(options: StageOptions): Promise<number> {
  const { data, features, envelopes, out } = options;
  const manifest = manifestSchema.parse(await jsonFile(join(data, 'manifest.json')));
  const calibration = parseCalibration(await jsonFile(options.calibration));
  const request = new Set(options.songs);
  const songs = manifest.songs.filter((s) => !request.size || request.has(s.key));
  const found = new Set(songs.map((s) => s.key));
  if (!songs.length || found.size !== songs.length || options.songs.some((k) => !found.has(k)))
    throw new Error('Missing or duplicated song key');
  for (const s of songs) if (!/^[a-zA-Z0-9_-]+$/u.test(s.key)) throw new Error('Invalid song key');
  await mkdir(out);
  const tree = pathToFileURL(resolve(out, 'stage-charts') + sep);
  for (const song of songs) {
    const { key, gameStartMs, gameEndMs } = song;
    const analysis = parseChartFeatures(await jsonFile(join(features, key + '.json')), song);
    const envelope = parseOnsetEnvelope(
      await jsonFile(join(envelopes, key + '.json')),
      key,
      analysis.audio.sha256,
    );
    const bounds = {
      gameStartMs,
      gameEndMs,
      minOffsetMs: 0,
      maxOffsetMs: 0,
    };
    const timeline = buildChartTimeline(analysis, bounds);
    const phrasePlan = planPhrases(timeline, bounds);
    const result = composeStage(
      key,
      {
        timeline,
        phrasePlan,
        gameStartMs,
        gameEndMs,
        envelope,
        audioToVideoOffsetMs: analysis.audioToVideoOffsetMs,
      },
      calibration,
    );
    for (const { chart, laneCount, difficulty } of result.charts) {
      const path = requireDefined(
        song.charts[`${laneCount}`]?.[difficulty],
        'Missing output path',
        key,
      );
      const url = resolveDataPath(tree, path, key);
      const valid = parseChart(
        chart,
        {
          id: key,
          gameStartMs,
          gameEndMs,
        },
        difficulty,
        laneCount,
      );
      await emit(fileURLToPath(url), formatChartFile(valid));
    }
    song.levels = result.levels;
    await emit(join(out, key, 'stage.json'), JSON.stringify(result) + '\n');
  }
  const prepared = manifestSchema.parse({
    ...manifest,
    songs,
  });
  await emit(join(out, 'stage-charts', 'manifest.json'), JSON.stringify(prepared, null, 2) + '\n');
  return songs.length;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: {
      data: { type: 'string' },
      features: { type: 'string' },
      calibration: { type: 'string' },
      envelopes: { type: 'string' },
      out: { type: 'string' },
    },
    allowPositionals: true,
  });
  const generated = await generateStage({
    data: requireDefined(values.data, 'Missing --data'),
    features: requireDefined(values.features, 'Missing --features'),
    envelopes: requireDefined(values.envelopes, 'Missing --envelopes'),
    calibration: requireDefined(values.calibration, 'Missing --calibration'),
    out: requireDefined(values.out, 'Missing --out'),
    songs: positionals,
  });
  process.stdout.write('Generated ' + String(generated) + ' songs\n');
}
