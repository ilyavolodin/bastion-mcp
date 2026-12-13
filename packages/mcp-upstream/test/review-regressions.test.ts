/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import { redisKeys } from '@bastion-mcp/core';
import { describe, expect, it, vi } from 'vitest';
import { EraCache } from '../src/connectors/era-cache';
import { SdkUpstreamSession } from '../src/connectors/session';
import type { UpstreamConnector } from '../src/connectors/types';
import type { InstanceManagerDeps } from '../src/instances/manager';
import { ListCache } from '../src/lists/cache';
import { readAllPages } from '../src/lists/source';
import { LeaseManager } from '../src/ownership/lease';
import { WorkerRegistry } from '../src/ownership/registry';
import { RemotePool } from '../src/service/pool';
import { FakeRedis } from './helpers/fake-redis';
import {
  credential,
  installationOf,
  packageSpec,
  principal,
  remoteSpec,
  sleep,
} from './helpers/fixtures';
import { ensureArgs, makeWorker, newShared } from './helpers/harness';

const session = (extensions: { block?: string[] }) => {
  const request = vi.fn(async () => ({ content: [] }));
  // Everything the session wires up on the SDK client is a no-op here; only `request` matters.
  const client = new Proxy({ request } as Record<string, unknown>, {
    get: (target, key) => target[key as string] ?? (() => undefined),
  });
  const spec = { type: 'remote', transport: 'streamable-http', url: 'https://x.example/mcp' };
  const upstream = new SdkUpstreamSession({
    client: client as never,
    transport: {} as never,
    installation: installationOf({ ...spec, auth: { mode: 'none' } } as never, { extensions }),
    era: 'modern',
  });
  const options = {
    ctx: { signal: new AbortController().signal, trace: {}, clientCapabilities: {}, principal },
  } as never;
  return { upstream, request, options };
};

describe('HIGH-27 the Tasks extension on tools/call', () => {
  it('refuses a task-augmented call to an installation that blocks Tasks', async () => {
    const { upstream, request, options } = session({ block: ['io.modelcontextprotocol/tasks'] });
    await expect(upstream.callTool({ name: 't', task: {} }, options)).rejects.toThrow(
      /extension not allowed/,
    );
    expect(request).not.toHaveBeenCalled();
  });

  it('still allows a plain call there', async () => {
    const { upstream, options } = session({ block: ['io.modelcontextprotocol/tasks'] });
    await expect(upstream.callTool({ name: 't' }, options)).resolves.toMatchObject({
      kind: 'complete',
    });
  });
});

const started = async (workerOptions: Partial<InstanceManagerDeps> = {}) => {
  const shared = newShared();
  const w = makeWorker(shared, 'w1', workerOptions);
  const installation = installationOf(packageSpec());
  const args = await ensureArgs(w.manager, installation);
  const stop = async () => {
    await w.manager.closeConnections();
    shared.driver.killAll();
  };
  return { shared, w, args, stop };
};

describe('MED-26 instance lifecycle', () => {
  it('wakes whoever waits for an instance that was dropped', async () => {
    const { w, args, stop } = await started();
    const ensured = await w.manager.ensure(args);
    if (ensured.kind !== 'local') throw new Error('expected a local instance');
    ensured.live.inflight = 1;
    let woken = false;
    void (w.manager as unknown as { drained(live: unknown): Promise<void> })
      .drained(ensured.live)
      .then(() => {
        woken = true;
      });
    await w.manager.dropLocal(ensured.live.id);
    await sleep(10);
    expect(woken).toBe(true);
    await stop();
  });

  it('stops waiting for another start when the caller gives up', async () => {
    const { shared, w, args, stop } = await started();
    await shared.redis.set(redisKeys.start(args.record.id), 'other', 'EX', 60);
    const abort = new AbortController();
    setTimeout(() => abort.abort(new Error('gave up')), 50);
    const outcome = await Promise.race([
      w.manager.ensure({ ...args, signal: abort.signal }).then(
        () => 'started',
        (e: Error) => e.message,
      ),
      sleep(2000).then(() => 'still waiting'),
    ]);
    expect(outcome).toBe('gave up');
    await shared.redis.del(redisKeys.start(args.record.id));
    await stop();
  });

  it('lets a second caller succeed when the first one gives up', async () => {
    const { w, args, stop } = await started();
    const abort = new AbortController();
    const first = w.manager.ensure({ ...args, signal: abort.signal }).catch((e: unknown) => e);
    const second = w.manager.ensure(args);
    abort.abort(new Error('gave up'));
    await expect(second).resolves.toMatchObject({ kind: 'local' });
    expect(await first).toBeInstanceOf(Error);
    await stop();
  });

  it('counts a stopped instance out of the active gauge', async () => {
    const record = vi.fn();
    const { w, args, stop } = await started({
      metrics: new Proxy(
        { instancesActive: { record } },
        {
          get: (target, key) =>
            (target as Record<string, unknown>)[key as string] ?? { add() {}, record() {} },
        },
      ) as never,
    });
    await w.manager.ensure(args);
    await w.manager.stop(args.record.id, 'idle');
    expect(record.mock.calls.at(-1)?.[0]).toBe(0);
    await stop();
  });
});

describe('MED-27 the pool of modern remote sessions', () => {
  const setup = () => {
    const closed: number[] = [];
    let connects = 0;
    const connector: UpstreamConnector = {
      connect: async (ctx) => {
        connects += 1;
        const id = connects;
        await new Promise<void>((resolve, reject) => {
          setTimeout(resolve, 40);
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
        });
        return {
          era: 'modern',
          closed: false,
          onClose: () => {},
          close: async () => void closed.push(id),
        } as never;
      },
    };
    const pool = new RemotePool({ connector, eraCache: new EraCache(new FakeRedis()) });
    const installation = installationOf(remoteSpec('https://a.example/mcp'));
    const get = (signal: AbortSignal) => pool.get(installation, principal, credential, signal);
    return { pool, get, closed };
  };

  it('keeps nothing that finishes connecting after closeAll', async () => {
    const { pool, get, closed } = setup();
    const pending = get(new AbortController().signal).catch((e: unknown) => e);
    await sleep(5);
    await pool.closeAll();
    expect(await pending).toBeInstanceOf(Error);
    expect(pool.size).toBe(0);
    expect(closed).toEqual([1]);
  });

  it('does not fail a second caller because the first one gave up', async () => {
    const { pool, get } = setup();
    const abort = new AbortController();
    const first = get(abort.signal).catch((e: unknown) => e);
    const second = get(new AbortController().signal);
    abort.abort(new Error('gave up'));
    await expect(second).resolves.toMatchObject({ era: 'modern' });
    expect(await first).toBeInstanceOf(Error);
    await pool.closeAll();
  });
});

describe('MED-42 a repeating list cursor', () => {
  it('ends the listing', async () => {
    let calls = 0;
    const result = await readAllPages(async () => {
      calls += 1;
      return { tools: [{ name: `t${calls}` }], nextCursor: 'same' };
    }, 'tools');
    expect(calls).toBe(2);
    expect(result).toMatchObject({ truncated: true });
  });
});

describe('M2 the list cache', () => {
  const setup = () => {
    let now = 1_000;
    const redis = new FakeRedis();
    redis.now = () => now;
    const cache = () => new ListCache({ redis, clock: { now: () => now } });
    return {
      cache,
      advance: (ms: number) => {
        now += ms;
      },
    };
  };

  it('does not give an entry read from Redis a fresh lifetime', async () => {
    const { cache, advance } = setup();
    const reader = cache();
    await cache().put('i', 'c', 'tools/list', { items: [1], ttlMs: 100 });
    advance(99);
    expect(await reader.get('i', 'c', 'tools/list')).not.toBeNull();
    advance(51);
    expect(await reader.get('i', 'c', 'tools/list')).toBeNull();
  });

  it('can be invalidated by a worker that never wrote the entry', async () => {
    const { cache } = setup();
    await cache().put('i', 'c', 'tools/list', { items: [1] });
    await cache().invalidate('i');
    expect(await cache().get('i', 'c', 'tools/list')).toBeNull();
    const writer = cache();
    await writer.put('i', 'c', 'tools/list', { items: [2] });
    expect(await cache().get('i', 'c', 'tools/list')).toMatchObject({ items: [2] });
  });
});

describe('M8 lease renewal', () => {
  it('a late answer about an old lease does not drop the new one', async () => {
    const redis = new FakeRedis();
    const registry = new WorkerRegistry({
      redis,
      workerId: 'w1',
      address: 'a:1',
      role: 'worker',
      version: '1',
    });
    const leases = new LeaseManager({ redis, registry });
    const lost = vi.fn();
    const events = { attach: async () => {}, onLost: lost };
    await leases.acquire('i', events);
    const evaluate = redis.eval.bind(redis);
    let answer!: () => void;
    const held = new Promise<void>((r) => {
      answer = r;
    });
    redis.eval = (async () => {
      redis.eval = evaluate;
      await held;
      return 0;
    }) as typeof redis.eval;
    const renewal = leases.renewAll();
    await leases.release('i');
    await leases.acquire('i', events);
    answer();
    await renewal;
    expect(leases.isOwner('i')).toBe(true);
    expect(lost).not.toHaveBeenCalled();
    await leases.releaseAll();
  });
});
