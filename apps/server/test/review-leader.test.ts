/** Regression tests for the combined code review (review-fixes.md), findings HIGH-31g and H3. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Infra } from '../src/infra';

const db = vi.hoisted(() => ({
  clients: [] as { ended: boolean }[],
}));

vi.mock('pg', () => {
  class Client {
    ended = false;
    constructor() {
      db.clients.push(this);
    }
    on() {}
    removeAllListeners() {}
    async connect() {}
    async query() {
      return { rows: [{ locked: true, pid: 1 }] };
    }
    async end() {
      this.ended = true;
    }
  }
  class Pool {
    on() {}
    async end() {}
  }
  return { default: { Client, Pool } };
});

const graphile = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('graphile-worker', () => ({
  run: graphile.run,
  makeWorkerUtils: async () => ({ migrate: async () => {}, release: async () => {} }),
  Logger: class {},
}));

const { LeaderElection } = await import('../src/scheduler/leader');
const { createScheduler } = await import('../src/scheduler');

const infra = {
  config: { databaseUrl: 'postgres://x:y@localhost/z' },
  clock: { now: () => Date.now() },
  logger: { info() {}, warn() {}, debug() {}, error() {} },
} as unknown as Infra;

afterEach(() => {
  db.clients.length = 0;
  graphile.run.mockReset();
});

describe('HIGH-31g leadership is given up when starting the work fails', () => {
  it('does not stay leader after onGained throws', async () => {
    const onLost = vi.fn();
    const election = new LeaderElection({
      connectionString: 'postgres://x:y@localhost/z',
      retryMs: 60_000,
      keepaliveMs: 60_000,
      onGained: () => {
        throw new Error('migrations failed');
      },
      onLost,
    });
    election.start();
    await election.ready();
    expect(election.isLeader()).toBe(false);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(db.clients[0]?.ended).toBe(true);
    await election.stop();
  });
});

describe('H3 a dead job runner does not keep the leadership', () => {
  const runnerOf = (promise: Promise<void>) => ({ promise, kill: vi.fn(async () => {}) });
  const timing = { leaderRetryMs: 20, keepaliveMs: 60_000 };

  it('releases the lock and elects again when the runner fails', async () => {
    let fail!: (error: Error) => void;
    graphile.run
      .mockResolvedValueOnce(
        runnerOf(
          new Promise((_, reject) => {
            fail = reject;
          }),
        ),
      )
      .mockResolvedValue(runnerOf(new Promise(() => {})));
    const scheduler = createScheduler(infra, { timing, cron: false });
    scheduler.start();
    await scheduler.ready();
    fail(new Error('runner crashed'));
    await vi.waitFor(() => expect(graphile.run).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(db.clients[0]?.ended).toBe(true);
    await scheduler.stop();
  });

  it('kills a runner that arrives after the leadership is gone', async () => {
    let start!: (runner: unknown) => void;
    graphile.run.mockReturnValue(
      new Promise((resolve) => {
        start = resolve;
      }),
    );
    const scheduler = createScheduler(infra, { timing, cron: false });
    scheduler.start();
    await vi.waitFor(() => expect(graphile.run).toHaveBeenCalled());
    const stopped = scheduler.stop();
    const late = runnerOf(new Promise(() => {}));
    await stopped;
    start(late);
    await vi.waitFor(() => expect(late.kill).toHaveBeenCalled(), { timeout: 2000 });
  });
});
