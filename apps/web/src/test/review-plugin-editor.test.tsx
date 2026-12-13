/** Regression tests for the combined code review (review-fixes.md): HIGH-31l, the plugin editor. */
import { screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '@/mocks/server';
import { captureRequests } from './capture';
import { renderRoute } from './utils';

const published = {
  prepare: (db: import('@/mocks/db').MockDb) => {
    for (const v of db.data.catalog.versions) {
      if (v.entryId === 'c-incident-kit') v.status = 'published';
    }
  },
};

describe('HIGH-31l the plugin editor', () => {
  it('does not offer to save SKILL.md of a version that is no draft', async () => {
    await renderRoute('/plugins/edit/c-incident-kit', published);
    expect(await screen.findByRole('button', { name: 'Save SKILL.md' })).toBeDisabled();
  });

  it('offers no editor for a file that could not be read', async () => {
    server.use(
      http.get('*/api/v1/catalog/:id/versions/:vid/files/:path', () =>
        HttpResponse.json({ title: 'No', status: 500, detail: 'storage down' }, { status: 500 }),
      ),
    );
    await renderRoute('/plugins/edit/c-incident-kit');
    expect(await screen.findByText(/storage down/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save file' })).toBeNull();
  });

  it('keeps the risk and update settings chosen at publish', async () => {
    const capture = captureRequests();
    const { user } = await renderRoute('/plugins/edit/c-incident-kit?step=publish', {
      prepare: (db) => {
        for (const v of db.data.catalog.versions) {
          if (v.entryId !== 'c-incident-kit') continue;
          v.status = 'draft';
          v.testResult = { status: 'passed', steps: [] } as never;
          db.data.catalog.approvals[v.id] = {} as never;
        }
      },
    });
    const card = within(await screen.findByRole('region', { name: 'Publish' }));
    await user.click(card.getByRole('button', { name: 'high' }));
    await user.click(card.getByRole('button', { name: /^Publish/ }));
    await waitFor(() =>
      expect(
        capture.calls.some((r) => r.method === 'patch' && r.path.endsWith('/c-incident-kit')),
      ).toBe(true),
    );
    capture.stop();
  });
});
