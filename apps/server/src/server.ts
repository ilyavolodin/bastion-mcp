/**
 * The composition root (4.1, 4.2, 5.2): builds the infrastructure, the identity services, and then the route groups
 * and background loops that `BASTION_ROLE` selects:
 *
 *   worker  MCP routes, internal RPC listener, egress proxy, sandbox driver, worker registry
 *   ui      API, authorization server, interaction pages, IdP login, connect, SCIM, subregistry, plugins, SPA,
 *           health, leader-elected scheduler
 *   all     both on one port
 */
import { registerApi } from '@bastion-mcp/api';
import { type BastionConfig, errorMessage } from '@bastion-mcp/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { buildApiDeps } from './adapters/api';
import { createAuthServices, createInstallationLookup } from './adapters/auth';
import { watchConfig } from './adapters/config-watch';
import { createCatalogInstallPort } from './adapters/downstream/catalog-install';
import { createSkillsProvider } from './adapters/downstream/skills';
import { createGuardService } from './adapters/guards';
import { createLimitService } from './adapters/limits';
import { createPluginServices } from './adapters/plugin-services';
import { createPolicyService } from './adapters/policy';
import { createPinReverifier } from './adapters/reverify-pins';
import { createUpstreamAccess } from './adapters/upstream-access';
import { createMaintenance, registerMaintenanceGate } from './backup/maintenance';
import { bootstrapAdminUser } from './boot/bootstrap-admin';
import { keyStoreOf } from './boot/key-store';
import { migrate } from './boot/migrate';
import { assertMigrationsCurrent, PendingMigrationsError } from './boot/preflight';
import { seedDefaults } from './boot/seed';
import { isProduction, loadServerConfig, type ServerOptions } from './config';
import type { AuthServices, WorkerServices } from './contracts';
import { createHealthRegistry, registerHealthRoutes } from './http/health';
import { registerSecurityHeaders, registerSpa } from './http/shell';
import { trustedProxies } from './http/trust-proxy';
import { registerAuthRoutes } from './http/ui';
import { registerPluginRoutes } from './http/ui/plugins';
import { registerSubregistryRoutes } from './http/ui/registry';
import { createInfra, type Infra } from './infra';
import { pollUntil } from './poll';
import { createWorker } from './roles/worker';
import { createScheduler } from './scheduler';
import { collectOrphanSandboxes } from './scheduler/tasks/sandbox-gc';
import { autoInstallTriggers } from './scheduler/triggers';
import {
  BODY_LIMIT_BYTES,
  DRAIN_GRACE_MS,
  KEYS_POLL_MS,
  KEYS_WAIT_MS,
  SANDBOX_GC_MS,
} from './timing';

export type RunningServer = {
  config: BastionConfig;
  infra: Infra;
  app: FastifyInstance;
  auth: AuthServices;
  worker: WorkerServices | undefined;
  scheduler: ReturnType<typeof createScheduler> | undefined;
  /** Port the HTTP listener bound to. */
  port: number;
  /** Graceful shutdown (21.2). Idempotent. */
  stop(): Promise<void>;
};

/** Waits until the ui role has created the signing and state keys (a worker may start first). */
const waitForKeys = async (infra: Infra, timeoutMs = KEYS_WAIT_MS): Promise<void> => {
  const found = await pollUntil(
    async () =>
      (
        await keyStoreOf(infra)
          .listStateKeys()
          .catch(() => [])
      ).length > 0,
    Boolean,
    { timeoutMs, intervalMs: KEYS_POLL_MS, clock: infra.clock },
  );
  if (!found) throw new Error('state keys do not exist yet: start the ui role once');
};

export const startServer = async (
  env: Record<string, string | undefined> = process.env,
  options: ServerOptions = {},
): Promise<RunningServer> => {
  const config = loadServerConfig(env);
  const infra = createInfra(config, options, env);
  const { logger } = infra;
  // What has been opened so far: a shutdown and a startup that fails halfway release the same things.
  let auth: AuthServices | undefined;
  let app: FastifyInstance | undefined;
  let worker: WorkerServices | undefined;
  let scheduler: ReturnType<typeof createScheduler> | undefined;
  let stopPolicyWatch = (): void => undefined;
  let stopLimitWatch = (): void => undefined;
  let stopTriggers = (): void => undefined;
  let sandboxSweep: NodeJS.Timeout | undefined;
  const closers: (() => Promise<void>)[] = [];
  const release = async (): Promise<void> => {
    // ui: stop the scheduler (releases the leader lock), then close the server; worker: drain (21.2).
    await scheduler?.stop().catch(() => undefined);
    clearInterval(sandboxSweep);
    await worker?.stop(DRAIN_GRACE_MS).catch(() => undefined);
    stopTriggers();
    stopPolicyWatch();
    stopLimitWatch();
    await app?.close().catch(() => undefined);
    for (const close of closers) await close().catch(() => undefined);
    await auth?.close().catch(() => undefined);
    await infra.close();
  };
  try {
    // Migrations: refuse to boot against pending ones in production; elsewhere apply them for convenience.
    if (!options.skipMigrationCheck) {
      try {
        await assertMigrationsCurrent(config.databaseUrl);
      } catch (error) {
        if (!(error instanceof PendingMigrationsError)) throw error;
        // Production refuses to boot against pending migrations (20.1); elsewhere they are applied for convenience.
        if (isProduction(env)) throw error;
        logger.info({ pending: error.status.pending }, 'applying pending migrations');
        await migrate(config.databaseUrl);
      }
    }
    if (config.roles.ui) {
      await seedDefaults(infra);
      await bootstrapAdminUser(infra);
    } else {
      await waitForKeys(infra);
    }

    auth = await createAuthServices(infra);
    app = Fastify({
      logger: false,
      trustProxy: trustedProxies(config.trustedProxies),
      forceCloseConnections: true,
      bodyLimit: BODY_LIMIT_BYTES,
    });

    registerMaintenanceGate(app, createMaintenance(infra.redis));

    await registerSecurityHeaders(app, {
      publicUrl: config.publicUrl,
      extraOrigins: options.extraCorsOrigins,
    });

    const policy = createPolicyService(infra);
    const guards = createGuardService(infra);
    const limits = createLimitService(infra);
    // A process that hosts the worker lets `createWorker` ready and watch policy and limits (roles/worker.ts), once;
    // only a ui-only process does it here. Nothing is served before `worker.start()`, so no config event is missed.
    if (!config.roles.worker) {
      await policy.rebuild();
      stopPolicyWatch = policy.watch();
      stopLimitWatch = limits.watch();
    }

    if (config.roles.worker) {
      worker = await createWorker(infra, auth, {
        policy,
        guards,
        limits,
        skills: createSkillsProvider(infra),
        catalogInstall: createCatalogInstallPort(infra),
      });
      await worker.registerRoutes(app);
    }

    const installationLookup = createInstallationLookup(infra);
    const authServices = auth;
    if (config.roles.ui) {
      const api = await buildApiDeps(infra, auth, {
        worker,
        policy,
        guards,
        limits,
      });
      closers.push(() => api.close());
      await registerApi(app, api.deps);
      await registerAuthRoutes(app, { infra, auth });
      await registerSubregistryRoutes(app, { infra, auth });
      await registerPluginRoutes(app, { infra, auth });
      await registerSpa(app, {
        publicUrl: config.publicUrl,
        publicDir: options.publicDir ?? infra.env.publicDir,
      });
    }
    // `options.scheduler` overrides the role in either direction (tests).
    if (options.scheduler ?? config.roles.ui) {
      // Built once, on the first task that needs them.
      let services: ReturnType<typeof createPluginServices> | undefined;
      const plugins = () => {
        services ??= createPluginServices(infra);
        return services;
      };
      scheduler = createScheduler(infra, {
        driver: worker?.driver,
        onKeysRotated: () => authServices.refreshKeys(),
        pushMirror: (marketplaceId) => plugins().mirror.push(marketplaceId),
        publishMarketplace: (marketplaceId) => plugins().releaseService.publish(marketplaceId),
        reverifyPins: createPinReverifier(infra, createUpstreamAccess(infra, authServices, worker)),
        refreshUpstreamToken: async (principalId, installationId) => {
          const installation = await installationLookup.get(installationId);
          if (installation)
            await authServices.broker.refresh({ type: 'user', id: principalId }, installation);
        },
      });
    }

    registerHealthRoutes(app, createHealthRegistry({ infra, worker }));

    await worker?.start();
    await app.listen({ port: config.httpPort, host: options.listenHost ?? '0.0.0.0' });
    await scheduler?.start();
    if (scheduler) {
      const { enqueue } = scheduler;
      stopTriggers = watchConfig(
        infra,
        autoInstallTriggers(enqueue, (message) =>
          logger.warn({ err: message }, 'auto-install trigger failed'),
        ),
      );
    }
    // Split deployments (21.1): the ui role's scheduler has no driver, so each worker collects its own orphans.
    const driver = worker?.driver;
    if (driver && !config.roles.ui) {
      sandboxSweep = setInterval(() => {
        collectOrphanSandboxes(infra, driver, new Date(infra.clock.now())).catch((error: unknown) =>
          logger.warn({ err: errorMessage(error) }, 'sandbox garbage collection failed'),
        );
      }, SANDBOX_GC_MS);
      sandboxSweep.unref();
    }
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : config.httpPort;
    logger.info({ role: config.role, port }, 'bastion listening');

    let stopping: Promise<void> | undefined;
    const stop = (): Promise<void> => {
      stopping ??= (async () => {
        logger.info('shutting down');
        await release();
      })();
      return stopping;
    };
    return { config, infra, app, auth, worker, scheduler, port, stop };
  } catch (error) {
    await release().catch(() => undefined);
    throw error;
  }
};
