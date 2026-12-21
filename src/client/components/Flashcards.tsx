import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isStudyShortcutTarget } from '../studyKeys';
import type { StudyCard } from '../../core/facts';
import { recallsDefinition } from '../../core/card-text';
import { answersMatch, normalizeAnswer } from '../../core/normalize';
import { cardContext, EXPLAIN_CARD, type OnAsk } from '../ai/ask';
import {
  cancelSpeech,
  loadSpeechPrefs,
  saveSpeechPrefs,
  showSpeechControls,
  speakText,
  spokenText,
  useSpeechVoices,
  voiceLanguages,
  type SpeechPrefs
} from '../speech';
import { firstMediaReference } from '../media';
import Md from './Md';
import MediaImage from './MediaImage';

type Props = {
  cards: readonly StudyCard[];
  /** How many cards the notes produce when the 200-card cap trimmed the deck; the notice line names the rest. */
  totalCards?: number | null;
  starred: readonly string[];
  known: readonly string[];
  learning: readonly string[];
  onSort: (cardId: string, pile: 'known' | 'learning' | null, rating?: 1 | 2 | 3 | 4) => void;
  onToggleStar: (cardId: string) => void;
  /** Start a new pass over the deck, keeping these known and learning ids. */
  onRestart: (keepKnown: string[], keepLearning: string[]) => void;
  /** Ask the learner's AI about a card; absent when no AI is connected. */
  onAsk?: OnAsk;
  /** Shuffle ranks saved with the set, restored on open (#222); null for note order. */
  order?: Record<string, number> | null;
  onOrderChange?: (order: Record<string, number> | null) => void;
  savedTermFirst?: boolean;
  savedStarredOnly?: boolean;
  onTermFirstChange?: (value: boolean) => void;
  onStarredOnlyChange?: (value: boolean) => void;
  /** Only these cards, for this visit (Recall's "study what you left out"); null for the whole set. */
  focus?: readonly string[] | null;
  /** Go back to the whole set. */
  onClearFocus?: () => void;
};

/** Card Markdown as it is read aloud: emphasis marks dropped, a blank spoken as "blank". */
const spoken = spokenText;

/**
 * One card at a time. Space flips, ←/1 Again, 2 Hard, →/3 Good, 4 Easy,
 * S stars, Z undoes. A pass goes through every unsorted card; a new pass keeps
 * only the Again/Hard cards in its learning pile.
 */
export default function Flashcards({ cards, totalCards, starred, known, learning, onSort, onToggleStar, onRestart, onAsk, order: savedOrder, onOrderChange, savedTermFirst, savedStarredOnly, onTermFirstChange, onStarredOnlyChange, focus = null, onClearFocus }: Props) {
  const [localTermFirst, setLocalTermFirst] = useState(true);
  const [localStarredOnly, setLocalStarredOnly] = useState(false);
  const termFirst = savedTermFirst ?? localTermFirst;
  // A targeted recall visit starts from its explicit selection, not the saved starred filter.
  const starredOnly = focus ? localStarredOnly : savedStarredOnly ?? localStarredOnly;
  const [flipped, setFlipped] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  /** Shuffle order: a random rank per card, or null for note order. */
  const [order, setOrder] = useState<Map<string, number> | null>(() => (savedOrder ? new Map(Object.entries(savedOrder)) : null));
  // Speech (#285): browser voices only. The controls hide where the browser
  // has no speech synthesis (or, once voices settle, no voice at all).
  const speech = useSpeechVoices();
  const speechVisible = showSpeechControls(speech);
  const [prefs, setPrefs] = useState<SpeechPrefs>(loadSpeechPrefs);
  const [mode, setMode] = useState<'cards' | 'spell'>('cards');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [typed, setTyped] = useState('');
  const [spellResult, setSpellResult] = useState<{ correct: boolean; close?: boolean; overridden?: boolean } | null>(null);
  const spellInputRef = useRef<HTMLInputElement>(null);
  const regionRef = useRef<HTMLElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  // A learner can lose all usable voices while Spell is active. Exit
  // without grading and restore focus without stealing it from another screen.
  useEffect(() => {
    if (!speechVisible && mode === 'spell') {
      if (regionRef.current?.contains(document.activeElement)) regionRef.current.focus();
      setMode('cards');
    }
  }, [speechVisible, mode]);

  const updatePrefs = useCallback((patch: Partial<SpeechPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveSpeechPrefs(next);
      return next;
    });
  }, []);

  const speak = useCallback(
    (text: string, lang: string) => {
      if (!speechVisible) return;
      setSpeaking(speakText(text, { lang, onEnd: () => setSpeaking(false) }));
    },
    [speechVisible]
  );

  const deck = useMemo(() => {
    const chosen = cards.filter((c) => (!focus || focus.includes(c.id)) && (!starredOnly || starred.includes(c.id)));
    // A card added after this shuffle was saved has no rank: it sorts last, not first.
    return order
      ? [...chosen].sort((a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER))
      : chosen;
  }, [cards, starred, starredOnly, order, focus]);
  // Computed outside the state updater: React may invoke updaters twice
  // (StrictMode), which would fire the parent save twice with different orders.
  const toggleShuffle = () => {
    if (order) {
      setOrder(null);
      onOrderChange?.(null);
      return;
    }
    const next = new Map(cards.map((c) => [c.id, Math.random()]));
    setOrder(next);
    onOrderChange?.(Object.fromEntries(next));
  };
  const sorted = new Set([...known, ...learning]);
  const remaining = deck.filter((c) => !sorted.has(c.id));
  const card = remaining[0];
  const done = deck.length - remaining.length;
  // Restarting a pass (e.g. a starred-only deck) must not clear the piles
  // of cards outside the deck, so the parent is told exactly which known
  // and learning ids to keep: the deck's sorts go, the rest stay.
  const deckIds = new Set(deck.map((c) => c.id));
  const outsideDeck = (ids: readonly string[]) => ids.filter((id) => !deckIds.has(id));
  const restartPass = () => {
    setHistory([]);
    // The first card can be the one on screen already; a fresh pass must
    // still start on its front (and with a clean Spell answer).
    setFlipped(false);
    setTyped('');
    setSpellResult(null);
    onRestart(outsideDeck(known), outsideDeck(learning));
  };

  useEffect(() => setFlipped(false), [card?.id]);

  // Sorting the last card replaces the sort buttons, which would drop
  // keyboard focus on the page body; land on the pass-done summary.
  useEffect(() => {
    if (!card && deck.length > 0) doneRef.current?.focus({ preventScroll: false });
  }, [card, deck.length]);

  // A new card (or switching to Spell) starts the typed answer afresh.
  useEffect(() => {
    setTyped('');
    setSpellResult(null);
    if (mode === 'spell') spellInputRef.current?.focus();
  }, [card?.id, mode]);

  // Stop talking when this screen goes away. Card and flip changes cancel in
  // the autoplay effect below, whose cleanup runs first on every change.
  useEffect(() => () => cancelSpeech(), []);

  const sort = useCallback(
    (pile: 'known' | 'learning', rating?: 1 | 2 | 3 | 4) => {
      if (!card) return;
      setHistory((h) => [...h, card.id]);
      onSort(card.id, pile, rating);
    },
    [card, onSort]
  );
  const rate = useCallback((rating: 1 | 2 | 3 | 4) => sort(rating <= 2 ? 'learning' : 'known', rating), [sort]);
  const undo = useCallback(() => {
    const last = history[history.length - 1];
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    onSort(last, null);
  }, [history, onSort]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isStudyShortcutTarget(event.target, regionRef.current)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select')) return;
      if (mode === 'spell') {
        // Spell has no flip or ungraded sort: space jumps to the answer box.
        if (event.key === ' ' && !target?.closest('input, button')) {
          event.preventDefault();
          spellInputRef.current?.focus();
        } else if (event.key.toLowerCase() === 's' && card) onToggleStar(card.id);
        else if (event.key.toLowerCase() === 'z') undo();
        return;
      }
      // Holding a rating shortcut must not silently sort the next cards.
      if (event.repeat && (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || ['1', '2', '3', '4'].includes(event.key))) return;
      if (event.key === ' ' && !target?.closest('button')) {
        event.preventDefault();
        setFlipped((f) => !f);
      } else if (event.key === 'ArrowLeft') rate(1);
      else if (event.key === 'ArrowRight') rate(3);
      else if (['1', '2', '3', '4'].includes(event.key)) rate(Number(event.key) as 1 | 2 | 3 | 4);
      else if (event.key.toLowerCase() === 's' && card) onToggleStar(card.id);
      else if (event.key.toLowerCase() === 'z') undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rate, undo, card, onToggleStar, mode]);

  const learningInDeck = deck.filter((c) => learning.includes(c.id)).length;
  const knownInDeck = deck.filter((c) => known.includes(c.id)).length;
  // A cloze card's term is the answer to its sentence, so it always opens on the
  // sentence: showing the answer first would give it away (#113).
  const front = card && (termFirst && card.kind !== 'cloze' ? 'term' : 'definition');
  const showing = card && ((front === 'term') !== flipped ? 'term' : 'definition');
  const tag = (side: 'term' | 'definition', kind: StudyCard['kind']) =>
    side === 'term' ? (kind === 'cloze' ? 'answer' : 'term') : kind === 'cloze' ? 'sentence' : 'definition';

  const occlusion = card ? firstMediaReference(card.term) : null;
  const revealOcclusion = Boolean(showing === 'definition' && occlusion?.box);
  // Spell reads out and grades the term; an image occlusion card has only a
  // picture there, so it shows the picture and spells the label instead.
  const spellLabel = card ? recallsDefinition(card) : false;
  const spellAnswer = card ? (spellLabel ? card.definition : card.term) : '';
  const spellShown = card ? (spellLabel ? card.term : card.definition) : '';
  const spellLang = spellLabel ? prefs.definitionLang : prefs.termLang;
  const showingText = card && showing ? spoken(showing === 'term' ? card.term : card.definition) : '';
  const showingLang = showing === 'term' ? prefs.termLang : prefs.definitionLang;
  const langOptions = [...new Set(['', prefs.termLang, prefs.definitionLang, ...voiceLanguages(speech.voices)])].filter(
    (lang, i, all) => all.indexOf(lang) === i
  );

  // Autoplay reads the showing side as cards and flips come; Spell always
  // speaks the term for its card. Either way the previous utterance is
  // cancelled first (cleanup), so speech never trails behind the card on
  // screen. Manual listening is the Listen button below.
  useEffect(() => {
    if (!card || !speechVisible) return;
    if (mode === 'spell') {
      speak(spoken(spellAnswer), spellLang);
    } else if (prefs.autoplay && showing) {
      speak(showingText, showingLang);
    }
    return () => {
      cancelSpeech();
      setSpeaking(false);
    };
    // showingText/showingLang are derived from card, showing and prefs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.id, showing, mode, prefs.autoplay, prefs.termLang, prefs.definitionLang, speechVisible, speak]);

  const toggleListen = () => {
    if (!card) return;
    if (speaking) {
      cancelSpeech();
      setSpeaking(false);
      return;
    }
    if (mode === 'spell') speak(spoken(spellAnswer), spellLang);
    else if (showing) speak(showingText, showingLang);
  };

  /**
   * Grade the typed spelling exactly: case, spacing and punctuation aside
   * (USA for U.S.A.), but accents and letters count, with no typo allowance,
   * since spelling is the exercise (docs/SECURITY_MODEL.md). A match that
   * only differs in punctuation still shows the exact spelling.
   */
  const checkSpell = (giveUp = false) => {
    if (!card || spellResult) return;
    cancelSpeech();
    setSpeaking(false);
    const expected = spoken(spellAnswer);
    const exact = answersMatch(expected, typed);
    const fold = (s: string) =>
      normalizeAnswer(s)
        .normalize('NFC')
        .replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    const punctuationMatch = fold(expected) !== '' && fold(expected) === fold(typed);
    const correct = !giveUp && (exact || punctuationMatch);
    setSpellResult({ correct, close: correct && !exact });
  };

  /** Next in Spell records the grade like a flashcard sort, which moves the pass on. */
  const nextSpell = () => {
    if (!card || !spellResult) return;
    sort(spellResult.correct ? 'known' : 'learning', spellResult.correct ? 3 : 1);
  };

  const langSelect = (side: 'term' | 'definition') => (
    <label className="flash-speech-lang">
      {side === 'term' ? 'Term language' : 'Definition language'}
      <select
        aria-label={side === 'term' ? 'Term language' : 'Definition language'}
        value={side === 'term' ? prefs.termLang : prefs.definitionLang}
        onChange={(e) => updatePrefs(side === 'term' ? { termLang: e.target.value } : { definitionLang: e.target.value })}
      >
        {langOptions.map((lang) => (
          <option key={lang} value={lang}>
            {lang === '' ? 'Auto' : lang}
          </option>
        ))}
      </select>
    </label>
  );

  const truncationNotice =
    totalCards !== null && totalCards !== undefined && totalCards > cards.length
      ? `Showing the first ${cards.length} of ${totalCards} cards. Split the notes into smaller sets to study the rest.`
      : null;

  return (
    <section className="flash" aria-label="Flashcards" ref={regionRef} tabIndex={-1}>
      {truncationNotice && (
        <p className="meta" role="status">
          {truncationNotice}
        </p>
      )}
      <div className="flash-tools">
        {speechVisible && (
          <span className="seg-group" role="group" aria-label="Practice">
            <button type="button" className={`seg-item${mode === 'cards' ? ' is-on' : ''}`} onClick={() => setMode('cards')} aria-pressed={mode === 'cards'}>
              Cards
            </button>
            <button type="button" className={`seg-item${mode === 'spell' ? ' is-on' : ''}`} onClick={() => setMode('spell')} aria-pressed={mode === 'spell'}>
              Spell
            </button>
          </span>
        )}
        <button type="button" className="btn btn-outline btn-sm" onClick={toggleShuffle} aria-pressed={order !== null}>
          {order ? 'Shuffled' : 'In order'}
        </button>
        {/* Disabled with no starred card left to show, but never while on: it must stay clickable to switch back to all cards. */}
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() => (focus ? setLocalStarredOnly : onStarredOnlyChange ?? setLocalStarredOnly)(!starredOnly)}
          aria-pressed={starredOnly}
          disabled={!starredOnly && !cards.some((c) => starred.includes(c.id))}
          title={!starredOnly && !cards.some((c) => starred.includes(c.id)) ? 'Star a card to study only those' : undefined}
        >
          {starredOnly ? 'Starred only' : 'All cards'}
        </button>
        {speechVisible && card && (
          <button type="button" className="btn btn-outline btn-sm" onClick={toggleListen} aria-pressed={speaking}>
            {speaking ? 'Stop' : mode === 'spell' ? 'Listen to the term' : 'Listen'}
          </button>
        )}
        <button type="button" className="btn btn-outline btn-sm" onClick={() => setOptionsOpen((open) => !open)} aria-expanded={optionsOpen} aria-controls="flash-options">
          Options
        </button>
        <span className="meta flash-count" aria-live="polite">
          {Math.min(done + 1, deck.length)} / {deck.length}
        </span>
      </div>

      {/* Set once and left alone, so they stay out of the way of the cards. */}
      {optionsOpen && (
        <div className="flash-options" id="flash-options" role="group" aria-label="Flashcard options">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => (onTermFirstChange ?? setLocalTermFirst)(!termFirst)}
            aria-pressed={!termFirst}
            title="Fill-in-the-blank cards always start on the sentence."
          >
            {termFirst ? 'Front: term' : 'Front: definition'}
          </button>
          {speechVisible && mode === 'cards' && (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => updatePrefs({ autoplay: !prefs.autoplay })} aria-pressed={prefs.autoplay}>
              Autoplay {prefs.autoplay ? 'on' : 'off'}
            </button>
          )}
          {speechVisible && langSelect('term')}
          {speechVisible && langSelect('definition')}
        </div>
      )}

      {card && showing ? (
        <>
          {mode === 'spell' ? (
            <>
              <div className="flash-wrap">
                <span className="flash-tag">spell</span>
                <button
                  type="button"
                  className={`flash-star star${starred.includes(card.id) ? ' is-on' : ''}`}
                  aria-pressed={starred.includes(card.id)}
                  aria-label="Star this card"
                  onClick={() => onToggleStar(card.id)}
                >
                  <span aria-hidden="true">{starred.includes(card.id) ? '★' : '☆'}</span> s
                </button>
                <div className="flash-card spell-card">
                  <span key={card.id} className="flash-face flash-back">
                    <Md>{spellShown}</Md>
                  </span>
                </div>
                <p className="sr-only" aria-live="polite" data-testid="flash-announce">
                  {`${tag(spellLabel ? 'term' : 'definition', card.kind)}: ${spoken(spellShown)}`}
                </p>
              </div>
              <form
                className="spell-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  checkSpell();
                }}
              >
                <label htmlFor="spell-input">{spellLabel ? 'Type the answer you heard' : 'Type the term you heard'}</label>
                <input
                  id="spell-input"
                  ref={spellInputRef}
                  className={`blank-input learn-input spell-input${spellResult ? (spellResult.correct ? ' is-correct' : ' is-incorrect') : ''}`}
                  value={typed}
                  readOnly={Boolean(spellResult)}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setTyped(e.target.value)}
                />
                {!spellResult && (
                  <>
                    <button type="submit" className="btn btn-primary" disabled={!typed.trim()}>
                      Check
                    </button>
                    <button type="button" className="btn btn-link" onClick={() => checkSpell(true)}>
                      Don't know
                    </button>
                  </>
                )}
              </form>
              {spellResult && (
                <div className={`learn-feedback ${spellResult.correct ? 'is-ok' : 'is-bad'}`} role="status">
                  <div>
                    {spellResult.correct ? (
                      <p>
                        <strong>{spellResult.overridden ? 'Marked right.' : 'Correct.'}</strong>
                        {spellResult.close && (
                          <>
                            {' '}
                            The exact spelling is <strong>{spoken(spellAnswer)}</strong>.
                          </>
                        )}
                      </p>
                    ) : (
                      <p>
                        The {spellLabel ? 'answer' : 'term'} is <strong>{spoken(spellAnswer)}</strong>.
                      </p>
                    )}
                  </div>
                  <span className="learn-actions">
                    {!spellResult.correct && typed.trim() !== '' && (
                      <button type="button" className="btn btn-link" onClick={() => setSpellResult({ correct: true, overridden: true })}>
                        I was right
                      </button>
                    )}
                    <button type="button" className="btn btn-primary" autoFocus onClick={nextSpell}>
                      Next
                    </button>
                  </span>
                </div>
              )}
            </>
          ) : (
          <div className="flash-wrap">
            <span className="flash-tag">{tag(showing, card.kind)}</span>
            <button
              type="button"
              className={`flash-star star${starred.includes(card.id) ? ' is-on' : ''}`}
              aria-pressed={starred.includes(card.id)}
              aria-label="Star this card"
              onClick={() => onToggleStar(card.id)}
            >
              <span aria-hidden="true">{starred.includes(card.id) ? '★' : '☆'}</span> s
            </button>
            <button type="button" className="flash-card" onClick={() => setFlipped((f) => !f)} aria-label={flipped ? 'Show front' : 'Flip card'}>
              <span key={`${card.id}:${showing}`} className={`flash-face ${showing === 'term' ? 'flash-front' : 'flash-back'}`}>
                {revealOcclusion && occlusion && <MediaImage media={{ id: occlusion.id }} alt="Revealed diagram" />}
                <Md>{showing === 'term' ? card.term : card.definition}</Md>
                {flipped &&
                  card.context &&
                  ((showing === 'definition' && card.kind === 'definition' && card.context !== card.definition) ||
                    (showing === 'term' && card.kind === 'cloze')) && (
                    <span className="flash-context">
                      <Md>{card.context}</Md>
                    </span>
                  )}
              </span>
            </button>
            {/* The flip button is labelled by its action, so the side showing is read out here: each new card, and its back on flip (PRD-6). */}
            <p className="sr-only" aria-live="polite" data-testid="flash-announce">
              {`${tag(showing, card.kind)}: ${spoken(showing === 'term' ? card.term : card.definition)}`}
            </p>
          </div>
          )}
          <div className="meter flash-meter" aria-hidden="true">
            <div className="meter-fill" style={{ width: `${deck.length ? (done / deck.length) * 100 : 0}%` }} />
          </div>
          {mode === 'cards' && (
            <>
              <div className="flash-sort">
                <button type="button" className="btn flash-left" onClick={() => rate(1)}>
                  <span>← Again</span>
                  <span>1</span>
                </button>
                <button type="button" className="btn flash-hard" onClick={() => rate(2)}>
                  <span>Hard</span>
                  <span>2</span>
                </button>
                <button type="button" className="btn flash-good" onClick={() => rate(3)}>
                  <span>Good →</span>
                  <span>3</span>
                </button>
                <button type="button" className="btn flash-right" onClick={() => rate(4)}>
                  <span>Easy</span>
                  <span>4</span>
                </button>
              </div>
              <p className="meta flash-keys">
                <kbd>space</kbd> flip · <kbd>1</kbd>–<kbd>4</kbd> rate · <kbd>←</kbd> again · <kbd>→</kbd> good · <kbd>s</kbd> star · <kbd>z</kbd> undo
              </p>
            </>
          )}
        </>
      ) : (
        <div className="flash-done card sheet" role="status">
          <h3 className="card-title" ref={doneRef} tabIndex={-1}>
            {deck.length === 0 ? 'No starred cards.' : `Pass done: ${knownInDeck} known, ${learningInDeck} still learning.`}
          </h3>
          <div className="btn-row">
            {learningInDeck > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setHistory([]);
                  onRestart([...outsideDeck(known), ...deck.filter((c) => known.includes(c.id)).map((c) => c.id)], outsideDeck(learning));
                }}
              >
                Study the {learningInDeck} still learning
              </button>
            )}
            <button
              type="button"
              className="btn btn-link"
              onClick={restartPass}
            >
              Restart all
            </button>
          </div>
        </div>
      )}
      {((focus && onClearFocus) || done > 0 || (onAsk && card)) && (
        <div className="flash-links">
          {focus && onClearFocus && (
            <button type="button" className="btn btn-link" onClick={onClearFocus} aria-pressed="true">
              Left out of Recall ({focus.length})
            </button>
          )}
          {onAsk && card && (
            <button type="button" className="btn btn-link" onClick={() => onAsk(EXPLAIN_CARD, cardContext(card))}>
              Explain this card
            </button>
          )}
          {done > 0 && (
            <button type="button" className="btn btn-link" onClick={restartPass}>
              Restart
            </button>
          )}
        </div>
      )}
    </section>
  );
}
