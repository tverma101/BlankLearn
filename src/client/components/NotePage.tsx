/**
 * One note as a page: a big title, then the note formatted (Read) or its
 * Markdown to edit (Write), saved as you type. A written note opens formatted;
 * an empty one opens ready to type. A set is only made when you press its button.
 */
import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState, type MouseEvent } from 'react';
import { autoCapitals } from '../autoCapitals';
import { editNote, noteMarkdown, noteStore, noteTitle, type Note } from '../notes';
import { capTextGrowth } from '../capText';
import { fileStem } from '../cardIO';
import { downloadTextFile } from '../exportAnki';
import { createDeck } from '../decks';
import { printViaBrowser, whenInPrintArea } from '../print';
import { useSaveProblem } from '../saveHealth';
import EmptyState from './EmptyState';
import FolderPicker from './FolderPicker';
import type { ToastValue } from './Toast';
import Markdown from './Markdown';
import NoteEditor from './NoteEditor';
import { sourceOffset } from '../noteMarks';
import { aiMarkdown } from '../mathText';
import { NotePrintSheet, PrintArea } from './PrintSheets';
import { CITE_EVENT, clearPendingCitation, clearQuoteHighlight, highlightQuote, pendingCitation } from '../ai/citations';
import { scriptFromMarkdown } from '../ai/audioOverview';
import { showSpeechControls, useSpeechVoices } from '../speech';
import AudioOverviewPlayer from './AudioOverviewPlayer';
import { AskMenu, MoreMenu } from './PopMenu';
import { StudyStrip } from './StudyStrip';
import type { StudyModeId } from '../modes';
import '../styles/library.css';

/** The share panel (and its compressor) loads only when Share link is pressed. */
const ShareLinkDialog = lazy(() => import('./ShareLink'));

/** Paste guard for the body box; a saved longer note can still be edited down. */
const MAX_NOTE_BODY_CHARS = 1_000_000;
const EDIT_BLOCK_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,td,th,blockquote';
const NESTED_BLOCK_SELECTOR = `${EDIT_BLOCK_SELECTOR},ul,ol,pre,figure`;

const editBlockKind = (block: HTMLElement): string => {
  if (block.closest('li')) return 'li';
  if (block.closest('blockquote')) return 'blockquote';
  return block.tagName.toLowerCase();
};

const isNestedBlock = (node: Node | null): boolean => node instanceof Element && node.matches(NESTED_BLOCK_SELECTOR);

/** Text belonging to this rendered block itself, without nested lists or child blocks. */
const directBlockText = (block: HTMLElement): string => {
  let text = '';
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const part = child.textContent ?? '';
        // Only indentation next to a nested block is structural; a line break
        // inside the block's own words must keep them apart from one-line text.
        const structural = /^\s*$/.test(part) && /[\n\r\t]/.test(part) &&
          (isNestedBlock(child.previousSibling) || isNestedBlock(child.nextSibling));
        if (!structural) text += part;
      } else if (child instanceof Element && !child.matches(NESTED_BLOCK_SELECTOR)) {
        walk(child);
      }
    }
  };
  walk(block);
  return text;
};

const textNodeOccurrence = (block: HTMLElement, anchor: Node): number => {
  const needle = anchor.textContent ?? '';
  let occurrence = 0;
  let found = false;
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (found) return;
      if (child === anchor) {
        found = true;
        return;
      }
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent === needle) occurrence += 1;
      } else if (child instanceof Element && !(child !== block && isNestedBlock(child))) {
        if (child.getAttribute('aria-hidden') === 'true' || child.classList.contains('katex-mathml')) continue;
        walk(child);
      }
    }
  };
  walk(block);
  return found ? occurrence : 0;
};

const indexOfOccurrence = (text: string, needle: string, occurrence: number): number => {
  let index = -1;
  let from = 0;
  for (let n = 0; n <= occurrence; n += 1) {
    index = text.indexOf(needle, from);
    if (index < 0) return -1;
    from = index + Math.max(1, needle.length);
  }
  return index;
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const renderedTextOccurrence = (source: string, needle: string, occurrence: number): { index: number; matched: string } | null => {
  const exact = indexOfOccurrence(source, needle, occurrence);
  if (exact >= 0) return { index: exact, matched: needle };
  if (!/\s/.test(needle)) return null;
  const pattern = needle
    .split(/(\s+)/)
    .map((part) => (/^\s+$/.test(part) ? '\\s+' : escapeRegExp(part)))
    .join('');
  const search = new RegExp(pattern, 'g');
  let match: RegExpExecArray | null;
  for (let n = 0; (match = search.exec(source)); n += 1) {
    if (n === occurrence) return { index: match.index, matched: match[0] };
    if (match[0] === '') search.lastIndex += 1;
  }
  return null;
};

const renderedOffsetInMatch = (rendered: string, matched: string, at: number): number => {
  let renderedAt = 0;
  let sourceAt = 0;
  const whitespace = (text: string, index: number) => /\s/.test(text[index] ?? '');
  while (renderedAt < at && renderedAt < rendered.length && sourceAt < matched.length) {
    if (whitespace(rendered, renderedAt) && whitespace(matched, sourceAt)) {
      while (whitespace(rendered, renderedAt)) renderedAt += 1;
      while (whitespace(matched, sourceAt)) sourceAt += 1;
    } else {
      renderedAt += 1;
      sourceAt += 1;
    }
  }
  return sourceAt;
};

const positionedSourceOffset = (body: string, block: HTMLElement, anchor: Node, at: number): number => {
  if (aiMarkdown(body) !== body) return -1;
  const start = Number(block.dataset.sourceStart);
  const end = Number(block.dataset.sourceEnd);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > body.length) return -1;
  const needle = anchor.textContent ?? '';
  if (!needle.trim()) return -1;
  const source = body.slice(start, end);
  const occurrence = textNodeOccurrence(block, anchor);
  const found = renderedTextOccurrence(source, needle, occurrence) ?? renderedTextOccurrence(source, needle, 0);
  if (!found) return -1;
  return start + found.index + renderedOffsetInMatch(needle, found.matched, Math.max(0, Math.min(at, needle.length)));
};

export type NotePageProps = {
  noteId: string;
  /** Titles of saved sets by id, to say which set this note made. */
  sets: readonly { id: string; title: string }[];
  onBack: () => void;
  onMakeSet: (note: Note) => void;
  onOpenSet: (id: string) => void;
  /** Open a mode on the linked (or newly made) set; absent without the Study strip. */
  onOpenSetMode?: (id: string, mode: StudyModeId) => void;
  /** Make the set from this note and open a mode on it, in one tap. */
  onOpenNoteMode?: (note: Note, mode: StudyModeId) => void;
  onAsk?: (note: Note) => void;
  onQuiz?: (note: Note) => void;
  onTutor?: (note: Note) => void;
  onAskMake?: (note: Note) => void;
  onDeleted: (note: Note) => void;
  showToast: (t: ToastValue) => void;
};

/** Run after this render, so selection lands on the text just changed. */
const afterFrame = (run: () => void) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
};

/** Where a character of the note sits on screen, read off the editor's styled copy. */
function caretTop(area: HTMLTextAreaElement, at: number): number | null {
  const copy = area.parentElement?.querySelector('.note-mirror');
  if (!copy) return null;
  const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  let left = at;
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const size = node.textContent?.length ?? 0;
    if (left <= size) {
      const range = document.createRange();
      range.setStart(node, left);
      return range.getBoundingClientRect().top;
    }
    left -= size;
  }
  return null;
}

const firstView = (body: string | undefined): 'write' | 'read' => (body?.trim() ? 'read' : 'write');

const wordCount = (text: string): number => {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0;
};

export default function NotePage(props: NotePageProps) {
  const { noteId, sets, onBack, onMakeSet, onOpenSet, onOpenSetMode, onOpenNoteMode, onAsk, onQuiz, onTutor, onAskMake, onDeleted, showToast } = props;
  const notes = noteStore.useAll();
  const note = notes.find((n) => n.id === noteId);
  // Local text mirrors the store while typing. It starts from the store (never
  // from empty), and a newer write from another tab is taken only when there
  // is no typing of ours still to save, so the field is never clobbered.
  const [title, setTitle] = useState(() => noteStore.get(noteId)?.title ?? '');
  const [body, setBody] = useState(() => noteStore.get(noteId)?.body ?? '');
  const [view, setView] = useState<'write' | 'read'>(() => firstView(noteStore.get(noteId)?.body));
  const [shareOpen, setShareOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const synced = useRef({ title: '', body: '' });
  // A citation from Ask AI (#295): the passage to highlight once in Read view.
  const [citeQuote, setCiteQuote] = useState<string | null>(null);
  const [citeNotice, setCiteNotice] = useState<{ quote: string; found: boolean } | null>(null);
  const [audioOn, setAudioOn] = useState(false);
  const readRef = useRef<HTMLDivElement>(null);
  const speechVoices = useSpeechVoices();
  const speechVisible = showSpeechControls(speechVoices);
  // The app-wide banner explains a refused write and offers Retry; the
  // header must not claim the note is saved meanwhile.
  const saveProblem = useSaveProblem();

  useEffect(() => {
    const stored = noteStore.get(noteId);
    setTitle(stored?.title ?? '');
    setBody(stored?.body ?? '');
    synced.current = { title: stored?.title ?? '', body: stored?.body ?? '' };
    setView(firstView(stored?.body));
  }, [noteId]);

  useEffect(() => {
    if (!note) return;
    // Each field keeps its own typing: a write from another tab lands only in
    // the field nobody is typing in, so neither field is clobbered mid-edit.
    const titleFocused = document.activeElement === titleInput.current;
    const bodyFocused = document.activeElement === area.current;
    if (!titleFocused && title === synced.current.title && note.title !== synced.current.title) {
      setTitle(note.title);
    }
    if (!bodyFocused && body === synced.current.body && note.body !== synced.current.body) {
      setBody(note.body);
    }
    synced.current = {
      title: titleFocused ? synced.current.title : note.title,
      body: bodyFocused ? synced.current.body : note.body
    };
    // Only ever follow the store into our own fields; local typing writes first.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note]);

  // Arriving on this note from an Ask AI citation: switch to Read and
  // highlight the passage; the chat may already be open behind us, hence
  // the event as well as the stored pending citation.
  useEffect(() => {
    setCiteNotice(null);
    const pending = pendingCitation();
    if (pending?.noteId === noteId) {
      setCiteQuote(pending.quote);
      setView('read');
    }
    const onCite = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: unknown; quote?: unknown }>).detail;
      const quote =
        typeof detail?.quote === 'string' && detail.quote.trim() ? detail.quote : detail?.noteId === noteId ? pendingCitation()?.quote : undefined;
      if (detail?.noteId === noteId && quote) {
        setCiteQuote(quote);
        setCiteNotice(null);
        setView('read');
      }
    };
    window.addEventListener(CITE_EVENT, onCite);
    return () => window.removeEventListener(CITE_EVENT, onCite);
  }, [noteId]);

  useEffect(() => {
    if (!citeQuote || view !== 'read') return;
    const quote = citeQuote;
    const run = () => {
      const el = readRef.current;
      const found = el ? highlightQuote(el, quote) !== null : false;
      setCiteNotice({ quote, found });
      setCiteQuote(null);
      if (found) clearPendingCitation();
    };
    const raf = requestAnimationFrame(run);
    return () => cancelAnimationFrame(raf);
  }, [citeQuote, view]);

  // The passage highlight belongs to this note's Read view: gone on Write or on leaving.
  useEffect(() => {
    if (view !== 'read') clearQuoteHighlight();
  }, [view]);
  useEffect(() => () => clearQuoteHighlight(), [noteId]);

  // Counting a 200KB body allocates a word array per keystroke (~0.8ms);
  // the count is display-only, so let React defer it off the typing path.
  const deferredBody = useDeferredValue(body);
  const words = wordCount(deferredBody);

  if (!note) {
    return (
      <section className="note-page" aria-label="Note not found">
        <EmptyState
          icon="set"
          title="Note not found"
          actions={
            <button type="button" className="btn btn-outline" onClick={onBack}>
              Back to library
            </button>
          }
        >
          This note may have been deleted.
        </EmptyState>
      </section>
    );
  }

  const linkedSet = note.setId ? sets.find((s) => s.id === note.setId) : undefined;
  /** The note as it stands now, local typing included. */
  const current = (): Note => ({ ...note, title, body });

  const write = (patch: { title?: string; body?: string }) => {
    if (patch.title !== undefined) setTitle(patch.title);
    if (patch.body !== undefined) setBody(patch.body);
    editNote(noteId, patch);
    synced.current = {
      title: patch.title ?? synced.current.title,
      body: patch.body ?? synced.current.body
    };
  };

  /** Wrap the selection (or a fresh pair of marks) and keep it selected. */
  const surround = (before: string, after: string, fallback: string) => {
    const el = area.current;
    const text = body;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const picked = text.slice(start, end) || fallback;
    const next = `${text.slice(0, start)}${before}${picked}${after}${text.slice(end)}`;
    write({ body: next });
    const caret = start + before.length;
    afterFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(caret, caret + picked.length);
    });
  };

  const prefixLines = (prefix: string) => {
    const el = area.current;
    const start = el?.selectionStart ?? 0;
    const end = el?.selectionEnd ?? start;
    const lineStart = body.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const picked = body.slice(lineStart, end);
    // A selection ending at a line start covers whole lines only: marking the
    // empty segment after its last newline would mark the next line too.
    const lines = picked.split('\n');
    const marked = picked.endsWith('\n') ? lines.length - 1 : lines.length;
    const next = `${body.slice(0, lineStart)}${lines.map((line, i) => (i < marked ? `${prefix}${line}` : line)).join('\n')}${body.slice(end)}`;
    write({ body: next });
    afterFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(lineStart + prefix.length, end + marked * prefix.length);
    });
  };

  const format = (kind: 'bold' | 'italic' | 'heading' | 'list' | 'link' | 'code') => {
    if (kind === 'bold') surround('**', '**', 'bold text');
    else if (kind === 'italic') surround('*', '*', 'italic text');
    else if (kind === 'heading') prefixLines('# ');
    else if (kind === 'list') prefixLines('- ');
    else if (kind === 'code') {
      const el = area.current;
      const picked = el ? body.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0) : '';
      if (picked.includes('\n')) surround('```\n', '\n```', 'code');
      else surround('`', '`', 'code');
    } else {
      const el = area.current;
      const start = el?.selectionStart ?? body.length;
      const picked = el ? body.slice(start, el.selectionEnd ?? start) : '';
      const label = picked || 'link text';
      const url = 'https://example.com';
      const next = `${body.slice(0, start)}[${label}](${url})${body.slice((el?.selectionEnd ?? start))}`;
      write({ body: next });
      afterFrame(() => {
        area.current?.focus();
        area.current?.setSelectionRange(start + label.length + 3, start + label.length + 3 + url.length);
      });
    }
  };

  /**
   * Click the formatted note to edit it there. The Write button does the same
   * from the keyboard. Links and other controls, and selecting text, are left alone.
   */
  const editHere = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest('a, button, input, select, summary, figure, pre, .katex')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    const read = readRef.current;
    const anchor = selection?.anchorNode;
    const isText = anchor?.nodeType === Node.TEXT_NODE && read?.contains(anchor);
    let at = -1;
    if (isText && anchor && read) {
      // Map within the clicked block, so a repeated paragraph uses the occurrence that was clicked.
      const block = anchor.parentElement?.closest<HTMLElement>(EDIT_BLOCK_SELECTOR);
      let occurrence = 0;
      if (block && read.contains(block)) {
        at = positionedSourceOffset(body, block, anchor, selection!.anchorOffset);
        if (at < 0) {
          const range = document.createRange();
          range.setStart(block, 0);
          range.setEnd(anchor, selection!.anchorOffset);
          const text = directBlockText(block);
          const kind = editBlockKind(block);
          const matching = [...read.querySelectorAll<HTMLElement>(EDIT_BLOCK_SELECTOR)].filter(
            (el) => el.tagName === block.tagName && editBlockKind(el) === kind && directBlockText(el) === text
          );
          occurrence = Math.max(0, matching.indexOf(block));
          at = sourceOffset(body, text, range.toString().length, occurrence, kind);
        }
      }
      if (at < 0) at = sourceOffset(body, anchor.textContent ?? '', selection!.anchorOffset, occurrence);
    }
    const top = event.clientY;
    setView('write');
    afterFrame(() => {
      const el = area.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      if (at < 0) return;
      el.setSelectionRange(at, at);
      // Keep the clicked words under the pointer: the two views differ in height.
      const now = caretTop(el, at);
      if (now !== null) document.scrollingElement?.scrollBy({ top: now - top, behavior: 'instant' });
    });
  };

  const exportMd = () => {
    downloadTextFile(`${fileStem(noteTitle(current()))}.md`, `${noteMarkdown(current())}\n`);
  };

  /** Slides from this note, made on this device (no AI), saved in its folder and opened. The note is never changed. */
  const makePresentation = async () => {
    try {
      const { noteToDeck } = await import('../noteToDeck');
      const { spec, omittedSlides, omittedHeadings } = noteToDeck(current());
      if (!spec) return showToast({ text: 'This note is empty. Write something first, then make a presentation.' });
      const deck = createDeck({ spec, folderId: note.folderId });
      if (!deck) return showToast({ text: 'Couldn’t save the presentation. Storage may be full.' });
      if (omittedSlides > 0) showToast({ text: `This note is longer than a presentation can hold. The last ${omittedSlides === 1 ? 'slide was' : `${omittedSlides} slides were`} left out, from “${omittedHeadings[0]}” on.` });
      window.location.hash = `#/deck/${deck.id}`;
    } catch {
      showToast({ text: 'Couldn’t make a presentation from this note.' });
    }
  };

  const printNote = () => {
    setPrinting(true);
    // The sheet renders the note through the lazily loaded Markdown component,
    // whose first paint is the plain-text Suspense fallback: one animation
    // frame is not enough for the chunk to load and render, so wait until the
    // real rendering is in the print area (bounded — a chunk that never loads
    // still prints the fallback rather than nothing).
    void whenInPrintArea('.print-notes-sheet .chat-md')
      .then(async () => {
        // Pictures load after the Markdown renders; printing before they
        // arrive would leave blank boxes where the learner's images belong
        // (bounded, so a picture that never loads still prints).
        const images = [...document.querySelectorAll('.print-notes-sheet img')];
        await Promise.all(
          images.map(
            (img) =>
              (img as HTMLImageElement).complete ||
              new Promise<void>((resolve) => {
                const done = () => resolve();
                img.addEventListener('load', done, { once: true });
                img.addEventListener('error', done, { once: true });
                setTimeout(done, 4000);
              })
          )
        );
      })
      .then(() => {
        printViaBrowser(noteTitle(current()), () => setPrinting(false));
      });
  };

  const remove = () => {
    const gone = current();
    noteStore.remove(noteId);
    onDeleted(gone);
  };

  const tools: Array<[Parameters<typeof format>[0], string, string]> = [
    ['bold', 'Bold', 'B'],
    ['italic', 'Italic', 'I'],
    ['heading', 'Heading', 'H'],
    ['list', 'List', '☰'],
    ['link', 'Link', 'Link'],
    ['code', 'Code', '</>']
  ];

  return (
    <section className="note-page" aria-labelledby="note-title-input">
      <div className="note-top">
        <input
          ref={titleInput}
          id="note-title-input"
          className="note-title"
          aria-label="Note title"
          value={title}
          placeholder="Untitled note"
          maxLength={120}
          {...autoCapitals}
          onChange={(event) => write({ title: event.target.value })}
        />
        <span className="meta note-saved" role="status">
          {saveProblem ? 'Not saved' : 'Saved'}
        </span>
        <span className="item-actions note-menus">
          <AskMenu
            label="Ask AI about this note"
            items={[
              ...(onAsk ? [{ id: 'ask', label: 'Ask about this note', run: () => onAsk(current()) }] : []),
              ...(onQuiz ? [{ id: 'quiz', label: 'Quiz me', run: () => onQuiz(current()) }] : []),
              ...(onTutor ? [{ id: 'tutor', label: 'Tutor me', run: () => onTutor(current()) }] : []),
              ...(onAskMake ? [{ id: 'make', label: 'Make something from it', run: () => onAskMake(current()) }] : [])
            ]}
          />
          <MoreMenu
            title={noteTitle(current())}
            groups={() => [
              {
                id: 'use',
                items: [
                  { id: 'slides', label: 'Make a presentation', icon: 'slides', run: () => void makePresentation() },
                  ...(speechVisible ? [{ id: 'audio', label: audioOn ? 'Close audio overview' : 'Audio overview', icon: 'audio' as const, run: () => setAudioOn((on) => !on) }] : []),
                  { id: 'share', label: 'Share link', icon: 'link', run: () => setShareOpen(true) },
                  { id: 'print', label: 'Print', icon: 'print', run: printNote },
                  { id: 'export', label: 'Export .md', icon: 'download', run: exportMd }
                ]
              },
              { id: 'remove', items: [{ id: 'delete', label: 'Delete note', icon: 'trash', danger: true, run: remove }] }
            ]}
          />
        </span>
      </div>

      <StudyStrip
        title="Study this note"
        subject="this note"
        actions={
          linkedSet ? (
            <>
              <button type="button" className="btn btn-link" onClick={() => onOpenSet(linkedSet.id)}>
                Open study set
              </button>
              <button type="button" className="btn btn-link" onClick={() => onMakeSet(current())}>
                Update study set
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-link" onClick={() => onMakeSet(current())}>
              Make a study set
            </button>
          )
        }
        onOpen={(mode) =>
          linkedSet && onOpenSetMode ? onOpenSetMode(linkedSet.id, mode) : onOpenNoteMode ? onOpenNoteMode(current(), mode) : onMakeSet(current())
        }
      />
      {shareOpen && (
        <Suspense fallback={null}>
          <ShareLinkDialog item={{ kind: 'note', title: current().title, body: current().body }} onClose={() => setShareOpen(false)} />
        </Suspense>
      )}
      {audioOn && speechVisible && (
        <AudioOverviewPlayer script={scriptFromMarkdown(noteMarkdown(current()), noteTitle(current()))} />
      )}

      <div className="note-bar">
        <span className="seg-group note-view" role="group" aria-label="View">
          <button type="button" className={`seg-item${view === 'write' ? ' is-on' : ''}`} aria-pressed={view === 'write'} onClick={() => setView('write')}>
            Write
          </button>
          <button type="button" className={`seg-item${view === 'read' ? ' is-on' : ''}`} aria-pressed={view === 'read'} onClick={() => setView('read')}>
            Read
          </button>
        </span>
        {view === 'write' && (
          <span className="note-tools" role="group" aria-label="Formatting">
            {tools.map(([kind, name, glyph]) => (
              <button
                key={kind}
                type="button"
                className="note-tool"
                aria-label={name}
                title={name}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => format(kind)}
              >
                <span aria-hidden="true" className={kind === 'bold' ? 'note-tool-bold' : kind === 'italic' ? 'note-tool-italic' : undefined}>
                  {glyph}
                </span>
              </button>
            ))}
          </span>
        )}
        <span className="grow" />
        <span className="meta note-words">
          {words} {words === 1 ? 'word' : 'words'}
        </span>
        <FolderPicker
          id="note-folder"
          label="Folder"
          value={note.folderId}
          onChange={(folderId) => noteStore.change(noteId, (n) => ({ ...n, folderId }))}
        />
      </div>

      {citeNotice && (
        <p className="cite-notice" role="status">
          <span>
            {citeNotice.found
              ? `Highlighted from Ask AI: “${citeNotice.quote.length > 80 ? `${citeNotice.quote.slice(0, 79)}…` : citeNotice.quote}”`
              : 'That passage is no longer in this note. It may have been edited since the answer was given.'}
          </span>
          <button type="button" className="btn btn-link btn-sm" onClick={() => setCiteNotice(null)}>
            Dismiss
          </button>
        </p>
      )}

      {view === 'write' ? (
        <NoteEditor
          areaRef={area}
          value={body}
          onChange={(text) => write({ body: capTextGrowth(text, body, MAX_NOTE_BODY_CHARS) })}
          onKeyDown={(event) => {
            if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
            const key = event.key.toLowerCase();
            if (key === 'b') {
              event.preventDefault();
              format('bold');
            } else if (key === 'i') {
              event.preventDefault();
              format('italic');
            }
          }}
        />
      ) : body.trim() ? (
        <div className="note-read" ref={readRef} onClick={editHere}>
          <Markdown text={body} images sourcePositions />
        </div>
      ) : (
        <p className="meta note-read-empty">Nothing written yet.</p>
      )}

      {printing && (
        <PrintArea>
          <NotePrintSheet markdown={noteMarkdown(current())} />
        </PrintArea>
      )}
    </section>
  );
}
