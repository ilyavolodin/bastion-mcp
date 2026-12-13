/** Regression tests for the combined code review (review-fixes.md): M4 and M5. */
import { describe, expect, it, vi } from 'vitest';
import { createPinReverifier } from '../src/adapters/reverify-pins';
import { CRON, TASKS } from '../src/scheduler/tasks';
import { autoInstallTriggers } from '../src/scheduler/triggers';

describe('M4 scheduled pin re-verification', () => {
  const infraFor = (installation: Record<string, unknown> | null) =>
    ({
      db: {
        prisma: {
          installation: { findUnique: async () => installation },
          user: { findFirst: async () => ({ id: 'admin-1' }) },
          teamMembership: {
            findFirst: async ({ where }: { where: { teamId: string } }) =>
              where.teamId === 't1' ? { userId: 'member-1' } : null,
          },
        },
      },
    }) as never;
  const access = () => {
    const listFresh = vi.fn(async () => ({ status: 'ok' as const, items: {} as never }));
    return { listFresh };
  };

  it('lists a personal installation live, as its owner', async () => {
    const a = access();
    await createPinReverifier(
      infraFor({ ownerType: 'user', ownerId: 'u1', createdBy: 'u2' }),
      a,
    )('i1');
    expect(a.listFresh).toHaveBeenCalledWith('i1', 'u1');
  });

  it.each([
    [{ ownerType: 'team', ownerId: 't1' }, 'member-1'],
    [{ ownerType: 'team', ownerId: 'empty' }, 'admin-1'],
    [{ ownerType: 'org', ownerId: 'org' }, 'admin-1'],
  ])('lists a shared installation %j as %s', async (owner, principal) => {
    const a = access();
    await createPinReverifier(infraFor(owner), a)('i2');
    expect(a.listFresh).toHaveBeenCalledWith('i2', principal);
  });

  it('counts an upstream that could not be listed as a failure', async () => {
    const reverify = createPinReverifier(infraFor({ ownerType: 'user', ownerId: 'u1' }), {
      listFresh: async () => ({ status: 'degraded' as const, code: 'unavailable' }),
    });
    await expect(reverify('i1')).rejects.toThrow(/unavailable/);
  });
});

describe('M5 plugin sources and auto-install triggers', () => {
  it('syncs tracked plugin sources every hour', () => {
    expect('plugin-sources:sync' in TASKS).toBe(true);
    expect(CRON.find((c) => c.task === ('plugin-sources:sync' as never))?.schedule).toMatch(
      /^\d+ \* \* \* \*$/,
    );
  });

  it('queues auto-install for a changed user and a changed policy, once each', async () => {
    const enqueue = vi.fn(async () => undefined);
    const handle = autoInstallTriggers(enqueue);
    handle({ scope: 'user', id: '0190a0a0-0000-7000-8000-000000000001' });
    handle({ topic: 'auto_install' });
    handle({ scope: 'team', id: 'x' });
    expect(enqueue.mock.calls).toEqual([
      [
        'auto-install:user',
        { userId: '0190a0a0-0000-7000-8000-000000000001' },
        { jobKey: 'auto-install-user:0190a0a0-0000-7000-8000-000000000001' },
      ],
      ['auto-install:reconcile', {}, { jobKey: 'auto-install-reconcile' }],
    ]);
  });
});
