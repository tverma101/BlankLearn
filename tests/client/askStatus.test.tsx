// @vitest-environment jsdom
/** What Ask AI shows while it works: the step under way, a line of its thinking, and a status line on other pages. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkLog, { lastResult, liveLabel, plainLine, replyLead, thinkingTail } from '../../src/client/components/WorkLog';
import AskStatus from '../../src/client/components/AskStatus';
import { doingText, type ActionRecord } from '../../src/client/ai/actions';

afterEach(cleanup);

const step = (over: Partial<ActionRecord>): ActionRecord => ({
  id: 'a1',
  tool: 'create_set',
  summary: 'Create set “Cells” with 12 cards',
  write: true,
  state: 'running',
  ...over
});

describe('doingText', () => {
  it('turns a step into what is happening now', () => {
    expect(doingText('Make study packs')).toBe('Making study packs…');
    expect(doingText('Create set “Cells” with 12 cards')).toBe('Creating set “Cells” with 12 cards…');
    expect(doingText('Look at what you have saved')).toBe('Looking at what you have saved…');
    expect(doingText('Frobnicate')).toBe('Frobnicate…');
  });
});

describe('liveLabel', () => {
  it('names the most specific thing under way', () => {
    expect(liveLabel({ actions: [] })).toBe('Working…');
    expect(liveLabel({ actions: [], thinking: 'Hmm' })).toBe('Thinking…');
    expect(liveLabel({ actions: [], drafting: 'create_study_packs', thinking: 'Hmm' })).toBe('Making study packs…');
    expect(liveLabel({ actions: [step({})], drafting: 'create_quiz' })).toBe('Creating set “Cells” with 12 cards…');
    expect(liveLabel({ actions: [step({ state: 'done' })], reply: 'Here' })).toBe('Writing the reply…');
    expect(liveLabel({ actions: [step({})], waiting: true })).toBe('Waiting for your OK');
    expect(liveLabel({ actions: [], compacting: true })).toBe('Summarizing earlier messages…');
  });
});

describe('thinkingTail', () => {
  it('shows the latest line, cut from the front', () => {
    expect(thinkingTail('First idea.\n\n  The   user wants Java classes. ')).toBe('The user wants Java classes.');
    const tail = thinkingTail(`Plan: ${'x'.repeat(300)}`, 40);
    expect(tail).toHaveLength(40);
    expect(tail.startsWith('…')).toBe(true);
  });
});

describe('live pill', () => {
  it('shows the step and a line of thinking', () => {
    render(<WorkLog live startedAt={Date.now()} label="Making study packs…" preview="The user wants Java classes." />);
    expect(screen.getByRole('button', { name: /^Making study packs… 1s/ })).toBeTruthy();
    expect(screen.getByText('The user wants Java classes.')).toBeTruthy();
  });
});

describe('AskStatus', () => {
  it('says what a running reply is doing, with the newest words from the chat', () => {
    const onView = vi.fn();
    render(<AskStatus status={{ label: 'Making study packs…', startedAt: Date.now(), detail: 'then a quiz on classes' }} onView={onView} onDismiss={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toBe('Ask AI: Making study packs…');
    expect(screen.getByText('then a quiz on classes')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View Ask AI: Making study packs…' }));
    expect(onView).toHaveBeenCalledTimes(1);
  });

  it("once done, shows the reply's first line and how long it took until dismissed", () => {
    const onView = vi.fn();
    const onDismiss = vi.fn();
    render(
      <AskStatus
        status={{ label: 'Ask AI replied', startedAt: 1, done: true, tookMs: 40_000, detail: 'Your Java Classes pack is ready' }}
        onView={onView}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe('Ask AI replied');
    expect(screen.getByText('Your Java Classes pack is ready')).toBeTruthy();
    expect(screen.getByText('40s')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View Ask AI reply' }));
    expect(onView).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('AskStatus after a problem', () => {
  it('says so in words, with what was written so far under it', () => {
    render(
      <AskStatus
        status={{ label: 'Ask AI hit a problem', startedAt: 1, done: true, tone: 'problem', detail: 'Cells have a' }}
        onView={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'View Ask AI reply' }).textContent).toBe('Ask AI hit a problem');
    expect(screen.getByText('Cells have a')).toBeTruthy();
  });
});

describe('replyLead and plainLine', () => {
  it('gives the first line of a reply as plain words', () => {
    expect(replyLead('## Saved **Java Classes**\n\nMore text')).toBe('Saved Java Classes');
    expect(replyLead('I made [Java cards](#/set/abc123) and a `quiz`.')).toBe('I made Java cards and a quiz.');
    expect(replyLead('*(stopped)*')).toBe('');
    expect(plainLine('- **Step one**: read')).toBe('Step one: read');
  });

  it('names the newest finished step by its result', () => {
    const row = (over: Partial<ActionRecord>): ActionRecord => ({ id: 'a', tool: 'create_set', summary: 'Create set “Cells”', write: true, state: 'done', ...over });
    expect(lastResult([])).toBe('');
    expect(lastResult([row({ state: 'running' })])).toBe('');
    expect(lastResult([row({}), row({ id: 'b', detail: 'Added 4 cards' })])).toBe('Done: Added 4 cards');
    expect(lastResult([row({ state: 'failed' })])).toBe('Failed: Create set “Cells”');
  });
});
