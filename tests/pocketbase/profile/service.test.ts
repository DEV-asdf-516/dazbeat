import { createContext } from 'pb-query/jsvm';
import type { JsvmApp, JsvmContext } from 'pb-query/jsvm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickDefaultNickname } from '../../../pocketbase/lib/profile/service.js';
import { isString } from '../../../src/typeGuards.js';

const PREFIX = '과즙이';
const ALL_FOUR_DIGITS = Array.from({ length: 10_000 }, (_, index) => index);
const DIGIT_PATTERN = '[0-9]';

beforeEach(() => {
  vi.stubGlobal('DynamicModel', class {});
  vi.stubGlobal('arrayOf', () => []);
  vi.stubGlobal('nullString', () => null);
  vi.stubGlobal('nullInt', () => null);
  vi.stubGlobal('nullFloat', () => null);
  vi.stubGlobal('nullBool', () => null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function nicknamesOf(digits: number, numbers: readonly number[]): string[] {
  return numbers.map((number) => `${PREFIX}${String(number).padStart(digits, '0')}`);
}

function usersWith(nicknames: readonly string[]): JsvmContext {
  const taken = new Set(nicknames);
  const answer = (params: Readonly<Record<string, unknown>>, rows: object[]) => {
    const values = Object.values(params).filter(isString);
    const pattern = values.find((value) => value.includes(DIGIT_PATTERN));
    if (pattern === undefined) {
      values
        .filter((nickname) => taken.has(nickname))
        .forEach((nickname) => rows.push({ nickname }));
      return;
    }
    const digits = pattern.split(DIGIT_PATTERN).length - 1;
    const numbered = new RegExp(`^${PREFIX}\\d{${digits}}$`);
    nicknames
      .filter((nickname) => numbered.test(nickname))
      .sort()
      .forEach((nickname) => rows.push({ nickname }));
  };
  const bind = (params: Readonly<Record<string, unknown>>) => ({
    all: (rows: object[]) => answer(params, rows),
  });
  const query = {
    from: () => query,
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    bind,
  };
  return createContext({
    db: () => ({
      select: () => query,
      newQuery: () => ({ bind }),
    }),
  } as unknown as JsvmApp);
}

describe('pickDefaultNickname', () => {
  it('picks four digits for the first user', () => {
    expect(pickDefaultNickname(usersWith([]), () => 4_829)).toBe(`${PREFIX}4829`);
  });

  it('draws again when a random value is taken', () => {
    const draws = [0, 1, 2];
    const users = usersWith(nicknamesOf(4, [0, 1]));
    expect(pickDefaultNickname(users, () => draws.shift() ?? 0)).toBe(`${PREFIX}0002`);
  });

  it('picks among the unused four-digit values once random draws keep colliding', () => {
    const users = usersWith(
      nicknamesOf(
        4,
        ALL_FOUR_DIGITS.filter((number) => number !== 7_777 && number !== 8_888),
      ),
    );
    expect(pickDefaultNickname(users, () => 0)).toBe(`${PREFIX}7777`);
    expect(pickDefaultNickname(users, (maxExclusive) => (maxExclusive === 2 ? 1 : 0))).toBe(
      `${PREFIX}8888`,
    );
  });

  it('moves to five digits only once every four-digit value is used', () => {
    const users = usersWith([...nicknamesOf(4, ALL_FOUR_DIGITS), ...nicknamesOf(5, [0])]);
    expect(pickDefaultNickname(users, () => 0)).toBe(`${PREFIX}00001`);
  });
});
