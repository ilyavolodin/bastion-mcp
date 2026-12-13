import type { OutgoingHttpHeaders } from 'node:http';
import { AuthenticationError, InsufficientScopeError, type Principal } from '@bastion-mcp/auth';
import { MS, REDIS_CHANNELS, SECONDS } from '@bastion-mcp/core';
import type {
  ManagementAction,
  PolicyEngine,
  PrincipalData,
  ResourceData,
} from '@bastion-mcp/policy';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ConflictApiError, ForbiddenApiError } from '../errors';
import type { ApiDeps } from '../ports';
import { authenticate, toPolicyPrincipal } from './auth';
import { checkPrecondition, etagOf } from './conventions';
import { fingerprintOf, IdempotencyStore, validateKey } from './idempotency';
import { makeProblem, toProblem } from './problem';
import {
  type AuthzInput,
  type MutationTx,
  type RouteDefinition,
  RouteReply,
  type SseSource,
} from './route';
import { assertRouteDeclarations, ruleOf } from './route-table';

type RequestState = {
  principal: Principal;
  subject: PrincipalData;
  engine: PolicyEngine;
};

const states = new WeakMap<FastifyRequest, RequestState>();

const headerOf = (req: FastifyRequest, name: string): string | undefined => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** `/catalog/{id}` -> `/catalog/:id` (Fastify syntax); `{path}` params carry encoded slashes. */
const toFastifyUrl = (url: string): string => url.replace(/\{([^}]+)\}/g, ':$1');

const rawInput = (req: FastifyRequest, state: RequestState, deps: ApiDeps): AuthzInput => ({
  params: (req.params ?? {}) as Record<string, string>,
  query: (req.query ?? {}) as Record<string, string | undefined>,
  body: req.body,
  principal: state.principal,
  subject: state.subject,
  deps,
});

const decide = (
  engine: PolicyEngine,
  subject: PrincipalData,
  action: ManagementAction,
  resource: ResourceData,
): boolean => engine.authorize({ principal: subject, action, resource }).decision === 'allow';

/** Authorizes before any data is touched by the handler (10, 17.1). */
const authorizeRoute = async (
  def: RouteDefinition,
  input: AuthzInput,
  state: RequestState,
): Promise<void> => {
  if (def.authz.kind !== 'resource') return;
  const choice = await def.authz.select(input);
  const rule = ruleOf(choice.rule);
  // A rule the route does not declare (or the table does not know) is a programming error: nothing passes on it.
  if (!rule || !def.authz.rules.includes(choice.rule)) {
    throw new ForbiddenApiError('not allowed: the route chose an unknown authorization rule');
  }
  if (rule.action === null) return;
  if (!decide(state.engine, state.subject, rule.action, choice.resource)) {
    throw new ForbiddenApiError(`not allowed to ${rule.action}`, {
      action: rule.action,
      resource: choice.resource.type,
    });
  }
};

const isReply = (value: unknown): value is RouteReply<unknown> => value instanceof RouteReply;

const encodeSse = (event: { event: string; data: unknown; id?: string | undefined }): string =>
  `${event.id ? `id: ${event.id}\n` : ''}event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;

const sendProblem = (
  reply: FastifyReply,
  req: FastifyRequest,
  error: unknown,
  problem = toProblem(error, req.url.split('?')[0]),
): FastifyReply => {
  if (error instanceof AuthenticationError || error instanceof InsufficientScopeError) {
    reply.header('www-authenticate', error.wwwAuthenticate);
  }
  return reply.code(problem.status).type('application/problem+json').send(JSON.stringify(problem));
};

/** Installs the problem+json error and not-found handlers on the API scope (17.1). */
export const installProblemHandlers = (api: FastifyInstance): void => {
  api.setErrorHandler((error, req, reply) => {
    const problem = toProblem(error, req.url.split('?')[0]);
    if (problem.status >= 500) {
      req.log.error({ err: error }, 'unhandled error in the control-plane API');
    }
    return sendProblem(reply, req, error, problem);
  });
  api.setNotFoundHandler((req, reply) => {
    void reply
      .code(404)
      .type('application/problem+json')
      .send(
        JSON.stringify(
          makeProblem(404, 'not_found', 'route not found', {
            instance: req.url.split('?')[0] ?? '',
          }),
        ),
      );
  });
};

/** Registers route definitions on the API scope. */
export const registerRoutes = (
  api: FastifyInstance,
  deps: ApiDeps,
  routes: readonly RouteDefinition[],
): void => {
  assertRouteDeclarations(routes);
  const idempotency = new IdempotencyStore(deps.redis);

  for (const def of routes) {
    api.route({
      method: def.method,
      url: toFastifyUrl(def.url),
      ...(def.bodyLimit === undefined ? {} : { bodyLimit: def.bodyLimit }),
      schema: {
        tags: [def.tag],
        summary: def.summary,
        ...(def.schema.params ? { params: def.schema.params } : {}),
        ...(def.schema.query ? { querystring: def.schema.query } : {}),
        ...(def.schema.body ? { body: def.schema.body } : {}),
        ...(def.schema.response && !def.stream
          ? { response: { [def.status]: def.schema.response } }
          : {}),
        security: [{ bearer: [] }, { session: [] }],
        // Clients read this from the OpenAPI document: the call needs the row's ETag in `If-Match` (17.1).
        ...(def.version ? { 'x-requires-if-match': true } : {}),
      },
      preValidation: async (req) => {
        const principal = await authenticate(req, deps);
        const subject = toPolicyPrincipal(principal);
        const engine = await deps.policy.engine();
        const state: RequestState = { principal, subject, engine };
        states.set(req, state);
        await authorizeRoute(def, rawInput(req, state, deps), state);
      },
      handler: async (req, reply) => {
        const state = states.get(req);
        if (!state) throw new ForbiddenApiError('request was not authenticated');
        return run(def, deps, idempotency, state, req, reply);
      },
    });
  }
};

const run = async (
  def: RouteDefinition,
  deps: ApiDeps,
  idempotency: IdempotencyStore,
  state: RequestState,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> => {
  const abort = new AbortController();
  // The request stream closes as soon as its body is read; the response closes with the connection.
  reply.raw.on('close', () => {
    if (!reply.raw.writableEnded) abort.abort();
  });
  const base = {
    req,
    deps,
    principal: state.principal,
    subject: state.subject,
    engine: state.engine,
    params: req.params,
    query: req.query,
    body: req.body,
    signal: abort.signal,
    can: (action: ManagementAction, resource: ResourceData) =>
      decide(state.engine, state.subject, action, resource),
    authorize: (action: ManagementAction, resource: ResourceData) => {
      if (!decide(state.engine, state.subject, action, resource)) {
        throw new ForbiddenApiError(`not allowed to ${action}`, { action });
      }
    },
  };

  if (def.stream) return stream(def, base, req, reply, deps);

  const key = def.method === 'POST' ? headerOf(req, 'idempotency-key') : undefined;
  const fingerprint = key ? fingerprintOf(def.method, req.url, req.body) : '';
  if (!key) return execute(undefined);
  validateKey(key);
  // Answers from the store, if it can. (A reply is thenable, so this resolves to a flag, never to the reply.)
  const replayed = async (): Promise<boolean> => {
    const replay = await idempotency.lookup(state.principal.id, key, fingerprint);
    if (!replay) return false;
    reply.type('application/json');
    for (const [name, value] of Object.entries(replay.headers)) reply.header(name, value);
    reply.code(replay.status).header('idempotency-replayed', 'true');
    reply.send(replay.status === 204 ? undefined : replay.body);
    return true;
  };
  if (await replayed()) return reply;
  // One request per key at a time: a second one must not run the change while the first still is.
  if (!(await idempotency.claim(state.principal.id, key))) {
    throw new ConflictApiError('a request with this Idempotency-Key is still in progress', {
      code: 'idempotency_in_progress',
    });
  }
  try {
    // The first request may have finished between the lookup and the claim.
    if (await replayed()) return reply;
    await execute({ principalId: state.principal.id, key, fingerprint });
    return reply;
  } finally {
    await idempotency.release(state.principal.id, key);
  }
  async function execute(save: IdempotencySave | undefined): Promise<FastifyReply> {
    const result = def.mutates
      ? await runMutation(def, deps, state, req, base)
      : await (def.handler as (ctx: unknown) => unknown)(base);
    return sendResult(def, reply, result, save, idempotency);
  }
};

/** Runs a mutating handler in one transaction; it must write at least one audit event (17.1). */
const runMutation = (
  def: RouteDefinition,
  deps: ApiDeps,
  state: RequestState,
  req: FastifyRequest,
  base: Record<string, unknown>,
): Promise<unknown> =>
  deps.uow.run(
    async (tx) => {
      // In the same transaction as the write (17.1): checked before it, two writers could both pass.
      if (def.version) {
        const current = await def.version({
          ...rawInput(req, state, { ...deps, store: tx.store }),
          parsedParams: req.params,
        });
        checkPrecondition(current, headerOf(req, 'if-match'));
      }
      let audits = 0;
      const actor = {
        actorType: state.principal.type,
        actorId: state.principal.id,
        ip: req.ip,
        userAgent: headerOf(req, 'user-agent') ?? null,
        requestId: String(req.id),
      } as const;
      const mtx: MutationTx = {
        store: tx.store,
        audit: async (event) => {
          audits += 1;
          await tx.audit({ ...event, ...actor });
        },
        afterCommit: (hook) => tx.afterCommit(hook),
        configChanged: (topic) =>
          tx.afterCommit(() =>
            deps.publisher.publish(REDIS_CHANNELS.config, JSON.stringify({ topic })),
          ),
        emit: (event) => tx.afterCommit(() => deps.events.publish(event)),
      };
      const out = await (def.handler as (ctx: unknown) => unknown)({ ...base, tx: mtx });
      if (audits === 0) {
        throw new Error(`mutating route ${def.method} ${def.url} wrote no audit event`);
      }
      return out;
    },
    def.version ? { serializable: true } : undefined,
  );

type IdempotencySave = { principalId: string; key: string; fingerprint: string };

/** Serializes the handler result: status, headers, raw and 204 answers, ETag, and the idempotency save. */
const sendResult = async (
  def: RouteDefinition,
  reply: FastifyReply,
  result: unknown,
  save: IdempotencySave | undefined,
  idempotency: IdempotencyStore,
): Promise<FastifyReply> => {
  const wrapped = isReply(result) ? result : new RouteReply(result);
  const status = wrapped.options.status ?? def.status;
  const headers: Record<string, string> = { ...wrapped.options.headers };
  let payload: string | undefined;
  if (wrapped.options.raw) {
    payload = String(wrapped.body);
  } else if (status !== 204 && def.schema.response) {
    const parsed: unknown = def.schema.response.parse(wrapped.body);
    const version = (parsed as { updatedAt?: unknown } | null)?.updatedAt;
    if (typeof version === 'string') headers.etag = etagOf(version);
    reply.type('application/json');
    payload = JSON.stringify(parsed);
  }
  const code = payload === undefined ? 204 : status;
  if (save && code >= 200 && code < 300) {
    await idempotency.save(save.principalId, save.key, {
      fingerprint: save.fingerprint,
      status: code,
      body: payload ?? '',
      headers,
    });
  }
  for (const [name, value] of Object.entries(headers)) reply.header(name, value);
  return reply.code(code).send(payload);
};

const stream = async (
  def: RouteDefinition,
  base: Record<string, unknown>,
  _req: FastifyRequest,
  reply: FastifyReply,
  deps: ApiDeps,
): Promise<FastifyReply> => {
  const source = (await (def.handler as (ctx: unknown) => unknown)(base)) as SseSource;
  // Hijacking skips Fastify's send: what hooks put on the reply (security and CORS headers) is copied by hand.
  const headers = reply.getHeaders();
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    ...(headers as OutgoingHttpHeaders),
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no',
    connection: 'keep-alive',
  });
  let closed = false;
  const timers: NodeJS.Timeout[] = [];
  let cleanup: () => void = () => {};
  const end = (): void => {
    if (closed) return;
    closed = true;
    for (const t of timers) clearInterval(t);
    cleanup();
    if (!raw.writableEnded) raw.end();
  };
  const emit = (event: { event: string; data: unknown; id?: string }): void => {
    if (!closed && !raw.writableEnded) raw.write(encodeSse(event));
  };
  for (const event of source.initial ?? []) emit(event);
  // Timers first: a source may call `end()` while subscribing, which must clear them.
  timers.push(
    setInterval(() => {
      if (!closed && !raw.writableEnded) raw.write(': ping\n\n');
    }, deps.config.sseHeartbeatMs ?? 15_000),
  );
  const max = setTimeout(end, (deps.config.sseMaxSeconds ?? SECONDS.HOUR) * MS.SECOND);
  timers.push(max as unknown as NodeJS.Timeout);
  cleanup = source.subscribe(emit, end);
  if (closed) cleanup();
  raw.on('close', () => {
    clearTimeout(max);
    end();
  });
  return reply;
};
