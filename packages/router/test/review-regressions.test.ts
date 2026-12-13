/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { describe, expect, it } from 'vitest';
import { EndpointCache } from '../src/cache';
import { buildUriIndex, InMemorySeenUriStore, resolveResourceUriWithSeen } from '../src/uri-index';

describe('MED-38b a URI is resolved Exact, Seen, Template, Rewritten', () => {
  it('prefers the installation that was seen serving it over a matching template', async () => {
    const { index } = buildUriIndex({
      resources: [],
      templates: [
        {
          installationId: 'template-owner',
          advertised: 'file:///{name}',
          route: { kind: 'resource' },
        },
      ] as never,
      seen: [],
      rewritten: [],
    });
    const store = new InMemorySeenUriStore();
    const seen = { store, principalId: 'p', endpointId: 'e' };
    await store.record('p', 'e', [{ uri: 'file:///x', installationId: 'served-it' }] as never);
    expect(await resolveResourceUriWithSeen(index, 'file:///x', seen)).toMatchObject({
      target: { installationId: 'served-it' },
    });
    expect(await resolveResourceUriWithSeen(index, 'file:///y', seen)).toMatchObject({
      target: { installationId: 'template-owner' },
    });
  });
});

describe('M3 invalidation during a compile', () => {
  const compiler = (name: string) => {
    let finish!: () => void;
    const promise = new Promise<never>((resolve) => {
      finish = () => resolve({ endpointId: name } as never);
    });
    return { compile: () => promise, finish };
  };
  const key = { principalId: 'p', endpointId: 'e', configVersion: '1' };

  it('gives later callers the new compile, not the one already under way', async () => {
    const cache = new EndpointCache();
    const old = compiler('old');
    const fresh = compiler('fresh');
    const first = cache.getOrCompile(key, old.compile);
    cache.clear();
    const second = cache.getOrCompile(key, fresh.compile);
    old.finish();
    await first;
    const third = cache.getOrCompile(key, compiler('unused').compile);
    fresh.finish();
    expect((await second).endpointId).toBe('fresh');
    expect((await third).endpointId).toBe('fresh');
  });
});
