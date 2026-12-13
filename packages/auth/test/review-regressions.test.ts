/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import { hashPassword } from '@bastion-mcp/secrets';
import { type FakeIdp, startFakeIdp } from '@bastion-mcp/testkit';
import { generateKeyPair, SignJWT } from 'jose';
import { Agent } from 'undici';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type LocalAdminRepository, type LocalUser, verifyLocalLogin } from '../src/identity';
import { createIdJagVerifier } from '../src/oauth/idp/id-jag';
import type { IdpConnection } from '../src/oauth/ports';
import { createSafeFetch } from '../src/oauth/safe-fetch';
import { UpstreamOAuthBroker } from '../src/oauth/upstream/broker';
import { IdpMintedTokens } from '../src/oauth/upstream/idp-minted';
import { startHarness } from './oauth/as-harness';
import { MemoryIdpConnections } from './oauth/fakes';
import { startUpstreamHarness, USER } from './oauth/upstream-harness';

const AUD = 'https://bastion.test/oauth';
const RESOURCE = 'https://bastion.test/mcp';
const expectation = { audience: AUD, resource: RESOURCE, clientId: 'client-1' };

describe('HIGH-17 ID-JAG key fetching', () => {
  let idp: FakeIdp;
  let fetches: number;
  let now: number;
  beforeEach(async () => {
    idp = await startFakeIdp();
    fetches = 0;
    now = Date.now();
  });
  afterEach(async () => {
    await idp.close();
  });

  const connection = (issuer: string): IdpConnection => ({
    id: 'conn-1',
    name: 'IdP',
    issuer,
    discoveryUrl: idp.discoveryUrl,
    clientId: idp.clientId,
    clientSecretId: 's',
    scopes: [],
    claimMap: { email: 'email', name: 'name', groups: 'groups', sub: 'sub' },
    emailDomains: [],
    storeRefreshToken: false,
    apiScope: null,
    enterpriseManagedAuth: true,
    redirectToRoot: false,
    enabled: true,
  });

  const verifier = (issuer: string = idp.issuer) => {
    const safe = createSafeFetch(fetch, {
      addressPolicy: { allowCidrs: ['127.0.0.0/8'] },
      allowHttpToAllowedCidrs: true,
    });
    return createIdJagVerifier({
      connections: new MemoryIdpConnections([connection(issuer)]),
      fetch: (input, init) => {
        fetches++;
        return safe(input, init);
      },
      clock: { now: () => now },
      resolveUser: async () => ({ userId: 'u' }),
    });
  };

  const claims = (extra: Record<string, unknown> = {}) => {
    const iat = Math.floor(now / 1000);
    return {
      iss: idp.issuer,
      sub: 's',
      aud: AUD,
      resource: RESOURCE,
      client_id: 'client-1',
      jti: crypto.randomUUID(),
      iat,
      exp: iat + 300,
      ...extra,
    };
  };
  const signed = (extra: Record<string, unknown> = {}) =>
    idp.sign(claims(extra), { typ: 'oauth-id-jag+jwt' });
  const unknownKey = async () => {
    const { privateKey } = await generateKeyPair('RS256');
    return new SignJWT(claims())
      .setProtectedHeader({ alg: 'RS256', kid: 'rotated', typ: 'oauth-id-jag+jwt' })
      .sign(privateKey);
  };

  it('does not fetch again for an assertion that is merely invalid', async () => {
    const v = verifier();
    await v.verify(await signed(), expectation);
    const before = fetches;
    await expect(v.verify(await signed({ exp: 1 }), expectation)).rejects.toThrow(/invalid/);
    expect(fetches).toBe(before);
  });

  it('refetches for an unknown key at most once per half minute', async () => {
    const v = verifier();
    await v.verify(await signed(), expectation);
    const before = fetches;
    await expect(v.verify(await unknownKey(), expectation)).rejects.toThrow(/invalid/);
    await expect(v.verify(await unknownKey(), expectation)).rejects.toThrow(/invalid/);
    expect(fetches).toBe(before + 2);
    now += 31_000;
    await expect(v.verify(await unknownKey(), expectation)).rejects.toThrow(/invalid/);
    expect(fetches).toBe(before + 4);
  });

  it('rejects a discovery document of another issuer', async () => {
    const other = 'https://other.example';
    await expect(
      verifier(other).verify(await signed({ iss: other }), expectation),
    ).rejects.toThrow();
  });
});

describe('HIGH-18 break-glass sign-in', () => {
  it('refuses a password longer than the maximum without trusting the hash', async () => {
    const password = 'p'.repeat(300);
    const user = {
      id: 'u',
      email: 'root@example.com',
      orgRole: 'admin',
      status: 'active',
      localPasswordHash: await hashPassword(password),
    } as LocalUser;
    const users = { findByEmail: async () => user } as unknown as LocalAdminRepository;
    const open = { idpConnectionCount: 0, localLoginFlag: false };
    expect(await verifyLocalLogin({ users }, open, user.email, password)).toBeNull();
  });
});

describe('MED-34 returnTo of an upstream connect', () => {
  it('travels in the sealed state and comes back from the callback', async () => {
    const x = await startUpstreamHarness();
    try {
      const returnTo = '/servers/i1?tab=connection';
      const { authorizationUrl } = await x.broker.startAuthorization(USER, x.installation, {
        returnTo,
      });
      const query = await x.upstream.authorize(authorizationUrl);
      await expect(x.broker.completeAuthorization(USER, query)).resolves.toMatchObject({
        returnTo,
      });
    } finally {
      await x.close();
    }
  });
});

describe('MED-21 counters and single-use marks get their expiry in one step', () => {
  it('an upstream state nonce has a TTL even if expire never runs', async () => {
    const x = await startUpstreamHarness();
    try {
      const ttls = new Map<string, number>();
      const redis = x.redis;
      redis.expire = async () => {
        throw new Error('connection lost');
      };
      const setIfAbsent = redis.setIfAbsent.bind(redis);
      redis.setIfAbsent = async (key, value, ttl) => {
        if (ttl !== undefined) ttls.set(key, ttl);
        return setIfAbsent(key, value);
      };
      const { authorizationUrl } = await x.broker.startAuthorization(USER, x.installation);
      const query = await x.upstream.authorize(authorizationUrl);
      await x.broker.completeAuthorization(USER, query);
      expect([...ttls.keys()].some((k) => k.startsWith('ups:'))).toBe(true);
    } finally {
      await x.close();
    }
  });
});

describe('MED-30 the broker releases its pinned connections', () => {
  it('closes its dispatcher pool', async () => {
    const x = await startUpstreamHarness();
    try {
      let closed = 0;
      const agent = new Agent();
      const broker = new UpstreamOAuthBroker({
        ...x.deps,
        dispatchers: {
          get: () => agent,
          close: async () => {
            closed += 1;
            await agent.close();
          },
        },
      });
      await broker.close();
      expect(closed).toBe(1);
    } finally {
      await x.close();
    }
  });
});

describe('MED-41 IdP-minted tokens and the authorization server', () => {
  it('mints again once a person has been forgotten', async () => {
    let mints = 0;
    const minted = new IdpMintedTokens({ clock: { now: () => 0 } } as never);
    (minted as unknown as { mintExchange: unknown }).mintExchange = async () => {
      mints += 1;
      return { accessToken: 'a', expiresAt: 3_600_000 };
    };
    const who = { id: 'u1', type: 'user' } as never;
    const spec = { mode: 'tokenExchange', flavor: 'rfc8693', audience: 'x' } as never;
    await minted.mint(who, { id: 'i' } as never, spec);
    await minted.mint(who, { id: 'i' } as never, spec);
    expect(mints).toBe(1);
    minted.forget('u1');
    await minted.mint(who, { id: 'i' } as never, spec);
    expect(mints).toBe(2);
  });

  it('answers a request target it cannot parse', async () => {
    const x = await startHarness();
    try {
      let status = 0;
      let ended = false;
      const res = {
        writeHead: (code: number) => {
          status = code;
          return res;
        },
        end: () => {
          ended = true;
        },
      };
      await x.as.listener({ url: '//', method: 'GET', headers: {} } as never, res as never);
      expect([status, ended]).toEqual([404, true]);
    } finally {
      await x.close();
    }
  });
});
