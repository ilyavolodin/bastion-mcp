/** Regression tests for the combined code review (review-fixes.md): INFO-08 and L2. */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { rangeWindow } from '@/api/views/observability';
import { DiffView } from '@/components/diff-view';
import { renderRoute } from './utils';

describe('INFO-08 accessibility', () => {
  it('ties a retention error to its field', async () => {
    const { user } = await renderRoute('/settings?section=retention');
    const days = await screen.findByLabelText('Audit log (days)');
    await user.clear(days);
    await user.click(screen.getByRole('button', { name: 'Save retention' }));
    const alert = await screen.findByRole('alert');
    expect(days).toHaveAttribute('aria-invalid', 'true');
    expect(days.getAttribute('aria-describedby')).toContain(alert.id);
  });

  it('keeps the tone of a line diff', () => {
    render(
      <DiffView
        mode="lines"
        tone="danger"
        left="a"
        right="b"
        leftLabel="Before"
        rightLabel="After"
      />,
    );
    expect(screen.getByText('After').parentElement?.className).toContain('bg-coral-soft');
  });
});

describe('L2 time windows', () => {
  it('are computed from the instant they are given', () => {
    // @ts-expect-error the instant is required: no hidden clock
    const hidden = () => rangeWindow('24h');
    expect(hidden).toBeTypeOf('function');
    expect(rangeWindow('1h', 3_600_000).from).toBe('1970-01-01T00:00:00.000Z');
  });
});
