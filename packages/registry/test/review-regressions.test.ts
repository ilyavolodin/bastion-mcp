/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { describe, expect, it } from 'vitest';
import { createRegistryClient } from '../src/client';

describe('MED-36 an error answer is not left unread', () => {
  it('cancels the body of a non-OK response', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const client = createRegistryClient({
      baseUrl: 'https://registry.example',
      fetch: async () => new Response(body, { status: 500 }),
    });
    await expect(client.getVersions('a/b')).rejects.toThrow('HTTP 500');
    expect(cancelled).toBe(true);
  });
});
