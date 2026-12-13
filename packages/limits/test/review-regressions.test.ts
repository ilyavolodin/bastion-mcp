/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import { describe, expect, it, vi } from 'vitest';
import { type Admission, type Limiter, LimiterBackendError, type OperationContext } from '../src';
import { EngineLimiter } from '../src/engine';
import { MemoryBackend } from '../src/memory-backend';
import { periodWindow } from '../src/period';
import { ResilientLimiter } from '../src/resilient';
import { parseRule } from '../src/rules';

const op: OperationContext = { principal: { orgId: 'o', userId: 'u1' }, method: 'tools/call' };

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('HIGH-29 an admission that arrives after the timeout', () => {
  const setup = () => {
    const late = deferred<Admission>();
    const primary: Limiter = {
      check: () => late.promise,
      readUsage: async () => {
        throw new Error('unused');
      },
    };
    const limiter = new ResilientLimiter(primary, { expectedWorkers: 1, redisTimeoutMs: 2 });
    return { late, limiter };
  };

  it('gives back its lease and its charge, once', async () => {
    const { late, limiter } = setup();
    await limiter.check(op, [], 'r1');
    const release = vi.fn(async () => {});
    const refund = vi.fn(async () => {});
    late.resolve({ meta: undefined, warnings: [], release, refund });
    await vi.waitFor(() => expect(refund).toHaveBeenCalledTimes(1));
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('may fail without going unhandled', async () => {
    const { late, limiter } = setup();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    await limiter.check(op, [], 'r1');
    late.reject(new LimiterBackendError('too late'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('MED-41 the in-memory fallback', () => {
  const clock = { now: () => new Date('2026-10-01T12:00:00Z') };
  const quota = parseRule({
    id: 'q',
    name: 'q',
    subject: 'user',
    kind: 'quota',
    params: { points: 100, period: 'day' },
  });
  const op = { principal: { orgId: 'o1', userId: 'u1' }, method: 'tools/call', toolName: 't' };

  it('does not warn about a low quota just because it holds a share of it', async () => {
    const limiter = new EngineLimiter(new MemoryBackend(10), { clock });
    const result = await limiter.check(op as never, [quota], 'r1');
    expect(result.meta).toBeUndefined();
  });

  it('treats no expected workers as one', () => {
    expect(new MemoryBackend(0).scale(100)).toBe(100);
    expect(new MemoryBackend(-2).scale(100)).toBe(100);
  });

  it('drops the leases of subjects that never came back', async () => {
    const backend = new MemoryBackend(1);
    const rule = parseRule({
      id: 'c',
      name: 'c',
      subject: 'user',
      kind: 'concurrency',
      params: { max: 5, leaseSeconds: 10 },
    }) as never;
    await backend.acquire(rule, 'gone', 'm1', new Date(0));
    await backend.acquire(rule, 'here', 'm2', new Date(120_000));
    expect((backend as unknown as { leases: Map<string, unknown> }).leases.size).toBe(1);
  });
});

describe('M12 a monthly quota in the fallback', () => {
  it('is not forgotten before the month ends', async () => {
    vi.useFakeTimers({ now: new Date('2026-10-01T12:00:00Z') });
    try {
      const rule = parseRule({
        id: 'm',
        name: 'm',
        subject: 'user',
        kind: 'quota',
        params: { points: 100, period: 'month' },
      }) as never;
      const backend = new MemoryBackend(1);
      const now = () => new Date(Date.now());
      const window = periodWindow('month', now(), 'UTC');
      await backend.consumeQuota(rule, 'u1', 7, window);
      await vi.advanceTimersByTimeAsync(27 * 86_400_000);
      expect((await backend.usage(rule, 'u1', now(), 'UTC')).consumed).toBe(7);
      // Past the window the counter is dropped.
      await vi.advanceTimersByTimeAsync(10 * 86_400_000);
      await backend.consumeQuota(rule, 'u1', 1, periodWindow('month', now(), 'UTC'));
      expect((backend as unknown as { quotaExpiry: Map<string, unknown> }).quotaExpiry.size).toBe(
        1,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
