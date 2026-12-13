/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallLogWriter } from '../src/call-log';
import { otelOptionsFromEnv } from '../src/otel';
import { downstreamMcpSpan } from '../src/semconv';
import { selectTraceCarrier } from '../src/trace-context';

describe('HIGH-20 captured tool content', () => {
  it('is scrubbed and capped', () => {
    const span = downstreamMcpSpan({
      method: 'tools/call',
      captureContent: true,
      toolArguments: { password: 'hunter2', q: 'ok' },
      toolResult: 'x'.repeat(100_000),
    });
    const args = String(span.attributes['gen_ai.tool.call.arguments']);
    expect(args).not.toContain('hunter2');
    expect(args).toContain('ok');
    expect(String(span.attributes['gen_ai.tool.call.result']).length).toBeLessThan(3000);
  });
});

describe('HIGH-31e call log backoff', () => {
  afterEach(() => vi.useRealTimers());

  it('is not cut short by a row appended while a flush is failing', async () => {
    vi.useFakeTimers();
    let fail!: (error: Error) => void;
    const sink = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    );
    const writer = new CallLogWriter({
      sink,
      onDropped: () => {},
      flushIntervalMs: 10,
      backoffInitialMs: 1000,
    });
    const row = {} as never;
    writer.append(row);
    await vi.advanceTimersByTimeAsync(10);
    writer.append(row);
    fail(new Error('database away'));
    await vi.advanceTimersByTimeAsync(500);
    expect(sink).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(sink).toHaveBeenCalledTimes(2);
  });
});

describe('MED-40 telemetry', () => {
  it('an empty sample ratio means the default, not zero', () => {
    expect(otelOptionsFromEnv({ BASTION_TRACE_SAMPLE_RATIO: '' }, 'id')?.sampleRatio).toBe(1);
  });

  it('header names are matched whatever their case', () => {
    expect(selectTraceCarrier(undefined, { TraceParent: 'p', Baggage: 'b' })).toEqual({
      traceparent: 'p',
      baggage: 'b',
    });
  });
});
