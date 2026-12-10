import { Component, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { checkVegaLite, KIND_LABEL, MAX_SOURCE_CHARS, parsePlot, parseStats, type Checked, type DataTable, type PlotSpec, type StatsSpec, type VegaCheck, type VisualKind } from '../../visuals/specs';
import { useVisualHost } from './context';
import StatsView, { resolveStats, statsHeading } from './StatsView';

const loadMermaid = () => import('./MermaidView');
const loadVega = () => import('./VegaView');
const loadPlot = () => import('./PlotView');
/** Lazy views, replaced after a failed download so Try again fetches afresh (React.lazy keeps its first failure). */
const views = { mermaid: lazy(loadMermaid), 'vega-lite': lazy(loadVega), plot: lazy(loadPlot) };
function reloadView(kind: VisualKind) {
  if (kind === 'mermaid') views.mermaid = lazy(loadMermaid);
  else if (kind === 'vega-lite') views['vega-lite'] = lazy(loadVega);
  else if (kind === 'plot') views.plot = lazy(loadPlot);
}

/** Start fetching a kind's library as soon as its fence opens, so the download overlaps the AI's typing. */
const PRELOAD: Partial<Record<VisualKind, () => Promise<unknown>>> = { mermaid: loadMermaid, 'vega-lite': loadVega, plot: loadPlot };

/** Browser wording for a script chunk that didn't download (Chrome, Firefox, Safari). */
const LOAD_FAILED = /dynamically imported module|importing a module script failed|failed to fetch/i;

/** Keeps a failed library download inside its card instead of unmounting the app. */
class LoadBoundary extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Parsed =
  | { kind: 'mermaid'; diagram: string | null }
  | { kind: 'vega-lite'; check: VegaCheck }
  | { kind: 'plot'; spec: PlotSpec }
  | { kind: 'stats'; spec: StatsSpec };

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

function parseBlock(kind: VisualKind, source: string): Checked<Parsed> {
  if (source.length > MAX_SOURCE_CHARS) return { ok: false, error: 'This is too large to draw' };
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

/** Save the drawing as an SVG file. */
function downloadSvg(root: HTMLElement | null, name: string): boolean {
  const svg = root?.querySelector('svg');
  if (!svg || typeof XMLSerializer === 'undefined') return false;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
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

function Placeholder({ kind, text }: { kind: VisualKind; text: string }) {
  return (
    <div className={`vis-placeholder is-${kind}`} role="status">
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
  const titleId = useId();
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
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
      <div className="vis-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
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
 * A visual in an AI reply: a ```mermaid diagram, ```vega-lite chart, ```plot
 * graph or ```stats progress view, in a card with its kind, title and tools
 * (data table, source, expand, save as SVG). While the reply is still being
 * written the card waits instead of flashing half-finished source.
 */
export default function VisualBlock({ kind, source, writing }: { kind: VisualKind; source: string; writing: boolean }) {
  const host = useVisualHost();
  const parsed = useMemo(() => (writing ? null : parseBlock(kind, source)), [kind, source, writing]);
  const [failure, setFailure] = useState<{ source: string; error: string } | null>(null);
  const [panel, setPanel] = useState<'visual' | 'source' | 'data'>('visual');
  const [expanded, setExpanded] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A failed preload shows up when the lazy view loads, in its error state.
    PRELOAD[kind]?.().catch(() => undefined);
  }, [kind]);

  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onLoadFail = useCallback(() => {
    setLoadFailed(true);
    setExpanded(false);
  }, []);
  // Mermaid fetches each diagram type's code while drawing; a failed fetch is a connection problem, not the AI's.
  const onError = useCallback((error: string) => (LOAD_FAILED.test(error) ? onLoadFail() : setFailure({ source, error })), [source, onLoadFail]);
  const retry = () => {
    reloadView(kind);
    setLoadFailed(false);
    setAttempt((n) => n + 1);
  };
  const close = useCallback(() => setExpanded(false), []);
  const label = KIND_LABEL[kind];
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
    }
  };
  const draw = (big: boolean): ReactNode => (
    <LoadBoundary key={attempt} onFail={onLoadFail}>
      <Suspense fallback={<Placeholder kind={kind} text={`Loading ${NOUN[kind]}…`} />}>{view(big)}</Suspense>
    </LoadBoundary>
  );

  const toggle = (next: 'source' | 'data') => setPanel((p) => (p === next ? 'visual' : next));

  let body: ReactNode;
  if (writing) body = <Placeholder kind={kind} text={`Drawing ${NOUN[kind]}…`} />;
  else if (loadFailed) {
    body = (
      <div className="vis-error">
        <p>
          <strong>Couldn’t load the {NOUN[kind]} tools.</strong> Check your connection, then try again. If it keeps failing, reload the page.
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
          <strong>Couldn’t draw this {NOUN[kind]}.</strong> {error}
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
              onClick={() => host.onAsk?.(`The ${NOUN[kind]} in your last reply didn’t draw (${error}). Please send a corrected \`\`\`${kind} block.`)}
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
    <figure className={`vis is-${kind}${error ? ' has-error' : ''}`} aria-label={fullTitle}>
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
                <button type="button" className="vis-tool is-icon" onClick={() => downloadSvg(bodyRef.current, fullTitle)} aria-label={`Save ${NOUN[kind]} as SVG`} title="Save as SVG">
                  <Icon d={DOWNLOAD} />
                </button>
                <button type="button" className="vis-tool is-icon" onClick={() => setExpanded(true)} aria-label={`Expand ${NOUN[kind]}`} title="Expand">
                  <Icon d={EXPAND} />
                </button>
              </>
            )}
          </span>
        )}
      </figcaption>
      {heading && !error && <p className="vis-subtitle">{heading.heading}</p>}
      <div ref={bodyRef} className={`vis-body${!writing && !error && !loadFailed && panel === 'visual' ? ' is-drawing' : ''}`}>
        {body}
      </div>
      {!writing && !error && kind === 'stats' && <p className="vis-foot is-live">From your saved progress, so it stays current</p>}
      {!writing && !error && kind === 'vega-lite' && <p className="vis-foot">Values come from the AI’s reply. Check them against your notes.</p>}
      {expanded && value && (
        <Expanded title={fullTitle} onClose={close} onDownload={(root) => downloadSvg(root, fullTitle)}>
          {draw(true)}
        </Expanded>
      )}
    </figure>
  );
}
