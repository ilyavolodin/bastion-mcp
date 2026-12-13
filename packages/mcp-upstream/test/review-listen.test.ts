/** A join or a subscription is only done once the upstream stream it needs is open (6.6). */
import { describe, expect, it } from 'vitest';
import { ListenManager, type ListenManagerDeps } from '../src/listen/manager';

const args = (installationId: string) =>
  ({
    installation: { installationId },
    principal: { userId: 'u1' },
    credential: { credentialHash: 'h' },
  }) as never;

const setup = () => {
  const values = new Map<string, string>();
  const opened: { filter: { resourceSubscriptions?: string[] }; closed: boolean }[] = [];
  const pending: (() => void)[] = [];
  const renewed: string[] = [];
  const session = {
    listen: (filter: { resourceSubscriptions?: string[] }) =>
      new Promise((resolve) => {
        const stream = { filter, closed: false };
        opened.push(stream);
        pending.push(() =>
          resolve({
            close: async () => {
              stream.closed = true;
            },
            closed: new Promise(() => {}),
          }),
        );
      }),
  };
  const manager = new ListenManager({
    service: { pooledSession: async () => session },
    registry: { workerId: 'w1', lookup: async () => null },
    redis: {
      incr: async (k: string) => {
        values.set(k, String(Number(values.get(k) ?? 0) + 1));
        return Number(values.get(k));
      },
      get: async (k: string) => values.get(k) ?? null,
      set: async (k: string, v: string, ...flags: unknown[]) => {
        if (flags.includes('NX') && values.has(k)) return null;
        values.set(k, v);
        return 'OK';
      },
      eval: async (_script: string, _keys: number, key: string) => {
        renewed.push(key);
        return 1;
      },
    },
  } as unknown as ListenManagerDeps);
  const settle = () => new Promise((r) => setTimeout(r, 10));
  /** Answers every upstream listen, including those the answers lead to. */
  const answer = async () => {
    while (pending.length > 0) {
      pending.shift()?.();
      await settle();
    }
  };
  return { manager, opened, renewed, settle, answer };
};

describe('6.6 the upstream listen stream', () => {
  it('is waited for by every join that needs it, and opened once', async () => {
    const { manager, opened, settle, answer } = setup();
    let done = 0;
    const joins = [args('a'), args('a')].map((a) => manager.join(a).then(() => done++));
    await settle();
    expect(done).toBe(0);
    await answer();
    await Promise.all(joins);
    expect(opened).toHaveLength(1);
    await manager.close();
  });

  it('a join of one installation does not wait for the stream of another', async () => {
    const { manager, opened, settle, answer } = setup();
    const slow = manager.join(args('a'));
    await settle();
    const other = manager.join(args('b'));
    await settle();
    expect(opened).toHaveLength(2);
    await answer();
    await Promise.all([slow, other]);
    await manager.close();
  });

  it('keeps its lease while the upstream is slow to answer, and renews the others too', async () => {
    const { manager, renewed, settle, answer } = setup();
    const joins = [manager.join(args('a'))];
    await settle();
    joins.push(manager.join(args('b')));
    await settle();
    renewed.length = 0;
    const ticked = manager.tick();
    await settle();
    expect(renewed.filter((k) => k.includes('ulisten:'))).toHaveLength(2);
    await answer();
    await Promise.all([ticked, ...joins]);
    await manager.close();
  });

  it('closes a stream that only opens after the manager has shut down', async () => {
    const { manager, opened, settle, answer } = setup();
    const joined = manager.join(args('a'));
    await settle();
    await manager.close();
    await answer();
    await joined;
    expect(opened.map((s) => s.closed)).toEqual([true]);
  });

  it('a subscription made while the stream is opening ends with one stream that watches it', async () => {
    const { manager, opened, settle, answer } = setup();
    const joined = manager.join(args('a'));
    await settle();
    let watching = false;
    const subscribed = manager
      .subscribeResource({ ...(args('a') as object), downstreamUri: 'test://x' } as never)
      .then(() => {
        watching = true;
      });
    await settle();
    expect(watching).toBe(false);
    await answer();
    await Promise.all([joined, subscribed]);
    const live = opened.filter((s) => !s.closed);
    expect(live.map((s) => s.filter.resourceSubscriptions)).toEqual([['test://x']]);
    await manager.close();
  });
});
