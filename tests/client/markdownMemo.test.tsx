// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const { parsed } = vi.hoisted(() => ({ parsed: vi.fn() }));

vi.mock('react-markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-markdown')>();
  return {
    ...actual,
    default: (props: Parameters<typeof actual.default>[0]) => {
      parsed();
      return <actual.default {...props} />;
    },
  };
});

import Markdown from '../../src/client/components/Markdown';

afterEach(cleanup);

it('keeps the formatted read tree when the print copy mounts', () => {
  const text = 'An **important** note.\n\n$x^2$';
  const view = (printing: boolean, body = text) => <>
    <div data-testid="read"><Markdown text={body} images sourcePositions /></div>
    {printing && <div data-testid="print"><Markdown text={body} images /></div>}
  </>;
  const { rerender, getByTestId } = render(view(false));
  expect(parsed).toHaveBeenCalledTimes(1);
  rerender(view(true));
  // Only the new print copy needs conversion; the read tree is untouched.
  expect(parsed).toHaveBeenCalledTimes(2);
  expect(getByTestId('read').querySelector('[data-source-start]')).not.toBeNull();
  for (const target of ['read', 'print']) {
    expect(getByTestId(target).querySelector('strong')?.textContent).toBe('important');
    expect(getByTestId(target).querySelector('math')).not.toBeNull();
  }
  rerender(view(true, '**Replacement**'));
  expect(parsed).toHaveBeenCalledTimes(4);
  for (const target of ['read', 'print']) {
    expect(getByTestId(target).querySelector('strong')?.textContent).toBe('Replacement');
  }
});
