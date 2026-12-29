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
    const fields = {
      key: readRecordField(record, ACHIEVEMENTS.key, isString),
      achievementSet: readRecordField(record, ACHIEVEMENTS.achievementSet, isString),
      category: readRecordField(record, ACHIEVEMENTS.category, isString),
      kind: readRecordField(record, ACHIEVEMENTS.kind, isString),
      target: readRecordField(record, ACHIEVEMENTS.target, isFiniteNumber),
      mark: readRecordField(record, ACHIEVEMENTS.mark, isString),
      difficulty: readRecordField(record, ACHIEVEMENTS.difficulty, isString),
      zodiac: readRecordField(record, ACHIEVEMENTS.zodiac, isString),
      album: readRecordField(record, ACHIEVEMENTS.album, isString),
      retired: readRecordField(record, ACHIEVEMENTS.retired, isBoolean),
    };
    const names = {
      ko: readRecordField(record, ACHIEVEMENTS.nameKo, isString),
      ja: readRecordField(record, ACHIEVEMENTS.nameJa, isString),
      en: readRecordField(record, ACHIEVEMENTS.nameEn, isString),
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
