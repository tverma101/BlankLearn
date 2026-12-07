# UX specification

BlankLearn's UX is opinionated from the prior-art review rather than copied from one incumbent.

## Differentiated interaction

1. **Paste once.** The input is messy tutor feedback, not a worksheet or term/definition CSV.
2. **Study the document.** The learner sees the same headings, bullets, emphasis, and STEM notation, not a flattened list of extracted questions.
3. **Tune difficulty with one slider.** The slider controls blank density and hint scaffolding; advanced controls stay secondary.
4. **Type in place.** Blanks are inline where the idea appeared, forcing recall in context.
5. **Check, inspect, retry.** Checking reveals score and per-blank correctness; missed items can be retried without regenerating the whole exercise.
6. **Repair generation.** Manual include/exclude controls are an override, never the required workflow.

## Prior-art lessons applied

- Languate proves the paste + slider interaction, but BlankLearn keeps rich formatting.
- Stuon/Nutilz/Chalkbox prove browser-local worksheet generation and live blank counts.
- ClassTools' plain-text warning validates formatted-source handling as the pain point.
- Anki/RemNote prove the value of hints, partial scaffolding, and math-aware cloze, but BlankLearn avoids heavyweight SRS onboarding.
- Mechanical every-Nth-word blanking is weak; content-term scoring and manual repair are necessary.
- Exact-match grading is frustrating; normalization accepts case/whitespace/punctuation/chemically equivalent forms where safe.

## Visual direction

Hermes layout (after the public Nous Portal pages) set in the commandcode.ai/moat type style (option 2, chosen 2026-12-06). Dark mode (the default) is matte black; light mode is moat's warm paper.

- The rail is navigation only: the one-line wordmark, then New set, Library (set count) and Review (due count), and, while a set is open, a "studying" entry with its title and answered/total. Study modes are not repeated in the rail; they are on the set's home. Pressing the studying entry while in the set returns to its home. The theme toggle sits at the foot. Settings and actions never go in the rail. The rail can be closed (« beside the wordmark; » before the breadcrumb reopens it); the choice is remembered in `blanklearn:rail`. On phones (≤900px) the rail is a one-row top bar (logo, the three destinations, theme) and cannot be closed.
- Every screen has an address (`src/client/route.ts`): `#/`, `#/library`, `#/review`, `#/set/<id>` and `#/set/<id>/<mode>`, where the id is the notes hash. Switching screens or modes adds a history entry, so the browser's Back and Forward work and a refresh stays put. A set address opens that saved set (regenerated from its notes); an unknown one goes to the library with a note.
- Leaving a set (New set, Library, Review) never closes it: the set stays in the rail and resumes with typed answers. The sample is saved like any other set, and the library lists every set, including the open one ("resume"). The first screen's box is its own draft, separate from the open set's notes. The sample bar shows only until the first set exists.
- First screen (option B, chosen 2026-12-06): "paste your notes. get quizzed." with one sub line, one dashed drop zone (paste generates immediately, or drop/choose a .md or .txt file), then a "pick up" list of up to five recent quizzes as dotted leader rows (title, date · blanks · level, score badge, `[resume]`; `blanklearn:recent:v1`, source text and difficulty only, regenerated on open) under a `====` rule, and an ink bar "new here? try the sample" with Start sample. The list is hidden when empty. No disabled buttons.
- Difficulty is a sub-option: a "Difficulty: <level>" link (beside Choose file, and under "Your exercise" during a quiz) opens a one-row panel with the slider. No number, no density label, no end labels.
- During a quiz, "Edit notes" sits under the page title. Regenerate appears only inside the "Notes or difficulty changed" note.
- Layout: framed stage, 256px rail (224px under 1280px), and one centred column of at most 768px (about 75 characters of notes per line) for every screen, so widths don't jump between modes. No third column. Everything stacks on phones.
- Inside a set, a breadcrumb (library / set title / mode) sits above the title; top-level screens have none. A set has a home (`#/set/<id>`): the title, one meta line, edit notes (and the AI actions when connected), then one card per study mode (fill in blanks, flashcards, learn, test, match), each with a one-line description and where the learner stands in it, then progress and the card list. The card list sorts by order in notes, A–Z, starred first or needs practice. Each mode opens on its own page (`#/set/<id>/<mode>`) with no tab strip: a `[← set title]` link and the mode's name, then the mode. Esc on a mode's page returns to the home, except from a field. New notes open straight in fill in blanks; a saved set reopens on its home. Blanks tools (edit blanks, difficulty, "n of m answered" and a 2px progress line) sit above the notes. Titles keep the learner's case.
- The library sorts by recently studied, A–Z, most due or least mastered, beside the search; the choice is remembered in `blanklearn:library-sort`.
- Card lists are two left-aligned columns (term | definition), never a right-aligned definition across a dotted leader. Keyboard and drag-and-drop hints are hidden on touch screens.
- Type: Geist Mono everywhere. Interface headings and labels are lowercase and bold (800), with at most one blue phrase in the hero; user content (quiz titles, document headings) keeps its own case. Text links are `[bracket]` links (brackets are CSS decoration, not part of the accessible name). The primary button is an ink block; the sample CTA button is indigo.
- Colour: matte black, untinted neutral greys in dark mode (`#000` frame, `#0A0A0A` stage, `#131313` cards, `#222` lines). Light mode is warm paper (`#E9E6DC` frame, `#F3F0E8` stage, `#FAF8F2` cards, `#161513` ink, `#CFCABD` lines). Accent `#546BF3` (indigo `#2E1B9C` for the CTA on paper). The result card is an ink bar. Separators are dashed; radius 2px.
- Status uses muted colours only: correct `#4FA37A`, incorrect `#D0574E` (expected answer beside it), unanswered `#C9973A`. No check marks or arrows.
- No word bank or side sheet (removed 2026-12-06: it offered no words, only jump links). Blanks carry no generic placeholder (no "type here"); easy levels show the first letter inside the blank (`m…`); input width carries length. After checking, the expected answer sits beside each missed blank. Anki export is two links in the quiz footer.
- Each action appears once: Retry incorrect lives only in the result card.
