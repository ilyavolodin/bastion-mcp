/** Regression tests for the combined code review (review-fixes.md): L1. */
import { describe, expect, it } from 'vitest';
import { installNeedsSetup } from '../src';

describe('L1 whether an installation needs setup', () => {
  const none = { variables: [], secrets: [] };
  it.each([
    ['nothing to enter', {}, none, false],
    ['a required variable', {}, { variables: [{ required: true }] }, true],
    [
      'a required variable with a default',
      {},
      { variables: [{ required: true, default: 'x' }] },
      false,
    ],
    ['an optional variable', {}, { variables: [{ required: false }] }, false],
    ['a secret', {}, { secrets: [{}] }, true],
    ['an account to connect', { auth: { mode: 'oauth' } }, none, true],
    ['a personal key', { auth: { mode: 'userSecret' } }, null, true],
  ])('%s', (_name, spec, form, expected) => {
    expect(installNeedsSetup(spec, form)).toBe(expected);
  });
});
