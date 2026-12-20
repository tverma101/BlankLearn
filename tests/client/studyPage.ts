import { fireEvent, screen, waitFor, within } from '@testing-library/react';

/** From a mode's page or a set's own page, to the Study page, where every mode and game starts. */
export async function goStudy() {
  // The sample's page has a Study breadcrumb too; the page's own button comes after it.
  const button = await waitFor(() => screen.queryByRole('button', { name: 'Back to Study' }) ?? within(screen.getByRole('main')).getAllByRole('button', { name: 'Study' }).at(-1)!);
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

/** From a mode's page, to the set's own page in the library, where its notes and cards are. */
export function goToSet() {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getAllByRole('button').at(-1)!);
}
