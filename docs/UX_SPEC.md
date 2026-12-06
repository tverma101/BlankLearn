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

Premium study-tool interface: calm dark neutral background, high-contrast readable document surface, restrained accent color, clear slider/blank-count feedback, and inline inputs that visually belong in the rendered passage. The document is the hero; controls support it rather than dominate it.
