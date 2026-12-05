import type PocketBase from 'pocketbase';
import { z } from 'zod';
import type { FeedbackSubmission } from '../data/feedback.js';
import { sendApiRequest } from './apiRequest.js';

const FEEDBACK_PATH = '/api/dazbeat/feedback';

export async function sendFeedback(pb: PocketBase, submission: FeedbackSubmission): Promise<void> {
  await sendApiRequest(
    pb,
    FEEDBACK_PATH,
    {
      method: 'POST',
      body: submission,
      requestKey: null,
    },
    z.unknown(),
    (error) => error,
  );
}
