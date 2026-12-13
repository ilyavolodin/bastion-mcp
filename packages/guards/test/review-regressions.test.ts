/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import { describe, expect, it } from 'vitest';
import { applyRedactions, extractStringLeaves, mergeProfiles, urlGuard } from '../src';
import { regexGuard } from '../src/guards/regex';
import { parsePath } from '../src/paths';
import { GuardPipeline } from '../src/pipeline';
import { recordRisk } from '../src/risk';
import type { RiskState } from '../src/types';
import { input, seg, signal } from './helpers';

const check = async (text: string, config: Record<string, unknown>) =>
  urlGuard.evaluate(input('request', [seg(text)]), urlGuard.configSchema.parse(config), {
    signal: signal(),
  } as never);
const labels = async (text: string, config: Record<string, unknown>) =>
  (await check(text, config)).map((f) => f.label);

describe('HIGH-07 the url guard', () => {
  it.each(['http://[::1]:8080/admin', 'https://[0:0:0:0:0:0:0:1]/x', 'http://user@[::1]/x'])(
    'sees the IPv6 literal in %s',
    async (url) => {
      expect(await labels(`fetch ${url} now`, { deny: ['::1'] })).toEqual(['url-denied']);
    },
  );

  it.each(['javascript:alert(1)', 'DATA:text/html;base64,PHA+', 'file:/etc/passwd'])(
    'applies the scheme list to %s',
    async (uri) => {
      expect(await labels(`open ${uri}`, { schemes: ['https'] })).toEqual(['url-not-allowed']);
    },
  );

  it('leaves prose and allowed schemes alone', async () => {
    const config = { schemes: ['https', 'mailto'] };
    expect(await labels('data: see below. File: none. https://a.example', config)).toEqual([]);
    expect(await labels('write mailto:a@example.com', config)).toEqual([]);
    expect(await labels('javascript:alert(1)', {})).toEqual([]);
  });
});

describe('HIGH-08 deeply nested arguments', () => {
  const nest = (value: unknown, levels: number): unknown =>
    levels === 0 ? value : { a: nest(value, levels - 1) };

  it('are still scanned, and can be redacted in place', () => {
    const root = { arguments: nest({ note: 'AKIA-secret', n: 1 }, 80) };
    const segments = extractStringLeaves(root.arguments, 'arguments');
    const index = segments.findIndex((s) => s.text.includes('AKIA-secret'));
    expect(index).toBeGreaterThanOrEqual(0);
    const start = segments[index]?.text.indexOf('AKIA-secret') ?? 0;
    const redacted = applyRedactions(root, segments, [
      {
        verdict: 'malicious',
        label: 'secret',
        ruleId: 'r',
        spans: [{ segment: index, start, end: start + 'AKIA-secret'.length }],
        action: 'redact',
        category: 'secret',
        reason: 'r',
      } as never,
    ]);
    const text = JSON.stringify(redacted);
    expect(text).not.toContain('AKIA-secret');
    expect(text).toContain('"n":1');
  });
});

describe('HIGH-09 guard budgets', () => {
  const profile = (latencyBudgetMs: number, threshold: number) => ({
    guards: [],
    latencyBudgetMs,
    riskEscalation: { enabled: true, threshold, action: 'confirm' as const },
  });

  it('a profile may set a budget and a risk threshold above the defaults', () => {
    const merged = mergeProfiles({ org: profile(5000, 900) as never });
    expect(merged.latencyBudgetMs).toBe(5000);
    expect(merged.riskEscalation.threshold).toBe(900);
  });

  it('the strictest layer still wins, and no layer means the default', () => {
    const merged = mergeProfiles({
      org: profile(5000, 900) as never,
      tool: profile(3000, 800) as never,
    });
    expect(merged.latencyBudgetMs).toBe(3000);
    expect(merged.riskEscalation.threshold).toBe(800);
    expect(mergeProfiles({}).latencyBudgetMs).toBe(1500);
  });
});

describe('MED-12 more matches than can be redacted', () => {
  const run = async (action: string, count: number) => {
    const config = regexGuard.configSchema.parse({
      rules: [{ id: 'k', pattern: 'sk-[0-9]+', action }],
    });
    const text = Array.from({ length: count }, (_, i) => `sk-${i}`).join(' ');
    return regexGuard.evaluate(input('request', [seg(text)]), config, {
      signal: signal(),
    } as never);
  };

  it('blocks instead of passing the rest through', async () => {
    expect((await run('redact', 201))[0]?.action).toBe('block');
  });

  it('still redacts when every match was found', async () => {
    const [finding] = await run('redact', 200);
    expect(finding?.action).toBe('redact');
    expect(finding?.spans).toHaveLength(200);
  });
});

describe('MED-22 concurrent risk updates', () => {
  const later = <T>(value: T) => new Promise<T>((r) => setTimeout(() => r(value), 5));

  it('adds every delta instead of the last one winning', async () => {
    let state: RiskState | null = null;
    const store = {
      get: () => later(state),
      set: async (_p: string, _c: string, next: RiskState) => {
        await later(null);
        state = next;
      },
    };
    await Promise.all([1, 3, 1].map((d) => recordRisk(store, 'p', 'c', d, 1000)));
    expect((state as RiskState | null)?.score).toBe(5);
  });

  it('uses the atomic add of a store that has one', async () => {
    const store = {
      get: async () => null,
      set: async () => {
        throw new Error('not atomic');
      },
      add: async (_p: string, _c: string, delta: number, now: number) => ({
        score: delta,
        updatedAt: now,
      }),
    };
    expect(await recordRisk(store, 'p', 'c', 3, 7)).toEqual({ score: 3, updatedAt: 7 });
  });
});

describe('MED-41 paths and timed-out guards', () => {
  it('reads a quoted key that ends in a backslash', () => {
    expect(parsePath('a["b\\\\"].c')).toEqual([
      { kind: 'key', value: 'a' },
      { kind: 'key', value: 'b\\' },
      { kind: 'key', value: 'c' },
    ]);
  });

  it('counts a guard that ran out of time once', async () => {
    const counted: string[] = [];
    let finish!: () => void;
    const pipeline = new GuardPipeline({
      clock: { now: () => Date.now() } as never,
      guards: [
        {
          type: 'jev',
          parseConfig: (raw) => raw,
          evaluate: () =>
            new Promise((resolve) => {
              finish = () => resolve([]);
            }),
        },
      ],
      metrics: { evaluation: (e: { verdict: string }) => void counted.push(e.verdict) } as never,
    });
    await pipeline.run(input('request', [seg('x')]) as never, {
      org: { guards: [{ instanceId: 'j', type: 'jev' }], latencyBudgetMs: 20 },
    });
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(counted).toEqual(['error']);
  });
});
