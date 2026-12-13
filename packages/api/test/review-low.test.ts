/** Regression tests for the combined code review (review-fixes.md): L2. */
import { describe, expect, it } from 'vitest';
import { listReleases } from '../src/services/marketplaces';

describe('L2 release listing', () => {
  it('does not reorder the list the repository gave', async () => {
    const stored = [{ seq: 1 }, { seq: 2 }];
    const deps = {
      plugins: {
        marketplaces: { getById: async () => ({ id: 'm', promotedRelease: null }) },
        releases: { list: async () => stored },
      },
    };
    const page = await listReleases({ deps } as never, 'm', { limit: 10 });
    expect(page.items.map((r) => (r as { seq: number }).seq)).toEqual([2, 1]);
    expect(stored.map((r) => r.seq)).toEqual([1, 2]);
  });
});
