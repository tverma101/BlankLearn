import { useEffect, useMemo, useRef, useState } from 'react';
import { capTextGrowth } from '../capText';
import { fetchCards } from '../api';
import { systemPrompt } from '../ai/chat';
import { modelInfo, resolveChoice, type AiChoice, type AiSettings } from '../ai/connections';
import { estimateContext, MAX_REPLY_TOKENS, overageMessage } from '../ai/context';
import {
  COUNTS,
  createPrompt,
  creationTitle,
  EMPTY_CREATE,
  loadCreations,
  MAKE_PRESETS,
  makeJsonSchema,
  MAKE_PARTS,
  newCreation,
  parseMakeReply,
  PART_LABELS,
  partsOf,
  presetForParts,
  saveCreations,
  type CreateKind,
  type CreateState,
  type Creation,
  type MadeSaved,
  type MakePart
} from '../ai/create';
import { referenceBlock, type AiReference } from '../ai/references';
import { hasTurnMedia, referenceSourceKinds, sourceRejection, transcriptNoteMarkdown, turnMediaOf, withTurnMedia, type TurnMedia } from '../ai/sources';
import { getApiKey, useKeys } from '../ai/keyStore';
import { AiError, streamChat, supportsJsonSchema } from '../ai/providers';
import { copyText } from '../exportAnki';
import { noteMarkdown, noteStore, noteTitle } from '../notes';
import { deckStore, type Deck } from '../decks';
import type { CardPair } from '../cardIO';
import { quizStore, type Quiz, type QuizQuestion } from '../quizzes';
import type { SlidesSpec } from '../visuals/artifacts/design';
import { summarize, today } from '../progress';
import { loadProgress } from '../studyStore';
import { AddConnection, isReady, KeyForm } from './AiConnections';
import CardEditor, { type EditorSet } from './CardEditor';
import FolderPicker from './FolderPicker';
import Markdown from './Markdown';
import Combobox from './Combobox';
import ModelPicker from './ModelPicker';
import PrivacyNote from './PrivacyNote';
import QuizPreview from './QuizPreview';
import ReferencePicker from './ReferencePicker';
import { MODES } from './StudySet';
import '../styles/make.css';

/** Paste guard for the topic box; the full notes path is the reference picker. */
const MAX_TOPIC_CHARS = 100_000;

export type MadeWithAi = {
  title: string;
  folderId: string | null;
  notes?: string;
  cards?: CardPair[];
  quiz?: QuizQuestion[];
  /** Verbatim transcript of an audio/video source; saved as its own editable note beside the notes. */
  transcript?: string;
  slides?: SlidesSpec;
};

type Props = {
  sets: readonly EditorSet[];
  /** Start from this saved set, this note, this quiz or this presentation. */
  startSetId: string | null;
  startNoteId: string | null;
  startQuizId?: string | null;
  startDeckId?: string | null;
  /** Folder chosen when the learner came from one. */
  startFolderId: string | null;
  ai: AiSettings;
  onAiChange: (ai: AiSettings) => void;
  onManage: () => void;
  onPrivacy: () => void;
  /** Save everything kept, in one go. Parts the learner unticked or that came out empty are absent. */
  onSave: (made: MadeWithAi) => Promise<MadeSaved | null>;
  onAddCards: (setId: string, cards: CardPair[]) => void;
};

const DEFAULT_KEEP = { notes: true, cards: true, quiz: true, slides: true, tricks: true, transcript: true };

/** A quiz as study text for the AI: each question with its choices, the right one named. */
function quizSourceText(quiz: Quiz): string {
  const lines = [`# ${quiz.title}`];
  quiz.questions.forEach((q, i) => {
    lines.push('', `${i + 1}. ${q.prompt}`);
    q.choices.forEach((choice, j) => lines.push(`   - ${choice}${j === q.answer ? ' (right answer)' : ''}`));
    if (q.why) lines.push(`   Why: ${q.why}`);
  });
  return lines.join('\n');
}

/** A presentation as study text for the AI: every slide's words, in order. */
function deckSourceText(deck: Deck): string {
  const lines = [`# ${deck.title}`];
  for (const slide of deck.slides) {
    lines.push('', `## ${slide.title || slide.layout}`);
    if (slide.subtitle) lines.push(slide.subtitle);
    for (const point of slide.points) lines.push(`- ${point}`);
    if (slide.body) lines.push(slide.body);
    if (slide.quote) lines.push(`> ${slide.quote}${slide.by ? ` — ${slide.by}` : ''}`);
    if (slide.big) lines.push(slide.big);
  }
  return lines.join('\n');
}

/** What a slide carries, as one short line for the preview list. */
function slideSummary(slide: SlidesSpec['slides'][number]): string {
  const visual = /^```([^\n]*)/.exec(slide.visual ?? '')?.[1]?.trim();
  const bits = [
    slide.subtitle,
    ...slide.points,
    slide.body,
    slide.quote ? `“${slide.quote}”${slide.by ? ` — ${slide.by}` : ''}` : '',
    slide.big,
    visual ? `Picture: ${visual}` : ''
  ].filter(Boolean);
  return bits.join(' · ');
}

function kindForParts(parts: readonly MakePart[]): CreateKind {
  if (parts.length === 1 && parts[0] === 'notes') return 'notes';
  if (parts.length === 1 && parts[0] === 'tricks') return 'tricks';
  if (parts.length === 1 && parts[0] === 'cards') return 'flashcards';
  return 'complete';
}

function KeepHead({ title, checked, onChange }: { title: string; checked: boolean; onChange: (keep: boolean) => void }) {
  return (
    <div className="make-section-head">
      <h4 className="make-section-title">{title}</h4>
      <label className="make-check">
        <input type="checkbox" checked={checked} aria-label={`Keep ${title.toLowerCase()}`} onChange={(e) => onChange(e.target.checked)} /> Keep
      </label>
    </div>
  );
}

/**
 * Make with AI: say what you're studying (or pick notes or a set), tick what
 * to make, press Make, check what arrived, press Save. One request makes
 * notes, flashcards and a quiz together, in that order.
 */
export default function Create({ sets, startSetId, startNoteId, startQuizId = null, startDeckId = null, startFolderId, ai, onAiChange, onManage, onPrivacy, onSave, onAddCards }: Props) {
  const notesAll = noteStore.useAll();
  const quizzesAll = quizStore.useAll();
  const decksAll = deckStore.useAll();
  const initial = useRef<Creation[] | null>(null);
  if (initial.current === null) initial.current = loadCreations();
  const [creations, setCreations] = useState<Creation[]>(initial.current);
  const [creationId, setCreationId] = useState<string | null>(initial.current[0]?.id ?? null);
  const [state, setState] = useState<CreateState>(() => {
    const saved = initial.current?.[0]?.state ?? EMPTY_CREATE;
    const base = { ...saved, parts: partsOf(saved) };
    if (startSetId && sets.some((s) => s.id === startSetId)) return { ...base, setId: startSetId, noteId: null, quizId: null, deckId: null, folderId: startFolderId ?? saved.folderId ?? null };
    if (startNoteId && notesAll.some((n) => n.id === startNoteId)) return { ...base, setId: null, noteId: startNoteId, quizId: null, deckId: null, folderId: startFolderId ?? saved.folderId ?? null };
    if (startQuizId && quizzesAll.some((q) => q.id === startQuizId)) return { ...base, setId: null, noteId: null, quizId: startQuizId, deckId: null, folderId: startFolderId ?? saved.folderId ?? null };
    if (startDeckId && decksAll.some((d) => d.id === startDeckId)) return { ...base, setId: null, noteId: null, quizId: null, deckId: startDeckId, folderId: startFolderId ?? saved.folderId ?? null };
    return {
      ...base,
      setId: base.setId && sets.some((s) => s.id === base.setId) ? base.setId : null,
      noteId: base.noteId && notesAll.some((n) => n.id === base.noteId) ? base.noteId : null,
      quizId: base.quizId && quizzesAll.some((q) => q.id === base.quizId) ? base.quizId : null,
      deckId: base.deckId && decksAll.some((d) => d.id === base.deckId) ? base.deckId : null,
      folderId: startFolderId ?? saved.folderId ?? null
    };
  });
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [refine, setRefine] = useState('');
  const [copied, setCopied] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [savedLinks, setSavedLinks] = useState<MadeSaved | null>(null);
  const [keep, setKeep] = useState(DEFAULT_KEEP);
  const [chosenCards, setChosenCards] = useState<CardPair[]>([]);
  const [session, setSession] = useState(0);
  const [quizState, setQuizState] = useState<{ key: string; taken: number; questions: QuizQuestion[] }>({ key: '', taken: 0, questions: [] });
  const [references, setReferences] = useState<AiReference[]>([]);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const activeRun = useRef<object | null>(null);
  const creatingRef = useRef(false);
  const savingRef = useRef(false);
  const chosenKey = useRef('');
  useKeys();

  const resolved = resolveChoice(ai);
  const choice: AiChoice | null = resolved ? { connectionId: resolved.connection.id, model: resolved.model } : null;
  const ready = resolved ? isReady(resolved.connection, getApiKey(resolved.connection.id)) : false;
  const resolvedModelInfo = resolved ? modelInfo(resolved.connection, resolved.model) : undefined;
  const set = sets.find((s) => s.id === state.setId) ?? null;
  const note = notesAll.find((n) => n.id === state.noteId) ?? null;
  const quiz = quizzesAll.find((q) => q.id === state.quizId) ?? null;
  const deck = decksAll.find((d) => d.id === state.deckId) ?? null;
  const parts = partsOf(state);
  const partsKey = parts.join(',');
  const structured = Boolean(resolved && supportsJsonSchema(resolved.connection.type, resolved.model, resolvedModelInfo));
  const replyFormat = structured ? 'json' : 'markdown';
  const attached = set
    ? { title: set.title, sourceMarkdown: set.sourceMarkdown }
    : note
      ? { title: noteTitle(note), sourceMarkdown: noteMarkdown(note) }
      : quiz
        ? { title: quiz.title, sourceMarkdown: quizSourceText(quiz) }
        : deck
          ? { title: deck.title, sourceMarkdown: deckSourceText(deck) }
          : null;
  const result = [...state.turns].reverse().find((t) => t.role === 'assistant')?.content ?? null;
  const shown = streaming ?? result;
  const assistantCount = state.turns.filter((t) => t.role === 'assistant').length;
  const parsed = useMemo(
    () => (shown === null ? null : parseMakeReply(shown, streaming !== null, partsKey ? (partsKey.split(',') as MakePart[]) : [])),
    [shown, streaming, partsKey]
  );

  // Quiz rows being removed stay removed while the rest stream in: new
  // questions are appended during render, so the preview never lags a tick.
  const quizKey = `${session}:${state.turns.filter((t) => t.role === 'user').length}`;
  const parsedQuestions = parsed?.quiz?.questions ?? [];
  if (quizState.key !== quizKey) {
    setQuizState({ key: quizKey, taken: 0, questions: [] });
  } else if (parsedQuestions.length > quizState.taken) {
    setQuizState({
      key: quizKey,
      taken: parsedQuestions.length,
      questions: [...quizState.questions, ...parsedQuestions.slice(quizState.taken)]
    });
  }
  const quizLocal = quizState.questions;

  // A new finished reply starts its sections afresh; rows already edited stay theirs.
  const lastAssistantCount = useRef(-1);
  useEffect(() => {
    if (lastAssistantCount.current === assistantCount) return;
    lastAssistantCount.current = assistantCount;
    setKeep(DEFAULT_KEEP);
    setSavedMsg(null);
    setSavedLinks(null);
    setSaveError(null);
  }, [assistantCount]);

  useEffect(() => {
    if (creationId) {
      setCreations((list) => list.map((c) => (c.id === creationId ? { ...c, title: creationTitle(state), updatedAt: Date.now(), state } : c)));
    } else if (state.turns.length || state.topic.trim() || state.setId || state.noteId || state.quizId || state.deckId) {
      const made = newCreation(state);
      setCreationId(made.id);
      setCreations((list) => [made, ...list].slice(0, 40));
    }
  }, [state, creationId]);
  useEffect(() => {
    const saved = saveCreations(creations);
    setStorageWarning(saved.ok ? null : saved.error);
  }, [creations]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (startSetId && sets.some((s) => s.id === startSetId)) setState((s) => ({ ...s, setId: startSetId, noteId: null, quizId: null, deckId: null }));
  }, [startSetId, sets]);
  useEffect(() => {
    if (startNoteId && notesAll.some((n) => n.id === startNoteId)) setState((s) => ({ ...s, noteId: startNoteId, setId: null, quizId: null, deckId: null }));
  }, [startNoteId, notesAll]);
  useEffect(() => {
    if (startQuizId && quizzesAll.some((q) => q.id === startQuizId)) setState((s) => ({ ...s, quizId: startQuizId, setId: null, noteId: null, deckId: null }));
  }, [startQuizId, quizzesAll]);
  useEffect(() => {
    if (startDeckId && decksAll.some((d) => d.id === startDeckId)) setState((s) => ({ ...s, deckId: startDeckId, setId: null, noteId: null, quizId: null }));
  }, [startDeckId, decksAll]);
  useEffect(() => {
    if (startFolderId) setState((s) => (s.folderId === startFolderId ? s : { ...s, folderId: startFolderId }));
  }, [startFolderId]);

  const update = (patch: Partial<CreateState>) => setState((s) => ({ ...s, ...patch }));
  const sentReferences = references.filter(
    (r) => !(set && r.id === `set:${set.id}`) && !(note && r.id === `note:${note.id}`) && !(quiz && r.id === `quiz:${quiz.id}`) && !(deck && r.id === `deck:${deck.id}`)
  );
  const createSystem = `${systemPrompt(attached)}${sentReferences.length ? `\n\n${referenceBlock(sentReferences)}` : ''}`;
  const estimate = resolved
    ? estimateContext({
        system: createSystem,
        // Make always starts afresh with this one message, so the size of an
        // older creation still on screen must not block it.
        messages: [
          {
            role: 'user',
            content: createPrompt(
              {
                count: state.count,
                topic: state.topic,
                notesTitle: set?.title ?? null,
                noteTitle: note ? noteTitle(note) : null,
                quizTitle: quiz?.title ?? null,
                deckTitle: deck?.title ?? null,
                parts,
                references: sentReferences
              },
              replyFormat
            )
          }
        ],
        maxOutputTokens: MAX_REPLY_TOKENS,
        info: resolvedModelInfo
      })
    : null;

  const run = async (turns: CreateState['turns'], media?: TurnMedia) => {
    if (!resolved || streaming !== null || activeRun.current !== null) return;
    // Saved turns are text only: media parts live in the ephemeral references (and this call), never in storage.
    const persisted = turns.map((t) => ({ role: t.role, content: t.content }));
    const wireTurns = media && hasTurnMedia(media) ? withTurnMedia(persisted, media) : persisted;
    const wantsTranscript = references.some((r) => r.kind === 'audio' || r.kind === 'video-link');
    setState((s) => ({ ...s, turns: persisted }));
    setError(null);
    setSaveError(null);
    setCopied(false);
    setSavedMsg(null);
    setSavedLinks(null);
    setStreaming('');
    const controller = new AbortController();
    abort.current = controller;
    const token = {};
    activeRun.current = token;
    const current = () => activeRun.current === token;
    let reply = '';
    try {
      for await (const chunk of streamChat(
        {
          provider: resolved.connection.type,
          model: resolved.model,
          apiKey: getApiKey(resolved.connection.id),
          baseUrl: resolved.connection.baseUrl,
          system: createSystem,
          messages: wireTurns,
          ...(structured ? { jsonSchema: makeJsonSchema(parts, { transcript: wantsTranscript }) } : {}),
          maxTokens: MAX_REPLY_TOKENS
        },
        controller.signal
      )) {
        reply += chunk;
        setStreaming(reply);
      }
      if (!reply) {
        if (current()) setError('The provider sent an empty reply. Nothing was made; try again.');
      } else if (current()) {
        setState((s) => ({ ...s, turns: [...persisted, { role: 'assistant', content: reply }] }));
      }
    } catch (err) {
      if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
        if (current() && reply) setState((s) => ({ ...s, turns: [...persisted, { role: 'assistant', content: reply }] }));
      } else if (current()) {
        setError(err instanceof AiError ? err.message : 'The request failed. Please try again.');
        // Keep the partial reply: the error above says it is unfinished, and
        // the learner can refine it or save the complete parts.
        if (reply) setState((s) => ({ ...s, turns: [...persisted, { role: 'assistant', content: reply }] }));
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      if (current()) {
        activeRun.current = null;
        setStreaming(null);
      }
    }
  };

  const create = async () => {
    // Guard before the first await: run() only sees a live stream once the
    // reference-card fetch finishes, so the state alone lets a second press
    // start a second paid stream.
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    const token = {};
    activeRun.current = token;
    try {
      // Capability first: an unsupported photo, clip or video link is refused here and nothing is sent.
      const media = turnMediaOf(sentReferences);
      const rejection = resolved ? sourceRejection(resolved.connection.type, resolved.model, referenceSourceKinds(sentReferences)) : null;
      if (rejection) {
        setError(rejection);
        return;
      }
      let missed: CardPair[] = [];
      if (parts.includes('tricks') && set) {
        const progress = loadProgress(set.id);
        try {
          const { cards: all } = await fetchCards({ sourceMarkdown: set.sourceMarkdown, edits: progress.edits });
          missed = summarize(progress, all, today()).mostMissed.map(({ card }) => ({ term: card.term, definition: card.definition }));
        } catch {
          missed = [];
        }
      }
      // Opening another creation while the fetch ran superseded this one.
      if (activeRun.current !== token) return;
      activeRun.current = null;
      if (!creationId) {
        const fresh = newCreation({ ...state, kind: kindForParts(parts), turns: [] });
        setCreationId(fresh.id);
        setCreations((list) => [fresh, ...list].slice(0, 40));
      }
      setSession((n) => n + 1);
      chosenKey.current = '';
      setChosenCards([]);
      setKeep(DEFAULT_KEEP);
      await run([
        {
          role: 'user',
          content: createPrompt(
            {
              count: state.count,
              topic: state.topic,
              notesTitle: set?.title ?? null,
              noteTitle: note ? noteTitle(note) : null,
              quizTitle: quiz?.title ?? null,
              deckTitle: deck?.title ?? null,
              parts,
              missed,
              references: sentReferences
            },
            replyFormat
          )
        }
      ], hasTurnMedia(media) ? media : undefined);
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const resetLocal = () => {
    setSession((n) => n + 1);
    chosenKey.current = '';
    setChosenCards([]);
    setKeep(DEFAULT_KEEP);
    setSavedMsg(null);
    setSavedLinks(null);
    setSaveError(null);
  };

  const openCreation = (creation: Creation) => {
    abort.current?.abort();
    activeRun.current = null;
    setStreaming(null);
    setCreationId(creation.id);
    setState({ ...creation.state, parts: partsOf(creation.state) });
    setRefine('');
    setError(null);
    setCopied(false);
    resetLocal();
  };

  const startFresh = () => {
    abort.current?.abort();
    activeRun.current = null;
    setStreaming(null);
    setCreationId(null);
    setState({ ...EMPTY_CREATE, setId: state.setId, noteId: state.noteId, quizId: state.quizId, deckId: state.deckId, folderId: state.folderId, parts: [...parts] });
    setRefine('');
    setError(null);
    setCopied(false);
    resetLocal();
  };

  const onChosen = (cards: CardPair[]) => {
    const key = JSON.stringify(cards);
    if (key === chosenKey.current) return;
    chosenKey.current = key;
    setChosenCards(cards);
  };

  const hasSource =
    Boolean(set || note || quiz || deck) ||
    references.some((r) => r.text.trim()) ||
    references.some((r) => Boolean(r.images?.length || r.audio?.length || r.videoUrl));
  const canMake = ready && streaming === null && !creating && parts.length > 0 && !estimate?.over && (hasSource || Boolean(state.topic.trim()));
  const defaultTitle =
    state.topic.trim().split('\n')[0]?.replace(/\s+/g, ' ').slice(0, 60) ||
    set?.title ||
    (note ? noteTitle(note) : '') ||
    quiz?.title ||
    deck?.title ||
    'Untitled';
  const titleValue = state.title?.trim() || defaultTitle;
  const fromValue = note ? `note:${note.id}` : quiz ? `quiz:${quiz.id}` : deck ? `deck:${deck.id}` : set ? `set:${set.id}` : '';

  const save = async () => {
    if (savingRef.current) return;
    const notesOut = [
      keep.notes && parts.includes('notes') ? parsed?.notes ?? '' : '',
      keep.tricks && parts.includes('tricks') ? parsed?.tricks ?? '' : ''
    ]
      .filter(Boolean)
      .join('\n\n');
    const cardsOut = keep.cards && parts.includes('cards') && chosenCards.length ? chosenCards : undefined;
    const quizOut = keep.quiz && parts.includes('quiz') && quizLocal.length ? quizLocal : undefined;
    const transcriptOut = keep.transcript && parsed?.transcript?.trim() ? parsed.transcript : '';
    const slidesOut = keep.slides && parts.includes('slides') ? parsed?.slides ?? undefined : undefined;
    if (!notesOut && !cardsOut && !quizOut && !transcriptOut && !slidesOut) {
      setSaveError('Nothing to save yet. Keep at least one part above.');
      return;
    }
    setSaveError(null);
    savingRef.current = true;
    setSaving(true);
    try {
      const saved = await onSave({
        title: titleValue,
        folderId: state.folderId ?? null,
        ...(notesOut ? { notes: notesOut } : {}),
        ...(cardsOut ? { cards: cardsOut } : {}),
        ...(quizOut ? { quiz: quizOut } : {}),
        ...(transcriptOut ? { transcript: transcriptNoteMarkdown(titleValue, transcriptOut) } : {}),
        ...(slidesOut ? { slides: slidesOut } : {})
      });
      setSavedMsg('Saved.');
      setSavedLinks(saved);
    } catch {
      setSaveError('Saving did not work. Nothing was saved; try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const undoSaved = () => {
    if (!savedLinks) return;
    const removed = savedLinks.undo();
    setSavedLinks(null);
    setSavedMsg(removed ? 'Undone.' : 'Those items have changed since they were saved, so nothing was removed.');
  };

  const showNotes = Boolean(parsed?.notes) || (streaming !== null && parts.includes('notes'));
  const showTricks = Boolean(parsed?.tricks);
  const showTranscript = Boolean(parsed?.transcript);
  const showCards = parts.includes('cards') && (Boolean(parsed?.cards.length) || streaming !== null);
  const showQuiz = parts.includes('quiz') && (quizLocal.length > 0 || Boolean(parsed?.quiz) || streaming !== null);
  const showSlides = parts.includes('slides') && (Boolean(parsed?.slides) || streaming !== null);
  const showAnySection = showNotes || showTricks || showTranscript || showCards || showQuiz || showSlides;

  return (
    <section className="create make" aria-labelledby="create-heading">
      <h2 id="create-heading" className="page-title">
        Make with AI
      </h2>

      {creations.length > 0 && (
        <div className="create-recent" aria-label="Recent creations">
          <span className="meta">Recent</span>
          <div className="create-recent-list">
            {creations.slice(0, 6).map((creation) => (
              <button
                key={creation.id}
                type="button"
                className={`create-recent-item${creation.id === creationId ? ' is-active' : ''}`}
                aria-current={creation.id === creationId ? 'true' : undefined}
                title={creation.title}
                onClick={() => openCreation(creation)}
              >
                {creation.title}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-link btn-sm" onClick={startFresh} disabled={streaming !== null}>
            New
          </button>
        </div>
      )}

      {storageWarning && (
        <p className="alert alert-error" role="alert">
          {storageWarning}
        </p>
      )}

      {!resolved ? (
        <div className="create-connect card">
          <p>Connect your own AI account to make notes, flashcards, a quiz and a presentation together. Everything else in BlankLearn works without it.</p>
          <AddConnection ai={ai} onChange={onAiChange} />
          <p className="meta">
            <PrivacyNote kind="keys" onDetails={onPrivacy} />
          </p>
        </div>
      ) : (
        <form
          className="make-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (canMake) void create();
          }}
        >
          <div className="make-topic-wrap">
            <label className="make-topic-label" htmlFor="make-topic">
              What are you studying?
            </label>
            <textarea
              id="make-topic"
              className="text-input make-topic"
              rows={3}
              value={state.topic}
              placeholder={hasSource ? 'Focus (optional), like “only chapter 2”…' : 'A topic, like “the Krebs cycle”, or paste text to work from'}
              onChange={(event) => update({ topic: capTextGrowth(event.target.value, state.topic, MAX_TOPIC_CHARS) })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  if (canMake) void create();
                }
              }}
            />
          </div>
          <div className="make-row">
            <label className="make-word" htmlFor="make-from">
              From
            </label>
            <Combobox
              id="make-from"
              label="From"
              className="make-from"
              options={[
                { value: '', label: 'A topic or pasted text' },
                ...notesAll.map((n) => ({ value: `note:${n.id}`, label: noteTitle(n), group: 'Your notes' })),
                ...sets.map((s) => ({ value: `set:${s.id}`, label: s.title, group: 'Your sets' })),
                ...quizzesAll.map((q) => ({ value: `quiz:${q.id}`, label: q.title, group: 'Your quizzes' })),
                ...decksAll.map((d) => ({ value: `deck:${d.id}`, label: d.title, group: 'Your presentations' }))
              ]}
              value={fromValue}
              onChange={(value) => {
                if (value.startsWith('note:')) update({ noteId: value.slice(5), setId: null, quizId: null, deckId: null });
                else if (value.startsWith('set:')) update({ setId: value.slice(4), noteId: null, quizId: null, deckId: null });
                else if (value.startsWith('quiz:')) update({ quizId: value.slice(5), setId: null, noteId: null, deckId: null });
                else if (value.startsWith('deck:')) update({ deckId: value.slice(5), setId: null, noteId: null, quizId: null });
                else update({ setId: null, noteId: null, quizId: null, deckId: null });
              }}
            />
          </div>
          <ReferencePicker
            sets={sets}
            value={references}
            onChange={setReferences}
            label="Attach files"
            guard={resolved ? { provider: resolved.connection.type, model: resolved.model } : undefined}
          />
          <div className="make-presets" role="group" aria-label="Presets">
            {MAKE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="btn btn-outline btn-sm"
                aria-pressed={presetForParts(parts) === preset.id}
                onClick={() => update({ parts: [...preset.parts] })}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <fieldset className="make-parts">
            <legend className="make-word">Make</legend>
            {MAKE_PARTS.map((part) => (
              <label key={part} className="make-check">
                <input
                  type="checkbox"
                  checked={parts.includes(part)}
                  onChange={(event) =>
                    update({ parts: event.target.checked ? [...parts, part] : parts.filter((p) => p !== part) })
                  }
                />
                {PART_LABELS[part]}
              </label>
            ))}
          </fieldset>
          <div className="make-row">
            {(parts.includes('cards') || parts.includes('quiz')) && (
              <>
                <label className="make-word" htmlFor="make-count">
                  How many
                </label>
                <select
                  id="make-count"
                  className="text-input make-count"
                  value={state.count}
                  onChange={(event) => update({ count: Number(event.target.value) })}
                >
                  {COUNTS.map((n) => (
                    <option key={n} value={n}>
                      {n} {parts.includes('cards') && parts.includes('quiz') ? 'each' : parts.includes('quiz') ? 'questions' : 'cards'}
                    </option>
                  ))}
                </select>
              </>
            )}
            <FolderPicker id="make-folder" label="Folder" value={state.folderId ?? null} onChange={(id) => update({ folderId: id })} />
            <ModelPicker ai={ai} value={choice} onChange={(next) => onAiChange({ ...ai, active: next })} onManage={onManage} />
          </div>
          {!ready && <KeyForm key={resolved.connection.id} connection={resolved.connection} onManage={onManage} />}
          {estimate?.over && (
            <p className="alert alert-error" role="alert">
              {overageMessage(estimate)}
            </p>
          )}
          <div className="make-bar">
            <span className="grow" />
            {streaming !== null ? (
              <button type="button" className="btn btn-outline" onClick={() => abort.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" className="btn btn-primary" disabled={!canMake}>
                Make
              </button>
            )}
          </div>
        </form>
      )}

      {error && (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
          <div className="alert-actions">
            {state.turns.length > 0 && state.turns[state.turns.length - 1]?.role === 'user' && (
              <button
                type="button"
                className="btn btn-paper"
                onClick={() => {
                  const media = turnMediaOf(sentReferences);
                  void run(state.turns, hasTurnMedia(media) ? media : undefined);
                }}
              >
                Try again
              </button>
            )}
            <button type="button" className="btn btn-outline" onClick={onManage}>
              Check connection
            </button>
          </div>
        </div>
      )}

      {shown !== null && (
        <section className="make-result" aria-label="Result" aria-busy={streaming !== null}>
          <div className="make-result-head">
            <h3 className="pickup-head">
              Result{streaming !== null && <span className="meta"> · writing…</span>}
            </h3>
            {streaming === null && (
              <button
                type="button"
                className="btn btn-link"
                onClick={() => {
                  setState((s) => ({ ...s, turns: [] }));
                  setError(null);
                }}
              >
                Clear
              </button>
            )}
          </div>
          <div className="make-title-row">
            <label className="make-word" htmlFor="make-title">
              Title
            </label>
            <input
              id="make-title"
              className="text-input make-title"
              value={state.title ?? ''}
              placeholder={defaultTitle}
              maxLength={120}
              onChange={(event) => update({ title: event.target.value })}
            />
          </div>

          {showNotes && (
            <section className="make-section" aria-label="Notes">
              <KeepHead title="Notes" checked={keep.notes} onChange={(v) => setKeep((k) => ({ ...k, notes: v }))} />
              <Markdown text={parsed?.notes || '…'} live={streaming !== null} />
            </section>
          )}
          {showTricks && (
            <section className="make-section" aria-label="Memory tricks">
              <KeepHead title="Memory tricks" checked={keep.tricks} onChange={(v) => setKeep((k) => ({ ...k, tricks: v }))} />
              <Markdown text={parsed?.tricks ?? ''} live={streaming !== null} />
            </section>
          )}
          {showTranscript && (
            <section className="make-section" aria-label="Transcript">
              <KeepHead title="Transcript" checked={keep.transcript} onChange={(v) => setKeep((k) => ({ ...k, transcript: v }))} />
              <p className="meta">Saves as its own editable note beside the study notes.</p>
              <Markdown text={parsed?.transcript ?? ''} live={streaming !== null} />
            </section>
          )}

          {showCards && (
            <section className="make-section" aria-label="Flashcards">
              <KeepHead title="Flashcards" checked={keep.cards} onChange={(v) => setKeep((k) => ({ ...k, cards: v }))} />
              {parsed?.cards.length ? (
                <CardEditor
                  key={`${session}:${state.turns.filter((t) => t.role === 'user').length}`}
                  cards={parsed.cards}
                  sets={sets}
                  defaultSetId={set?.id ?? null}
                  defaultTitle={titleValue}
                  onCreate={() => {}}
                  onAdd={(id, cards) => onAddCards(id, cards)}
                  streaming={streaming !== null}
                  hideSave
                  onChosenChange={onChosen}
                />
              ) : (
                <p className="meta">Writing flashcards…</p>
              )}
            </section>
          )}
          {showQuiz && (
            <section className="make-section" aria-label="Quiz">
              <KeepHead title="Quiz" checked={keep.quiz} onChange={(v) => setKeep((k) => ({ ...k, quiz: v }))} />
              <QuizPreview
                quiz={parsed?.quiz || quizLocal.length ? { title: parsed?.quiz?.title ?? 'Quiz', questions: quizLocal } : null}
                streaming={streaming !== null}
                onRemoveQuestion={(i) => setQuizState((qs) => ({ ...qs, questions: qs.questions.filter((_, j) => j !== i) }))}
              />
            </section>
          )}
          {showSlides && (
            <section className="make-section" aria-label="Presentation">
              <KeepHead title="Presentation" checked={keep.slides} onChange={(v) => setKeep((k) => ({ ...k, slides: v }))} />
              {parsed?.slides ? (
                <ol className="make-slides">
                  {parsed.slides.slides.map((slide, i) => (
                    <li key={i} className="make-slide">
                      <span className="make-slide-title">
                        {i + 1}. {slide.title || slide.layout}
                      </span>
                      {slideSummary(slide) && <span className="meta make-slide-summary">{slideSummary(slide)}</span>}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="meta">Writing the presentation…</p>
              )}
            </section>
          )}
          {!showAnySection && shown && <Markdown text={shown} live={streaming !== null} />}

          {streaming === null && (
            <div className="make-save-row">
              <button type="button" className="btn btn-primary" disabled={savedMsg !== null || saving} onClick={() => void save()}>
                {savedMsg ? 'Saved' : 'Save'}
              </button>
              <button
                type="button"
                className="btn btn-link"
                onClick={() => void copyText(shown).then((ok) => setCopied(ok))}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
              {savedMsg && (
                <span className="meta" role="status">
                  {savedMsg}
                </span>
              )}
            </div>
          )}
          {savedLinks && (
            <div className="make-saved" aria-label="Saved items">
              <div className="make-saved-links">
                {savedLinks.noteId && (
                  <a className="btn btn-outline btn-sm" href={`#/note/${savedLinks.noteId}`}>
                    Open notes
                  </a>
                )}
                {savedLinks.transcriptNoteId && (
                  <a className="btn btn-outline btn-sm" href={`#/note/${savedLinks.transcriptNoteId}`}>
                    Open transcript
                  </a>
                )}
                {savedLinks.setId && (
                  <a className="btn btn-outline btn-sm" href={`#/set/${savedLinks.setId}/flashcards`}>
                    Open flashcards
                  </a>
                )}
                {savedLinks.quizId && (
                  <a className="btn btn-outline btn-sm" href={`#/quiz/${savedLinks.quizId}`}>
                    Open quiz
                  </a>
                )}
                {savedLinks.deckId && (
                  <a className="btn btn-outline btn-sm" href={`#/deck/${savedLinks.deckId}`}>
                    Open presentation
                  </a>
                )}
                <button type="button" className="btn btn-link btn-sm" onClick={undoSaved}>
                  Undo save
                </button>
              </div>
              {savedLinks.setId && (
                <div className="make-saved-modes">
                  <span className="meta">Study the set:</span>
                  {MODES.map((mode) => (
                    <a key={mode.id} className="btn btn-outline btn-sm" href={`#/set/${savedLinks.setId}/${mode.id}`}>
                      {mode.label}
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}
          {saveError && (
            <p className="alert alert-error" role="alert">
              {saveError}
            </p>
          )}

          {streaming === null && result !== null && ready && (
            <form
              className="create-refine"
              onSubmit={(event) => {
                event.preventDefault();
                const ask = refine.trim();
                if (!ask) return;
                setRefine('');
                void run([...state.turns, { role: 'user', content: `${ask}\n\nReply with the full updated result in the same format, nothing else.` }]);
              }}
            >
              <label className="sr-only" htmlFor="create-refine">
                Change something
              </label>
              <input
                id="create-refine"
                className="text-input"
                value={refine}
                placeholder="Change something: “shorter”, “add 5 on enzymes”…"
                onChange={(event) => setRefine(event.target.value)}
              />
              <button type="submit" className="btn btn-outline" disabled={!refine.trim()}>
                Refine
              </button>
            </form>
          )}
        </section>
      )}
    </section>
  );
}
