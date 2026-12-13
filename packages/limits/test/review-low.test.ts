/** Regression tests for the combined code review (review-fixes.md): LOW-07 and LOW-10. */
import { startRedis } from '@bastion-mcp/testkit';
import { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { type Limiter, LimiterBackendError } from '../src';
import { ACQUIRE_LUA } from '../src/acquire-script';
import { ResilientLimiter } from '../src/resilient';
import { parseRule } from '../src/rules';

const compiled = vi.hoisted(() => [] as string[]);
vi.mock('picomatch', async (original) => {
  const real = (await original<{ default: (...args: unknown[]) => unknown }>()).default;
  return {
    default: (glob: string, ...rest: unknown[]) => {
      compiled.push(glob);
      return real(glob, ...rest);
    },
  };
});

const base = {
  id: 'r',
  name: 'R',
  subject: 'user',
  kind: 'concurrency',
  params: { max: 2, leaseSeconds: 900 },
};
const rule = parseRule(base);

describe('LOW-07 usage during an outage', () => {
  const outage = async (readUsage: Limiter['readUsage']) => {
    const primary: Limiter = {
      check: async () => {
        throw new LimiterBackendError('down');
      },
      readUsage,
    };
    const limiter = new ResilientLimiter(primary, { expectedWorkers: 1, redisTimeoutMs: 20 });
    return limiter;
  };

  it('answers from the local limiter when the store fails', async () => {
    const limiter = await outage(async () => {
      throw new LimiterBackendError('down');
    });
    await expect(limiter.readUsage(rule, 'u')).resolves.toMatchObject({ consumed: 0 });
    expect(limiter.degraded).toBe(true);
  });

  it('does not wait for a store that never answers', async () => {
    const limiter = await outage(() => new Promise(() => undefined));
    await expect(limiter.readUsage(rule, 'u')).resolves.toMatchObject({ consumed: 0 });
  }, 2000);
});

describe('LOW-07 the lease key', () => {
  it('is not shortened by a worker whose clock is behind', async () => {
    const server = await startRedis();
    const client = new Redis(server.url);
    try {
      const now = Date.now();
      await client.eval(ACQUIRE_LUA, 1, 'k', now, now + 900_000, 5, 'a');
      await client.eval(ACQUIRE_LUA, 1, 'k', now, now + 60_000, 5, 'b');
      expect(await client.pttl('k')).toBeGreaterThan(600_000);
    } finally {
      client.disconnect();
      await server.stop();
    }
  }, 120_000);
});

describe('LOW-10 compiled patterns', () => {
  it('are not kept without limit', async () => {
    const { matchRule } = await import('../src/match');
    const ask = (tool: string) =>
      matchRule(parseRule({ ...base, scope: { tool } }), {
        principal: { orgId: 'o', userId: 'u' },
        method: 'tools/call',
        toolName: 'x',
      });
    ask('first*');
    for (let i = 0; i < 1100; i++) ask(`other-${i}*`);
    compiled.length = 0;
    ask('first*');
    expect(compiled).toEqual(['first*']);
  });
});
