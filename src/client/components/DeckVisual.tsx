import { CHART_TYPES, MAX_CHART_ROWS, readChart, writeChart, type ChartType, type SimpleChart } from '../deckChart';
import { DECK_SLIDE_CAPS } from '../decks';
import { useState } from 'react';

const TYPE_LABEL: Record<ChartType, string> = { bar: 'Bars', line: 'Line', pie: 'Pie' };

/** A chart's numbers as a small table. Typed values stay as typed here; the slide gets the numbers in them. */
function ChartTable({ chart, onChange }: { chart: SimpleChart; onChange: (chart: SimpleChart) => void }) {
  // "1." and "-" aren't numbers yet: keep what was typed while its cell still stands for the stored value.
  const [typed, setTyped] = useState<Record<number, string>>({});
  // What the slide stores for a typed cell: the number it reads as, or empty.
  const storedValue = (text: string) => {
    const clean = text.replace(/[,\s]/g, '');
    const n = Number(clean);
    return clean && Number.isFinite(n) ? String(n) : '';
  };
  // An override only counts while it still stands for the stored cell: after
  // undo or reset the row holds a different value, so the field shows the
  // restored number immediately instead of the stale typed text (#380).
  const shownValue = (i: number, value: string) => (typed[i] !== undefined && storedValue(typed[i]) === value ? typed[i] : value);
  const setRow = (i: number, change: Partial<SimpleChart['rows'][number]>) => onChange({ ...chart, rows: chart.rows.map((r, j) => (j === i ? { ...r, ...change } : r)) });
  return (
    <>
      <div className="deck-chart-top">
        <div className="deck-seg" role="group" aria-label="Chart type">
          {CHART_TYPES.map((type) => (
            <button key={type} type="button" aria-pressed={chart.type === type} onClick={() => onChange({ ...chart, type })}>
              {TYPE_LABEL[type]}
            </button>
          ))}
        </div>
        {chart.type !== 'pie' && (
          <>
            <input className="text-input" aria-label="Name under the chart" placeholder="Name under the chart" maxLength={60} value={chart.x} onChange={(e) => onChange({ ...chart, x: e.target.value })} />
            <input className="text-input" aria-label="Name beside the chart" placeholder="Name beside the chart" maxLength={60} value={chart.y} onChange={(e) => onChange({ ...chart, y: e.target.value })} />
          </>
        )}
      </div>
      <table className="deck-chart-table">
        <thead>
          <tr>
            <th scope="col">Label</th>
            <th scope="col">Number</th>
            <th scope="col">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {chart.rows.map((row, i) => (
            <tr key={i}>
              <td>
                <input className="text-input" aria-label={`Label ${i + 1}`} maxLength={60} value={row.label} onChange={(e) => setRow(i, { label: e.target.value })} />
              </td>
              <td>
                <input
                  className="text-input"
                  aria-label={`Number ${i + 1}`}
                  inputMode="decimal"
                  maxLength={20}
                  value={shownValue(i, row.value)}
                  onChange={(e) => {
                    setTyped({ ...typed, [i]: e.target.value });
                    setRow(i, { value: e.target.value });
                  }}
                  onBlur={() => setTyped({})}
                />
              </td>
              <td>
                <button
                  type="button"
                  className="deck-tool"
                  aria-label={`Remove row ${i + 1}`}
                  disabled={chart.rows.length <= 1}
                  onClick={() => {
                    setTyped({});
                    onChange({ ...chart, rows: chart.rows.filter((_, j) => j !== i) });
                  }}
                >
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn btn-outline btn-sm" disabled={chart.rows.length >= MAX_CHART_ROWS} onClick={() => onChange({ ...chart, rows: [...chart.rows, { label: '', value: '' }] })}>
        Add row
      </button>
    </>
  );
}

type Props = { n: number; visual: string; onChange: (visual: string) => void };

/** Edits the slide's chart as a table, or any other visual as its code. */
export default function DeckVisual({ n, visual, onChange }: Props) {
  const chart = readChart(visual);
  return (
    <section className="deck-panel" id="deck-visual-panel" aria-label={`Visual on slide ${n}`}>
      <div className="deck-panel-head">
        <h4>{chart ? 'Chart' : 'Visual code'}</h4>
        <button type="button" className="btn btn-link btn-danger btn-sm" onClick={() => onChange('')}>
          Remove it
        </button>
      </div>
      {chart ? (
        <ChartTable chart={chart} onChange={(next) => onChange(writeChart(next))} />
      ) : (
        <textarea className="text-input deck-code" aria-label={`Visual code for slide ${n}`} rows={7} spellCheck={false} maxLength={DECK_SLIDE_CAPS.visual} value={visual} onChange={(e) => onChange(e.target.value)} />
      )}
    </section>
  );
}
