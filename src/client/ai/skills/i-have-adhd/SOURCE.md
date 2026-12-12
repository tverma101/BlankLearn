# Source of the vendored skill file

- Upstream repository: https://github.com/ayghri/i-have-adhd
- File: `skills/i-have-adhd/SKILL.md`
- Commit: `658a9d0ff51e087300d864d8fa3569426337f997`
- Git blob SHA-1: `6c42757ffae37e442adfb52fbba2a8609f1cff00`
- Downloaded: 2026-12-12, with
  `gh api 'repos/ayghri/i-have-adhd/contents/skills/i-have-adhd/SKILL.md?ref=658a9d0ff51e087300d864d8fa3569426337f997' --jq .content | base64 -d`
  and verified with `git hash-object` against the blob SHA above.
- Licence: MIT, Copyright (c) 2026 Ayoub Ghriss. The full licence text is in
  the `LICENSE` file beside this note and is also served by the app in its
  third-party licences file.

How BlankLearn uses it: the file in this folder is kept verbatim for
provenance only and is never sent to a model as-is. The app sends a neutral
adaptation (`src/client/ai/skills/explainer.ts`, called "Explainer") that
keeps the useful answer-shape rules (answer first, numbered steps, one next
study action, no preamble or closer, headings for full explanations,
matter-of-fact errors) with all condition framing removed, plus BlankLearn
safety overrides. The adaptation applies only to the prose of an Ask AI
explanation reply when the learner asks a question: never to created study
material, creation replies, Make with AI, recall feedback, compaction, or
error messages.
