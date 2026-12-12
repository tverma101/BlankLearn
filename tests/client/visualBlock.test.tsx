// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Markdown from '../../src/client/components/Markdown';
import { VisualHostContext, type VisualHost } from '../../src/client/components/visuals/context';
import type { SetProgress } from '../../src/client/studyStore';

// The drawing libraries need a real layout engine; jsdom has none. The card
// around them (states, tools, data, expand) is what these tests cover.
vi.mock('../../src/client/components/visuals/MermaidView', () => ({
  default: ({ label, expanded }: { label: string; expanded: boolean }) => <div data-testid="mermaid-view">{`${label}${expanded ? ' (big)' : ''}`}</div>
}));
// `net` stands in for a library download: a lazy chunk that didn't arrive rejects as the view renders.
const net = vi.hoisted(() => ({ vegaDown: false, plotError: 'Drawing failed' }));
vi.mock('../../src/client/components/visuals/VegaView', () => ({
  default: ({ label }: { label: string }) => {
    if (net.vegaDown) throw new TypeError('Failed to fetch dynamically imported module: /assets/VegaView.js');
    return <div data-testid="vega-view">{label}</div>;
  }
}));
vi.mock('../../src/client/components/visuals/PlotView', () => ({
  default: ({ label, onError }: { label: string; onError: (m: string) => void }) => (
    <button type="button" data-testid="plot-view" onClick={() => onError(net.plotError)}>
      {label}
    </button>
  )
}));

afterEach(cleanup);

const fence = (lang: string, body: string, close = true) => `Here:\n\n\`\`\`${lang}\n${body}\n${close ? '```\n' : ''}`;

const progress: SetProgress = {
  starred: [],
  known: [],
  learning: [],
  mastery: {},
  testBest: null,
  matchBest: null,
  cardCount: 4,
  edits: {},
  review: {
    card_0000000000000001: { box: 1, due: 100, seen: 1, misses: 1 },
    card_0000000000000002: { box: 5, due: 100, seen: 3, misses: 0 },
    card_0000000000000003: { box: 3, due: 104, seen: 2, misses: 0 }
  },
  attempts: []
};

const host = (over: Partial<VisualHost> = {}): VisualHost => ({
  data: { sets: () => [{ id: 'abc123', title: 'Cell biology' } as never], progress: () => progress, today: () => 100 },
  ...over
});

const renderWith = (text: string, value: VisualHost = {}, live = false) =>
  render(
    <VisualHostContext.Provider value={value}>
      <Markdown text={text} live={live} />
    </VisualHostContext.Provider>
  );

describe('visuals in AI replies', () => {
  it('draws a Mermaid fence in a titled card with its tools', async () => {
    renderWith(fence('mermaid', 'flowchart TD\n  A --> B'));
    const figure = screen.getByRole('figure', { name: 'Diagram · flowchart' });
    expect((await within(figure).findByTestId('mermaid-view')).textContent).toContain('Diagram · flowchart');
    expect(within(figure).getByRole('button', { name: 'Expand diagram' })).toBeTruthy();
    expect(within(figure).getByRole('button', { name: 'Save diagram as SVG' })).toBeTruthy();
    fireEvent.click(within(figure).getByRole('button', { name: 'Source' }));
    expect(within(figure).getByText(/A --> B/)).toBeTruthy();
  });

  it('waits for a block still being written instead of showing its source', () => {
    const { rerender } = renderWith(fence('mermaid', 'flowchart TD\n  A --> B', false), {}, true);
    expect((screen.getByRole('status')).textContent).toContain('Drawing diagram…');
    expect(screen.queryByText(/A --> B/)).toBeNull();
    rerender(<Markdown text={fence('mermaid', 'flowchart TD\n  A --> B')} live />);
    expect(screen.queryByText('Drawing diagram…')).toBeNull();
  });

  it('shows a chart’s data as a table and notes where the values came from', async () => {
    renderWith(fence('vega-lite', JSON.stringify({ title: 'Alkanes', data: { values: [{ alkane: 'Methane', bp: -162 }] }, mark: 'bar' })));
    const figure = screen.getByRole('figure', { name: 'Chart · Alkanes' });
    expect(await within(figure).findByTestId('vega-view')).toBeTruthy();
    expect(within(figure).getByText('Values come from the AI’s reply. Check them against your notes.')).toBeTruthy();
    fireEvent.click(within(figure).getByRole('button', { name: 'Data' }));
    expect(within(figure).getByRole('columnheader', { name: 'alkane' })).toBeTruthy();
    expect(within(figure).getByRole('cell', { name: '-162' })).toBeTruthy();
  });

  it('refuses a chart that loads a URL, with the source and a fix request', () => {
    const onAsk = vi.fn();
    renderWith(fence('vega-lite', '{"data":{"url":"https://example.com/a.csv"},"mark":"bar"}'), { onAsk });
    const figure = screen.getByRole('figure', { name: 'Chart' });
    expect(within(figure).getByText(/Couldn’t draw this chart\./)).toBeTruthy();
    expect(within(figure).queryByTestId('vega-view')).toBeNull();
    fireEvent.click(within(figure).getByRole('button', { name: 'Show source' }));
    expect(within(figure).getByText(/example\.com/)).toBeTruthy();
    fireEvent.click(within(figure).getByRole('button', { name: 'Ask AI to fix it' }));
    expect(onAsk).toHaveBeenCalledWith(expect.stringContaining('```vega-lite'));
  });

  it('reports a drawing that fails after loading', async () => {
    renderWith(fence('plot', '{"title":"Waves","fns":["sin(x)"]}'));
    fireEvent.click(await screen.findByTestId('plot-view'));
    expect(screen.getByText(/Couldn’t draw this graph\./).closest('p')?.textContent).toContain('Drawing failed');
  });

  it('keeps a failed library download inside its card, and Try again fetches it afresh', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    net.vegaDown = true;
    try {
      renderWith(fence('vega-lite', '{"data":{"values":[{"a":1}]},"mark":"bar","encoding":{"x":{"field":"a"}}}'), host({ onAsk: vi.fn() }));
      expect(await screen.findByText(/Couldn’t load the chart tools\./)).toBeTruthy();
      // A connection problem isn't the AI's fault, so there is nothing to ask it to fix.
      expect(screen.queryByRole('button', { name: 'Ask AI to fix it' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Expand chart' })).toBeNull();
      net.vegaDown = false;
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('vega-view')).toBeTruthy();
      expect(screen.queryByText(/Couldn’t load/)).toBeNull();
    } finally {
      net.vegaDown = false;
      quiet.mockRestore();
    }
  });

  it('treats a part of a library that failed to download as a connection problem', async () => {
    net.plotError = 'Importing a module script failed.';
    try {
      renderWith(fence('plot', '{"title":"Waves","fns":["sin(x)"]}'), host({ onAsk: vi.fn() }));
      fireEvent.click(await screen.findByTestId('plot-view'));
      expect(screen.getByText(/Couldn’t load the graph tools\./)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Ask AI to fix it' })).toBeNull();
    } finally {
      net.plotError = 'Drawing failed';
    }
  });

  it('opens a drawing large and closes it with Escape', async () => {
    renderWith(fence('mermaid', 'mindmap\n  root'));
    fireEvent.click(screen.getByRole('button', { name: 'Expand diagram' }));
    const dialog = screen.getByRole('dialog', { name: 'Diagram · mind map' });
    expect(await within(dialog).findByText('Diagram · mind map (big)')).toBeTruthy();
    const close = within(dialog).getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(close);
    // Tab goes round the dialog, never to the page behind it.
    const stops = within(dialog).getAllByRole('button');
    stops[stops.length - 1]!.focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(stops[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(stops[stops.length - 1]);
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('draws progress from saved data, never from the reply', () => {
    renderWith(fence('stats', '{"view":"forecast","set":"abc123","days":7}'), host());
    const figure = screen.getByRole('figure', { name: 'Your progress · Cell biology' });
    expect(within(figure).getByText('Due over the next 7 days')).toBeTruthy();
    expect(within(figure).getByText('2 cards due now')).toBeTruthy();
    expect(within(figure).getByRole('link', { name: 'Study this set →' }).getAttribute('href')).toBe('#/set/abc123/flashcards');
    fireEvent.click(within(figure).getByRole('button', { name: 'Data' }));
    expect(within(figure).getAllByRole('row')).toHaveLength(8);
  });

  it('shows mastery with unseen cards', () => {
    renderWith(fence('stats', 'mastery'), host());
    expect(screen.getByText('1 of 4 cards memorized')).toBeTruthy();
    expect(screen.getByText(/1 not studied yet/)).toBeTruthy();
  });

  it('says why progress can’t be shown', () => {
    renderWith(fence('stats', '{"view":"forecast"}'));
    expect(screen.getByText('Progress charts show in Ask AI, next to your saved progress.')).toBeTruthy();
    cleanup();
    renderWith(fence('stats', '{"view":"forecast","set":"gone99"}'), host());
    expect(screen.getByText('That set isn’t in your library any more.')).toBeTruthy();
  });

  it('leaves other code blocks and cards alone', () => {
    renderWith('```js\nconst a = 1;\n```\n\n```cards\nATP | energy\n```\n');
    expect(document.querySelector('.code-block pre')?.textContent).toBe('const a = 1;');
    expect(screen.getByRole('rowheader', { name: 'ATP' })).toBeTruthy();
    expect(screen.queryByRole('figure')).toBeNull();
  });
});
