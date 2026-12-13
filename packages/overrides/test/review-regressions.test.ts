/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import { describe, expect, it } from 'vitest';
import { applyToTool } from '../src/apply';
import { mergeLayers } from '../src/merge';
import { ADDED_LIMITS, parseOverrides } from '../src/schema';
import { matchUriTemplate } from '../src/uri';

const timed = (fn: () => unknown): number => {
  const start = performance.now();
  fn();
  return performance.now() - start;
};

describe('HIGH-16 URI template matching', () => {
  it.each([
    ['x://{/a,b,c,d,e,f,g,h}#', `x://${',/'.repeat(40)}`],
    ['x://{a}{b}{c}{d}{e}{f}{g}{h}{i}{j}#', `x://${'a'.repeat(80)}`],
  ])('does not backtrack on %s', (template, uri) => {
    expect(timed(() => matchUriTemplate(template, uri))).toBeLessThan(200);
  });

  it('matches several path, label and parameter variables with their separators', () => {
    expect(matchUriTemplate('x://h{/a,b}', 'x://h/one/two')).toEqual({ a: 'one', b: 'two' });
    expect(matchUriTemplate('x://h{.a,b}', 'x://h.one.two')).toEqual({ a: 'one', b: 'two' });
    expect(matchUriTemplate('x://h{;a,b}', 'x://h;a=1;b=2')).toEqual({ a: '1', b: '2' });
  });

  it('matches a query continuation', () => {
    expect(matchUriTemplate('x://h?x=1{&b}', 'x://h?x=1&b=2')).toEqual({});
  });
});

describe('HIGH-30 merging layers', () => {
  it('keeps the items Bastion hosts itself, installation over catalog', () => {
    const doc = (key: string, text: string) => {
      const parsed = parseOverrides({
        version: 1,
        added: { resources: { [key]: { name: key, text } } },
      });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
      return parsed.doc;
    };
    const merged = mergeLayers(doc('notes://a', 'one'), doc('notes://b', 'two'));
    expect(Object.keys(merged.added?.resources ?? {}).sort()).toEqual(['notes://a', 'notes://b']);
  });
});

describe('MED-10 protocol _meta keys cannot be overwritten', () => {
  it('refuses to set a key under io.modelcontextprotocol/', () => {
    const result = applyToTool(
      { name: 't', inputSchema: { type: 'object' }, _meta: { 'io.modelcontextprotocol/x': 1 } },
      {
        catalog: {
          version: 1,
          tools: { t: { meta: { set: { 'io.modelcontextprotocol/x': 2 } } } },
        },
      } as never,
    );
    expect(result).toMatchObject({
      kind: 'tool',
      issues: [{ code: 'meta_set_forbidden' }],
    });
    expect(JSON.stringify(result)).toContain('"io.modelcontextprotocol/x":1');
  });
});

describe('MED-11 added items are bounded', () => {
  const many = (make: (i: number) => [string, unknown]) =>
    Object.fromEntries(Array.from({ length: ADDED_LIMITS.items + 1 }, (_, i) => make(i)));

  it.each([
    ['prompts', (i: number) => [`p${i}`, { messages: [{ role: 'user', text: 'x' }] }]],
    ['resources', (i: number) => [`notes://${i}`, { name: 'n', text: 'x' }]],
    ['resourceTemplates', (i: number) => [`notes://${i}/{a}`, { name: 'n', text: 'x' }]],
  ] as const)('refuses too many %s', (section, make) => {
    const added = { [section]: many(make as (i: number) => [string, unknown]) };
    expect(parseOverrides({ added }).ok).toBe(false);
  });
});
