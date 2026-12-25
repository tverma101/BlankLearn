/**
 * "Share link" panel: makes the link, shows it for copying, and says plainly
 * what it does. Loaded on demand by every item page, so the compressor only
 * downloads with the panel.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { encodeShareItem, SHARE_KIND_LABEL, sharedItemHasMedia, type ShareableItem } from '../share';
import { isPhotoOnly } from '../notes';
import '../styles/share.css';

const EXPORT_HINT: Record<ShareableItem['kind'], string> = {
  set: 'Download a file instead: use “Download set backup .json” under Export cards to include your notes and card edits.',
  note: 'Download a file instead: use “Export .md” on the note page.',
  quiz: 'Download a file instead: use “Download .csv” on the quiz page.',
  deck: 'Download a file instead: use “Download PowerPoint” on the presentation page.'
};

/** The download that does carry the pictures a link leaves behind, where there is one. */
const WITH_PICTURES: Partial<Record<ShareableItem['kind'], string>> = {
  set: 'To send them too, use “Download set backup .json” under Export cards.',
  note: 'To send them too, print the note and save it as a PDF.',
  deck: 'To send them too, use “Download PowerPoint” on the presentation page.'
};

export default function ShareLink({ item, onClose }: { item: ShareableItem; onClose: () => void }) {
  const result = useMemo(() => encodeShareItem(item), [item]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const kind = SHARE_KIND_LABEL[item.kind];
  const hasMedia = sharedItemHasMedia(item);
  /** Nothing but pictures: a link would open on an empty page. */
  const onlyPictures = item.kind === 'note' && isPhotoOnly(item);

  // It can open far from the menu that asked for it, so bring the learner to it.
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => panelRef.current?.focus(), []);

  const copy = async () => {
    if (!result.ok) return;
    let ok = true;
    try {
      await navigator.clipboard.writeText(result.url);
    } catch {
      const input = inputRef.current;
      if (input) {
        input.select();
        try {
          // The fallback reports whether it worked; say so instead of
          // claiming the link was copied when it wasn't (#379).
          ok = document.execCommand('copy');
        } catch {
          ok = false;
        }
      } else {
        ok = false;
      }
    }
    setCopied(ok);
    setCopyFailed(!ok);
  };

  return (
    <section ref={panelRef} tabIndex={-1} className="card share-panel" id="share-link-panel" aria-labelledby="share-link-heading">
      <h3 id="share-link-heading">Share link</h3>
      {onlyPictures ? (
        <p className="share-warn">
          <strong>A link can’t carry pictures,</strong> and there is nothing else in this note yet. To send it, print the note and save it as a PDF.
        </p>
      ) : result.ok ? (
        <>
          {hasMedia && (
            <p className="share-warn">
              <strong>The pictures in this {kind} won’t be sent.</strong> A link carries only the words. {WITH_PICTURES[item.kind]}
            </p>
          )}
          <p>
            Anyone with this link can see this {kind}. It isn’t stored anywhere: the {kind} travels inside the link itself, and
            opening it needs no account.
          </p>
          <div className="share-link-row">
            <input ref={inputRef} type="text" readOnly value={result.url} aria-label="Share link" onFocus={(event) => event.currentTarget.select()} />
            <button type="button" className="btn btn-primary" onClick={() => void copy()}>
              {hasMedia ? 'Copy link without pictures' : 'Copy link'}
            </button>
          </div>
          {copied && (
            <p className="meta share-copied" role="status">
              Copied. Send it to whoever should get this {kind}.
            </p>
          )}
          {copyFailed && (
            <p className="meta" role="alert">
              Copying didn’t work in this browser. The link is selected above: copy it with your keyboard or right-click.
            </p>
          )}
        </>
      ) : (
        <>
          <p className="share-too-long">{result.message}</p>
          <p className="meta">{EXPORT_HINT[item.kind]}</p>
        </>
      )}
      <div className="btn-row">
        <button type="button" className="btn btn-link" onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}
