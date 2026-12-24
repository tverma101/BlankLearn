import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { isStudyShortcutTarget } from '../studyKeys';
import type { StudyCard } from '../../core/facts';
import { definitionAnswer, recallsDefinition } from '../../core/card-text';
import { answersMatch, normalizeTypedAnswer } from '../../core/normalize';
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
import { flyOff, turnOver } from '../motion';
import GameFrame, { GameDone, type Pip } from './GameFrame';
import { GameOption, OFF_ON, offOn } from './GameOptions';
import Md from './Md';
import { saysMore } from '../saysMore';
import MediaImage from './MediaImage';
import NavIcon from './NavIcon';
import '../styles/modes.css';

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
  /** Back to the Study page. */
  onExit?: () => void;
};

/** Card Markdown as it is read aloud: emphasis marks dropped, a blank spoken as "blank". */
const spoken = spokenText;

/**
 * One card at a time. Space flips, ←/1 Again, 2 Hard, →/3 Good, 4 Easy,
 * S stars, Z undoes. A pass goes through every unsorted card; a new pass keeps
 * only the Again/Hard cards in its learning pile.
 */
export default function Flashcards({ cards, totalCards, starred, known, learning, onSort, onToggleStar, onRestart, onAsk, order: savedOrder, onOrderChange, savedTermFirst, savedStarredOnly, onTermFirstChange, onStarredOnlyChange, focus = null, onClearFocus, onExit }: Props) {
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
  /** The card whose answer has been seen: its ratings stay, even turned back over. */
  const [seenId, setSeenId] = useState<string | null>(null);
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

  useEffect(() => {
    setFlipped(false);
    setSeenId(null);
  }, [card?.id]);
  const cardId = card?.id ?? null;
  const paperRef = useRef<HTMLDivElement>(null);
  /** The other side goes on halfway through the turn; a card rated before then never gets there. */
  const endTurn = useRef<ReturnType<typeof turnOver>>(() => undefined);
  useEffect(() => () => endTurn.current(), [cardId]);
  const flip = useCallback(() => {
    endTurn.current(true);
    endTurn.current = turnOver(paperRef.current, () =>
      flushSync(() => {
        setFlipped((f) => !f);
        setSeenId(cardId);
      })
    );
  }, [cardId]);
  const seen = seenId !== null && seenId === cardId;
  // Show answer and the ratings replace each other, which would drop focus on the page body, away from the keys.
  useEffect(() => {
    const at = document.activeElement;
    if (regionRef.current && (!at || at === document.body || !at.isConnected)) regionRef.current.focus({ preventScroll: true });
  }, [seen, cardId]);

  // Sorting the last card replaces the sort buttons, which would drop
  // keyboard focus on the page body; land on the pass-done summary.
  useEffect(() => {
    if (!card && deck.length > 0) doneRef.current?.focus({ preventScroll: false });
  }, [card, deck.length]);

  // A new card (or switching to Spell) starts the typed answer afresh. A layout effect,
  // so the box is unlocked by the time it has focus: letters typed straight after Next are kept.
  useLayoutEffect(() => {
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
      endTurn.current();
      flyOff(paperRef.current, pile === 'known' ? 'right' : 'left');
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
        flip();
      } else if (event.key === 'ArrowLeft') rate(1);
      else if (event.key === 'ArrowRight') rate(3);
      else if (['1', '2', '3', '4'].includes(event.key)) rate(Number(event.key) as 1 | 2 | 3 | 4);
      else if (event.key.toLowerCase() === 's' && card) onToggleStar(card.id);
      else if (event.key.toLowerCase() === 'z') undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rate, undo, flip, card, onToggleStar, mode]);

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
  // Spell reads out and grades the term; a question, or an image occlusion
  // card's picture, is shown instead and its answer spelled.
  const spellLabel = card ? recallsDefinition(card) : false;
  const spellAnswer = card ? (spellLabel ? definitionAnswer(card) : card.term) : '';
  const spellShown = card ? (spellLabel ? card.term : card.definition) : '';
  const spellLang = spellLabel ? prefs.definitionLang : prefs.termLang;
  const showingText = card && showing ? spoken(showing === 'term' ? card.term : definitionAnswer(card)) : '';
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
    // Scientific notation and symbols are content, not spelling punctuation.
    // In particular the usual edge-punctuation normalization would remove a
    // trailing minus (Cl-), and the loose fold would erase a charge or slash.
    const symbolic = (s: string) =>
      /[\p{S}/\\^_=*#<>]|(?:^|[^\p{L}\p{M}\p{N}])\p{Pd}|\p{Pd}(?:$|[^\p{L}\p{M}\p{N}])|\p{N}!|^\p{L}\p{Pd}\p{L}$/u.test(
        // Numeric ranges are handled by the delimiter-preserving fold
        // below, even if a typographic dash has spaces on either side.
        s.trim().replace(/(?<=\p{N})\s*[\p{Pd}−]\s*(?=\p{N})/gu, '-')
      );
    // An exponent, `C#` or `n!` that the graded form keeps is notation too.
    const kept = (s: string) => /\^|[#!]$/u.test(normalizeTypedAnswer(s));
    const notation = /[$`]/u.test(spellAnswer) || [expected, typed].some((s) => symbolic(s) || kept(s));
    const strict = { stripTrailingPunctuation: false };
    // A sentence-final full stop is still harmless around an unmarked or
    // math-marked answer, unlike a trailing charge or factorial. Keep code
    // punctuation literal. Matching with the strict profile after removing
    // only the full stop preserves the other significant symbols.
    const withoutFullStop = (s: string) => s.trimEnd().replace(/[.。．]$/u, '');
    const exact =
      answersMatch(expected, typed, notation ? strict : undefined) ||
      (notation &&
        !spellAnswer.includes('`') &&
        answersMatch(withoutFullStop(expected), withoutFullStop(typed), strict));
    // Ignore spelling punctuation while keeping the separators and their
    // positions between numbers. Removing parentheses from "World War II
    // (1939–1945)" is harmless; removing the range delimiter, the decimal
    // point in 3.14 or a ratio separator changes the answer. The normalizer
    // already handles established numeric equivalences.
    // With notation the fold keeps the signs and slashes that carry meaning,
    // and only drops spacing, brackets, quotes and a dash or slash set
    // between words as prose: "Ohm's law (V = IR)" accepts "Ohm's law V=IR".
    const keepNotation = /(\p{N})([\s.,:;\p{Pd}]+)(?=\p{N})|[^\p{L}\p{M}\p{N}\p{S}\p{Pd}/\\_*#!]+/gu;
    const loose = /(\p{N})([\s.,:;\p{Pd}]+)(?=\p{N})|[^\p{L}\p{M}\p{N}]+/gu;
    const fold = (s: string) =>
      (notation
        ? withoutFullStop(normalizeTypedAnswer(s.replace(/(\p{L}{4})\s+[\p{Pd}/]\s+(?=\p{L}{4})/gu, '$1 '), strict))
        : normalizeTypedAnswer(s)
      )
        .normalize('NFC')
        .replace(notation ? keepNotation : loose, (_match, digit = '', separator = '') =>
          digit ? digit + (separator.replace(/\s+/gu, '') || ' ') : ''
        );
    const punctuationMatch = !spellAnswer.includes('`') && fold(expected) !== '' && fold(expected) === fold(typed);
    const correct = !giveUp && (exact || punctuationMatch);
    setSpellResult({ correct, close: correct && !exact });
  };

  /** Next in Spell records the grade like a flashcard sort, which moves the pass on. */
  const nextSpell = () => {
    if (!card || !spellResult) return;
    sort(spellResult.correct ? 'known' : 'learning', spellResult.correct ? 3 : 1);
  };

  const langSelect = (side: 'term' | 'definition') => (
    <label className="play-option">
      <span className="play-option-label">{side === 'term' ? 'Term language' : 'Definition language'}</span>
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

  const starredCount = cards.filter((c) => starred.includes(c.id)).length;
  const pickStarredOnly = (only: boolean) => (focus ? setLocalStarredOnly : onStarredOnlyChange ?? setLocalStarredOnly)(only);
  const options = (
    <>
      {speechVisible && (
        <GameOption label="Practise" value={mode} options={['cards', 'spell'] as const} format={(m) => (m === 'cards' ? 'Cards' : 'Spell')} onPick={setMode} />
      )}
      <GameOption label="Order" value={order !== null} options={OFF_ON} format={(shuffled) => (shuffled ? 'Shuffled' : 'In order')} onPick={(shuffled) => shuffled !== (order !== null) && toggleShuffle()} />
      {/* Starred is off with no star to show, but the way back to all cards always works. */}
      <GameOption
        label="Cards"
        value={starredOnly}
        options={OFF_ON}
        format={(only) => (only ? `Starred ${starredCount}` : `All ${cards.length}`)}
        off={(only) => only && !starredOnly && starredCount === 0}
        onPick={pickStarredOnly}
      />
      {/* A sentence card always starts on its sentence: its other side is the answer. */}
      <GameOption label="Front" value={termFirst} options={[true, false] as const} format={(term) => (term ? 'Term' : 'Definition')} onPick={onTermFirstChange ?? setLocalTermFirst} />
      {speechVisible && mode === 'cards' && <GameOption label="Read aloud by itself" value={prefs.autoplay} options={OFF_ON} format={offOn} onPick={(autoplay) => updatePrefs({ autoplay })} />}
      {speechVisible && langSelect('term')}
      {speechVisible && langSelect('definition')}
      {done > 0 && (
        <button type="button" className="btn play-quiet" onClick={restartPass}>
          Start the pass again
        </button>
      )}
    </>
  );
  const pips = deck.map((c): Pip => (known.includes(c.id) ? 'done' : learning.includes(c.id) ? 'missed' : c.id === card?.id ? 'now' : 'todo'));
  const fromRecall = focus && onClearFocus && (
    <button type="button" className="flash-from" onClick={onClearFocus} aria-pressed="true" title="Study every card instead">
      Left out of Recall ({focus.length}) <span aria-hidden="true">×</span>
    </button>
  );
  const isStarred = card !== undefined && starred.includes(card.id);
  /** On the card itself: hear it, have it explained, star it. */
  const cardTools = card && (
    <div className="flash-tools">
      {fromRecall}
      {onAsk && (
        <button type="button" className="flash-tool" aria-label="Explain this card" title="Explain this card" onClick={() => onAsk(EXPLAIN_CARD, cardContext(card))}>
          <NavIcon name="ask" />
        </button>
      )}
      {speechVisible && (
        <button type="button" className="flash-tool" aria-label={speaking ? 'Stop' : mode === 'spell' ? 'Listen to the term' : 'Listen'} title={speaking ? 'Stop' : 'Listen'} onClick={toggleListen} aria-pressed={speaking}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true" focusable="false">
            <path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
          </svg>
        </button>
      )}
      <button type="button" className={`flash-tool${isStarred ? ' is-on' : ''}`} aria-pressed={isStarred} aria-label="Star this card" title="Star this card (S)" onClick={() => onToggleStar(card.id)}>
        <svg viewBox="0 0 24 24" fill={isStarred ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M12 3.5l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6-4.5-4.2 6.1-.7z" />
        </svg>
      </button>
    </div>
  );
  const frame = (tone: 'right' | 'wrong' | null, children: ReactNode) => (
    <GameFrame game="flashcards" onBack={onExit} options={options} tone={tone} pips={pips} count={deck.length > 0 ? `${Math.min(done + 1, deck.length)} of ${deck.length}` : undefined}>
      <section className="flash" aria-label="Flashcards" ref={regionRef} tabIndex={-1}>
        {children}
        {truncationNotice && (
          <p className="play-fine" role="status">
            {truncationNotice}
          </p>
        )}
      </section>
    </GameFrame>
  );

  if (!card || !showing) {
    if (deck.length === 0) {
      return frame(
        null,
        <div className="play-sheet play-message" role="status">
          <h3>No starred cards.</h3>
          <p>Star a card to study only those.</p>
          <button type="button" className="btn play-main" onClick={() => (focus && !starredOnly ? onClearFocus?.() : pickStarredOnly(false))}>
            Study all cards
          </button>
        </div>
      );
    }
    return frame(
      null,
      <GameDone
        big={`${knownInDeck}/${deck.length}`}
        title={`Pass done: ${knownInDeck} known, ${learningInDeck} still learning.`}
        titleRef={doneRef}
        marks={pips}
        actions={
          <>
            {learningInDeck > 0 && (
              <button
                type="button"
                className="btn quiz-ready"
                onClick={() => {
                  setHistory([]);
                  onRestart([...outsideDeck(known), ...deck.filter((c) => known.includes(c.id)).map((c) => c.id)], outsideDeck(learning));
                }}
              >
                Study the {learningInDeck} still learning
              </button>
            )}
            <button type="button" className={`btn ${learningInDeck > 0 ? 'quiz-settings-button' : 'quiz-ready'}`} onClick={restartPass}>
              Restart all
            </button>
          </>
        }
      >
        {fromRecall}
      </GameDone>
    );
  }

  if (mode === 'spell') {
    return frame(
      spellResult ? (spellResult.correct ? 'right' : 'wrong') : null,
      <>
        <div className="flash-paper" ref={paperRef}>
          {cardTools}
          <div className="flash-card spell-card">
            <span key={card.id} className={`flash-face ${sizeOf(spellShown)}`}>
              <Md>{spellShown}</Md>
            </span>
          </div>
          <p className="sr-only" aria-live="polite" data-testid="flash-announce">
            {`${tag(spellLabel ? 'term' : 'definition', card.kind)}: ${spoken(spellShown)}`}
          </p>
        </div>
        <form
          className="play-answer"
          onSubmit={(e) => {
            e.preventDefault();
            checkSpell();
          }}
        >
          <label className="sr-only" htmlFor="spell-input">
            {spellLabel ? 'Type the answer you heard' : 'Type the term you heard'}
          </label>
          <input
            id="spell-input"
            ref={spellInputRef}
            className="play-input"
            placeholder={spellLabel ? 'Type the answer you heard' : 'Type the term you heard'}
            value={typed}
            readOnly={Boolean(spellResult)}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
          />
          {!spellResult && (
            <>
              <button type="submit" className="btn play-main" disabled={!typed.trim()}>
                Check
              </button>
              <button type="button" className="btn play-quiet" onClick={() => checkSpell(true)}>
                Don't know
              </button>
            </>
          )}
        </form>
        {spellResult && (
          <div className="play-verdict" role="status">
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
            <span className="play-verdict-actions">
              {!spellResult.correct && typed.trim() !== '' && (
                <button type="button" className="btn play-quiet" onClick={() => setSpellResult({ correct: true, overridden: true })}>
                  I was right
                </button>
              )}
              <button type="button" className="btn play-main" autoFocus onClick={nextSpell}>
                Next
              </button>
            </span>
          </div>
        )}
      </>
    );
  }

  const shownText = showing === 'term' ? card.term : definitionAnswer(card);
  // A quiz card's explanation stands under its answer, like the sentence a term came from.
  const context = card.quiz ? card.quiz.why : card.context;
  return frame(
    null,
    <>
      <div className="flash-paper" ref={paperRef}>
        {cardTools}
        <button type="button" className="flash-card" onClick={flip} aria-label={flipped ? 'Show front' : 'Flip card'}>
          <span key={`${card.id}:${showing}`} className={`flash-face ${sizeOf(shownText)}`}>
            {revealOcclusion && occlusion && <MediaImage media={{ id: occlusion.id }} alt="Revealed diagram" />}
            <Md>{shownText}</Md>
            {flipped &&
              context &&
              ((showing === 'definition' && card.kind === 'definition' && saysMore(context, shownText, card.term)) || (showing === 'term' && card.kind === 'cloze')) && (
                <span className="flash-context">
                  <Md>{context}</Md>
                </span>
              )}
          </span>
        </button>
        {/* The flip button is labelled by its action, so the side showing is read out here: each new card, and its back on flip (PRD-6). */}
        <p className="sr-only" aria-live="polite" data-testid="flash-announce">
          {`${tag(showing, card.kind)}: ${spoken(shownText)}`}
        </p>
      </div>
      {seen ? (
        <div className="flash-sort">
          {(['Again', 'Hard', 'Good', 'Easy'] as const).map((label, i) => (
            <button key={label} type="button" onClick={() => rate((i + 1) as 1 | 2 | 3 | 4)}>
              {label} <kbd aria-hidden="true">{i + 1}</kbd>
            </button>
          ))}
        </div>
      ) : (
        <button type="button" className="btn play-main flash-show" onClick={flip}>
          Show answer <kbd aria-hidden="true">Space</kbd>
        </button>
      )}
    </>
  );
}

/** Short text fills the card; a long passage is set smaller so it still fits. */
const sizeOf = (text: string) => (text.length <= 28 ? 'is-word' : text.length <= 160 ? 'is-line' : 'is-passage');
