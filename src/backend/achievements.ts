import { META } from 'pb-query';
import { createRecords } from 'pb-query/sdk';
import type PocketBase from 'pocketbase';
import { z } from 'zod';
import {
  InvalidAchievementDefinitionError,
  parseAchievementDefinition,
} from '../data/achievements.js';
import type {
  AchievementAlbum,
  AchievementCatalog,
  NamedAchievementDefinition,
} from '../data/achievements.js';
import { parseOrThrow } from '../data/parseIssue.js';
import { ACHIEVEMENTS, ALBUMS } from '../pbSchema.js';
import { isBoolean, isFiniteNumber, isString } from '../typeGuards.js';
import { readRecordField } from './recordField.js';
import { requireDefined } from '../invariant.js';

const ACHIEVEMENTS_COLLECTION = ACHIEVEMENTS[META].name;

// album 이 빈 행은 PocketBase 가 expand 를 빼고 보낸다.
const albumExpand = z
  .object({
    album: z
      .object({
        key: z.string(),
        name: z.string(),
      })
      .optional(),
  })
  .optional();

export async function loadAchievementCatalog(pb: PocketBase): Promise<AchievementCatalog> {
  const records = await createRecords(pb)
    .select(
      ACHIEVEMENTS.id,
      ACHIEVEMENTS.key,
      ACHIEVEMENTS.achievementSet,
      ACHIEVEMENTS.category,
      ACHIEVEMENTS.kind,
      ACHIEVEMENTS.target,
      ACHIEVEMENTS.mark,
      ACHIEVEMENTS.difficulty,
      ACHIEVEMENTS.zodiac,
      ACHIEVEMENTS.album,
      ACHIEVEMENTS.retired,
      ACHIEVEMENTS.nameKo,
      ACHIEVEMENTS.nameJa,
      ACHIEVEMENTS.nameEn,
    )
    .from(ACHIEVEMENTS)
    .expand(ACHIEVEMENTS.album, { select: [ALBUMS.key, ALBUMS.name] })
    .fetchAll();
  const definitions: NamedAchievementDefinition[] = [];
  const albums = new Map<string, AchievementAlbum>();
  for (const record of records) {
    const field = <T>(name: string, guard: (value: unknown) => value is T): T =>
      readRecordField(record, ACHIEVEMENTS_COLLECTION, name, guard);
    const fields = {
      key: field('key', isString),
      achievementSet: field('achievementSet', isString),
      category: field('category', isString),
      kind: field('kind', isString),
      target: field('target', isFiniteNumber),
      mark: field('mark', isString),
      difficulty: field('difficulty', isString),
      zodiac: field('zodiac', isString),
      album: field('album', isString),
      retired: field('retired', isBoolean),
    };
    const names = {
      ko: field('nameKo', isString),
      ja: field('nameJa', isString),
      en: field('nameEn', isString),
    };
    let definition;
    try {
      definition = parseAchievementDefinition(fields);
    } catch (error) {
      if (error instanceof InvalidAchievementDefinitionError) {
        console.warn(
          `Skipping invalid achievement ${fields.key}: ${error.field} ${error.code} (${error.message})`,
        );
        continue;
      }
      throw error;
    }
    if (definition.rule.kind === 'album') {
      const expand = parseOrThrow(
        albumExpand,
        record.expand,
        'expand',
        `${ACHIEVEMENTS_COLLECTION} record ${record.id}`,
      );
      const album = requireDefined(
        expand?.album,
        'Invalid achievements record expand.album',
        record.id,
      );
      albums.set(definition.rule.album, album);
    }
    definitions.push({
      ...definition,
      names,
    });
  }
  return {
    definitions,
    albums,
  };
}
