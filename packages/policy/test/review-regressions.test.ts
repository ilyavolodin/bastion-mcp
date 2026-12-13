/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import * as wasm from '@cedar-policy/cedar-wasm/nodejs';
import { describe, expect, it, vi } from 'vitest';
import type { VisibilityResource } from '../src';
import { PolicyEngine, toolRuleRowSchema, validateCustomPolicy } from '../src';
import { context, data, instMember, member, tool } from './fixtures';

vi.mock('@cedar-policy/cedar-wasm/nodejs', async (original) => {
  const actual = await original<typeof wasm>();
  return { ...actual, preparsePolicySet: vi.fn(actual.preparsePolicySet) };
});

const seeTool = { principal: member, action: 'seeTool', context } as const;

describe('CRIT-02 filterVisible with `resource in <leaf>`', () => {
  const engine = PolicyEngine.create(
    data({
      customPolicies: [
        {
          id: 'hide',
          cedar: `forbid (principal, action == Bastion::Action::"seeTool", resource) when { resource in Bastion::Tool::"${instMember.id}/secret_tool" };`,
        },
      ],
    }),
  );

  it('does not let one tool share a cached decision with another', () => {
    const benign = tool(instMember, 'benign_tool');
    const secret = tool(instMember, 'secret_tool');
    // The fixture decides which id a tool entity has; the policy above must name it.
    expect(engine.authorize({ ...seeTool, resource: secret }).decision).toBe('deny');
    for (const items of [
      [benign, secret],
      [secret, benign],
    ]) {
      const { visible } = engine.filterVisible(seeTool, items as VisibilityResource[]);
      expect(visible.map((t) => t.type === 'Tool' && t.name)).toEqual(['benign_tool']);
    }
  });
});

describe('HIGH-06 forbid rules on arguments survive the tag limits', () => {
  const engine = PolicyEngine.create(
    data({
      rules: [
        {
          id: 'no-prod',
          effect: 'forbid',
          when: { args: [{ op: 'like', name: 'target', pattern: '*prod*' }] },
        },
      ],
    }),
  );
  const call = (args: Record<string, unknown>) =>
    engine.authorize({
      principal: member,
      action: 'callTool',
      resource: tool(instMember, 'deploy'),
      context,
      call: args,
    }).decision;

  it('still sees the argument after 64 decoys', () => {
    const decoys = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`d${i}`, i]));
    expect(call({ ...decoys, target: 'prod' })).toBe('deny');
  });

  it('matches the whole value, not only its first 256 characters', () => {
    expect(call({ target: `${'a'.repeat(300)}prod` })).toBe('deny');
  });

  it('also covers tag names written in custom policies', () => {
    const custom = PolicyEngine.create(
      data({
        customPolicies: [
          {
            id: 'c',
            cedar: `forbid (principal, action == Bastion::Action::"callTool", resource) when { context has call && context.call.hasTag("target") && context.call.getTag("target") == "prod" };`,
          },
        ],
      }),
    );
    const decoys = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`d${i}`, i]));
    const decision = custom.authorize({
      principal: member,
      action: 'callTool',
      resource: tool(instMember, 'deploy'),
      context,
      call: { ...decoys, target: 'prod' },
    }).decision;
    expect(decision).toBe('deny');
  });
});

describe('MED-09 ipCidrs', () => {
  const rule = (ipCidrs: string[]) =>
    toolRuleRowSchema.safeParse({ id: 'r', effect: 'forbid', when: { ipCidrs } }).success;

  it.each(['999.999.999.999/99', '10.0.0.0/33', 'fd00::/200', '1.2.3', 'abc'])(
    'rejects %s, which Cedar would skip at evaluation',
    (value) => {
      expect(rule([value])).toBe(false);
    },
  );

  it('accepts addresses and CIDRs', () => {
    expect(rule(['10.0.0.1', '10.0.0.0/8', '::1', 'fd00::/8'])).toBe(true);
  });
});

describe('MED-31 compiled-set slots', () => {
  const slotsUsed = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => c[0] as string);

  it('validating a custom policy does not take production slots', () => {
    const spy = vi.mocked(wasm.preparsePolicySet);
    spy.mockClear();
    validateCustomPolicy(
      'forbid (principal, action == Bastion::Action::"seeTool", resource) when { principal == Bastion::User::"x" };',
      [
        {
          name: 't',
          request: {
            principal: member,
            action: 'seeTool',
            resource: tool(instMember, 'a'),
            context,
          },
          expect: 'allow',
        },
      ],
      data(),
      new Date(0),
    );
    expect(slotsUsed(spy).length).toBeGreaterThan(0);
    expect(slotsUsed(spy).every((slot) => slot.startsWith('bastion-scratch-'))).toBe(true);
  });

  it('reuses the slot of a set that failed to parse', () => {
    const engine = PolicyEngine.create(data());
    const spy = vi.mocked(wasm.preparsePolicySet);
    spy.mockClear();
    spy.mockReturnValueOnce({ type: 'failure', errors: [] } as never);
    expect(() => engine.authorize({ ...seeTool, resource: tool(instMember, 'a') })).toThrow();
    engine.authorize({ ...seeTool, resource: tool(instMember, 'a') });
    const [first, second] = slotsUsed(spy);
    expect(second).toBe(first);
  });
});
