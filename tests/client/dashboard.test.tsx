// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Dashboard from '../../src/client/components/Dashboard';
import { updateStoredProgress } from '../../src/client/studyStore';
import { today } from '../../src/client/progress';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const id = (n: number) => `card_${String(n).padStart(16, '0')}`;

function show(props: Partial<Parameters<typeof Dashboard>[0]> = {}) {
  const on = { onStudySet: vi.fn(), onReview: vi.fn(), onNewSet: vi.fn(), onSettings: vi.fn() };
  render(<Dashboard sets={[{ id: 'java', title: 'Java basics' }, { id: 'new', title: 'Calculus' }]} day={today()} dailyGoal={20} {...on} {...props} />);
  return on;
}

it('counts today, what is due and what is memorized, and leads on from each', () => {
  updateStoredProgress('java', (p) => ({
    ...p,
    cardCount: 4,
    review: { [id(1)]: { box: 5, due: today() + 9, seen: 6, misses: 0 }, [id(2)]: { box: 2, due: 0, seen: 2, misses: 1 } },
    attempts: [{ at: Date.now(), mode: 'learn', correct: 8, total: 10, missed: [] }]
  }));
  const on = show();
  const goal = screen.getByRole('progressbar', { name: 'Daily goal' });
  expect(goal.getAttribute('aria-valuenow')).toBe('10');
  expect(goal.querySelectorAll('.is-lit')).toHaveLength(5);
  // A role on the <dd> itself would break the list for screen readers.
  expect(goal.parentElement?.tagName).toBe('DD');
  expect(screen.getByText('Studied on 1 of the last 28 days')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(on.onReview).toHaveBeenCalled();

  const [java, calculus] = within(screen.getByRole('region', { name: 'Memorized' })).getAllByRole('button');
  expect(java!.textContent).toBe('Java basics1 due1 of 4');
  expect(calculus!.textContent).toBe('CalculusNot studied yet');
  fireEvent.click(java!);
  expect(on.onStudySet).toHaveBeenCalledWith('java');
});

it('has no goal bar without a goal, and no Review button with nothing due', () => {
  show({ dailyGoal: 0 });
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('button', { name: 'Set a goal' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
  expect(screen.getByText('All caught up')).toBeTruthy();
});
