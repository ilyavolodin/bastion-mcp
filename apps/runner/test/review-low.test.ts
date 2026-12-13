/** Regression tests for the combined code review (review-fixes.md): LOW-15. */
import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../src/install';
import { startSecrets } from '../src/server';

describe('LOW-15 runner redaction', () => {
  it('redacts the proxy password on its own, as tools print it', () => {
    const secrets = startSecrets({
      egress: { proxyUrl: 'http://inst-1:s3cretToken%40x@proxy:3128' },
      env: { KEY: 'value-of-key' },
    });
    expect(redactSecrets('auth failed for s3cretToken@x', secrets)).not.toContain('s3cretToken');
    expect(redactSecrets('header s3cretToken%40x', secrets)).not.toContain('s3cretToken');
  });
});
