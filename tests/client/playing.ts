import { fireEvent, screen, within } from '@testing-library/react';

const SETTINGS = /^(Game settings|Settings)$/;

/** Pick a value of one of a game's or study mode's settings, on the start screen or over a round. */
export function setOption(group: string, value: string): void {
  const open = screen.queryByRole('region', { name: SETTINGS });
  if (!open) openSettings();
  const panel = screen.getByRole('region', { name: SETTINGS });
  fireEvent.click(within(within(panel).getByRole('group', { name: group })).getByRole('button', { name: value }));
  if (!open) fireEvent.click(within(panel).getByRole('button', { name: 'Done' }));
}

export const setTimer = (value: 'On' | 'Off') => setOption('Timer', value);

/** Open what is behind the gear: the settings of a game or study mode. */
export const openSettings = () => fireEvent.click(within(document.querySelector<HTMLElement>('.play')!).getByRole('button', { name: 'Settings' }));

/** Where the round stands, as the bar says it: "2 of 6 pairs". */
export const count = () => document.querySelector('.play-count')?.textContent ?? '';
export const note = () => document.querySelector('.play-note')?.textContent ?? '';
export const score = () => document.querySelector('.play-score')?.textContent ?? '';
