// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { createRef, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { StatusAlerts } from '../../src/client/components/Sidebar';

const baseProps: ComponentProps<typeof StatusAlerts> = {
  saveProblem: null,
  retryFailed: false,
  exportUnsavedBackup: vi.fn(),
  retrySaving: vi.fn(),
  onManageNotes: vi.fn(),
  saveStatusRef: createRef<HTMLDivElement>(),
  error: null,
  errorOperation: null,
  retryFailedOperation: vi.fn(async () => undefined),
  onDismissError: vi.fn(),
  busyActive: false,
  notice: null,
  showRestored: false,
  onDismissNotice: vi.fn()
};

describe('status alerts (D2, D3)', () => {
  it('shows the replaced-work notice with a Reload button', () => {
    render(<StatusAlerts {...baseProps} libraryReplaced />);
    expect(screen.getByText('Your saved work was replaced in another tab (deleted or restored). Reload to continue.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  it('names the large item that may not have saved', () => {
    render(<StatusAlerts {...baseProps} saveProblem="oversize" oversizeKind="note" />);
    expect(screen.getByText(/a large note may not have saved before the page closed/)).toBeTruthy();
  });
});
