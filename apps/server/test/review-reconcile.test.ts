/** Regression test for the combined code review (review-fixes.md), finding H4. */
import { describe, expect, it, vi } from 'vitest';
import { CRON, TASKS } from '../src/scheduler/tasks';

describe('H4 releases that could not be cut are cut later, with no further edit', () => {
  it('runs every minute, retries after a failure and pushes the mirror', async () => {
    expect(CRON).toContainEqual({ schedule: '* * * * *', task: 'marketplaces:reconcile' });
    const publishMarketplace = vi
      .fn()
      .mockRejectedValueOnce(new Error('insert failed'))
      .mockResolvedValue({ created: true });
    const enqueue = vi.fn(async () => {});
    const findMany = vi.fn(async () => [{ id: 'm1' }]);
    const ctx = {
      infra: { db: { prisma: { marketplace: { findMany } } }, logger: { warn() {} } },
      deps: { publishMarketplace },
      now: () => new Date(),
      enqueue,
    } as never;
    const reconcile = TASKS['marketplaces:reconcile'];
    await expect(reconcile(ctx, undefined as never)).resolves.toMatchObject({ failed: 1 });
    expect(enqueue).not.toHaveBeenCalled();
    await expect(reconcile(ctx, undefined as never)).resolves.toMatchObject({ released: 1 });
    expect(enqueue).toHaveBeenCalledWith('mirror:push', { marketplaceId: 'm1' });
    // An empty marketplace that never had a release is left alone.
    expect(findMany.mock.calls[0]).toEqual([
      expect.objectContaining({
        where: { OR: [{ marketplaceItems: { some: {} } }, { marketplaceReleases: { some: {} } }] },
      }),
    ]);
  });
});
