import PocketBase, { ClientResponseError } from 'pocketbase';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendFeedback } from '../../src/backend/feedback.js';
import type { FeedbackSubmission } from '../../src/data/feedback.js';

const SUBMISSION: FeedbackSubmission = {
  kind: 'bug',
  body: 'HARD 난이도에서 롱노트가 끊겨 보입니다',
  appVersion: '0.1.0-beta.1',
  renderer: 'webgl',
};

type FetchCall = [input: string, init?: RequestInit];

function stubFetch(response: (...args: FetchCall) => Promise<Response>) {
  const fetchMock = vi.fn<(...args: FetchCall) => Promise<Response>>(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sendFeedback', () => {
  it('posts the submission to the feedback route', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(new Response(null, { status: 204 })));

    await sendFeedback(new PocketBase('http://pb.test'), SUBMISSION);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(new URL(String(input)).pathname).toBe('/api/dazbeat/feedback');
    expect(init?.method).toBe('POST');
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    expect(body).toEqual(SUBMISSION);
  });

  it('rejects with the SDK error when the server refuses', async () => {
    stubFetch(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            status: 429,
            message: 'Too Many Requests.',
          }),
          { status: 429 },
        ),
      ),
    );

    await expect(sendFeedback(new PocketBase('http://pb.test'), SUBMISSION)).rejects.toBeInstanceOf(
      ClientResponseError,
    );
  });
});
