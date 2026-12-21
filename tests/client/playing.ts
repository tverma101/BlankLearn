import { fireEvent, screen, within } from '@testing-library/react';

/** Pick a value of one of a game's settings, on the start screen or over a round. */
export function setOption(group: string, value: string): void {
  const open = screen.queryByRole('region', { name: 'Game settings' });
  if (!open) fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  const panel = screen.getByRole('region', { name: 'Game settings' });
  fireEvent.click(within(within(panel).getByRole('group', { name: group })).getByRole('button', { name: value }));
  if (!open) fireEvent.click(within(panel).getByRole('button', { name: 'Done' }));
}

export const setTimer = (value: 'On' | 'Off') => setOption('Timer', value);

/** Where the round stands, as the bar says it: "2 of 6 pairs". */
export const count = () => document.querySelector('.play-count')?.textContent ?? '';
export const note = () => document.querySelector('.play-note')?.textContent ?? '';
export const score = () => document.querySelector('.play-score')?.textContent ?? '';
