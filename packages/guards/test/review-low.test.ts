/** Regression tests for the combined code review (review-fixes.md): LOW-08. */
import { describe, expect, it } from 'vitest';
import { createLlmJudgeGuard } from '../src/guards/llm-judge';
import { input, seg } from './helpers';

describe('LOW-08 the judge boundary token', () => {
  it('gives up when every candidate occurs in the content', async () => {
    let asked = 0;
    const guard = createLlmJudgeGuard({
      fetch: async () => new Response('{}'),
      secrets: {} as never,
      systemPrompt: 'judge {{token}}',
      nonce: () => {
        asked += 1;
        if (asked > 500) throw new Error('still asking');
        return 'aaaa';
      },
    } as never);
    await guard
      .evaluate(
        input('response', [seg('aaaa')]),
        { endpoint: 'http://judge.test/v1', model: 'm', timeoutMs: 1000 } as never,
        new AbortController().signal,
      )
      .catch(() => undefined);
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(100);
  });
});
