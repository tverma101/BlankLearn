// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Settings from '../../src/client/components/Settings';
import { parseSettings, type Settings as SettingsValue } from '../../src/client/settings';

const asked = vi.fn();
const device = (platform: string, permission: NotificationPermission, answer: NotificationPermission = permission) => {
  Object.assign(navigator, { setAppBadge: vi.fn(), clearAppBadge: vi.fn(), standalone: true });
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  vi.stubGlobal('Notification', { permission, requestPermission: asked.mockResolvedValue(answer) });
};
const open = (over: Partial<SettingsValue> = {}) => {
  const onChange = vi.fn();
  render(<Settings section="general" onSection={vi.fn()} settings={{ ...parseSettings(null), ...over }} onChange={onChange} setCount={0} appearance="light" onAppearance={vi.fn()} onDataReplaced={vi.fn()} onDeleteAllSets={vi.fn()} />);
  return onChange;
};
const toggle = () => screen.queryByRole('checkbox', { name: 'Due count on the app icon' }) as HTMLInputElement | null;

beforeEach(() => asked.mockReset());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const name of ['setAppBadge', 'clearAppBadge', 'standalone']) delete (navigator as unknown as Record<string, unknown>)[name];
});

it('is not offered in a browser tab, where there is no icon to put it on', () => {
  open();
  expect(toggle()).toBeNull();
});

it('is on without asking where the device just shows it, and can be turned off', async () => {
  device('Win32', 'default');
  const onChange = open();
  expect(toggle()!.checked).toBe(true);
  fireEvent.click(toggle()!);
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ dueBadge: false })));
  expect(asked).not.toHaveBeenCalled();
  expect(parseSettings(JSON.stringify({ dueBadge: false })).dueBadge).toBe(false);
});

it('asks an iPhone only when it is turned on, and shows on once allowed', async () => {
  device('iPhone', 'default', 'granted');
  open();
  expect(toggle()!.checked).toBe(false);
  expect(asked).not.toHaveBeenCalled();
  fireEvent.click(toggle()!);
  await waitFor(() => expect(toggle()!.checked).toBe(true));
  expect(asked).toHaveBeenCalledOnce();
});

it('says where to allow it once the device has refused', () => {
  device('MacIntel', 'denied');
  open();
  expect(toggle()!.disabled).toBe(true);
  expect(screen.getByText(/Allow them in your device settings/)).toBeTruthy();
});
