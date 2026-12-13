/** Regression tests for the combined code review (review-fixes.md): LOW-09. */
import { describe, expect, it, vi } from 'vitest';
import { mapClaims, TokenVerifier, verifyLocalLogin } from '../src/identity';
import { mapClaims as mapIdpClaims } from '../src/oauth/idp/profile';
import {
  FakeClock,
  MemoryKeySource,
  MemoryPats,
  MemoryPrincipals,
  MemoryRevocations,
  makeKey,
} from './identity/helpers';
import { startUpstreamHarness } from './oauth/upstream-harness';

const hashing = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@bastion-mcp/secrets', async (original) => {
  const real = await original<typeof import('@bastion-mcp/secrets')>();
  return {
    ...real,
    hashPassword: async (password: string) => {
      hashing.calls += 1;
      if (hashing.calls === 1) throw new Error('out of memory');
      return real.hashPassword(password);
    },
  };
});

describe('LOW-09 the dummy password hash', () => {
  it('is computed again after a failed attempt', async () => {
    const deps = { users: { findByEmail: async () => null } } as never;
    const open = { idpConnectionCount: 0, localLoginFlag: true };
    const login = () => verifyLocalLogin(deps, open, 'no@example.com', 'long enough password');
    await expect(login()).rejects.toThrow('out of memory');
    await expect(login()).resolves.toBeNull();
  });
});

describe('LOW-09 last-used times', () => {
  it('are kept for the next flush when the database fails', async () => {
    const clock = new FakeClock();
    const keys = new MemoryKeySource();
    keys.keys = [makeKey(clock).meta];
    const pats = new MemoryPats();
    const verifier = new TokenVerifier({
      baseUrl: 'https://bastion.test',
      keys,
      pats,
      principals: new MemoryPrincipals(),
      revocations: new MemoryRevocations(),
      clock,
    } as never);
    const pending = (verifier as unknown as { lastUsed: Map<string, Date> }).lastUsed;
    pending.set('pat-1', new Date(1));
    const touch = vi.spyOn(pats, 'touchLastUsed').mockRejectedValueOnce(new Error('db down'));
    await expect(verifier.flushLastUsed()).rejects.toThrow('db down');
    await verifier.flushLastUsed();
    expect(touch).toHaveBeenCalledTimes(2);
    expect(touch).toHaveBeenLastCalledWith([{ id: 'pat-1', at: new Date(1) }]);
  });
});

describe('LOW-09 a CIMD refusal', () => {
  it('reports the upstream error even when it cannot be remembered', async () => {
    const x = await startUpstreamHarness(
      { advertiseCimd: true, rejectCimdClients: true },
      { client: { registration: 'auto' } },
    );
    try {
      vi.spyOn(x.redis, 'set').mockImplementation(async (key: string) => {
        if (key.includes('cimd')) throw new Error('redis down');
        return 'OK' as never;
      });
      await expect(x.connect()).rejects.toMatchObject({ error: 'invalid_client' });
    } finally {
      await x.close();
    }
  });
});

describe('LOW-11 the two claim mappers', () => {
  const connection = {
    id: 'c',
    issuer: 'https://idp.test',
    emailDomains: [],
    claimMap: { sub: 'sub', email: 'email', name: 'name', groups: 'groups' },
  } as never;

  it.each(['a, b,a', [' a ', 'b', 'a', '', 7]])('read the same groups from %j', (groups) => {
    const claims = { sub: 's', email: 'x@y.io', name: ' Ann ', groups };
    const login = mapIdpClaims(claims, connection);
    const provisioning = mapClaims(claims, connection);
    expect(provisioning.groups).toEqual(['a', 'b']);
    expect(login.groups).toEqual(provisioning.groups);
    expect(login.name).toBe(provisioning.displayName);
  });
});
