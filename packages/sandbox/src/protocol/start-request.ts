import { z } from 'zod';

/** Request and event bodies of the runner HTTP API (8.3). */

export const bindRequestSchema = z.object({ token: z.string().min(16).max(512) });
export type BindRequest = z.infer<typeof bindRequestSchema>;

export const START_PHASES = ['installing', 'starting', 'ready', 'failed'] as const;
export type StartPhase = (typeof START_PHASES)[number];

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

/*
 * These reach installer command lines, `requirements.in` and file paths, so their shapes are closed: no leading
 * dash, no whitespace, no path or URL syntax.
 */
export const PACKAGE_NAMES = {
  npm: /^(@[A-Za-z0-9~-][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~][A-Za-z0-9._~-]*$/,
  pypi: /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/,
} as const;
const PACKAGE_VERSION = /^[A-Za-z0-9^~=<>*][A-Za-z0-9._+!^~=<>*-]*$/;
export const BIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

const startRequestShape = z.object({
  runtime: z.enum(['npm', 'pypi']),
  identifier: z.string().min(1).max(256),
  version: z.string().min(1).max(128).regex(PACKAGE_VERSION),
  bin: z.string().min(1).max(256).regex(BIN_NAME).optional(),
  lockfile: z
    .object({
      kind: z.enum(['npm-shrinkwrap', 'uv-requirements']),
      content: z.string(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .optional(),
  /**
   * One-off lockfile capture (8.7): resolve the dependency tree with `npm install --package-lock-only` or
   * `uv pip compile --generate-hashes`, answer with the lockfile in the `ready` event and start nothing.
   */
  captureLockfile: z.boolean().default(false),
  allowInstallScripts: z.boolean().default(false),
  args: z.array(z.string()).default([]),
  env: z.record(envName, z.string()).default({}),
  registry: z
    .object({ npm: z.string().url().optional(), pypi: z.string().url().optional() })
    .default({}),
  egress: z.object({ proxyUrl: z.string().url() }),
});
export const startRequestSchema = startRequestShape.refine(
  (r) => PACKAGE_NAMES[r.runtime].test(r.identifier),
  { path: ['identifier'], message: 'not a package name of this runtime' },
);
export type StartRequest = z.infer<typeof startRequestSchema>;
export type StartRequestInput = z.input<typeof startRequestSchema>;

export const startEventSchema = z.object({
  phase: z.enum(START_PHASES),
  detail: z.string(),
  elapsedMs: z.number().nonnegative(),
  /** Only on the `ready` event of a `captureLockfile` start. */
  lockfile: z
    .object({ kind: z.enum(['npm-shrinkwrap', 'uv-requirements']), content: z.string() })
    .optional(),
});
export type StartEvent = z.infer<typeof startEventSchema>;

export const healthResponseSchema = z.object({ state: z.enum(['unbound', 'bound', 'running']) });
export type RunnerStateName = z.infer<typeof healthResponseSchema>['state'];
