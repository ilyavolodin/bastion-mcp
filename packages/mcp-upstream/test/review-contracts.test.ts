/** Regression tests for the combined code review (review-fixes.md): MED-39. */
import { describe, expect, it } from 'vitest';
import { CapTracker } from '../src/connectors/caps';

describe('MED-39 the size cap', () => {
  it('leaves a response without a body alone, whatever length it declares', () => {
    const caps = new CapTracker({ installation: 'i', messageBytes: 1 });
    const empty = new Response(null, { status: 304, headers: { 'content-length': '10' } });
    expect(caps.wrap(empty).status).toBe(304);
  });
});
