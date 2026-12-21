// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatRecorder } from '../../src/client/components/ChatAudio';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('microphone recorder', () => {
  it('reports a recording failure, releases the mic and never attaches a partial recording', async () => {
    const release = vi.fn();
    const onClip = vi.fn();
    const onError = vi.fn();
    let rec: FakeRecorder;
    class FakeRecorder {
      state = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable?: (e: { data: Blob }) => void;
      onstop?: () => void;
      onerror?: () => void;
      constructor() { rec = this; }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.onstop?.(); }
      fail() {
        // The MediaRecorder error path produces a final dataavailable and stop.
        this.state = 'inactive';
        this.onerror?.();
        this.ondataavailable?.({ data: new Blob(['partial'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: release }] }) } });
    render(<ChatRecorder disabled={false} onClip={onClip} onError={onError} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    await screen.findByRole('group', { name: 'Recording' });
    act(() => rec!.fail());
    expect(onClip).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/record/i));
    expect(screen.getByRole('button', { name: 'Record audio' })).toBeTruthy();
  });

  it('allows retry when the browser refuses to start and still attaches normal recordings', async () => {
    const release = vi.fn();
    const onClip = vi.fn();
    const onError = vi.fn();
    let refuses = true;
    class FakeRecorder {
      state = 'inactive';
      mimeType = 'audio/webm';
      ondataavailable?: (e: { data: Blob }) => void;
      onstop?: () => void;
      start() {
        if (refuses) throw new DOMException('Microphone disconnected', 'NotSupportedError');
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['complete'], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: release }] }) } });
    render(<ChatRecorder disabled={false} onClip={onClip} onError={onError} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    await screen.findByRole('button', { name: 'Record audio' });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(onClip).not.toHaveBeenCalled();

    refuses = false;
    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    await screen.findByRole('group', { name: 'Recording' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop and attach' }));
    expect(onClip).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    await screen.findByRole('group', { name: 'Recording' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel recording' }));
    expect(onClip).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(3);
  });
});
