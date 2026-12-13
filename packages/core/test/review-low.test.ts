/** Regression tests for the combined code review (review-fixes.md): LOW-12. */
import { describe, expect, it } from 'vitest';
import { unwrapRequestState, wrapRequestState } from '../src';

const binding = {
  principalId: 'p',
  endpointId: 'e',
  installationId: 'i',
  method: 'tools/call',
  name: 'n',
  args: {},
};

describe('LOW-12 request state time', () => {
  it('is given in seconds, and the option says so', () => {
    const ring = { activeKid: 'k', keys: new Map([['k', Buffer.alloc(32, 1)]]) };
    const state = wrapRequestState(ring, binding, { nowSeconds: 1000 });
    expect(() => unwrapRequestState(ring, state, binding, { nowSeconds: 1001 })).not.toThrow();
    expect(() => unwrapRequestState(ring, state, binding, { nowSeconds: 1_000_000 })).toThrow();
  });
});
