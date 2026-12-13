/** Regression tests for the combined code review (review-fixes.md): HIGH-31k and HIGH-31m. */
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const markersSet = vi.fn();
const themes: string[] = [];
let emit: (data: string) => void = () => undefined;

vi.mock('@/api/events', () => ({
  useEventLines: (_url: string | null, onLine: (data: string) => void) => {
    emit = onLine;
  },
}));
vi.mock('@monaco-editor/react', async () => {
  const React = await import('react');
  return {
    loader: { config: () => undefined },
    default: (props: { theme: string; onMount: (editor: unknown) => void }) => {
      themes.push(props.theme);
      React.useEffect(() => {
        props.onMount({ getModel: () => ({}), getDomNode: () => null });
      }, []);
      return null;
    },
  };
});
vi.mock('monaco-editor/editor/editor.api', () => ({
  editor: { setModelMarkers: markersSet, defineTheme: () => undefined },
  MarkerSeverity: { Error: 8 },
}));
vi.mock('monaco-editor/editor/editor.worker.js?worker', () => ({ default: class {} }));
vi.mock('monaco-editor/language/json/json.worker.js?worker', () => ({ default: class {} }));
vi.mock('monaco-editor/language/json/monaco.contribution.js', () => ({
  jsonDefaults: { setDiagnosticsOptions: () => undefined },
}));
vi.mock('monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js', () => ({}));
vi.mock('monaco-editor/editor/contrib/clipboard/browser/clipboard.js', () => ({}));
vi.mock('monaco-editor/editor/contrib/comment/browser/comment.js', () => ({}));
vi.mock('monaco-editor/editor/contrib/find/browser/findController.js', () => ({}));
vi.mock('monaco-editor/editor/contrib/folding/browser/folding.js', () => ({}));
vi.mock('monaco-editor/editor/contrib/hover/browser/hoverContribution.js', () => ({}));
vi.mock('monaco-editor/editor/contrib/suggest/browser/suggestController.js', () => ({}));
vi.mock('@/components/cedar-language', () => ({ registerCedar: () => undefined }));

describe('HIGH-31k the code editor', () => {
  it('follows new markers and a theme switch', async () => {
    const { default: MonacoImpl } = await vi.importActual<
      typeof import('@/components/monaco-impl')
    >('@/components/monaco-impl');
    document.documentElement.dataset.theme = 'light';
    const props = { value: 'x', language: 'cedar' as const, ariaLabel: 'policy' };
    const view = render(<MonacoImpl {...props} markers={[]} />);
    markersSet.mockClear();
    view.rerender(<MonacoImpl {...props} markers={[{ line: 2, message: 'bad' }]} />);
    expect(markersSet.mock.calls.at(-1)?.[2]).toMatchObject([{ message: 'bad' }]);
    themes.length = 0;
    await act(async () => {
      document.documentElement.dataset.theme = 'dark';
    });
    expect(themes.at(-1)).toBe('bastion-dark');
  });
});

describe('HIGH-31m the log tail', () => {
  it('keeps the newest line in view', async () => {
    const { LogsTab } = await import('@/features/servers/tabs/logs-tab');
    let tall = 0;
    const height = vi
      .spyOn(Element.prototype, 'scrollHeight', 'get')
      .mockImplementation(() => tall);
    render(<LogsTab installation={{ id: 'i1', sandboxed: true } as never} />);
    tall = 1234;
    act(() => emit('{"line":"hello"}'));
    const log = screen.getByText('hello').closest('pre') as HTMLPreElement;
    expect(log.scrollTop).toBe(1234);
    height.mockRestore();
  });
});
