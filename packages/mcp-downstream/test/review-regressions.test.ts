/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import { parseOverrides } from '@bastion-mcp/overrides';
import type { EndpointPolicy } from '@bastion-mcp/router';
import { EndpointCache } from '@bastion-mcp/router';
import { describe, expect, it } from 'vitest';
import { LegacyHandler } from '../src/adapters/legacy/handler';
import { EndpointResolver } from '../src/http/resolver';
import { createCanReadUri } from '../src/operations/can-read';
import {
  allowAllPolicy,
  buildEndpoint,
  installation,
  items,
  opContext,
  requestContext,
} from './helpers/fixtures';
import { makeOps } from './helpers/ops';

type AuthorizeRequest = Parameters<EndpointPolicy['authorize']>[0];

const setup = async () => {
  const seen: AuthorizeRequest[] = [];
  const policy: EndpointPolicy = {
    ...allowAllPolicy,
    authorize: (request) => {
      seen.push(request);
      return { decision: 'allow', reasons: [], errors: [] };
    },
  };
  const parsed = parseOverrides({ version: 1, uriPrefix: true });
  if (!parsed.ok) throw new Error('bad override fixture');
  const inst = installation('github', { layers: { installation: parsed.doc } });
  const resolved = await buildEndpoint({
    installations: [inst],
    items: { [inst.id]: items() },
    policy,
  });
  const ops = makeOps({
    policy,
    installations: {
      get: async (id) => ({ installationId: id, roots: [], variables: {} }) as never,
    },
  });
  const ctx = () => opContext(resolved);
  const named = (action: string) => {
    const resource = seen.find((r) => r.action === action)?.resource;
    if (!resource) throw new Error(`no ${action} decision`);
    return 'name' in resource ? resource.name : 'uri' in resource ? resource.uri : undefined;
  };
  return { ops, ctx, named, resolved };
};

describe('CRIT-01 Cedar is asked about upstream names, as at compile time', () => {
  it('tools/call', async () => {
    const { ops, ctx, named } = await setup();
    await ops.run('tools/call', { name: 'github__echo', arguments: {} }, ctx());
    expect(named('callTool')).toBe('echo');
  });

  it('prompts/get', async () => {
    const { ops, ctx, named } = await setup();
    ops.upstream.script = () => ({ kind: 'complete', result: { messages: [] } });
    await ops.run('prompts/get', { name: 'github__greet', arguments: { who: 'a' } }, ctx());
    expect(named('getPrompt')).toBe('greet');
  });

  it('completion/complete for a prompt', async () => {
    const { ops, ctx, named } = await setup();
    await ops.run(
      'completion/complete',
      { ref: { type: 'ref/prompt', name: 'github__greet' }, argument: { name: 'who', value: 'a' } },
      ctx(),
    );
    expect(named('complete')).toBe('greet');
  });

  it.each([
    ['resources/read', 'readResource'],
    ['resources/subscribe', 'subscribeResource'],
  ])('%s of a prefixed URI', async (method, action) => {
    const { ops, ctx, named } = await setup();
    ops.upstream.script = () => ({ kind: 'complete', result: { contents: [] } });
    await ops.run(method, { uri: 'bastion+github:test://static' }, ctx());
    expect(named(action)).toBe('test://static');
  });

  it('a listen request for a prefixed URI', async () => {
    const { ops, named, resolved } = await setup();
    await createCanReadUri(ops.deps)(requestContext(resolved), 'bastion+github:test://static');
    expect(named('readResource')).toBe('test://static');
  });
});

describe('HIGH-27 the Tasks extension on tools/call', () => {
  it('forwards params.task upstream', async () => {
    const { ops, ctx } = await setup();
    await ops.run('tools/call', { name: 'github__echo', arguments: {}, task: { ttl: 5 } }, ctx());
    expect(ops.upstream.calls[0]?.params).toMatchObject({ name: 'echo', task: { ttl: 5 } });
  });
});

describe('MED-36 a server request on an already cancelled call', () => {
  it('is answered at once instead of waiting out the timeout', async () => {
    const handler = Object.assign(Object.create(LegacyHandler.prototype), {
      pending: new Map(),
      deps: {
        redis: { set: async () => 'OK', del: async () => 1 },
        workers: { workerId: 'w' },
        pendingResponseTimeoutMs: 5000,
      },
    }) as { ask(...args: unknown[]): Promise<unknown> };
    const abort = new AbortController();
    abort.abort();
    const start = performance.now();
    await handler.ask({ write: () => {} }, 's', abort.signal, 'elicitation/create', {});
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('MED-38a the negative cache after an installation appears', () => {
  it('forgets what did not resolve for that principal', async () => {
    let loads = 0;
    const resolver = new EndpointResolver({
      data: {
        configVersion: () => '1',
        load: async () => {
          loads += 1;
          return { installations: [], namedEndpoints: [] };
        },
      },
      cache: new EndpointCache(),
      clock: { now: () => 1_000 },
    } as never);
    const request = { clientId: 'c', clientName: '', ip: '::1', authMethod: 'oauth', path: '/mcp' };
    const who = { id: 'p1' } as never;
    const slug = { kind: 'installation', slug: 'zzz' } as const;
    await resolver.resolve(who, slug, request);
    await resolver.resolve(who, slug, request);
    expect(loads).toBe(1);
    resolver.forget('p1');
    await resolver.resolve(who, slug, request);
    expect(loads).toBe(2);
  });
});
