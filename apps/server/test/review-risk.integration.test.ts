/** Regression test for the combined code review (review-fixes.md): MED-22 across replicas. */
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRiskStore } from '../src/adapters/guards';
import type { Infra } from '../src/infra';
import { createTestEnv, haveDocker, type TestEnv } from './helpers/env';

describe.skipIf(!haveDocker)('MED-22 the Redis risk store', () => {
  let env: TestEnv;
  const clients: Redis[] = [];
  beforeAll(async () => {
    env = await createTestEnv();
  });
  afterAll(async () => {
    await Promise.all(clients.map((c) => c.quit()));
  });

  const store = () => {
    const redis = new Redis(env.redisUrl);
    clients.push(redis);
    return createRiskStore({ redis } as unknown as Infra);
  };

  it('adds atomically from two replicas and decays by half every 30 minutes', async () => {
    const [a, b] = [store(), store()];
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).add?.('p', 'c', 1, 1_000)),
    );
    expect((await a.get('p', 'c'))?.score).toBe(20);
    const half = await a.add?.('p', 'c', 1, 1_000 + 30 * 60 * 1000);
    expect(half).toEqual({ score: 11, updatedAt: 1_801_000 });
  });
});
