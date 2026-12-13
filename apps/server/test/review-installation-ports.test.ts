/** Regression tests for the combined code review (review-fixes.md), finding MED-34. */
import { describe, expect, it, vi } from 'vitest';

const startAuthorization = vi.fn(async (..._args: unknown[]) => ({
  authorizationUrl: 'https://as.example/authorize',
}));
const callTool = vi.fn(async (..._args: unknown[]) => ({ content: [] }));
const connectAsPrincipal = vi.fn(async (..._args: unknown[]) => ({
  callTool,
  close: async () => {},
}));

vi.mock('../src/adapters/gateway-client', () => ({
  connectAsPrincipal,
  principalFor: async () => ({ id: 'u1', type: 'user', teams: [] }),
}));
vi.mock('../src/adapters/auth', () => ({
  createInstallationLookup: () => ({ get: async () => ({ id: 'i1' }) }),
}));
vi.mock('@bastion-mcp/db', () => ({
  createRouterRepository: () => ({
    getInfo: async () => ({ slug: 's', owner: { kind: 'user' } }),
  }),
}));

const { createInstallationApiPorts } = await import('../src/adapters/api/installations');

const ports = createInstallationApiPorts(
  { db: {} } as never,
  { broker: { startAuthorization } } as never,
  { policy: {} as never, access: {} as never },
);

describe('MED-34 options the installation ports were dropping', () => {
  it('passes returnTo to the OAuth broker', async () => {
    await ports.connect.begin({ installationId: 'i1', principalId: 'u1', returnTo: '/servers/i1' });
    expect(startAuthorization.mock.calls[0]?.[2]).toEqual({ returnTo: '/servers/i1' });
  });

  it('passes the abort signal to a try made over HTTP', async () => {
    const { signal } = new AbortController();
    await ports.tryCall.run({
      installationId: 'i1',
      principalId: 'u1',
      request: { kind: 'tool', name: 't' },
      signal,
    });
    expect(connectAsPrincipal.mock.calls[0]?.[4]).toBe(signal);
    expect(callTool.mock.calls[0]?.[1]).toMatchObject({ signal });
  });
});
