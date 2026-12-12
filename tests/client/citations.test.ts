// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  citeParts,
  findCiteSource,
  highlightQuote,
  pendingCitation,
  prepareCiteSources,
  quoteInSource,
  splitCitations,
  type CiteSource
} from '../../src/client/ai/citations';

const NOTE: CiteSource = {
  id: 'note0001',
  kind: 'note',
  title: 'Cells',
  text: '# Cells\n\n- **Mitochondria**: makes ATP through respiration\n- The rate $k = 2$ doubles each `hour`\nRivers   flow\n\ndownhill to the sea.'
};
const OTHER: CiteSource = { id: 'note0002', kind: 'note', title: 'Geography', text: 'Rivers flow downhill to the sea.' };

describe('citation verification', () => {
  const prepared = prepareCiteSources([NOTE, OTHER]);

  it('verifies a quote that occurs exactly', () => {
    expect(quoteInSource('makes ATP through respiration', NOTE.text)).toBe(true);
    expect(findCiteSource(prepared, 'makes ATP through respiration')?.id).toBe('note0001');
  });

  it('verifies across whitespace differences', () => {
    expect(quoteInSource('Rivers flow downhill to the sea.', NOTE.text)).toBe(true);
    expect(quoteInSource('Rivers   flow\ndownhill   to the sea.', NOTE.text)).toBe(true);
    expect(findCiteSource(prepared, 'Rivers flow downhill to the sea.')?.id).toBe('note0001');
  });

  it('rejects a fabricated quote', () => {
    expect(quoteInSource('Penguins photosynthesise by moonlight', NOTE.text)).toBe(false);
    expect(findCiteSource(prepared, 'Penguins photosynthesise by moonlight')).toBeNull();
  });

  it('sees through Markdown and math marks on both sides', () => {
    // Source has emphasis, code ticks and math dollars; the quote drops them.
    expect(quoteInSource('Mitochondria: makes ATP through respiration', NOTE.text)).toBe(true);
    expect(quoteInSource('The rate k = 2 doubles each hour', NOTE.text)).toBe(true);
    // And the other way round: the quote keeps the marks.
    expect(quoteInSource('**Mitochondria**: makes ATP', NOTE.text)).toBe(true);
    expect(quoteInSource('The rate $k = 2$ doubles', NOTE.text)).toBe(true);
  });

  it('is case-insensitive but never verifies a stub', () => {
    expect(quoteInSource('MITOCHONDRIA: MAKES ATP', NOTE.text)).toBe(true);
    expect(quoteInSource('AT', NOTE.text)).toBe(false);
    expect(quoteInSource('   ', NOTE.text)).toBe(false);
  });
});

describe('splitting a reply at citations', () => {
  it('splits finished markers and verifies each one', () => {
    const prepared = prepareCiteSources([NOTE]);
    const parts = citeParts('Mitochondria make ATP. [[cite:Mitochondria: makes ATP through respiration]] Penguins too. [[cite:invented words here]]', prepared);
    expect(parts.map((p) => p.type)).toEqual(['text', 'cite', 'text', 'cite']);
    expect(parts[1]).toMatchObject({ type: 'cite', verified: true });
    expect(parts[3]).toMatchObject({ type: 'cite', verified: false, source: null });
  });

  it('leaves an unterminated marker as plain text while streaming', () => {
    const parts = splitCitations('Half a citation [[cite:still arriving');
    expect(parts).toEqual([{ type: 'text', text: 'Half a citation [[cite:still arriving' }]);
  });

  it('keeps an empty citation as a citation, so it can be marked unverified', () => {
    const parts = citeParts('Claim. [[cite:  ]]', prepareCiteSources([NOTE]));
    expect(parts[1]).toMatchObject({ type: 'cite', quote: '', verified: false });
  });
});

describe('highlighting the passage in a note', () => {
  it('wraps the passage even when inline marks split it', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>The <strong>mitochondria</strong> makes ATP every day.</p>';
    document.body.appendChild(div);
    expect(highlightQuote(div, 'mitochondria makes ATP')).toBe(true);
    const mark = div.querySelector('mark.cite-highlight');
    expect(mark?.textContent).toBe('mitochondria makes ATP');
    div.remove();
  });

  it('finds nothing and marks nothing when the passage is gone', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>Edited beyond recognition.</p>';
    document.body.appendChild(div);
    expect(highlightQuote(div, 'mitochondria makes ATP')).toBe(false);
    expect(div.querySelector('mark')).toBeNull();
    div.remove();
  });
});

describe('the pending citation handoff', () => {
  it('round-trips through storage and rejects malformed rows', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null };
    expect(pendingCitation(storage)).toBeNull();
    store.set('blanklearn:cite:v1', JSON.stringify({ noteId: 'note0001', quote: 'makes ATP' }));
    expect(pendingCitation(storage)).toEqual({ noteId: 'note0001', quote: 'makes ATP' });
    store.set('blanklearn:cite:v1', JSON.stringify({ noteId: '../etc', quote: 'x' }));
    expect(pendingCitation(storage)).toBeNull();
    store.set('blanklearn:cite:v1', 'not json');
    expect(pendingCitation(storage)).toBeNull();
  });
});
