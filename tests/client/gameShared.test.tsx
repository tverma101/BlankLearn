// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { useCalmMode } from '../../src/client/gameShared';

beforeEach(() => localStorage.clear());

it('keeps each explicit Calm Mode choice across game mounts', () => {
  const arcade = renderHook(() => useCalmMode(false));
  expect(arcade.result.current[0]).toBe(false);
  act(() => arcade.result.current[1]());
  arcade.unmount();

  const trueFalse = renderHook(() => useCalmMode(false));
  expect(trueFalse.result.current[0]).toBe(true);
  act(() => trueFalse.result.current[1]());
  trueFalse.unmount();

  const nextGame = renderHook(() => useCalmMode(true));
  expect(nextGame.result.current[0]).toBe(false);
});

it('uses the normal reduced-motion fallback when no preference is saved', () => {
  expect(renderHook(() => useCalmMode(true)).result.current[0]).toBe(true);
  expect(renderHook(() => useCalmMode(false)).result.current[0]).toBe(false);
  expect(localStorage.length).toBe(0);
});

it('carries a timed choice forward from the old calm-mode preference', () => {
  localStorage.setItem('blanklearn:calm-mode:v1', 'off');
  expect(renderHook(() => useCalmMode(true)).result.current[0]).toBe(false);

  localStorage.clear();
  localStorage.setItem('blanklearn:calm-mode:v1', 'on');
  expect(renderHook(() => useCalmMode(false)).result.current[0]).toBe(true);
});

