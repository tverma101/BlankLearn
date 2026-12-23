import { Component, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { checkVegaLite, KIND_LABEL, MAX_SOURCE_CHARS, parsePlot, parseStats, type BlockKind, type Checked, type DataTable, type PlotSpec, type StatsSpec, type VegaCheck, type VisualKind } from '../../visuals/specs';
import { artifactInfo, isArtifact, type ArtifactGroup } from '../../visuals/artifacts/registry';
import { parseLoose } from '../../visuals/json';
import { KeptProvider } from './artifacts/kept';
import type { ArtifactProps } from './artifacts/shared';
import { useVisualHost } from './context';
import { useNearViewport } from '../../useNearViewport';
import StatsView, { resolveStats, statsHeading } from './StatsView';

const loadMermaid = () => import('./MermaidView');
const loadVega = () => import('./VegaView');
const loadPlot = () => import('./PlotView');
/** Lazy views, replaced after a failed download so Try again fetches afresh (React.lazy keeps its first failure). */
const views = { mermaid: lazy(loadMermaid), 'vega-lite': lazy(loadVega), plot: lazy(loadPlot) };
const loadGroup: Record<ArtifactGroup, () => Promise<{ default: ComponentType<ArtifactProps> }>> = {
  study: () => import('./artifacts/study'),
  math: () => import('./artifacts/math'),
  physics: () => import('./artifacts/physics'),
  chemistry: () => import('./artifacts/chemistry'),
  life: () => import('./artifacts/life'),
  code: () => import('./artifacts/code'),
  design: () => import('./artifacts/design')
};
const groupViews = Object.fromEntries(Object.entries(loadGroup).map(([group, load]) => [group, lazy(load)])) as Record<ArtifactGroup, LazyExoticComponent<ComponentType<ArtifactProps>>>;

function reloadView(kind: BlockKind) {
  if (isArtifact(kind)) {
    const { group } = artifactInfo(kind);
    groupViews[group] = lazy(loadGroup[group]);
    return;
  }
  if (kind === 'mermaid') views.mermaid = lazy(loadMermaid);
  else if (kind === 'vega-lite') views['vega-lite'] = lazy(loadVega);
  else if (kind === 'plot') views.plot = lazy(loadPlot);
}

/** Start fetching a kind's library as soon as its fence opens, so the download overlaps the AI's typing. */
const PRELOAD: Partial<Record<VisualKind, () => Promise<unknown>>> = { mermaid: loadMermaid, 'vega-lite': loadVega, plot: loadPlot };

/** Browser wording for a script chunk that didn't download (Chrome, Firefox, Safari). */
const LOAD_FAILED = /dynamically imported module|importing a module script failed|failed to fetch|unable to preload/i;

/** Keeps a failed library download inside its card instead of unmounting the app. */
class LoadBoundary extends Component<{ children: ReactNode; onFail: (error: unknown) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onFail(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Parsed =
  | { kind: 'mermaid'; diagram: string | null }
  | { kind: 'vega-lite'; check: VegaCheck }
  | { kind: 'plot'; spec: PlotSpec }
  | { kind: 'stats'; spec: StatsSpec }
  /** Checked by its own view, which comes with the code that knows how. */
  | { kind: 'artifact'; title: string | null };

/** The title an artifact's JSON gives itself. */
function artifactTitle(source: string): string | null {
  const data = source.trimStart().startsWith('{') ? parseLoose(source) : null;
  const { title, name, center } = (data ?? {}) as { title?: unknown; name?: unknown; center?: unknown };
  const text = [title, name, center].find((t): t is string => typeof t === 'string' && t.trim() !== '');
  return text ? text.replace(/[*_`$\\]/g, '').trim().slice(0, 120) : null;
}

const MERMAID_TYPES: Array<[RegExp, string]> = [
  [/^(?:flowchart|graph)\b/, 'flowchart'],
  [/^sequenceDiagram\b/, 'sequence'],
  [/^mindmap\b/, 'mind map'],
  [/^timeline\b/, 'timeline'],
  [/^classDiagram/, 'classes'],
  [/^stateDiagram/, 'states'],
  [/^erDiagram\b/, 'entities'],
  [/^pie\b/, 'pie chart'],
  [/^gantt\b/, 'schedule'],
  [/^quadrantChart\b/, 'quadrants'],
  [/^journey\b/, 'journey'],
  [/^(?:xychart|xychart-beta)\b/, 'chart'],
  [/^sankey/, 'flows'],
  [/^block/, 'blocks']
];

/** "flowchart", "mind map"… from the diagram's first statement, skipping front matter and comments. */
function mermaidType(source: string): string | null {
  const body = source.replace(/^\s*---[\s\S]*?---\s*/, '');
  const first = body
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('%%'));
  return first ? (MERMAID_TYPES.find(([re]) => re.test(first))?.[1] ?? null) : null;
}

function parseBlock(kind: BlockKind, source: string, savedDeck: boolean): Checked<Parsed> {
  // Library decks are already bounded by slide count and per-field limits.
  if (source.length > MAX_SOURCE_CHARS && !(savedDeck && kind === 'slides')) return { ok: false, error: 'This is too large to draw' };
  if (isArtifact(kind)) return { ok: true, value: { kind: 'artifact', title: artifactTitle(source) } };
  switch (kind) {
    case 'mermaid':
      return source.trim() ? { ok: true, value: { kind, diagram: mermaidType(source) } } : { ok: false, error: 'The diagram is empty' };
    case 'vega-lite': {
      const check = checkVegaLite(source);
      return check.ok ? { ok: true, value: { kind, check: check.value } } : check;
    }
    case 'plot': {
      const spec = parsePlot(source);
      return spec.ok ? { ok: true, value: { kind, spec: spec.value } } : spec;
    }
    case 'stats': {
      const spec = parseStats(source);
      return spec.ok ? { ok: true, value: { kind, spec: spec.value } } : spec;
    }
  }
}

const NOUN: Record<VisualKind, string> = { mermaid: 'diagram', 'vega-lite': 'chart', plot: 'graph', stats: 'progress view' };
const nounOf = (kind: BlockKind) => (isArtifact(kind) ? artifactInfo(kind).noun : NOUN[kind]);
const labelOf = (kind: BlockKind) => (isArtifact(kind) ? artifactInfo(kind).label : KIND_LABEL[kind]);

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square">
      <path d={d} />
    </svg>
  );
}
const EXPAND = 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10';
const DOWNLOAD = 'M8 2.5v8M4.5 7 8 10.5 11.5 7M2.5 13.5h11';
const CLOSE = 'M3.5 3.5l9 9M12.5 3.5l-9 9';

function fileStem(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'visual'
  );
}

const LOOKS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style'];

/** Save the drawing as an SVG file, with the colours it has here when they come from the page's styles. */
function downloadSvg(root: HTMLElement | null, name: string, styled = false): boolean {
  const svg = root?.querySelector('svg');
  if (!svg || typeof XMLSerializer === 'undefined') return false;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  if (styled) {
    const copies = copy.querySelectorAll<SVGElement>('*');
    svg.querySelectorAll('*').forEach((el, i) => {
      const look = getComputedStyle(el);
      for (const key of LOOKS) copies[i]?.style.setProperty(key, look.getPropertyValue(key));
    });
    copy.style.background = getComputedStyle(root as Element).getPropertyValue('--stage').trim();
  }
  const text = new XMLSerializer().serializeToString(copy);
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${fileStem(name)}.svg`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}

function Placeholder({ kind, text }: { kind: BlockKind; text: string }) {
  return (
    <div className={`vis-placeholder is-${isArtifact(kind) ? 'artifact' : kind}`} role="status">
      <span className="vis-pulse" aria-hidden="true" />
      {text}
    </div>
  );
}

function SourceView({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="vis-source">
      <pre>
        <code>{source}</code>
      </pre>
      <button
        type="button"
        className="btn btn-sm btn-outline vis-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(source).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            },
            () => undefined
          );
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

function TableView({ table }: { table: DataTable }) {
  return (
    <div className="vis-table-wrap">
      <table className="vis-table">
        <thead>
          <tr>
            {table.columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.truncated && <p className="meta">Showing the first {table.rows.length} rows.</p>}
    </div>
  );
}

/** The expanded view: the same drawing with room to read it, over the whole app. */
function Expanded({ title, onClose, onDownload, children }: { title: string; onClose: () => void; onDownload?: (root: HTMLElement | null) => void; children: ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if (e.key === 'Tab' && modalRef.current) {
        // aria-modal: Tab goes round the dialog, never to the page behind it.
        const stops = [...modalRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea, iframe, [tabindex]:not([tabindex="-1"])')];
        const first = stops[0];
        const last = stops[stops.length - 1];
        const at = document.activeElement;
        if (!first || !last) return;
        if (!modalRef.current.contains(at) || (e.shiftKey && at === first) || (!e.shiftKey && at === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      before?.focus?.();
    };
  }, [onClose]);
  return createPortal(
    <div className="vis-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={modalRef} className="vis-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="vis-modal-head">
          <h2 id={titleId}>{title}</h2>
          {onDownload && (
            <button type="button" className="btn btn-sm btn-outline" onClick={() => onDownload(bodyRef.current)}>
              <Icon d={DOWNLOAD} /> SVG
            </button>
          )}
          <button ref={closeRef} type="button" className="btn btn-sm btn-outline" onClick={onClose} aria-label="Close">
            <Icon d={CLOSE} /> Close
          </button>
        </div>
        <div ref={bodyRef} className="vis-modal-body">
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}

/**
 * A visual: a ```mermaid diagram, ```vega-lite chart, ```plot graph, ```stats
 * progress view or interactive artifact, in a card with its kind, title and tools
 * (data table, source, expand, save as SVG). While the reply is still being
 * written the card waits instead of flashing half-finished source.
 */
export default function VisualBlock({ kind, source, writing, savedDeck = false }: { kind: BlockKind; source: string; writing: boolean; savedDeck?: boolean }) {
  const host = useVisualHost();
  const parsed = useMemo(() => (writing ? null : parseBlock(kind, source, savedDeck)), [kind, source, writing, savedDeck]);
  const [failure, setFailure] = useState<{ source: string; error: string } | null>(null);
  const [panel, setPanel] = useState<'visual' | 'source' | 'data'>('visual');
  const [expanded, setExpanded] = useState(false);
  /** Heavy diagrams (mermaid, vega-lite, …) mount only near the viewport; offscreen ones stay a placeholder. */
  const [bodyRef, near] = useNearViewport<HTMLDivElement>('700px');

  useEffect(() => {
    if (!near) return;
    // A failed preload shows up when the lazy view loads, in its error state.
    (isArtifact(kind) ? loadGroup[artifactInfo(kind).group] : PRELOAD[kind])?.().catch(() => undefined);
  }, [kind, near]);

  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onLoadFail = useCallback(() => {
    setLoadFailed(true);
    setExpanded(false);
  }, []);
  // Mermaid fetches each diagram type's code while drawing; a failed fetch is a connection problem, not the AI's.
  const onError = useCallback((error: string) => (LOAD_FAILED.test(error) ? onLoadFail() : setFailure({ source, error })), [source, onLoadFail]);
  const onCrash = useCallback((e: unknown) => (isArtifact(kind) && !LOAD_FAILED.test(String(e)) ? onError('Something in it isn’t right') : onLoadFail()), [kind, onError, onLoadFail]);
  const retry = () => {
    reloadView(kind);
    setLoadFailed(false);
    setAttempt((n) => n + 1);
  };
  const close = useCallback(() => setExpanded(false), []);
  const label = labelOf(kind);
  const artifact = isArtifact(kind) ? artifactInfo(kind) : null;
  const error = parsed && !parsed.ok ? parsed.error : failure?.source === source ? failure.error : null;
  const value = parsed?.ok ? parsed.value : null;

  const stats = value?.kind === 'stats' ? resolveStats(value.spec, host) : null;
  const heading = value?.kind === 'stats' ? statsHeading(value.spec, stats?.ok ? stats.setTitle : null) : null;
  const title =
    value?.kind === 'vega-lite'
      ? value.check.title
      : value?.kind === 'plot'
        ? value.spec.title
        : heading
          ? heading.scope
          : value?.kind === 'mermaid'
            ? (value.diagram ?? undefined)
            : value?.kind === 'artifact'
              ? (value.title ?? undefined)
              : undefined;
  const fullTitle = title ? `${label} · ${title}` : label;
  const hasData = value?.kind === 'stats' ? Boolean(stats?.ok) : value?.kind === 'vega-lite' && Boolean(value.check.table);
  const drawable = Boolean(value) && !error && !loadFailed && kind !== 'stats';

  const view = (big: boolean): ReactNode => {
    if (!value) return null;
    const { mermaid: MermaidView, 'vega-lite': VegaView, plot: PlotView } = views;
    switch (value.kind) {
      case 'mermaid':
        return <MermaidView source={source} expanded={big} onError={onError} label={fullTitle} />;
      case 'vega-lite':
        return <VegaView spec={value.check.spec} single={value.check.single} expanded={big} onError={onError} label={fullTitle} />;
      case 'plot':
        return <PlotView spec={value.spec} expanded={big} onError={onError} label={fullTitle} />;
      case 'stats':
        return <StatsView spec={value.spec} host={host} showData={false} />;
      case 'artifact': {
        if (!isArtifact(kind)) return null;
        const ArtifactView = groupViews[artifactInfo(kind).group];
        return (
          <KeptProvider value={`${kind}\u0000${source}`}>
            <ArtifactView key={source} kind={kind} source={source} expanded={big} onError={onError} label={fullTitle} />
          </KeptProvider>
        );
      }
    }
  };
  const draw = (big: boolean): ReactNode => (
    <LoadBoundary key={attempt} onFail={onCrash}>
      <Suspense fallback={<Placeholder kind={kind} text={`Loading ${nounOf(kind)}…`} />}>{view(big)}</Suspense>
    </LoadBoundary>
  );

  const toggle = (next: 'source' | 'data') => setPanel((p) => (p === next ? 'visual' : next));

  let body: ReactNode;
  if (writing) body = <Placeholder kind={kind} text={`Drawing ${nounOf(kind)}…`} />;
  else if (!near)
    body = (
      <div className="vis-placeholder vis-lazy" style={{ minHeight: Math.min(420, 90 + Math.round(source.length / 40)) }}>
        {nounOf(kind)} loads as you scroll near it.
      </div>
    );
  else if (loadFailed) {
    body = (
      <div className="vis-error">
        <p>
          <strong>Couldn’t load the {nounOf(kind)} tools.</strong> Check your connection, then try again. If it keeps failing, reload the page.
        </p>
        <div className="vis-actions">
          <button type="button" className="btn btn-sm btn-outline" onClick={retry}>
            Try again
          </button>
        </div>
      </div>
    );
  } else if (error) {
    body = (
      <div className="vis-error">
        <p>
          <strong>Couldn’t draw this {nounOf(kind)}.</strong> {error}
        </p>
        <div className="vis-actions">
          {panel !== 'source' && (
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setPanel('source')}>
              Show source
            </button>
          )}
          {host.onAsk && (
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => host.onAsk?.(`The ${nounOf(kind)} in your last reply didn’t draw (${error}). Please send a corrected \`\`\`${kind} block.`)}
            >
              Ask AI to fix it
            </button>
          )}
        </div>
        {panel === 'source' && <SourceView source={source} />}
      </div>
    );
  } else if (panel === 'source') body = <SourceView source={source} />;
  else if (panel === 'data' && value?.kind === 'vega-lite' && value.check.table) body = <TableView table={value.check.table} />;
  else if (panel === 'data' && value?.kind === 'stats') body = <StatsView spec={value.spec} host={host} showData />;
  else body = draw(false);

  return (
    <figure className={`vis ${artifact ? `is-artifact is-g-${artifact.group}` : `is-${kind}`}${error ? ' has-error' : ''}`} aria-label={fullTitle}>
      {/* A saved presentation has its title above, and Present for the full screen. */}
      {!savedDeck && (
        <figcaption className="vis-head">
          <span className="vis-kind">{label}</span>
          {title && <span className="vis-title">{title}</span>}
          {!writing && (
            <span className="vis-tools">
              {hasData && !error && (
                <button type="button" className="vis-tool" aria-pressed={panel === 'data'} onClick={() => toggle('data')}>
                  Data
                </button>
              )}
              {!error && kind !== 'stats' && (
                <button type="button" className="vis-tool" aria-pressed={panel === 'source'} onClick={() => toggle('source')}>
                  Source
                </button>
              )}
              {drawable && (
                <>
                  {(!artifact || artifact.svg) && panel === 'visual' && (
                    <button type="button" className="vis-tool is-icon" onClick={() => downloadSvg(bodyRef.current, fullTitle, artifact !== null)} aria-label={`Save ${nounOf(kind)} as SVG`} title="Save as SVG">
                      <Icon d={DOWNLOAD} />
                    </button>
                  )}
                  <button type="button" className="vis-tool is-icon" onClick={() => setExpanded(true)} aria-label={`Expand ${nounOf(kind)}`} title="Expand">
                    <Icon d={EXPAND} />
                  </button>
                </>
              )}
            </span>
          )}
        </figcaption>
      )}
      {heading && !error && <p className="vis-subtitle">{heading.heading}</p>}
      <div ref={bodyRef} className={`vis-body${!writing && !error && !loadFailed && panel === 'visual' ? ' is-drawing' : ''}`}>
        {body}
      </div>
      {!writing && !error && kind === 'stats' && <p className="vis-foot is-live">From your saved progress, so it stays current</p>}
      {!writing && !error && kind === 'vega-lite' && <p className="vis-foot">Values come from the AI’s reply. Check them against your notes.</p>}
      {expanded && value && (
        <Expanded title={fullTitle} onClose={close} onDownload={artifact && !artifact.svg ? undefined : (root) => downloadSvg(root, fullTitle, artifact !== null)}>
          {draw(true)}
        </Expanded>
      )}
    </figure>
  );
}
