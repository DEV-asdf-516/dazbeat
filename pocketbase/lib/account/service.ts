import { createContext } from 'pb-query/jsvm';
import type { JsvmContext } from 'pb-query/jsvm';
import { requireDefined } from '../../../src/invariant.js';
import type { JsvmSecurity, TransactionalApp } from '../jsvm.js';
import type { RejoinBlockKeys, SignInEmail } from './dto.js';
import {
  GOOGLE_PROVIDER,
  deleteUser,
  hasUnknownKeyRows,
  isIdentityBlocked,
  readGoogleProviderId,
  findUserRecord,
  saveDeletedIdentity,
} from './repository.js';

const KEY_ID_TEXT = 'dazbeat:rejoin-block-key-id';

interface CheckRuntime {
  readonly security: JsvmSecurity;
}

export type AccountDeletion =
  | { readonly kind: 'deleted' }
  | {
      readonly kind: 'rejected';
      readonly code: 'rejoin_block_unavailable' | 'account_identity_missing' | 'account_not_found';
    };

export type RejoinCheck =
  | { readonly kind: 'allowed' }
  | {
      readonly kind: 'rejected';
      readonly code:
        'rejoin_block_unavailable' | 'account_identity_missing' | 'account_rejoin_blocked';
    };

export type SignInCheck =
  | { readonly kind: 'allowed' }
  | { readonly kind: 'rejected'; readonly code: 'sign_in_not_allowed' };

export function checkSignInAllowed(
  allowedEmails: readonly SignInEmail[],
  email: SignInEmail,
): SignInCheck {
  return allowedEmails.length === 0 || allowedEmails.includes(email)
    ? { kind: 'allowed' }
    : {
        kind: 'rejected',
        code: 'sign_in_not_allowed',
      };
}

interface AccountIdentity {
  readonly provider: string;
  readonly providerId: string;
}

function identityDigestOf(
  security: JsvmSecurity,
  { provider, providerId }: AccountIdentity,
  key: string,
): string {
  return security.hs256(`${provider}:${providerId}`, key);
}

function keyIdOf(security: JsvmSecurity, key: string): string {
  return security.hs256(KEY_ID_TEXT, key);
}

// 설정에 없는 키로 만든 행은 차단 여부를 확인할 수 없으므로, 그런 행이 있으면 차단 목록 전체를 쓸 수 없다고 본다.
function hasUnknownKeys(runtime: CheckRuntime, tx: JsvmContext, keys: RejoinBlockKeys): boolean {
  return hasUnknownKeyRows(
    tx,
    [keys.current, ...keys.retired].map((key) => keyIdOf(runtime.security, key)),
  );
}

export function deleteAccount(
  runtime: CheckRuntime,
  app: TransactionalApp,
  keys: RejoinBlockKeys,
  userId: string,
): AccountDeletion {
  let deletion: AccountDeletion | undefined;
  app.runInTransaction((txApp) => {
    const tx = createContext(txApp);
    // 사용자와 연결을 트랜잭션 안에서 다시 읽어야 동시 중복 삭제가 account_not_found 로 끝나고 OAuth 확인과 직렬화된다.
    if (hasUnknownKeys(runtime, tx, keys)) {
      deletion = {
        kind: 'rejected',
        code: 'rejoin_block_unavailable',
      };
      return;
    }
    const user = findUserRecord(tx, userId);
    if (user === undefined) {
      deletion = {
        kind: 'rejected',
        code: 'account_not_found',
      };
      return;
    }
    const providerId = readGoogleProviderId(txApp, userId);
    if (providerId === undefined) {
      deletion = {
        kind: 'rejected',
        code: 'account_identity_missing',
      };
      return;
    }
    saveDeletedIdentity(tx, {
      provider: GOOGLE_PROVIDER,
      identityDigest: identityDigestOf(
        runtime.security,
        {
          provider: GOOGLE_PROVIDER,
          providerId,
        },
        keys.current,
      ),
      keyId: keyIdOf(runtime.security, keys.current),
    });
    // 종속 기록과 외부 인증 연결은 PocketBase cascade 가 같은 트랜잭션에서 지운다.
    deleteUser(tx, user);
    deletion = { kind: 'deleted' };
  });
  return requireDefined(deletion, 'Account deletion transaction did not decide', userId);
}

// 트랜잭션은 e.next() 를 함께 묶는 훅이 연다. 확인과 가입이 한 트랜잭션이어야 삭제와 끼어들지 않는다.
export function checkRejoin(
  runtime: CheckRuntime,
  tx: JsvmContext,
  keys: RejoinBlockKeys,
  identity: AccountIdentity,
): RejoinCheck {
  if (hasUnknownKeys(runtime, tx, keys)) {
    return {
      kind: 'rejected',
      code: 'rejoin_block_unavailable',
    };
  }
  if (identity.providerId === '') {
    return {
      kind: 'rejected',
      code: 'account_identity_missing',
    };
  }
  const digests = [keys.current, ...keys.retired].map((key) =>
    identityDigestOf(runtime.security, identity, key),
  );
  if (isIdentityBlocked(tx, identity.provider, digests)) {
    return {
      kind: 'rejected',
      code: 'account_rejoin_blocked',
    };
  }
  return { kind: 'allowed' };
}
