/** Regression tests for the combined code review (review-fixes.md): LOW-10. */
import { describe, expect, it, vi } from 'vitest';
import { globMatches } from '../src/matching';

const compiled = vi.hoisted(() => [] as string[]);
vi.mock('picomatch', async (original) => {
  const real = (await original<{ default: (...args: unknown[]) => unknown }>()).default;
  return {
    default: (glob: string, ...rest: unknown[]) => {
      compiled.push(glob);
      return real(glob, ...rest);
    },
  };
});

describe('LOW-10 compiled patterns', () => {
  it('are not kept without limit', () => {
    globMatches('first*', 'x');
    for (let i = 0; i < 1100; i++) globMatches(`other-${i}*`, 'x');
    compiled.length = 0;
    globMatches('first*', 'x');
    expect(compiled).toEqual(['first*']);
  });
});
