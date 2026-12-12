import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXPLAINER_PROMPT, explainerPhrase, looksLikeExplanation } from '../../src/client/ai/skills/explainer';
import { systemPrompt } from '../../src/client/ai/chat';
import { createPrompt } from '../../src/client/ai/create';
import { recallCheckPrompt } from '../../src/client/ai/recall';
import { parseAiSettings } from '../../src/client/ai/connections';
import { parseConversations } from '../../src/client/ai/conversations';

const read = (rel: string) => readFileSync(join(process.cwd(), rel));

describe('Explainer style', () => {
  it('the vendored upstream file still hashes to its recorded blob', () => {
    const bytes = read('src/client/ai/skills/i-have-adhd/SKILL.md');
    const blobSha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    expect(blobSha).toBe('6c42757ffae37e442adfb52fbba2a8609f1cff00');
    const licence = read('src/client/ai/skills/i-have-adhd/LICENSE').toString('utf8');
    expect(licence).toContain('Copyright (c) 2026 Ayoub Ghriss');
    expect(read('src/client/ai/skills/i-have-adhd/SOURCE.md').toString('utf8')).toContain('6c42757ffae37e442adfb52fbba2a8609f1cff00');
  });

  it('is sent only on explanation turns, never on creation turns', () => {
    for (const q of [
      'What is photosynthesis?',
      'Why does the Krebs cycle matter?',
      'How does osmosis work?',
      'Explain mitosis to me',
      'walk me through this proof',
      "I don't get fractions",
      'Tell me about the water cycle'
    ]) {
      expect(looksLikeExplanation(q), q).toBe(true);
      expect(systemPrompt(null, [], true, true, looksLikeExplanation(q))).toContain('Safety rules that outrank brevity');
    }
    for (const q of [
      'make me a study pack from this note',
      'Create flashcards about cells',
      'Make a quiz on mitosis',
      'Add this note to Biology',
      'Move the Cells set to the Biology folder',
      'Save a note about gravity'
    ]) {
      expect(looksLikeExplanation(q), q).toBe(false);
      expect(systemPrompt(null, [], true, true, looksLikeExplanation(q))).not.toContain('Safety rules that outrank brevity');
    }
  });

  it('the adaptation carries the safety overrides and never mentions a condition', () => {
    expect(EXPLAINER_PROMPT).toContain('Never mention or assume any condition, diagnosis or learning difference about the learner.');
    expect(EXPLAINER_PROMPT).toContain('Accuracy and completeness beat brevity.');
    expect(EXPLAINER_PROMPT).toContain('Lead with the answer');
    expect(EXPLAINER_PROMPT).not.toContain('commands');
  });

  it('no rendered prompt contains the condition word, in any mode', () => {
    const prompts = [
      systemPrompt(null, [], true, true, true),
      systemPrompt(null, [{ id: 'abc12345', title: 'Cells' }], true, true, true),
      systemPrompt({ title: 'Cells', sourceMarkdown: '# Cells' }, [], false, false, true),
      systemPrompt(null, [], false, false, false),
      createPrompt({ count: 20, topic: '', kind: 'flashcards', notesTitle: 'Cells' }),
      createPrompt({ count: 20, topic: 'cells', kind: 'notes' }),
      recallCheckPrompt('notes', [{ id: 'card_0000000000000000', term: 'ATP', definition: 'energy', kind: 'definition', context: '', line: 0 }], 'write-up', null).system
    ];
    for (const prompt of prompts) expect(prompt).not.toMatch(/adhd/i);
  });

  it('no client UI string contains the condition word', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        return statSync(full).isDirectory() ? walk(full) : [full];
      });
    const uiFiles = walk(join(process.cwd(), 'src/client')).filter((f) => f.endsWith('.tsx'));
    for (const file of uiFiles) expect(readFileSync(file, 'utf8'), file).not.toMatch(/adhd/i);
    expect(read('public/third-party-licenses.txt').toString('utf8')).not.toMatch(/adhd/i);
    expect(read('src/client/components/Settings.tsx').toString('utf8')).toContain('Explainer style adapted from ayghri');
  });

  it('the setting defaults on and persists off; conversation phrases switch one chat', () => {
    expect(parseAiSettings({ connections: [], active: null }).explainerEnabled).toBe(true);
    expect(parseAiSettings({ connections: [], active: null, explainerEnabled: false }).explainerEnabled).toBe(false);
    expect(parseAiSettings(null).explainerEnabled).toBe(true);
    expect(explainerPhrase('stop explainer')).toBe('off');
    expect(explainerPhrase('Normal answers.')).toBe('off');
    expect(explainerPhrase('explainer on')).toBe('on');
    expect(explainerPhrase('what is mitosis?')).toBeNull();
    const stored = parseConversations(
      JSON.stringify([
        {
          id: 'c1',
          title: 'Chat',
          createdAt: 1,
          updatedAt: 2,
          explainerOff: true,
          messages: [{ role: 'user', content: 'hi', at: 1 }]
        }
      ])
    );
    expect(stored[0]?.explainerOff).toBe(true);
  });
});
