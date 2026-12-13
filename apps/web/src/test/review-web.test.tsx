/** Regression tests for the combined code review (review-fixes.md): the frontend findings. */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { api, readCookie } from '@/api/client';
import { traceHref } from '@/api/views/observability';
import { revertChanges } from '@/api/views/servers';
import { readPreviewEnabled } from '@/auth/auth';
import { MarkdownPreview } from '@/components/markdown-preview';
import { ProblemScreen } from '@/components/problem';
import { currentReport } from '@/features/access/rules/cedar-report';
import { openAuthorization } from '@/features/servers/use-installation-action';
import { safeHref } from '@/lib/safe-url';
import { server } from '@/mocks/server';
import { renderRoute } from './utils';

describe('MED-15 external URLs', () => {
  it('links only to web addresses', () => {
    expect(safeHref('https://a.example/x')).toBe('https://a.example/x');
    expect(safeHref('javascript:alert(1)')).toBeUndefined();
    expect(safeHref('data:text/html,x')).toBeUndefined();
    expect(traceHref('javascript:alert(1)', 't')).toBeNull();
    expect(traceHref('https://trace.example/t/', 'ab')).toBe('https://trace.example/t/ab');
  });

  it('reports a blocked popup and never opens a script address', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(openAuthorization('https://x.example')).toBe(false);
    open.mockClear();
    expect(openAuthorization('javascript:alert(1)')).toBe(false);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });
});

describe('MED-44 client', () => {
  it('reads a cookie that is not valid percent-encoding', () => {
    expect(readCookie('a', 'a=%E0%A4%A')).toBe('%E0%A4%A');
  });

  it('honours a signal aborted before the request', async () => {
    const seen: (boolean | undefined)[] = [];
    const real = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      seen.push(init?.signal?.aborted);
      return real(input, init);
    });
    const controller = new AbortController();
    controller.abort();
    await api.get('/me', { signal: controller.signal }).catch(() => undefined);
    spy.mockRestore();
    expect(seen.every((aborted) => aborted === true)).toBe(true);
  });
});

describe('MED-44 views and components', () => {
  it('keeps the code of an unclosed fence', () => {
    render(<MarkdownPreview source={'text\n```\nrm -rf build'} />);
    expect(screen.getByText('rm -rf build')).toBeInTheDocument();
  });

  it('removes a property that had no value before', () => {
    expect(revertChanges({ a: 1, b: 2 }, [{ op: 'replace', path: '/b' } as never])).toEqual({
      a: 1,
    });
  });

  it('runs the action of a full-page problem', async () => {
    const onClick = vi.fn();
    render(<ProblemScreen error={new Error('x')} action={{ label: 'Sign in', onClick }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(onClick).toHaveBeenCalled();
  });

  it('shows a validation report only for the policy it was made for', () => {
    const report = { errors: ['bad'] };
    expect(currentReport(report, { cedar: 'a' }, 'a')).toBe(report);
    expect(currentReport(report, { cedar: 'a' }, 'b')).toBeUndefined();
  });

  it('HIGH-31o offers no role preview outside development', () => {
    expect(readPreviewEnabled('?rolePreview=1', false)).toBe(false);
  });
});

describe('MED-44 screens', () => {
  it('keeps "A person" selected while nobody is chosen yet', async () => {
    await renderRoute('/observability?scope=person');
    expect(await screen.findByRole('button', { name: 'A person' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('reports a failed backup once', async () => {
    server.use(
      http.post('*/api/v1/system/backup', () =>
        HttpResponse.json({ title: 'No', status: 500, detail: 'disk is full' }, { status: 500 }),
      ),
    );
    const { user } = await renderRoute('/settings?section=backup');
    const card = await screen.findByLabelText('Backup');
    const [pass, again] = within(card).getAllByLabelText(/passphrase|again|repeat/i);
    await user.type(pass as HTMLElement, 'a long enough passphrase');
    await user.type(again as HTMLElement, 'a long enough passphrase');
    await user.click(within(card).getByRole('button', { name: /backup/i }));
    await waitFor(() => expect(screen.getAllByText(/disk is full/).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/disk is full/)).toHaveLength(1);
  });

  it('HIGH-31n handles a refused settings change', async () => {
    const unhandled: unknown[] = [];
    const record = (error: unknown) => unhandled.push(error);
    process.on('unhandledRejection', record);
    server.use(
      http.patch('*/api/v1/settings', () =>
        HttpResponse.json({ title: 'No', status: 500, detail: 'nope' }, { status: 500 }),
      ),
    );
    const { user } = await renderRoute('/settings');
    await user.click(await screen.findByRole('button', { name: 'Save organization' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    process.off('unhandledRejection', record);
    expect(unhandled).toEqual([]);
  });

  it('does not create a second installation when saving a secret is retried', async () => {
    let created = 0;
    let refused = false;
    const count = ({ request }: { request: Request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/installations'))
        created += 1;
    };
    server.events.on('request:start', count);
    server.use(
      http.put('*/api/v1/installations/*/secrets/*', () => {
        if (refused) return undefined;
        refused = true;
        return HttpResponse.json({ title: 'No', status: 500 }, { status: 500 });
      }),
    );
    const { user } = await renderRoute('/store?entry=hubspot');
    await user.click(await screen.findByRole('button', { name: 'Install' }));
    const dialog = await screen.findByRole('dialog', { name: /Install HubSpot/ });
    await user.type(within(dialog).getByLabelText(/API key/), 'k-123');
    await user.click(within(dialog).getByRole('button', { name: 'Install' }));
    await within(dialog).findByRole('alert');
    await user.click(within(dialog).getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Installing…' })).toBeNull());
    await screen.findByRole('dialog', { name: /HubSpot is ready/ });
    server.events.removeListener('request:start', count);
    expect(created).toBe(1);
  });
});
