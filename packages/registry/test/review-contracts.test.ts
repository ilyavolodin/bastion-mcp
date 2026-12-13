/** Regression tests for the combined code review (review-fixes.md): MED-39. */
import { describe, expect, it } from 'vitest';
import { importFromClientConfig } from '../src/import';
import { listSubregistryServers } from '../src/subregistry';

const resolver = { latest: async () => '1.0.0' } as never;
const names = (spec: unknown) =>
  (spec as { auth: { fields: { name: string }[] } }).auth.fields.map((f) => f.name);

describe('MED-39 registry contracts', () => {
  it.each([
    { url: 'https://up.test/mcp', headers: { 'X-Api-Key': 'a', 'X_Api-Key': 'b' } },
    { command: 'npx', args: ['-y', 'pkg@1.0.0'], env: { 'API-KEY': 'a', API_KEY: 'b' } },
  ])('gives every secret field its own name: %o', async (snippet) => {
    const imported = await importFromClientConfig(snippet, { resolver });
    expect(new Set(names(imported.spec)).size).toBe(2);
  });

  it('pages with the default size when the limit is no number', () => {
    const input = { host: 'https://b.test', installations: [], updatedAt: new Date(0) } as never;
    expect(listSubregistryServers(input, { limit: Number.NaN }).servers).toHaveLength(1);
  });
});
