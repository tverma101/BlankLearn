// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { isStudyShortcutTarget } from '../../src/client/studyKeys';

afterEach(() => { document.body.replaceChildren(); });

it('allows the closed same-frame gear after Settings but not an open panel, other gear or dialog', () => {
  document.body.innerHTML = `<section class="play">
    <header class="play-bar"><button aria-label="Settings" aria-expanded="false"></button></header>
    <section id="mode"><input/><button>Answer</button></section>
  </section>
  <section class="play"><header class="play-bar"><button aria-label="Settings" aria-expanded="false"></button></header></section>`;
  const region = document.getElementById('mode')!;
  const [gear, otherGear] = document.querySelectorAll('button[aria-label="Settings"]');
  expect(isStudyShortcutTarget(gear!, region)).toBe(true);
  expect(isStudyShortcutTarget(otherGear!, region)).toBe(false);
  expect(isStudyShortcutTarget(gear!, null)).toBe(false);
  expect(isStudyShortcutTarget(region.querySelector('input'), region)).toBe(false);
  expect(isStudyShortcutTarget(region.querySelector('button'), region)).toBe(true);
  gear!.setAttribute('aria-expanded', 'true');
  expect(isStudyShortcutTarget(gear!, region)).toBe(false);
  gear!.setAttribute('aria-expanded', 'false');
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  document.body.append(dialog);
  expect(isStudyShortcutTarget(gear!, region)).toBe(false);
});
