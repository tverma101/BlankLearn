// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clean } from '../../src/core/card-text';
import { CLOZE_GAP } from '../../src/core/facts';
import { addedCardId, applyCardEdits } from '../../src/core/facts';
import { quizFromReply } from '../../src/client/ai/quizBlock';
import { withExtras } from '../../src/client/ai/quizExtras';
import { cleanCardField } from '../../src/client/cardIO';
import CodeBlock from '../../src/client/components/CodeBlock';
import Markdown from '../../src/client/components/Markdown';
import Md from '../../src/client/components/Md';
import QuizPage from '../../src/client/components/QuizPage';
import { codeName, tokens } from '../../src/client/highlight';
import { aiMarkdown, keepMoney } from '../../src/client/mathText';
import { createQuiz, parseQuestion, quizStore, type QuizQuestion } from '../../src/client/quizzes';
import { saveMedia } from '../../src/client/media';
import { blockKind } from '../../src/client/visuals/specs';

vi.mock('../../src/client/components/FolderPicker', () => ({ default: () => null }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const CODE = 'for i in range(2):\n    print(i)  # count';
const quizBlock = (questions: unknown[]) => `\`\`\`quiz\n${JSON.stringify({ title: 'T', questions })}\n\`\`\``;

describe('money and math', () => {
  it.each([
    ['It costs $5 and then $10 more.', 'It costs \\$5 and then $10 more.'],
    ['From $5 to $10', 'From \\$5 to $10'],
    ['Area is $x^2$ here', 'Area is $x^2$ here'],
    ['Pay $5 for $x^2$', 'Pay \\$5 for $x^2$'],
    ['$$x$$ and $5 or $6', '$$x$$ and \\$5 or $6'],
    ['Use `echo $HOME $PATH` here', 'Use `echo $HOME $PATH` here'],
    ['```sh\necho $A $B 5\n```', '```sh\necho $A $B 5\n```'],
    ['no dollars', 'no dollars']
  ])('%s', (text, want) => expect(keepMoney(text)).toBe(want));

  it('reads the brackets LaTeX uses, outside code', () => {
    expect(aiMarkdown('So \\(x^2\\) holds.')).toBe('So $x^2$ holds.');
    expect(aiMarkdown('\\[E = mc^2\\]')).toBe('$$\nE = mc^2\n$$');
    expect(aiMarkdown('`\\(x\\)`')).toBe('`\\(x\\)`');
    expect(aiMarkdown('a \\[note\\] in brackets')).toBe('a \\[note\\] in brackets');
  });

  it('preserves literal regex and shell variables in indented Markdown code while rendering surrounding maths', () => {
    const code = String.raw`grep '\(foo\)' data.txt
echo $HOME $PATH`;
    const text = ['A shell example:', '', ...code.split('\n').map((line) => `    ${line}`), '', String.raw`Then \(x^2+1\).`].join('\n');
    const { container } = render(<Markdown text={text} />);
    expect(container.querySelector('pre code')?.textContent).toBe(code);
    expect(container.querySelector('.katex')).not.toBeNull();
  });

  it('protects code in a list item or blockquote but not a real continued paragraph', () => {
    const command = String.raw`grep '\(foo\)' data.txt; echo $HOME $PATH`;
    const continued = String.raw`\(x^2+1\)`;
    const text = [
      '-     ' + command,
      '',
      '>     ' + command,
      '',
      '- Formula below, still prose:',
      '',
      '  ' + continued
    ].join('\n');
    const { container } = render(<Markdown text={text} />);
    expect([...container.querySelectorAll('pre code')].map((element) => element.textContent)).toEqual([command, command]);
    expect(container.querySelectorAll('.katex')).toHaveLength(1);
  });

  it.each(['- >     ', '1. >     ', '> - >     ', '- > 1.     ', '1. > - >     ', '- > >     '])(
    'protects nested-only indented code after %j',
    (prefix) => {
      const command = String.raw`grep '\(foo\)' data.txt; echo $HOME $PATH`;
      const text = [prefix + command, '', String.raw`Then \(x^2+1\).`].join('\n');
      const { container } = render(<Markdown text={text} />);
      expect(container.querySelector('pre code')?.textContent).toBe(command);
      expect(container.querySelectorAll('.katex')).toHaveLength(1);
    }
  );

  it('keeps literal code and native tab indentation after mixed containers', () => {
    const command = String.raw`grep '\(foo\)' data.txt; echo $HOME $PATH`;
    const text = ['- > > \t\t' + command, '', String.raw`Then \(x^2+1\).`].join('\n');
    const { container } = render(<Markdown text={text} />);
    expect(container.querySelector('pre code')?.textContent).toBe('  ' + command);
    expect(container.querySelectorAll('.katex')).toHaveLength(1);
  });

  it('protects a nested tilde fence touching its quote marker', () => {
    const command = String.raw`grep '\(foo\)' data.txt; echo $HOME $PATH`;
    const text = ['- > >~~~sh', '  > >' + command, '  > >', '  > >' + command, '  > >~~~', '', String.raw`Then \(x^2+1\).`].join('\n');
    const { container } = render(<Markdown text={text} />);
    expect(container.querySelector('pre code')?.textContent).toBe(command + '\n\n' + command);
    expect(container.querySelectorAll('.katex')).toHaveLength(1);
  });

  it('shows two prices as prices', async () => {
    const { container } = render(<Markdown text="Tea is $5 and cake is $10 today." />);
    expect(container.textContent).toContain('Tea is $5 and cake is $10 today.');
    expect(container.querySelector('.katex')).toBeNull();
  });
});

describe('cloze gaps in card text', () => {
  it('keeps a link whose text is the blank working', async () => {
    const text = `[${CLOZE_GAP}](https://example.com/photosynthesis) converts sunlight into glucose.`;
    const { container } = render(<Md>{text}</Md>);
    await vi.waitFor(() => expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/photosynthesis'));
    expect(container.querySelector('a')?.getAttribute('target')).toBe('_blank');
    expect(container.querySelector('a')?.getAttribute('rel')).toBe('noreferrer noopener');
    expect(container.querySelector('.gap')).toBeTruthy();
    expect(container.textContent).not.toContain('](');
    expect(container.textContent).not.toContain('example.com');
  });

  it('keeps unknown hash links inert in card text', async () => {
    const { container } = render(<Md>{'See [anchor](#not-a-route) here.'}</Md>);
    await vi.waitFor(() => expect(container.textContent).toContain('See anchor here.'));
    expect(container.querySelector('a')).toBeNull();
  });

  it('shows placeholder-shaped card text as text, not as a blank (#372)', async () => {
    const { container } = render(<Md>{'The marker ⟦BL000001⟧ is literal example text.'}</Md>);
    await vi.waitFor(() => expect(container.textContent).toContain('⟦BL000001⟧'));
    expect(container.querySelector('.gap')).toBeNull();
    expect(container.textContent).toContain('The marker ⟦BL000001⟧ is literal example text.');
  });

  it('keeps an emphasised sentence with a blank inside it emphasised, without stray asterisks', async () => {
    const text = `*In plants, ${CLOZE_GAP} converts sunlight.*`;
    const { container } = render(<Md>{text}</Md>);
    await vi.waitFor(() => expect(container.querySelector('em')).toBeTruthy());
    expect(container.querySelector('.gap')).toBeTruthy();
    expect(container.textContent).not.toContain('*');
  });
});

describe('code', () => {
  it.each(['py', 'js', 'sql', 'html', 'css', 'json', 'asm', 'nonsense', null])('colouring %s never changes the text', (lang) => {
    const text = '<b class="x">"un\'closed\n# hi // there /* open\nSELECT 1; mov a, 0x1F; {"k": 1.5e3}';
    expect(tokens(text, lang).map(([, t]) => t).join('')).toBe(text);
  });

  it('knows a comment, a keyword and a string', () => {
    const kinds = new Map(tokens('if x: print("a")  # b', 'py').map(([k, t]) => [t, k]));
    expect(kinds.get('if')).toBe('key');
    expect(kinds.get('"a"')).toBe('str');
    expect(kinds.get('# b')).toBe('com');
    expect(codeName('py')).toBe('Python');
  });

  it('keeps its line breaks inside a card', async () => {
    const text = `What does  this\nprint?\n\`\`\`py\n${CODE}\n\`\`\``;
    const want = `What does this print?\n\`\`\`py\n${CODE}\n\`\`\``;
    expect(clean(text)).toBe(want);
    expect(clean(want)).toBe(want);
    expect(cleanCardField(text)).toBe(want);
    const cards = applyCardEdits([], { added: [{ term: 'Loop', definition: text }] });
    expect(cards[0]?.definition).toBe(want);
    // Progress saved before cards kept their line breaks still belongs to the card.
    expect(addedCardId('Loop', text)).toBe(addedCardId('Loop', text.replace(/\s+/g, ' ')));
    const { container } = render(<Md>{want}</Md>);
    await vi.waitFor(() => expect(container.querySelector('.md-code')?.textContent).toBe(CODE));
  });

  it('copies code without throwing when the Clipboard API is unavailable', async () => {
    Object.defineProperty(window.navigator, 'clipboard', { value: undefined, configurable: true });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    render(<CodeBlock code="print(1)" lang="py" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    await vi.waitFor(() => expect(execCommand).toHaveBeenCalledWith('copy'));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Copy code' }).textContent).toContain('Copied'));
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('print(1)'));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Copy code' }).textContent).toContain('Copied'));
  });

  it('still collapses everything else', () => {
    expect(clean('  a\n b\t c ')).toBe('a b c');
    expect(clean('odd ``` fence\nhere')).toBe('odd ``` fence here');
  });
});

describe('pictures on other sites', () => {
  it('are links in replies and require a deliberate load even in saved notes', async () => {
    const text = 'See ![the cell](https://example.com/a.png?q=1) here';
    const reply = render(<Markdown text={text} />);
    expect(reply.container.querySelector('img')).toBeNull();
    expect(screen.getByRole('link', { name: 'the cell' })).toBeTruthy();
    cleanup();
    const card = render(<Md>{text}</Md>);
    await vi.waitFor(() => expect(card.container.textContent).toBe('See the cell here'));
    expect(card.container.querySelector('img')).toBeNull();
    cleanup();
    const note = render(<Markdown text={text} images />);
    expect(note.container.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Load external image from example.com' }));
    expect(note.container.querySelector('img')?.getAttribute('src')).toBe('https://example.com/a.png?q=1');
    expect(note.container.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
    note.rerender(<Markdown text="![different](https://example.com/other.png)" images />);
    expect(note.container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Load external image from example.com' })).toBeTruthy();
  });

  it('renders the learner’s own stored images in notes, with and without remote pictures', async () => {
    const saved = await saveMedia(new File([new Uint8Array([137, 80, 78, 71])], 'cell.png', { type: 'image/png' }), 'cell.png');
    const text = `Before ![the cell diagram](media:${saved.id}) after`;
    const note = render(<Markdown text={text} images />);
    expect(note.container.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    cleanup();
    const reply = render(<Markdown text={text} />);
    expect(reply.container.querySelector('img')?.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  });
});

describe('which blocks are drawn', () => {
  it.each([
    ['mermaid', 'anything', 'mermaid'],
    ['molecule', 'CCO', 'molecule'],
    ['steps', '1. Open the app', null],
    ['check', 'npm run check', null],
    ['py', CODE, null]
  ])('%s: %s', (lang, source, kind) => expect(blockKind(lang, source)).toBe(kind));
});

describe('quiz questions from an AI', () => {
  it('drops the letters an AI puts on choices, so shuffling them cannot contradict ours', () => {
    const quiz = quizFromReply(quizBlock([{ prompt: 'Q?', choices: ['A) One', 'B) Two', 'C) Three'], answer: 'B) Two' }]));
    expect(quiz?.questions[0]).toMatchObject({ choices: ['One', 'Two', 'Three'], answer: 1 });
  });

  it('matches an answer written out before it reads a digit or letter as a position', () => {
    const quiz = quizFromReply(quizBlock([{ prompt: '1+1?', choices: ['4', '8', '2'], answer: '2' }, { prompt: 'Fourth note?', choices: ['D', 'A', 'B'], answer: 'A' }]));
    expect(quiz?.questions.map((q) => q.answer)).toEqual([2, 1]);
  });

  it('carries a question’s code and picture in its prompt', () => {
    const quiz = quizFromReply(quizBlock([{ prompt: 'What prints?', code: CODE, lang: 'py', choices: ['0 1', '1 2'], answer: 0 }, { prompt: 'Which curve?', visual: { kind: 'plot', fns: ['x^2'] }, choices: ['Parabola', 'Line'], answer: 0 }]));
    expect(quiz?.questions[0]?.prompt).toBe(`What prints?\n\n\`\`\`py\n${CODE}\n\`\`\``);
    expect(quiz?.questions[1]?.prompt).toContain('```plot\n{"fns":["x^2"]}\n```');
    expect(withExtras('Q?', { visual: { kind: 'iframe', src: 'x' } })).toBe('Q?');
    expect(withExtras('Q?', { code: 'a ``` b' })).toContain('````\na ``` b\n````');
    // An empty prompt with code must not silently lose the whole question.
    expect(withExtras('', { code: CODE, lang: 'py' })).toBe(`\`\`\`py\n${CODE}\n\`\`\``);
  });

  it('keeps LaTeX whose backslashes were not doubled', () => {
    const text = '```quiz\n{"title":"T","questions":[{"prompt":"$\\frac{1}{2} + \\theta$?","choices":["a","b"],"answer":0}]}\n```';
    expect(quizFromReply(text)?.questions[0]?.prompt).toBe('$\\frac{1}{2} + \\theta$?');
  });

  it('does not take an interactive block’s JSON for a quiz', () => {
    expect(quizFromReply('```check\n{"question":"Q?","choices":["a","b"],"answer":0}\n```')).toBeNull();
  });

  it('allows choices that differ only by case where case is the point', () => {
    const q = (choices: string[]) => parseQuestion({ prompt: 'Which?', choices, answer: 0, why: '' });
    expect(q(['AA', 'Aa', 'aa'])).not.toBeNull();
    expect(q(['`getName`', '`getname`'])).not.toBeNull();
    expect(q(['Nucleus', 'nucleus'])).toBeNull();
  });
});

describe('taking a quiz', () => {
  const play = (question: QuizQuestion) => {
    const quiz = createQuiz({ title: 'T', questions: [question] });
    if (!quiz) throw new Error('fixture quiz must be valid');
    quizStore.put(quiz);
    const view = render(<QuizPage quizId={quiz.id} onBack={vi.fn()} onDeleted={vi.fn()} showToast={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
    return view;
  };
  const choices = (container: HTMLElement) => [...container.querySelectorAll('.quiz-choice-text')].map((c) => c.textContent);

  it('shows a question’s code and math', async () => {
    const { container } = play({ prompt: `What prints?\n\n\`\`\`py\n${CODE}\n\`\`\``, choices: ['`0`', '$x^2$'], answer: 0, why: 'See `range`.' });
    expect(container.querySelector('.code-block pre')?.textContent).toBe(CODE);
    await vi.waitFor(() => expect(container.querySelector('.quiz-choice-text .katex')).toBeTruthy());
    expect(container.querySelector('.quiz-choice-text code')?.textContent).toBe('0');
  });

  it('keeps “All of the above” last and lettered choices in order', () => {
    for (let i = 0; i < 12; i += 1) {
      const { container } = play({ prompt: `Q${i}?`, choices: ['All of the above', 'One', 'Two', 'Three'], answer: 0, why: '' });
      expect(choices(container).at(-1)).toBe('All of the above');
      cleanup();
    }
    for (let i = 0; i < 6; i += 1) {
      const { container } = play({ prompt: `R${i}?`, choices: ['One', 'Two', 'Both A and B'], answer: 2, why: '' });
      expect(choices(container)).toEqual(['One', 'Two', 'Both A and B']);
      cleanup();
    }
  });
});
