/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import type { RegistryServerRow } from '@bastion-mcp/registry';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { registerApi } from '../src/app';
import {
  authz,
  defineMutation,
  defineRoute,
  defineStream,
  ORG,
  type RouteDefinition,
  RouteReply,
} from '../src/framework/route';
import { importBodySchema } from '../src/schemas/catalog';
import { redact } from '../src/services/crud';
import { MemoryServerStore, makeRegistry } from './helpers/fakes/registry';
import { buildTestApi, type TestApi } from './helpers/harness';
import { registryServerRows } from './helpers/registry-fixtures';
import { tokenFor, W } from './helpers/world';

const setPolicy = async (t: TestApi, patch: Record<string, unknown>) => {
  const current = await t.call('admin', 'GET', '/registry-sources/src-official/policy');
  const res = await t.call('admin', 'PUT', '/registry-sources/src-official/policy', {
    headers: { 'if-match': String(current.headers.etag ?? '*') },
    body: { ...rec(rec(current.body).policy), ...patch },
  });
  expect(res.status).toBe(200);
};

const rec = (v: unknown): Record<string, unknown> => v as Record<string, unknown>;

let api: TestApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

const ifMatch = async (a: TestApi, table: 'catalog_entries', id: string) => ({
  'if-match': `"${(await a.store.get(table, id))?.updatedAt}"`,
});
const orgWide = { org: true, teamIds: [], userIds: [] };

describe('catalog entry visibility is enforced', () => {
  it('HIGH-01 a team manager cannot widen a published entry to the whole org by PATCH', async () => {
    api = await buildTestApi();
    const res = await api.call('managerOwn', 'PATCH', '/catalog/entry-team-a', {
      headers: await ifMatch(api, 'catalog_entries', 'entry-team-a'),
      body: { visibility: orgWide },
    });
    expect(res.status).toBe(403);
    const admin = await api.call('admin', 'PATCH', '/catalog/entry-team-a', {
      headers: await ifMatch(api, 'catalog_entries', 'entry-team-a'),
      body: { visibility: orgWide },
    });
    expect(admin.status).toBe(200);
    // Once org-wide, the owning team still edits it, visibility included.
    const rename = await api.call('managerOwn', 'PATCH', '/catalog/entry-team-a', {
      headers: await ifMatch(api, 'catalog_entries', 'entry-team-a'),
      body: { visibility: orgWide, displayName: 'Renamed' },
    });
    expect(rename.status).toBe(200);
  });

  it('HIGH-02 a team installation needs sight of the catalog entry', async () => {
    api = await buildTestApi();
    const res = await api.call('managerOwn', 'POST', '/installations', {
      body: { catalogEntryId: 'entry-team-b', ownerType: 'team', teamId: W.teamA },
    });
    expect(res.status).toBe(404);
  });

  it('HIGH-03 a marketplace item needs sight of the catalog entry', async () => {
    api = await buildTestApi();
    const res = await api.call('managerOwn', 'PUT', '/marketplaces/mkt-team-a/items/entry-team-b', {
      body: {},
    });
    expect(res.status).toBe(404);
  });

  it('HIGH-03 an auto-install policy needs sight of the catalog entry', async () => {
    api = await buildTestApi();
    const res = await api.call('managerOwn', 'POST', '/auto-install-policies', {
      body: { catalogEntryId: 'entry-team-b', target: { teamIds: [W.teamA] }, mode: 'default' },
    });
    expect(res.status).toBe(404);
  });
});

describe('HIGH-10 route body limits', () => {
  it('a read route keeps its bodyLimit', () => {
    const route = defineRoute({
      method: 'POST',
      url: '/x',
      tag: 't',
      summary: 's',
      schema: { response: z.null() },
      authz: authz.self(),
      bodyLimit: 512,
      handler: () => null,
    });
    expect(route.bodyLimit).toBe(512);
  });
});

describe('H4 publishing a catalog version reaches the marketplaces that follow it', () => {
  it('cuts a release for followers only', async () => {
    const probe = await buildTestApi();
    const plugins = probe.deps.plugins;
    await probe.close();
    const published: string[] = [];
    api = await buildTestApi({
      overrides: {
        plugins: {
          ...plugins,
          releaseService: {
            publish: async (marketplaceId: string) => {
              published.push(marketplaceId);
              return { created: true } as never;
            },
            promote: plugins.releaseService.promote,
          },
        },
      },
    });
    await api.store.seed('marketplace_items', {
      id: 'mkt-team-a:entry-team-a',
      marketplaceId: 'mkt-team-a',
      catalogEntryId: 'entry-team-a',
      policy: 'available',
      pinnedVersionId: null,
    });
    await api.store.seed('marketplace_items', {
      id: 'mkt-org:entry-team-a',
      marketplaceId: 'mkt-org',
      catalogEntryId: 'entry-team-a',
      policy: 'available',
      pinnedVersionId: 'ver-team-a-pub',
    });
    const res = await api.call(
      'managerOwn',
      'POST',
      '/catalog/entry-team-a/versions/ver-team-a/publish',
      { body: {} },
    );
    expect(res.status).toBe(200);
    expect(published).toEqual(['mkt-team-a']);
  });
});

/** A test handler behind a route the authorization table already lists. */
const custom = (
  def: Record<string, unknown>,
  define: (d: never) => RouteDefinition = defineRoute as never,
) =>
  define({
    url: '/users',
    tag: 't',
    summary: 's',
    schema: { response: z.looseObject({}) },
    authz:
      def.method === 'GET' ? authz.on('org.view', () => ORG) : authz.on('users.write', () => ORG),
    ...def,
  } as never);

describe('MED-01 a rule the table does not know', () => {
  it('refuses the request instead of letting it through', async () => {
    let ran = false;
    api = await buildTestApi({
      routes: [
        custom({
          method: 'GET',
          authz: authz.oneOf(['org.view'], () => ({ rule: 'nope' as never, resource: ORG })),
          handler: () => {
            ran = true;
            return {};
          },
        }),
      ],
    });
    const res = await api.call('member', 'GET', '/users');
    expect(res.status).toBe(403);
    expect(ran).toBe(false);
  });
});

describe('MED-02 install requests respect the registry source', () => {
  const NPM = { sourceId: 'src-official', name: 'io.github.acme/npm-tool', version: '2.1.0' };
  const REMOTE = { sourceId: 'src-official', name: 'io.github.acme/remote-docs', version: '1.0.0' };
  const submit = (a: TestApi) =>
    a.call('member', 'POST', '/install-requests', { body: { ...REMOTE, justification: 'docs' } });
  const approve = (a: TestApi) =>
    a.call('admin', 'POST', '/install-requests/req-1/approve', { body: {} });

  it('refuses a disabled source on submit and on approval', async () => {
    api = await buildTestApi();
    await api.store.update('registry_sources', 'src-official', { enabled: false });
    expect((await submit(api)).status).toBe(409);
    expect((await approve(api)).status).toBe(409);
  });

  it('refuses a blocked namespace on submit and on approval', async () => {
    api = await buildTestApi();
    const row = await api.store.get('registry_policies', 'src-official');
    await api.store.update('registry_policies', 'src-official', {
      policy: { ...(row?.policy as object), blockedNamespaces: [NPM.name, REMOTE.name] },
    });
    expect((await submit(api)).status).toBe(403);
    expect((await approve(api)).status).toBe(403);
  });
});

describe('MED-06 override preview for a service account installation', () => {
  it('is open to the manager of the account’s team', async () => {
    api = await buildTestApi();
    const res = await api.call('managerOwn', 'POST', '/overrides/preview', {
      body: { installationId: 'inst-svc-a', doc: {}, upstream: {} },
    });
    expect(res.status).toBe(200);
  });
});

describe('MED-07 audit diffs are redacted at any depth', () => {
  it('hides nested secrets and credentials in headers', () => {
    const out = JSON.stringify(
      redact({
        variables: { API_TOKEN: 'v1', region: 'eu' },
        serverSpec: { headers: [{ name: 'x', password: 'v2' }], auth: { Authorization: 'v3' } },
      }),
    );
    for (const value of ['v1', 'v2', 'v3']) expect(out).not.toContain(value);
    expect(out).toContain('eu');
  });
});

describe('MED-08 an event stream keeps the headers set before it', () => {
  it('sends them with the stream', async () => {
    api = await buildTestApi();
    const app = Fastify();
    app.addHook('onRequest', (_req, reply, done) => {
      reply.header('x-frame-options', 'DENY');
      done();
    });
    await registerApi(app, api.deps, {
      routes: [
        custom(
          {
            method: 'GET',
            stream: true,
            schema: {},
            handler: () => ({
              subscribe: (_emit: unknown, end: () => void) => {
                setTimeout(end, 10);
                return () => {};
              },
            }),
          },
          defineStream as never,
        ),
      ],
    });
    const res = await app.inject({
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${tokenFor('admin')}` },
    });
    await app.close();
    expect(res.headers['content-type']).toBe('text/event-stream');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});

describe('MED-16 idempotency keys', () => {
  const slow = (runs: { n: number }, reply: () => unknown) =>
    custom(
      {
        method: 'POST',
        status: 201,
        handler: async (ctx: { tx: { audit(e: unknown): Promise<void> } }) => {
          runs.n += 1;
          await new Promise((r) => setTimeout(r, 30));
          await ctx.tx.audit({ action: 'x.create', targetType: 'x', targetId: 'x', diff: {} });
          return reply();
        },
      },
      defineMutation as never,
    );
  const post = (a: TestApi) =>
    a.call('admin', 'POST', '/users', { body: {}, headers: { 'idempotency-key': 'k1' } });

  it('runs concurrent requests with one key only once', async () => {
    const runs = { n: 0 };
    api = await buildTestApi({ routes: [slow(runs, () => ({}))] });
    const both = await Promise.all([post(api), post(api)]);
    expect(runs.n).toBe(1);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await post(api)).status).toBe(201);
    expect(runs.n).toBe(1);
  });

  it('replays an empty answer and its custom headers', async () => {
    const runs = { n: 0 };
    api = await buildTestApi({
      routes: [slow(runs, () => new RouteReply({}, { status: 204, headers: { 'x-made': 'y' } }))],
    });
    await post(api);
    const again = await post(api);
    expect(runs.n).toBe(1);
    expect(again.status).toBe(204);
    expect(again.headers['x-made']).toBe('y');
  });

  it('lets the key be used again after a failure', async () => {
    const runs = { n: 0 };
    api = await buildTestApi({
      routes: [
        slow(runs, () => {
          if (runs.n === 1) throw new Error('boom');
          return {};
        }),
      ],
    });
    expect((await post(api)).status).toBe(500);
    expect((await post(api)).status).toBe(201);
  });
});

describe('MED-17 If-Match is checked with the write, not before it', () => {
  it('refuses a change that lost a race with another writer', async () => {
    api = await buildTestApi();
    const headers = await ifMatch(api, 'catalog_entries', 'entry-team-a');
    const run = api.uow.run.bind(api.uow);
    api.uow.run = async (fn) => {
      await api?.store.update('catalog_entries', 'entry-team-a', { displayName: 'theirs' });
      return run(fn);
    };
    const res = await api.call('managerOwn', 'PATCH', '/catalog/entry-team-a', {
      headers,
      body: { displayName: 'mine' },
    });
    expect(res.status).toBe(412);
  });
});

describe('MED-18 If-Match on catalog files', () => {
  it('cannot be skipped with an unnormalized path', async () => {
    api = await buildTestApi();
    const url = '/catalog/entry-plugin/versions/ver-plugin/files';
    const body = { contentBase64: Buffer.from('x').toString('base64') };
    const plain = await api.call('managerOwn', 'PUT', `${url}/SKILL.md`, { body });
    const dotted = await api.call('managerOwn', 'PUT', `${url}/.%2FSKILL.md`, { body });
    expect([plain.status, dotted.status]).toEqual([428, 428]);
  });
});

describe('MED-19 an update answers with what it wrote', () => {
  it('reads the profile back inside the transaction', async () => {
    const probe = await buildTestApi();
    const stale = await probe.store.get('users', W.memberA);
    await probe.close();
    let real: TestApi['store'];
    api = await buildTestApi({
      overrides: {
        store: new Proxy({} as TestApi['store'], {
          // A second connection does not see the open transaction's write.
          get: (_t, name: string) =>
            name === 'get'
              ? async (table: 'users', id: string) =>
                  table === 'users' && id === W.memberA ? stale : real.get(table, id)
              : (real[name as keyof typeof real] as (...a: never[]) => unknown).bind(real),
        }),
      },
    });
    real = api.store;
    const res = await api.call('member', 'PATCH', '/me', {
      headers: { 'if-match': '*' },
      body: { displayName: 'New name' },
    });
    expect((res.body as { displayName: string }).displayName).toBe('New name');
  });
});

describe('MED-20 secrets are only deleted once the change has committed', () => {
  it('keeps the IdP client secret when the transaction fails', async () => {
    api = await buildTestApi();
    await api.call('admin', 'PATCH', '/idp-connections/idp-1', {
      headers: { 'if-match': '*' },
      body: { clientSecret: 'kept' },
    });
    const before = api.secrets.rows.size;
    expect(before).toBeGreaterThan(0);
    const run = api.uow.run.bind(api.uow);
    api.uow.run = (fn) =>
      run(async (tx) => {
        await fn(tx);
        throw new Error('commit failed');
      });
    const res = await api.call('admin', 'DELETE', '/idp-connections/idp-1', {
      headers: { 'if-match': '*' },
    });
    expect(res.status).toBe(500);
    expect(api.secrets.rows.size).toBe(before);
  });
});

describe('MED-32 the abort signal follows the client connection', () => {
  it('is not aborted by the end of the request body, and is by a disconnect', async () => {
    const seen: boolean[] = [];
    let finish!: () => void;
    const done = new Promise<void>((r) => {
      finish = r;
    });
    const abort = new AbortController();
    let calls = 0;
    api = await buildTestApi({
      routes: [
        custom({
          method: 'POST',
          readOnly: true,
          handler: async (ctx: { signal: AbortSignal }) => {
            calls += 1;
            if (calls === 2) abort.abort(); // the client goes away while the request is being served
            await new Promise((r) => setTimeout(r, 100));
            seen.push(ctx.signal.aborted);
            if (calls === 2) finish();
            return {};
          },
        }),
      ],
    });
    const base = await api.app.listen({ port: 0, host: '127.0.0.1' });
    const post = (signal?: AbortSignal) =>
      fetch(`${base}/api/v1/users`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tokenFor('admin')}`,
          'content-type': 'application/json',
          connection: 'close',
        },
        body: '{}',
        ...(signal ? { signal } : {}),
      });
    await (await post()).text();
    await post(abort.signal).catch(() => undefined);
    await done;
    expect(seen).toEqual([false, true]);
  });
});

describe('MED-04 a git import names an https URL', () => {
  it('refuses other schemes in the request schema', () => {
    const git = (url: string) => importBodySchema.safeParse({ kind: 'git', url }).success;
    expect(git('https://git.example.com/p.git')).toBe(true);
    expect(git('http://git.example.com/p.git')).toBe(false);
    expect(git('file:///etc')).toBe(false);
  });
});

const walk = async (a: TestApi, path: string, limit: number) => {
  const pages: { count: number; more: boolean }[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 50; n += 1) {
    const res = await a.call('member', 'GET', path, {
      query: { limit: String(limit), ...(cursor ? { cursor } : {}) },
    });
    const body = res.body as { items: unknown[]; nextCursor: string | null };
    pages.push({ count: body.items.length, more: body.nextCursor !== null });
    if (body.nextCursor === null) return pages;
    cursor = body.nextCursor;
  }
  throw new Error('the list never ended');
};
const expectFullPages = (pages: { count: number; more: boolean }[], limit: number) => {
  for (const page of pages) expect(page.count).toBeLessThanOrEqual(limit);
  for (const page of pages.filter((p) => p.more)) expect(page.count).toBe(limit);
};

describe('MED-43 filtered lists still fill their pages', () => {
  it('installations', async () => {
    api = await buildTestApi();
    expectFullPages(await walk(api, '/installations', 2), 2);
  });

  it('marketplaces', async () => {
    api = await buildTestApi();
    for (const [slug, teamId] of [
      ['hidden-1', W.teamB],
      ['hidden-2', W.teamB],
      ['shown-1', W.teamA],
      ['hidden-3', W.teamB],
      ['shown-2', W.teamA],
    ]) {
      const made = await api.call('admin', 'POST', '/marketplaces', {
        body: { slug, displayName: slug, ownerTeamId: teamId },
      });
      expect(made.status).toBe(201);
    }
    expectFullPages(await walk(api, '/marketplaces', 1), 1);
  });

  it('registry servers never exceed the limit', async () => {
    const names = ['shown', 'hidden', 'shown', 'shown', 'shown', 'shown'];
    const rows = names.map((ns, i) => ({
      ...(registryServerRows()[0] as RegistryServerRow),
      name: `io.github.${ns}/server-${i}`,
      version: '1.0.0',
    }));
    api = await buildTestApi({
      overrides: { registry: makeRegistry({ servers: new MemoryServerStore(rows) }) },
    });
    await setPolicy(api, { blockedNamespaces: ['io.github.hidden/*'] });
    const pages = await walk(api, '/registry/servers', 2);
    for (const page of pages) expect(page.count).toBeLessThanOrEqual(2);
    expect(pages.reduce((sum, p) => sum + p.count, 0)).toBe(5);
  });
});

describe('M6 a marketplace pin', () => {
  it.each([
    ['a version of another entry', 'entry-team-b', 'published'],
    ['a draft', 'entry-team-a', 'draft'],
  ])('rejects %s', async (_name, entryId, status) => {
    api = await buildTestApi();
    await api.store.seed('catalog_versions', { id: 'v-x', entryId, label: '9', status });
    const res = await api.call('admin', 'PUT', '/marketplaces/mkt-team-a/items/entry-team-a', {
      body: { policy: 'available', pinnedVersionId: 'v-x' },
    });
    expect(res.status).toBe(400);
  });

  it('accepts a published version of the entry', async () => {
    api = await buildTestApi();
    await api.store.seed('catalog_versions', {
      id: 'v-ok',
      entryId: 'entry-team-a',
      label: '1',
      status: 'published',
    });
    const res = await api.call('admin', 'PUT', '/marketplaces/mkt-team-a/items/entry-team-a', {
      body: { policy: 'available', pinnedVersionId: 'v-ok' },
    });
    expect(res.status).toBe(200);
  });
});

describe('M7 promotion', () => {
  it('is written by the request transaction, not beside it', async () => {
    const probe = await buildTestApi();
    const plugins = probe.deps.plugins;
    await probe.close();
    api = await buildTestApi({
      overrides: {
        plugins: {
          ...plugins,
          releaseService: {
            publish: plugins.releaseService.publish,
            promote: async () => {
              throw new Error('promoted outside the transaction');
            },
          },
        },
      },
    });
    const res = await api.call('managerOwn', 'POST', '/marketplaces/mkt-team-a/releases/1/promote');
    expect(res.status).toBe(200);
    expect((await api.store.get('marketplaces', 'mkt-team-a'))?.promotedRelease).toBe(1);
  });
});
