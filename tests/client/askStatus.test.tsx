// @vitest-environment jsdom
/** What Ask AI shows while it works: the step under way, a line of its thinking, and a status line on other pages. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorkLog, { liveLabel, thinkingTail } from '../../src/client/components/WorkLog';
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
  it('says what a running reply is doing, then stays once it is done until dismissed', () => {
    const onView = vi.fn();
    const onDismiss = vi.fn();
    const { rerender } = render(<AskStatus status={{ label: 'Making study packs…', startedAt: Date.now() }} onView={onView} onDismiss={onDismiss} />);
    expect(screen.getByRole('status').textContent).toBe('Ask AI: Making study packs…');
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View Ask AI: Making study packs…' }));
    expect(onView).toHaveBeenCalledTimes(1);

    rerender(<AskStatus status={null} onView={onView} onDismiss={onDismiss} />);
    expect(screen.getByRole('status').textContent).toBe('Ask AI replied');
    fireEvent.click(screen.getByRole('button', { name: 'View Ask AI reply' }));
    expect(onView).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
