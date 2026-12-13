/** Regression tests for the combined code review (review-fixes.md): INFO-02. */
import { describe, expect, it } from 'vitest';
import { newId } from '../src';

describe('INFO-02 ids for a given instant', () => {
  it.each([-1, 1.5, Number.NaN, 2 ** 48])('refuses the timestamp %s', (ts) => {
    expect(() => newId(ts)).toThrow(RangeError);
  });
});
