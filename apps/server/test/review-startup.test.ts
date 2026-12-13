/** Regression test for the combined code review (review-fixes.md), findings HIGH-31f and H2. */
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

const closed: string[] = [];
const closer = (name: string) => async () => {
  closed.push(name);
};
let httpPort = 0;
let roles = { ui: true, worker: true };
const collectGarbage = vi.fn(async (_known: { instances: Map<string, unknown> }) => []);

vi.mock('../src/config', () => ({
  isProduction: () => false,
  loadServerConfig: () => ({
    role: 'all',
    roles,
    httpPort,
    publicUrl: 'https://bastion.example',
    databaseUrl: 'postgres://unused',
  }),
}));
vi.mock('../src/infra', () => ({
  createInfra: () => ({
    logger: { info() {}, warn() {}, debug() {} },
    redis: { exists: async () => 1 },
    pubsub: { subscribe: () => () => {} },
    env: {},
    clock: { now: () => Date.now() },
    db: {
      prisma: {
        instance: { findMany: async () => [{ id: 'live', createdAt: new Date() }] },
        installation: { findMany: async () => [] },
      },
    },
    close: closer('infra'),
  }),
}));
vi.mock('../src/boot/key-store', () => ({
  keyStoreOf: () => ({ listStateKeys: async () => ['key'] }),
}));
vi.mock('../src/boot/seed', () => ({ seedDefaults: async () => {} }));
vi.mock('../src/boot/bootstrap-admin', () => ({ bootstrapAdminUser: async () => {} }));
vi.mock('../src/adapters/auth', () => ({
  createAuthServices: async () => ({ close: closer('auth') }),
  createInstallationLookup: () => ({}),
}));
vi.mock('../src/adapters/policy', () => ({ createPolicyService: () => ({}) }));
vi.mock('../src/adapters/guards', () => ({ createGuardService: () => ({}) }));
vi.mock('../src/adapters/limits', () => ({ createLimitService: () => ({}) }));
vi.mock('../src/adapters/downstream/skills', () => ({ createSkillsProvider: () => ({}) }));
vi.mock('../src/adapters/downstream/catalog-install', () => ({
  createCatalogInstallPort: () => ({}),
}));
vi.mock('../src/adapters/api', () => ({
  buildApiDeps: async () => ({ deps: {}, close: closer('api') }),
}));
vi.mock('../src/adapters/plugin-services', () => ({ createPluginServices: () => ({}) }));
vi.mock('../src/roles/worker', () => ({
  createWorker: async () => ({
    registerRoutes: async () => {},
    start: async () => {},
    stop: closer('worker'),
    driver: { collectGarbage },
  }),
}));
vi.mock('../src/scheduler', () => ({
  createScheduler: () => ({ start() {}, stop: closer('scheduler') }),
}));
vi.mock('@bastion-mcp/api', () => ({ registerApi: async () => {} }));
vi.mock('../src/backup/maintenance', () => ({
  createMaintenance: () => ({}),
  registerMaintenanceGate: () => {},
}));
vi.mock('../src/http/health', () => ({
  createHealthRegistry: () => ({}),
  registerHealthRoutes: () => {},
}));
vi.mock('../src/http/shell', () => ({
  registerSecurityHeaders: async () => {},
  registerSpa: async () => {},
}));
vi.mock('../src/http/ui', () => ({ registerAuthRoutes: async () => {} }));
vi.mock('../src/http/ui/plugins', () => ({ registerPluginRoutes: async () => {} }));
vi.mock('../src/http/ui/registry', () => ({ registerSubregistryRoutes: async () => {} }));

const { startServer } = await import('../src/server');

describe('HIGH-31f a startup that fails releases what it had opened', () => {
  it('closes the worker, API, scheduler and identity services, not only the infrastructure', async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    httpPort = (taken.address() as { port: number }).port;
    await expect(
      startServer({}, { skipMigrationCheck: true, listenHost: '127.0.0.1' }),
    ).rejects.toThrow(/EADDRINUSE/);
    taken.close();
    expect(closed).toEqual(expect.arrayContaining(['worker', 'api', 'scheduler', 'auth', 'infra']));
    expect(closed.at(-1)).toBe('infra');
  });
});

describe('H2 a worker-only process collects orphaned sandboxes itself', () => {
  it('runs the collection every five minutes, and not after shutdown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    roles = { ui: false, worker: true };
    httpPort = 0;
    const server = await startServer({}, { skipMigrationCheck: true, listenHost: '127.0.0.1' });
    try {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await vi.waitFor(() => expect(collectGarbage).toHaveBeenCalledTimes(1));
      expect([...(collectGarbage.mock.calls[0]?.[0].instances.keys() ?? [])]).toEqual(['live']);
    } finally {
      await server.stop();
    }
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(collectGarbage).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('MED-34 the scheduler option', () => {
  it('runs the scheduler in a role without the ui when asked to', async () => {
    roles = { ui: false, worker: true };
    httpPort = 0;
    const server = await startServer(
      {},
      { skipMigrationCheck: true, listenHost: '127.0.0.1', scheduler: true },
    );
    try {
      expect(server.scheduler).toBeDefined();
    } finally {
      await server.stop();
    }
  });
});
