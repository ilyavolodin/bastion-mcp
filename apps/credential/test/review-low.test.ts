/** Regression tests for the combined code review (review-fixes.md): LOW-16. */
import { describe, expect, it } from 'vitest';
import { pollForToken } from '../src/device-flow';

describe('LOW-16 device flow', () => {
  it('takes no token from a failed response', async () => {
    await expect(
      pollForToken(
        { token: 'https://b.test/token' } as never,
        { device_code: 'd', user_code: 'u', verification_uri: 'v', expires_in: 10 },
        {
          fetch: async () =>
            Response.json({ access_token: 'T', token_type: 'Bearer' }, { status: 500 }),
          sleep: async () => undefined,
          now: () => 0,
        },
      ),
    ).rejects.toThrow('unexpected token response');
  });
});
