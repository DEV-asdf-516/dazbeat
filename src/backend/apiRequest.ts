import type PocketBase from 'pocketbase';
import type { SendOptions } from 'pocketbase';
import type { z } from 'zod';
import { parseOrThrow } from '../data/parseIssue.js';

export async function sendApiRequest<T>(
  pb: PocketBase,
  path: string,
  options: SendOptions,
  schema: z.ZodType<T>,
  toError: (error: unknown) => unknown,
): Promise<T> {
  let response: unknown;
  try {
    response = await pb.send(path, options);
  } catch (error) {
    throw toError(error);
  }
  return parseOrThrow(schema, response, 'response', `response from ${path}`);
}
