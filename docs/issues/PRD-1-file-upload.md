# PRD-1: Upload files, not just paste

**Labels:** product, client · **Related:** UX-2

## Problem
The goal is "quiz me on content I upload", but the only input is a textarea.

## Proposal
- Phase 1: `.md` and `.txt` via drop and file picker, read client-side with `File.text()`. Strip a UTF-8 BOM. Reject binary files with a clear message. Enforce `MAX_SOURCE_BYTES` before sending.
- Phase 2: `.pdf` and `.docx` text extraction in the browser. This needs a dependency (for example pdf.js or mammoth), so get explicit approval for it and record the bundle-size cost. No hosted OCR or AI.
- Material title: first `#` heading, else the file name without extension.

## Acceptance
- Dropping a file and pasting the same text produce identical exercises.
- Oversized and unsupported files fail before any request, with the size or type in the message.
- Tests cover drop, picker, BOM, the binary reject and the size limit.
