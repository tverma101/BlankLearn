# Prior-art synthesis

Read-only research found that the generic cloze workflow already exists: Languate, Cloze.online, Nutilz, Stuon, Textivate, and several worksheet generators all support some form of paste-text, automatic blanks, difficulty or density controls, and practice.

Open-source fragments also exist:

- Milkyway-Cloze and Milkway-Cloze-Plus: paste arbitrary articles, deterministic dictionary/rule-driven blanking, level selection.
- p-public/cloze-generator: static client-side density blanking.
- outline-tester-nextjs: typed guesses, hints, and difficulty, but manual target marking.
- Q-GEN: offline rule/spaCy question and cloze generation, but separate question output rather than an in-place formatted STEM document.
- text2quiz, Anki, RemNote, Mochi, Flashtex, and Obsidian plugins: stronger Markdown/LaTeX support, usually with manual cloze authoring.

The unoccupied combination targeted by BlankLearn is:

1. Raw structured tutor/teacher feedback as first-class input.
2. Beautiful in-place rendering of Markdown headings, bullets, emphasis, tables, and LaTeX/STEM notation.
3. Automatic deterministic key-term selection without a large hosted ML model.
4. One difficulty slider controlling density and hints.
5. Typed recall, scoring, and retry inside the original formatted passage.

BlankLearn therefore does not claim the generic cloze category is new. Its differentiation is Markdown/LaTeX-safe, lightweight, deterministic, in-place active recall for STEM feedback.
