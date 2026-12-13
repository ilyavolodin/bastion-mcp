/** Regression tests for the combined code review (review-fixes.md): LOW-21. */
import { describe, expect, it } from 'vitest';
import { osvPackagesFor } from '../src/policy';

describe('LOW-21 the npm lockfile', () => {
  it('does not check a linked workspace entry as a registry package', () => {
    const content = JSON.stringify({
      packages: {
        'node_modules/local': { version: '1.0.0', link: true },
        'node_modules/real': { version: '2.0.0' },
      },
    });
    const found = osvPackagesFor(
      { type: 'package', runtime: 'npm', identifier: 'root', version: '1.0.0' } as never,
      { kind: 'npm-shrinkwrap', content },
    );
    expect(found.map((p) => p.name).sort()).toEqual(['real', 'root']);
  });
});
