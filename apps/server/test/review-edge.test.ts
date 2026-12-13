/** Regression tests for the combined code review (review-fixes.md): MED-03, MED-04, MED-05. */
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

const importFromGit = vi.fn(async (_options: unknown) => ({ commit: 'c', files: [] }));
vi.mock('@bastion-mcp/plugins', async (original) => ({
  ...(await original<typeof import('@bastion-mcp/plugins')>()),
  importFromGit,
}));

const { registerMaintenanceGate } = await import('../src/backup/maintenance');
const { readRepository } = await import('../src/adapters/plugin-import');
const { trustedProxies } = await import('../src/http/trust-proxy');

describe('MED-03 maintenance closes every route that writes', () => {
  it.each(['/scim/v2/Users', '/auth/callback/idp-1', '/connect/i1', '/oauth', '/mcp/x'])(
    '%s',
    async (url) => {
      const app = Fastify();
      registerMaintenanceGate(app, { isOn: async () => true } as never);
      app.all('/*', async () => 'ran');
      expect((await app.inject({ method: 'POST', url })).statusCode).toBe(503);
      expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
      await app.close();
    },
  );
});

describe('MED-04 git imports connect only where they were checked', () => {
  it('clones through a client that refuses internal addresses', async () => {
    const infra = {
      options: {},
      config: { privateUpstreamCidrs: [], clusterCidrs: [] },
    } as never;
    await readRepository(infra, { url: 'https://93.184.216.34/r.git', ref: 'main' });
    const { http } = (importFromGit.mock.calls[0]?.[0] ?? {}) as {
      http: { request(input: { url: string }): Promise<unknown> };
    };
    await expect(http.request({ url: 'https://127.0.0.1/r.git/info/refs' })).rejects.toMatchObject({
      code: 'OUTBOUND_DENIED',
    });
  });
});

describe('MED-05 X-Forwarded-For is believed from proxies only', () => {
  const ipSeen = async (setting: string | undefined, remoteAddress: string) => {
    const app = Fastify({ trustProxy: trustedProxies(setting) });
    app.get('/', async (req) => req.ip);
    const res = await app.inject({
      url: '/',
      remoteAddress,
      headers: { 'x-forwarded-for': '198.51.100.7' },
    });
    await app.close();
    return res.body;
  };

  it('ignores the header from a public address by default', async () => {
    expect(await ipSeen(undefined, '203.0.113.5')).toBe('203.0.113.5');
    expect(await ipSeen(undefined, '10.0.0.2')).toBe('198.51.100.7');
  });

  it('can be narrowed, turned off or opened up', async () => {
    expect(await ipSeen('none', '10.0.0.2')).toBe('10.0.0.2');
    expect(await ipSeen('192.0.2.0/24', '10.0.0.2')).toBe('10.0.0.2');
    expect(await ipSeen('192.0.2.0/24, 10.0.0.2', '10.0.0.2')).toBe('198.51.100.7');
    expect(await ipSeen('all', '203.0.113.5')).toBe('198.51.100.7');
  });
});
