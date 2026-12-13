/** Regression tests for the combined code review (review-fixes.md): HIGH-31i, HIGH-31j, M9, M10. */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { useRunTest } from '@/api/hooks/catalog';
import { useCallSeries } from '@/api/hooks/observability';
import { server } from '@/mocks/server';
import { testQueryClient } from './utils';

const DAY = 86_400_000;

const wrapper = () => {
  const client = testQueryClient();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
};

const captureCalls = (nextCursor: string | null = null) => {
  const seen: URL[] = [];
  server.use(
    http.get('*/api/v1/calls', ({ request }) => {
      seen.push(new URL(request.url));
      return HttpResponse.json({ items: [], nextCursor });
    }),
  );
  return seen;
};

const series = async (args: Parameters<typeof useCallSeries>[0]) => {
  const view = renderHook(() => useCallSeries(args), { wrapper: wrapper() });
  await waitFor(() => expect(view.result.current.data).toBeDefined());
  return view.result.current.data;
};

describe('HIGH-31j a personal series covers the chosen range', () => {
  it.each([
    ['14d', 14],
    ['90d', 90],
  ] as const)('%s asks for %i days of calls', async (range, days) => {
    const seen = captureCalls();
    await series({ range, scope: 'me' });
    const url = seen[0] as URL;
    const span =
      Date.parse(url.searchParams.get('to') ?? '') - Date.parse(url.searchParams.get('from') ?? '');
    expect(Math.round(span / DAY)).toBe(days);
  });
});

describe('M9 the chart follows the table filters', () => {
  it('asks for the same calls', async () => {
    const seen = captureCalls();
    await series({
      range: '24h',
      scope: 'org',
      filters: { installationId: 'inst-x', item: 'search', outcome: 'ok' },
    });
    const url = seen[0] as URL;
    expect(url.searchParams.get('installation')).toBe('inst-x');
    expect(url.searchParams.get('item')).toBe('search');
    expect(url.searchParams.get('outcome')).toBe('ok');
  });
});

describe('M10 a series cut off by paging says so', () => {
  it('is marked partial', async () => {
    captureCalls('more');
    expect((await series({ range: '24h', scope: 'me' }))?.partial).toBe(true);
  });

  it('is not when everything was read', async () => {
    captureCalls();
    expect((await series({ range: '24h', scope: 'me' }))?.partial).toBe(false);
  });
});

describe('HIGH-31i a test run of a just saved draft', () => {
  it('is posted to that version', async () => {
    const paths: string[] = [];
    server.use(
      http.post('*/api/v1/catalog/*', ({ request }) => {
        paths.push(new URL(request.url).pathname);
        return HttpResponse.json({});
      }),
    );
    const view = renderHook(() => useRunTest('e1', ''), { wrapper: wrapper() });
    await act(async () => {
      await view.result.current.mutateAsync({ versionId: 'v9' });
    });
    expect(paths).toEqual(['/api/v1/catalog/e1/versions/v9/test']);
  });
});
