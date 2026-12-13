import { useRef, useState } from 'react';
import type { AiSettings } from '../ai/connections';
import { hasReadyAi } from '../ai/recall';
import {
  RUBRIC_ADVICE_NOTE,
  RUBRIC_LABELS,
  markWithAi,
  rubricCriteria,
  rubricSend,
  type CriterionMark
} from '../ai/rubric';

/**
 * Mark a long answer against a rubric, as advice (#295, rules from #168):
 * the learner writes the answer and the rubric, sees exactly what would be
 * sent, and only the Mark click sends it — to their own provider. The
 * result changes no score or schedule; nothing here is recorded.
 */
export default function RubricPanel({
  ai,
  notesText,
  notesTitle,
  onClose
}: {
  ai: AiSettings;
  /** Attached notes text to send for reference, or null for none. */
  notesText: string | null;
  notesTitle: string | null;
  onClose: () => void;
}) {
  const [answer, setAnswer] = useState('');
  const [rubric, setRubric] = useState('');
  const [marks, setMarks] = useState<CriterionMark[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const criteria = rubricCriteria(rubric);
  const ready = hasReadyAi(ai);
  const send = rubricSend(answer, rubric, notesText ?? '');
  const canMark = ready && !busy && answer.trim() !== '' && criteria.length > 0;

  const run = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setMarks(null);
    try {
      const result = await markWithAi({ ai, answer, rubric, notes: notesText, signal: controller.signal });
      if (!controller.signal.aborted) setMarks(result);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'The marking failed. Nothing was recorded.');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
    }
  };

  const stop = () => abortRef.current?.abort();

  return (
    <section className="rubric-panel" aria-label="Mark my answer against a rubric">
      <div className="rubric-head">
        <h3 className="rubric-title">Mark my answer</h3>
        <button type="button" className="btn btn-link btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <label className="rubric-label" htmlFor="rubric-answer">
        Your answer
      </label>
      <textarea
        id="rubric-answer"
        className="rubric-area"
        value={answer}
        rows={6}
        placeholder="Paste the long answer you want marked…"
        onChange={(event) => setAnswer(event.target.value)}
      />

      <label className="rubric-label" htmlFor="rubric-criteria">
        Rubric, one criterion per line
      </label>
      <textarea
        id="rubric-criteria"
        className="rubric-area"
        value={rubric}
        rows={4}
        placeholder={'A clear thesis\nEvidence for each point\nA conclusion that follows'}
        onChange={(event) => setRubric(event.target.value)}
      />

      <p className="meta rubric-send-note" role="note">
        {notesText
          ? `Pressing Mark sends your answer (${send.words} words${send.truncated ? `, the first part of ${send.totalWords}` : ''}), the rubric (${send.criteria} ${send.criteria === 1 ? 'criterion' : 'criteria'}) and “${notesTitle ?? 'the attached notes'}” (${send.noteWords} words) to your AI provider. Nothing else is sent.`
          : `Pressing Mark sends only your answer (${send.words} words${send.truncated ? `, the first part of ${send.totalWords}` : ''}) and the rubric (${send.criteria} ${send.criteria === 1 ? 'criterion' : 'criteria'}) to your AI provider. Nothing else is sent.`}{' '}
        {RUBRIC_ADVICE_NOTE}
      </p>

      {!ready && (
        <p className="meta" role="note">
          Connect an AI in Settings first, then come back to mark an answer.
        </p>
      )}

      <div className="rubric-actions">
        {busy ? (
          <button type="button" className="btn btn-outline btn-sm" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-sm" disabled={!canMark} onClick={() => void run()}>
            Mark with AI
          </button>
        )}
        {busy && <span className="meta">Marking…</span>}
      </div>

      {error && (
        <p className="rubric-error" role="alert">
          {error} Your answer is unchanged, and nothing was recorded.
        </p>
      )}

      {marks && (
        <div className="rubric-results" aria-label="Rubric advice">
          <p className="meta" role="note">
            {RUBRIC_ADVICE_NOTE}
          </p>
          <ul className="rubric-marks">
            {marks.map((mark) => {
              const criterion = criteria.find((c) => c.id === mark.criterion);
              return (
                <li key={mark.criterion} className="rubric-mark">
                  <p className="rubric-mark-head">
                    <strong>{criterion?.text ?? mark.criterion}</strong>{' '}
                    <span className={`rubric-verdict is-${mark.verdict}`}>{RUBRIC_LABELS[mark.verdict]}</span>
                  </p>
                  <p className="rubric-evidence">“{mark.evidence}”</p>
                  <p className="rubric-suggestion">Next step: {mark.suggestion}</p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
