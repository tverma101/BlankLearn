// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { newConnection, resolveChoice, type AiSettings } from '../../src/client/ai/connections';
import AiConnections from '../../src/client/components/AiConnections';

afterEach(cleanup);

it('marks the next enabled connection as default without changing explicit chat choices', () => {
  const make = (id: string, name: string, model: string, disabled = false) => ({
    ...newConnection('custom', []), id, name, baseUrl: 'http://localhost:4319/v1',
    disabled, picked: [model, 'alternate'], defaultModel: model
  });
  const off = make('off1', 'Disabled server', 'off-model', true);
  const first = make('first1', 'First server', 'first-model');
  const active = make('active1', 'Default server', 'removed-model');
  const other = make('other1', 'Other server', 'other-model');
  let saved: AiSettings = { connections: [off, first, active, other], active: { connectionId: active.id, model: active.defaultModel }, explainerEnabled: false };
  function Harness() {
    const [ai, setAi] = useState(saved);
    return <AiConnections ai={ai} onChange={(next) => { saved = next; setAi(next); }} />;
  }
  render(<Harness />);
  const row = (name: string) => within(screen.getByRole('listitem', { name }));
  const remove = (name: string) => {
    fireEvent.click(row(name).getByRole('button', { name: new RegExp(`^${name}`) }));
    fireEvent.click(row(name).getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove connection' }));
  };
  remove(active.name);
  expect(row(first.name).getByRole('button', { name: 'First server Ready · default' })).toBeTruthy();
  expect(row(first.name).queryByRole('button', { name: 'Make default' })).toBeNull();
  expect(saved).toEqual({ connections: [off, first, other], active: { connectionId: first.id, model: first.defaultModel }, explainerEnabled: false });
  expect(resolveChoice(saved, null)).toEqual({ connection: first, model: first.defaultModel });
  expect(resolveChoice(saved, { connectionId: other.id, model: 'alternate' })).toEqual({ connection: other, model: 'alternate' });
  remove(other.name);
  expect(saved.active).toEqual({ connectionId: first.id, model: first.defaultModel });
  remove(first.name);
  expect(saved).toEqual({ connections: [off], active: null, explainerEnabled: false });
  expect(resolveChoice(saved, null)).toBeNull();
});
