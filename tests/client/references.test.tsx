// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addReference,
  addReferences,
  MAX_REFERENCE_BYTES,
  referenceBlock,
  referenceFromPaste,
  referenceFromSet,
  sortedReferences
} from '../../src/client/ai/references';
import { setApiKey } from '../../src/client/ai/keyStore';
import { quickMakePrompt } from '../../src/client/ai/chat';
import ReferencePicker from '../../src/client/components/ReferencePicker';
import Assistant from '../../src/client/components/Assistant';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';

const SETS = [
  { id: 'aaaa1111', title: 'Cells', sourceMarkdown: '# Cells\n\n- **Mitochondria**: makes ATP\n' },
  { id: 'bbbb2222', title: 'Genetics', sourceMarkdown: '# Genetics\n\n- **Allele**: a version of a gene\n' }
];
const KEY = 'sk-test-reference-never-store';

beforeEach(() => {
  localStorage.clear();
  setApiKey('openai', '');
});
afterEach(cleanup);

function Harness() {
  const [value, setValue] = useState<ReturnType<typeof referenceFromSet>[]>([]);
  return (
    <>
      <ReferencePicker sets={SETS} value={value} onChange={setValue} />
      <output data-testid="count">{value.length}</output>
      <output data-testid="labels">{sortedReferences(value).map((r) => r.title).join('|')}</output>
    </>
  );
}

function sse(text: string): Response {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`;
  return new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(payload)), c.close()) }), { status: 200 });
}

describe('AI references', () => {
  it('orders and labels references deterministically and puts each in the request', () => {
    const refs = [
      referenceFromPaste('Zeta notes', 'z text'),
      referenceFromSet(SETS[0]!),
      referenceFromPaste('Alpha notes', 'a text')
    ];
    expect(sortedReferences(refs).map((r) => r.title)).toEqual(['Cells', 'Alpha notes', 'Zeta notes']);
    const block = referenceBlock(refs);
    expect(block.indexOf('saved-set')).toBeLessThan(block.indexOf('Alpha notes'));
    expect(block).toContain('Reference 1: saved-set “Cells”');
    // In Ask AI the references ride in the system block, never in the saved chat.
    const prompt = quickMakePrompt('notes', true, '');
    expect(prompt).not.toContain('### Reference 1: saved-set “Cells”');
    expect(block).toContain('### Reference 1: saved-set “Cells”');
  });

  it('deduplicates and refuses to exceed the combined cap without dropping valid additions', () => {
    const first = referenceFromSet(SETS[0]!);
    const duplicate = addReference([first], referenceFromSet(SETS[0]!));
    expect(duplicate.ok).toBe(true);
    if (duplicate.ok) expect(duplicate.references).toHaveLength(1);

    const huge = referenceFromPaste('Huge', 'x'.repeat(MAX_REFERENCE_BYTES + 1));
    const refused = addReference([first], huge);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/reference limit/);

    const good = referenceFromPaste('Good', 'small');
    const mixed = addReferences([], [first, huge, good]);
    expect(mixed.ok).toBe(false);
    expect(addReference([first], good).ok).toBe(true);
  });

  it('attaches all saved materials as removable chips without persisting them', () => {
    setApiKey('openai', KEY);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    fireEvent.click(screen.getByRole('button', { name: 'Attach all (2)' }));
    expect(screen.getByTestId('count').textContent).toBe('2');
    expect(screen.getByTestId('labels').textContent).toBe('Cells|Genetics');
    expect(within(screen.getByRole('list', { name: 'Attached references' })).getByText('Set: Cells')).toBeTruthy();
    expect(localStorage.length).toBe(0);
    expect(JSON.stringify(localStorage)).not.toContain(KEY);

    fireEvent.click(screen.getByRole('button', { name: 'Remove reference Cells' }));
    expect(screen.getByTestId('count').textContent).toBe('1');
    expect(screen.queryByText('Set: Cells')).toBeNull();
  });

  it('sends Ask only the chosen reference, with its provenance label', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: { body?: string }) => {
        calls.push({ url: String(input), body: init?.body ? JSON.parse(init.body) : undefined });
        return sse('Use the mitochondria.');
      })
    );
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
    render(
      <Assistant
        sets={SETS}
        contextSetId={null}
        ai={ai}
        onAiChange={() => {}}
        onManage={() => {}}
        onPrivacy={() => {}}
        onCreateSet={() => {}}
        onAddCards={() => {}}
        onClose={() => {}}
        request={null}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Cells/ }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Explain this' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    await screen.findByText('Use the mitochondria.');
    const system = calls[0]!.body.messages[0].content;
    expect(system).toContain('Reference 1: saved-set “Cells”');
    expect(system).not.toContain('Reference 2:');
    expect(system).not.toContain('- **Allele**');
    expect(JSON.stringify(calls[0]!.body)).not.toContain(KEY);
  });

  it('closes and reopens Ask attachments using touch-accessible controls, keeping selected references', () => {
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
    render(<Assistant sets={SETS} contextSetId={null} ai={ai} onAiChange={() => {}} onManage={() => {}}
      onPrivacy={() => {}} onCreateSet={() => {}} onAddCards={() => {}} onClose={() => {}} request={null} />);
    const inherited = screen.queryByRole('button', { name: 'Remove reference Cells' });
    if (inherited) fireEvent.click(inherited);
    const toggle = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    };
    toggle();
    fireEvent.click(screen.getByRole('checkbox', { name: /Cells/ }));
    toggle();
    expect(screen.queryByRole('checkbox', { name: /Cells/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove reference Cells' })).toBeTruthy();
    toggle();
    expect((screen.getByRole('checkbox', { name: /Cells/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Done attaching files/ }));
    expect(screen.queryByRole('checkbox', { name: /Cells/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Message'));
    expect(screen.getByRole('button', { name: 'Remove reference Cells' })).toBeTruthy();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('caps a giant paste into the pasted-reference box', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    const area = screen.getByLabelText('Paste text or a YouTube link') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'word '.repeat(100_000) } });
    expect(area.value.length).toBe(MAX_REFERENCE_BYTES);
  });

  it('caps a giant paste into the Ask AI message box at the stored message limit', () => {
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
    render(
      <Assistant
        sets={SETS}
        contextSetId={null}
        ai={ai}
        onAiChange={() => {}}
        onManage={() => {}}
        onPrivacy={() => {}}
        onCreateSet={() => {}}
        onAddCards={() => {}}
        onClose={() => {}}
        request={null}
      />
    );
    const area = screen.getByLabelText('Message') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'hello '.repeat(20_000) } });
    expect(area.value.length).toBe(40_000);
  });

  it('adds pasted text and keeps a valid file when another file fails', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    fireEvent.change(screen.getByLabelText('Paste text or a YouTube link'), { target: { value: 'Lecture\nenergy flows' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    expect(screen.getByText('Text: Lecture')).toBeTruthy();

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const bad = new File(['x'], 'broken.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const good = new File(['cell notes'], 'cells.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [bad, good] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('broken.docx'));
    expect(screen.getByText('File: cells.txt')).toBeTruthy();
    expect(screen.getByText('Text: Lecture')).toBeTruthy();
  });

  it('reads at most 20 attached files at once and names the rest', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const files = Array.from({ length: 25 }, (_, i) => new File([`alpha ${i}`], `notes${i}.txt`, { type: 'text/plain' }));
    fireEvent.change(input, { target: { files } });
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('20'));
    expect(screen.getByRole('alert').textContent).toContain('the other 5');
  });

  it('does not read a plain-text file that cannot fit the remaining reference budget', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    fireEvent.change(screen.getByLabelText('Paste text or a YouTube link'), { target: { value: 'a'.repeat(150_000) } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('1'));

    const read = vi.fn(async () => {
      throw new Error('must not be read');
    });
    const big = new File(['b'.repeat(150_000)], 'big.txt', { type: 'text/plain' });
    Object.defineProperty(big, 'arrayBuffer', { value: read });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [big] } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('big.txt'));
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByTestId('count').textContent).toBe('1');
  });

  it('a drop on the reference zone does not bubble to the composer media drop handler', () => {
    const onOuterDrop = vi.fn();
    function Wrap() {
      const [value, setValue] = useState<ReturnType<typeof referenceFromSet>[]>([]);
      return (
        <form onDrop={onOuterDrop}>
          <ReferencePicker sets={SETS} value={value} onChange={setValue} />
        </form>
      );
    }
    render(<Wrap />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    const zone = document.querySelector('.refs-drop')!;
    const img = new File(['x'], 'photo.png', { type: 'image/png' });
    fireEvent.drop(zone, { dataTransfer: { files: [img], types: ['Files'] } });
    expect(onOuterDrop).not.toHaveBeenCalled();
  });

  it('a reference added while a file is still being read survives the read finishing', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    let release!: (bytes: ArrayBuffer) => void;
    const gate = new Promise<ArrayBuffer>((resolve) => void (release = resolve));
    const slow = new File(['slow contents'], 'slow.txt', { type: 'text/plain' });
    Object.defineProperty(slow, 'arrayBuffer', { value: () => gate });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [slow] } });
    await waitFor(() => expect(screen.getByText(/Reading slow\.txt/)).toBeTruthy());

    // While the read is in flight the learner attaches something else.
    fireEvent.change(screen.getByLabelText('Paste text or a YouTube link'), { target: { value: 'Lecture\nenergy flows' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    expect(screen.getByText('Text: Lecture')).toBeTruthy();

    release(new TextEncoder().encode('slow contents').buffer as ArrayBuffer);
    await waitFor(() => expect(screen.getByText('File: slow.txt')).toBeTruthy());
    expect(screen.getByText('Text: Lecture')).toBeTruthy();
    expect(screen.getByTestId('count').textContent).toBe('2');
  });

  it('routes a .webm clip to the audio reader, not the notes reader', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    // Files of type video/webm or no type at all are how browsers expose audio webms.
    const clip = new File(['x'], 'voice.webm', { type: '' });
    fireEvent.change(input, { target: { files: [clip] } });
    // The audio reader names the clip as it starts on it; the notes reader
    // would instead reject it as not a .md/.txt/.pdf/.docx file.
    await waitFor(() => expect(screen.getByText(/Reading voice\.webm/)).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reading' }));
  });

  it('keeps two different pasted references with the same title and byte length', () => {
    const added = addReferences([], [referenceFromPaste('Lecture', 'aaaa'), referenceFromPaste('Lecture', 'bbbb')]);
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.references).toHaveLength(2);
  });

  it('keeps two different files with the same name and byte length', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          new File(['alpha'], 'notes.txt', { type: 'text/plain' }),
          new File(['bravo'], 'notes.txt', { type: 'text/plain' })
        ]
      }
    });
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('2'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByText('File: notes.txt')).toHaveLength(2);
  });
  it('does not send the attached set again when it is also picked as a reference', async () => {
    const calls: Array<{ body: any }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: unknown, init?: { body?: string }) => {
        calls.push({ body: init?.body ? JSON.parse(init.body) : undefined });
        return sse('From the notes.');
      })
    );
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
    render(
      <Assistant
        sets={SETS}
        contextSetId="aaaa1111"
        ai={ai}
        onAiChange={() => {}}
        onManage={() => {}}
        onPrivacy={() => {}}
        onCreateSet={() => {}}
        onAddCards={() => {}}
        onClose={() => {}}
        request={null}
      />
    );
    // The dock keeps references between mounts; start from none.
    const inherited = screen.queryByRole('button', { name: 'Remove reference Cells' });
    if (inherited) fireEvent.click(inherited);
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Cells/ }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Explain this' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    const system = calls[0]!.body.messages[0].content as string;
    expect(system.split('makes ATP')).toHaveLength(2);
    expect(system).not.toContain('Reference 1: saved-set “Cells”');
  });
});
