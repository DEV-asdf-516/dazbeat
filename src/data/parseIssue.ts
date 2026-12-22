import type { z } from 'zod';

export function formatPath(path: readonly PropertyKey[], rootName: string): string {
  return path.reduce<string>(
    (joined, key) => (typeof key === 'number' ? `${joined}[${key}]` : `${joined}.${String(key)}`),
    rootName,
  );
}

export interface ParseIssue {
  path: string;
  reason: string;
}

export function toParseIssue(error: z.ZodError, rootName: string): ParseIssue {
  const [issue] = error.issues;
  return {
    path: formatPath(issue?.path ?? [], rootName),
    reason: issue?.message ?? 'is invalid',
  };
}

export function parseOrThrow<T>(
  schema: z.ZodType<T>,
  input: unknown,
  rootName: string,
  subject: string,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const { path, reason } = toParseIssue(result.error, rootName);
    throw new Error(`Invalid ${subject}: ${path} ${reason}`);
  }
  return result.data;
}
