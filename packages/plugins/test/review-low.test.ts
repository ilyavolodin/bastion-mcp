/** Regression tests for the combined code review (review-fixes.md): L4. */
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { expectGolden } from './helpers/fixtures';

const golden = join(dirname(fileURLToPath(import.meta.url)), 'golden', 'review-missing.golden');

describe('L4 golden files', () => {
  it('fails on a missing baseline and writes nothing', () => {
    const update = process.env.UPDATE_GOLDEN;
    delete process.env.UPDATE_GOLDEN;
    try {
      expect(() => expectGolden('review-missing', 'anything')).toThrow(/UPDATE_GOLDEN/);
      expect(existsSync(golden)).toBe(false);
    } finally {
      rmSync(golden, { force: true });
      if (update !== undefined) process.env.UPDATE_GOLDEN = update;
    }
  });
});
