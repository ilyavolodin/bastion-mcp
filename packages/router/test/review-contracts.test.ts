/** Regression tests for the combined code review (review-fixes.md): MED-39. */
import { overridesSchema } from '@bastion-mcp/overrides';
import { describe, expect, it } from 'vitest';
import { compileEndpoint } from '../src';
import { engineFor, installation, items, principal, requestContext } from './helpers';

describe('MED-39 resource templates', () => {
  it('are marked overridden only when an override changes them', async () => {
    const a = installation({
      id: 'a',
      slug: 'a1',
      layers: {
        installation: overridesSchema.parse({
          version: 1,
          resourceTemplates: { 'f://{changed}': { title: 'New' } },
        }),
      },
    });
    const upstream = items({
      resourceTemplates: [
        { uriTemplate: 'f://{same}', name: 'same' },
        { uriTemplate: 'f://{changed}', name: 'changed' },
      ],
    });
    const result = await compileEndpoint({
      principal,
      endpoint: { id: 'default', kind: 'default', prefixMode: 'always' },
      installations: [a],
      source: { listItems: async () => ({ status: 'ok', items: upstream, origin: 'cache' }) },
      policy: engineFor([a]),
      requestContext,
      org: { displayName: 'Acme' },
      serverVersion: '1',
      configVersion: '1',
    } as never);
    const marked = Object.fromEntries(
      result.items.map((i) => [
        (i as unknown as { upstreamKey: string }).upstreamKey,
        i.overridden,
      ]),
    );
    expect(marked).toEqual({ 'f://{same}': false, 'f://{changed}': true });
  });
});
