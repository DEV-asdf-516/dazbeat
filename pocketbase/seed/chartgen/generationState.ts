import { rename, writeFile } from 'node:fs/promises';
import { parseJson } from '../../../src/json.js';
import { isFiniteNumber, isRecord, isString } from '../../../src/typeGuards.js';
import { readOptionalText } from './generationInputs.js';
import { CHARTGEN_VERSION, type SongRun } from './generationTypes.js';

const TEMPORARY_SUFFIX = '.chartgen-tmp';

export async function readVersionedSongs(url: URL): Promise<Readonly<Record<string, unknown>>> {
  const text = await readOptionalText(url);
  const input = text === undefined ? undefined : parseJson(text);
  const songs =
    isRecord(input) && input['chartgenVersion'] === CHARTGEN_VERSION ? input['songs'] : undefined;
  return isRecord(songs) ? songs : {};
}

export async function writeFileAtomically(fileUrl: URL, text: string): Promise<void> {
  const temporaryUrl = new URL(`${fileUrl.href}${TEMPORARY_SUFFIX}`);
  await writeFile(temporaryUrl, text);
  await rename(temporaryUrl, fileUrl);
}

export async function readRunState(stateUrl: URL): Promise<Map<string, SongRun>> {
  const runs = new Map<string, SongRun>();
  for (const [key, run] of Object.entries(await readVersionedSongs(stateUrl))) {
    const outputs = isRecord(run) ? run['outputs'] : undefined;
    const levels = isRecord(run) ? run['levels'] : undefined;
    if (
      isRecord(run) &&
      run['kind'] === 'generated' &&
      typeof run['inputHash'] === 'string' &&
      isRecord(outputs) &&
      isRecord(levels)
    ) {
      runs.set(key, {
        kind: 'generated',
        inputHash: run['inputHash'],
        outputs: Object.fromEntries(
          Object.entries(outputs).filter((entry): entry is [string, string] => isString(entry[1])),
        ),
        levels: Object.fromEntries(
          Object.entries(levels).filter((entry): entry is [string, number] =>
            isFiniteNumber(entry[1]),
          ),
        ),
      });
    }
  }
  return runs;
}
