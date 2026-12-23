import { fireEvent, screen, waitFor, within } from '@testing-library/react';

/** From a mode's page or a set's own page, to the Study page, where every mode and game starts. */
export async function goStudy() {
  const button = await waitFor(() => screen.queryByRole('button', { name: 'Back to Study' }) ?? within(screen.getByRole('main')).getByRole('button', { name: 'Modes' }));
  fireEvent.click(button);
  return screen.findByRole('navigation', { name: 'Study modes' });
}

/** Open a mode or game from the Study page, going there first. */
export async function goToMode(name: string) {
  // The Study page itself may still be loading.
  if (window.location.hash !== '#/study') await goStudy();
  const tile = await waitFor(() => {
    const navs = [screen.getByRole('navigation', { name: 'Study modes' }), screen.getByRole('navigation', { name: 'Games' })];
    const button = navs.flatMap((nav) => within(nav).queryAllByRole<HTMLButtonElement>('button', { name: new RegExp(`^${name}`) }))[0];
    if (!button || button.disabled) throw new Error(`No mode named ${name} to open`);
    return button;
  });
  fireEvent.click(tile);
}

/** From a mode's page, to the set's cards, the Study page's other tab. */
export async function goToSet() {
  await goStudy();
  fireEvent.click(await screen.findByRole('button', { name: /^Cards ?\d*$/ }));
}

/** The set's cards tab is open. */
export const onCards = () => screen.getByRole('button', { name: /^Cards ?\d*$/ }).getAttribute('aria-current') === 'page';

/** Pick an item of the ⋯ menu on the set's cards tab. */
export async function pickMore(item: string) {
  fireEvent.click(await screen.findByRole('button', { name: /^More for / }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

/** From anywhere, to the list of every set and quiz, by way of Study. */
export async function goToSets() {
  // A study mode fills the window: its back arrow comes before the navigation.
  const back = screen.queryByRole('button', { name: /^Back to / });
  if (back) fireEvent.click(back);
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Study/ }));
  // "See all" beside what there is, "Add one" when there is nothing, and neither on a Study page still empty of everything.
  const more = await waitFor(() => screen.queryByRole('button', { name: /^(See all|Add one)$/ }) ?? screen.getByRole('button', { name: 'Paste notes' }));
  if (more.textContent === 'Paste notes') window.location.hash = '#/sets';
  else fireEvent.click(more);
  return screen.findByRole('region', { name: 'Sets and quizzes' });
}
