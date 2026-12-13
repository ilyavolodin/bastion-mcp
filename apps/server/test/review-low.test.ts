/** Regression tests for the combined code review (review-fixes.md): LOW-17 and INFO-04. */
import { decodeJwt, exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { createCollection, type StoreContext } from '../src/adapters/api/store/collection';
import { connectAsPrincipal } from '../src/adapters/gateway-client';

describe('LOW-17 filtering an array column', () => {
  it('matches any of the wanted values, not only the first', async () => {
    const asked: unknown[] = [];
    const field = (name: string, array: boolean) => [
      name,
      { name, type: 'String', column: name, uuid: false, nullable: false, array },
    ];
    const ctx = {
      db: {
        thing: {
          findMany: async (args: unknown) => {
            asked.push(args);
            return [];
          },
        },
      },
      meta: {
        models: new Map([
          [
            'Thing',
            {
              model: 'Thing',
              delegate: 'thing',
              table: 'things',
              fields: new Map([field('id', false), field('tags', true)] as never),
            },
          ],
        ]),
      },
      newId: () => 'x',
    } as unknown as StoreContext;
    const store = createCollection(ctx, { collection: 'teams', model: 'Thing' });
    await store.find({ tags: ['a', 'b'] });
    expect(JSON.stringify(asked)).toContain('"tags":{"hasSome":["a","b"]}');
  });
});

describe('INFO-04 the gateway token', () => {
  it('says that a service account is one', async () => {
    const pair = await generateKeyPair('ES256', { extractable: true });
    const jwk = await exportJWK(pair.privateKey);
    let sent = '';
    const infra = {
      clock: { now: () => 1_000_000 },
      config: {
        urls: { issuer: 'https://b.test/oauth' },
        publicUrl: 'https://b.test',
        version: '1',
      },
      options: {
        fetch: async (_url: unknown, init?: RequestInit) => {
          sent = new Headers(init?.headers).get('authorization') ?? '';
          throw new Error('stop');
        },
      },
    } as never;
    const auth = {
      keyStore: {
        listSigningKeys: async () => [
          { kid: 'k', activeFrom: new Date(0), retireAfter: new Date(9_000_000) },
        ],
        loadSigningPrivateKey: async () => jwk,
      },
      principalStore: {
        getPrincipal: async () => ({ id: 's', type: 'service', active: true }),
      },
    } as never;
    await connectAsPrincipal(infra, auth, 's', 'slug').catch(() => undefined);
    expect(decodeJwt(sent.replace('Bearer ', ''))['bastion:pt']).toBe('service');
  });
});
