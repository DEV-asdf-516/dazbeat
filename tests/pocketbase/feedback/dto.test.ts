import { describe, expect, it } from 'vitest';
import { parseFeedbackRequest } from '../../../pocketbase/lib/feedback/dto.js';

const VALID_REQUEST = {
  kind: 'bug',
  body: '  HARD 난이도에서 롱노트가 끊겨 보입니다\n',
  appVersion: '0.1.0-beta.1',
  renderer: 'webgl',
};

describe('parseFeedbackRequest', () => {
  it('returns the submission with the body as sent', () => {
    expect(parseFeedbackRequest(VALID_REQUEST)).toEqual(VALID_REQUEST);
  });

  it.each([
    ['a 1000 character body', { body: '가'.repeat(1000) }],
    ['a 1000 code point body of emoji', { body: '🌟'.repeat(1000) }],
    ['a 40 character version', { appVersion: 'v'.repeat(40) }],
    [
      'the improvement kind on canvas',
      {
        kind: 'improvement',
        renderer: 'canvas',
      },
    ],
    ['the other kind', { kind: 'other' }],
  ])('accepts %s', (_case, change) => {
    const request = {
      ...VALID_REQUEST,
      ...change,
    };
    expect(parseFeedbackRequest(request)).toEqual(request);
  });

  it.each([
    ['a non-object body', 'feedback'],
    ['a null body', null],
    [
      'an unknown kind',
      {
        ...VALID_REQUEST,
        kind: 'praise',
      },
    ],
    [
      'a missing kind',
      {
        ...VALID_REQUEST,
        kind: undefined,
      },
    ],
    [
      'an unknown renderer',
      {
        ...VALID_REQUEST,
        renderer: 'webgpu',
      },
    ],
    [
      'an empty version',
      {
        ...VALID_REQUEST,
        appVersion: '',
      },
    ],
    [
      'a 41 character version',
      {
        ...VALID_REQUEST,
        appVersion: 'v'.repeat(41),
      },
    ],
    [
      'a non-string version',
      {
        ...VALID_REQUEST,
        appVersion: 1,
      },
    ],
  ])('rejects %s as an invalid request', (_case, body) => {
    expect(() => parseFeedbackRequest(body)).toThrow(
      expect.objectContaining({ code: 'feedback_request_invalid' }),
    );
  });

  it.each([
    ['a blank body', { body: ' \n\t ' }],
    ['an empty body', { body: '' }],
    ['a 1001 character body', { body: '가'.repeat(1001) }],
    ['a non-string body', { body: 42 }],
  ])('rejects %s as an invalid body', (_case, change) => {
    expect(() =>
      parseFeedbackRequest({
        ...VALID_REQUEST,
        ...change,
      }),
    ).toThrow(expect.objectContaining({ code: 'feedback_body_invalid' }));
  });
});
