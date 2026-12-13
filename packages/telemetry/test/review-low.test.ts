/** Regression tests for the combined code review (review-fixes.md): LOW-14. */
import { describe, expect, it } from 'vitest';
import { rollupMinute } from '../src/rollup';

describe('LOW-14 minute rollup order', () => {
  it('is by time, not by the text of the time', () => {
    const row = (ms: number) => ({ ts: new Date(ms), outcome: 'ok', durationMs: 1 });
    const out = rollupMinute([row(10_000_000_020_000), row(600_000_000_000)]);
    expect(out.map((s) => s.bucket.getTime())).toEqual([600_000_000_000, 10_000_000_020_000]);
  });
});
