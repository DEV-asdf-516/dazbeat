import { and } from 'pb-query';
import type { SqlCondition } from 'pb-query';
import { createCollections, createContext } from 'pb-query/jsvm';
import type { JsvmContext, NativeRecord } from 'pb-query/jsvm';
import { count } from 'pb-query/sql';
import { requireDefined } from '../../../src/invariant.js';
import { DELETED_ACCOUNT_IDENTITIES, EXTERNAL_AUTHS, USERS } from '../../../src/pbSchema.js';
import type { JsvmApp } from '../jsvm.js';

export const GOOGLE_PROVIDER = 'google';

export function hasUnknownKeyRows(ctx: JsvmContext, keyIds: readonly string[]): boolean {
  const { keyId } = DELETED_ACCOUNT_IDENTITIES;
  const gapRows = (gap: SqlCondition<'deleted_account_identities'>) =>
    ctx.db.select(keyId).from(DELETED_ACCOUNT_IDENTITIES).where(gap);
  // NOT IN 이나 OR 로 묶은 구간은 통계가 낡으면 인덱스 전체를 훑는다. PocketBase 의 PRAGMA optimize 는
  // 그 연결에서 조회한 테이블만 다시 분석해 이 테이블 통계가 갱신된다고 볼 수 없으므로, 빈 구간마다 인덱스 범위로 찾는다.
  // 키 id 는 hex 라 JS 정렬과 SQLite BINARY 정렬이 같다.
  const sorted = [...keyIds].sort();
  const lowest = requireDefined(sorted[0], 'Missing rejoin block key id', 'lowest');
  const highest = requireDefined(sorted.at(-1), 'Missing rejoin block key id', 'highest');
  const row = sorted
    .slice(1)
    .map((upper, index) =>
      and(
        keyId.gt(requireDefined(sorted[index], 'Missing rejoin block key id', 'lower')),
        keyId.lt(upper),
      ),
    )
    .reduce(
      (union, gap) => union.unionAll(gapRows(gap)),
      gapRows(keyId.lt(lowest)).unionAll(gapRows(keyId.gt(highest))),
    )
    .fetchFirst();
  return row !== null;
}

export function isIdentityBlocked(
  ctx: JsvmContext,
  provider: string,
  digests: readonly string[],
): boolean {
  const { total } = ctx.db
    .select(count(DELETED_ACCOUNT_IDENTITIES.id).as('total'))
    .from(DELETED_ACCOUNT_IDENTITIES)
    .where(
      and(
        DELETED_ACCOUNT_IDENTITIES.provider.eq(provider),
        DELETED_ACCOUNT_IDENTITIES.identityDigest.in(digests),
      ),
    )
    .fetchOne();
  return total > 0;
}

export function readGoogleProviderId(app: JsvmApp, userId: string): string | undefined {
  const link = createContext(app)
    .db.select(EXTERNAL_AUTHS.providerId)
    .from(EXTERNAL_AUTHS)
    .where(
      and(
        EXTERNAL_AUTHS.collectionRef.eq(createCollections(app).get(USERS).id),
        EXTERNAL_AUTHS.recordRef.eq(userId),
        EXTERNAL_AUTHS.provider.eq(GOOGLE_PROVIDER),
      ),
    )
    .fetchFirst();
  return link?.providerId;
}

export function findUserRecord(
  tx: JsvmContext,
  userId: string,
): NativeRecord<typeof USERS> | undefined {
  return tx.records.findByIds(USERS, [userId])[0];
}

export function saveDeletedIdentity(
  ctx: JsvmContext,
  identity: { readonly provider: string; readonly identityDigest: string; readonly keyId: string },
): void {
  ctx.records.create(DELETED_ACCOUNT_IDENTITIES, identity, { returning: 'none' });
}

export function deleteUser(tx: JsvmContext, user: NativeRecord<typeof USERS>): void {
  tx.records.delete(USERS, user);
}
