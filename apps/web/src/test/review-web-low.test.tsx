/** Regression tests for the combined code review (review-fixes.md): LOW-18 and the duplicate fetches of MED-44. */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { useFindings, useLatency } from '@/api/hooks/observability';
import { toMe } from '@/api/me';
import { quotaNow, quotaText } from '@/features/home/home-page';
import { overlong } from '@/features/servers/tabs/settings-tab';
import { useMediaQuery } from '@/hooks/use-media-query';
import { parseSkill } from '@/lib/frontmatter';
import { server } from '@/mocks/server';
import { captureRequests } from './capture';
import { renderRoute, testQueryClient } from './utils';

const wrapper = () => {
  const client = testQueryClient();
  client.setDefaultOptions({ queries: { retry: false, staleTime: 60_000 } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
};

describe('LOW-18 web edge cases', () => {
  it('never shows a negative amount of quota', () => {
    const over = { mode: 'left', used: 12, limit: 10 } as never;
    expect(quotaNow(over)).toBe(0);
    expect(quotaText(over)).toBe('0 left of 10');
  });

  it('names the variable that is too long', () => {
    expect(overlong({ a: 'ok', b: 'x'.repeat(4097) })).toBe('b');
    expect(overlong({ a: 'ok' })).toBeUndefined();
  });

  it.each(['just text', '- a list', '12'])('reports frontmatter that is %s', (yaml) => {
    expect(parseSkill(`---\n${yaml}\n---\nbody`).error).not.toBeNull();
  });

  it('works where there is no matchMedia', () => {
    const real = window.matchMedia;
    Object.assign(window, { matchMedia: undefined });
    try {
      const Probe = () => <p>{String(useMediaQuery('(min-width: 1px)'))}</p>;
      render(<Probe />);
      expect(screen.getByText('false')).toBeInTheDocument();
    } finally {
      window.matchMedia = real;
    }
  });

  it('puts the search box back on history navigation', async () => {
    const { router } = await renderRoute('/store');
    const box = await screen.findByRole('searchbox', { name: 'Search the store' });
    await router.navigate({ to: '/store', search: { q: 'jira' } } as never);
    await waitFor(() => expect(box).toHaveValue('jira'));
  });
});

describe('M10 a capped list of calls', () => {
  it('says that the chart shows part of them', async () => {
    server.use(
      http.get('*/api/v1/calls', () => HttpResponse.json({ items: [], nextCursor: 'more' })),
    );
    await renderRoute('/');
    expect(await screen.findByText(/Partial data/)).toBeInTheDocument();
  });
});

describe('LOW-06 the profile', () => {
  it('does not take a theme from the browser', () => {
    const me = toMe({ teams: [], orgRole: 'member', displayName: 'A', id: 'u' } as never);
    expect(me).not.toHaveProperty('theme');
  });
});

describe('LOW-18 screens', () => {
  it('shows the empty state when every server is hidden', async () => {
    await renderRoute('/', {
      prepare: (db) => {
        for (const i of db.data.servers.installations) i.hidden = true;
      },
    });
    expect(await screen.findByText('Install your first server')).toBeInTheDocument();
  });

  it('does not say that nothing waits before it knows', async () => {
    const none = () => HttpResponse.json({ items: [], nextCursor: null });
    server.use(
      http.get('*/api/v1/install-requests', () => new Promise<never>(() => undefined)),
      http.get('*/api/v1/drift-reviews', none),
      http.get('*/api/v1/catalog', none),
    );
    await renderRoute('/');
    const card = await screen.findByLabelText('Needs your decision');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(within(card).queryByText('Nothing is waiting for you.')).toBeNull();
  });

  it('closes the notifications when one of them leads elsewhere', async () => {
    const { user, router } = await renderRoute('/store');
    await user.click(await screen.findByRole('button', { name: /^Notifications/ }));
    const list = await screen.findByRole('dialog', { name: 'Notifications' });
    for (const button of within(list).getAllByRole('button')) {
      await user.click(button);
      if (router.state.location.pathname !== '/store') break;
    }
    expect(router.state.location.pathname).not.toBe('/store');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull());
  });
});

describe('MED-44 nothing is fetched twice', () => {
  const count = (calls: { path: string }[], end: string) =>
    calls.filter((c) => c.path.endsWith(end)).length;

  it('reads findings once, whether or not the names are there yet', async () => {
    const capture = captureRequests();
    const view = renderHook(() => useFindings('24h'), { wrapper: wrapper() });
    await waitFor(() => expect(view.result.current.data?.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(count(capture.calls, '/security/findings')).toBe(1);
  });

  it('keys latency on what the request holds', async () => {
    const capture = captureRequests();
    const view = renderHook(
      () => [
        useLatency({ range: '24h', scope: 'org' }),
        useLatency({ range: '24h', scope: 'team', teamId: 't' }),
      ],
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(view.result.current.every((q) => q.data)).toBe(true));
    expect(count(capture.calls, '/stats/latency')).toBe(1);
  });

  it('asks for a tool once it is typed, not for every letter', async () => {
    const capture = captureRequests();
    const { user } = await renderRoute('/activity');
    await user.type(await screen.findByRole('searchbox', { name: 'Tool' }), 'search');
    await new Promise((resolve) => setTimeout(resolve, 800));
    const asked = new Set(
      capture.calls
        .filter((c) => c.path.endsWith('/calls'))
        .map((c) => new URLSearchParams(c.search).get('item'))
        .filter(Boolean),
    );
    expect([...asked]).toEqual(['search']);
  });
});
