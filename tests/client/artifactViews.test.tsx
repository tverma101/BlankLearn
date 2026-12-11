// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Markdown from '../../src/client/components/Markdown';
import { resetKept } from '../../src/client/components/visuals/artifacts/kept';
import { VisualHostContext } from '../../src/client/components/visuals/context';
import { ARTIFACT_KINDS, ARTIFACTS, type ArtifactKind } from '../../src/client/visuals/artifacts/registry';
import { SIMS } from '../../src/client/visuals/artifacts/physics';

const exampleOf = (kind: ArtifactKind): string => {
  const text = ARTIFACTS[kind].example;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}' && (depth -= 1) === 0) return text.slice(0, i + 1);
  }
  return text;
};
const block = (kind: string, body: string) => `\`\`\`${kind}\n${body}\n\`\`\``;

beforeEach(() => {
  resetKept();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const drawn = async (kind: string, body: string) => {
  render(<Markdown text={block(kind, body)} />);
  const figure = await screen.findByRole('figure');
  await vi.waitFor(() => expect(figure.querySelector('.vis-body')?.textContent ?? '').not.toMatch(/Drawing|Loading/));
  return figure;
};

describe('teaching artifacts', () => {
  it.each(ARTIFACT_KINDS)('draws the AI’s own example of %s', async (kind) => {
    const figure = await drawn(kind, exampleOf(kind));
    expect(within(figure).queryByText(/Couldn.t draw/)).toBeNull();
    expect(figure.querySelector('svg, button, table, input')).toBeTruthy();
  });

  it.each(Object.keys(SIMS))('draws the %s simulation', async (sim) => {
    const figure = await drawn('sim', JSON.stringify({ sim }));
    expect(within(figure).queryByText(/Couldn.t draw/)).toBeNull();
    expect((await within(figure).findAllByRole('slider')).length).toBeGreaterThan(0);
  });

  it('marks an answer, says why, and keeps it when the chat is redrawn', async () => {
    const body = JSON.stringify({ question: 'Speed of a 2 m wave at 3 Hz?', choices: [{ text: '6 m/s', right: true }, { text: '1.5 m/s', why: 'That divides instead.' }] });
    const figure = await drawn('check', body);
    fireEvent.click(await within(figure).findByRole('button', { name: /1\.5 m\/s/ }));
    expect(await within(figure).findByText(/That divides instead/)).toBeTruthy();
    cleanup();
    const again = await drawn('check', body);
    expect(await within(again).findByText(/That divides instead/)).toBeTruthy();
  });

  it('asks the AI about the model as the learner left it', async () => {
    const onAsk = vi.fn();
    render(
      <VisualHostContext.Provider value={{ onAsk }}>
        <Markdown text={block('sim', '{"sim":"pendulum"}')} />
      </VisualHostContext.Provider>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Ask about this' }));
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it('shows why a block that does not read was refused', async () => {
    render(<Markdown text={block('molecule', '{"smiles":"C1CC"}')} />);
    expect(await screen.findByText(/Couldn.t draw this molecule/)).toBeTruthy();
  });

  it('leaves everyday code that shares a name as code', () => {
    const { container } = render(<Markdown text={block('steps', '1. Open the app\n2. Press start')} />);
    expect(container.querySelector('figure')).toBeNull();
    expect(container.querySelector('.code-block')?.textContent).toContain('Open the app');
  });
});
