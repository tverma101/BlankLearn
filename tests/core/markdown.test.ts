import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

function nodeWithText(source: string, text: string) {
  const parsed = parseMarkdownDocument(source);
  return parsed.textNodes.find((n) => n.text === text);
}

describe('parseMarkdownDocument', () => {
  it('produces raw-slice text nodes with context flags', () => {
    const source = 'Hello **bold** world.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.blocks).toHaveLength(1);
    expect(parsed.blocks[0]?.type).toBe('paragraph');
    expect(source.slice(parsed.blocks[0]!.range.start, parsed.blocks[0]!.range.end)).toBe(source);
    for (const node of parsed.textNodes) {
      expect(node.text).toBe(source.slice(node.range.start, node.range.end));
    }
    expect(nodeWithText(source, 'bold')?.context.inStrong).toBe(true);
    expect(nodeWithText(source, 'Hello ')?.context.inStrong).toBe(false);
    expect(parsed.wordCount).toBe(3);
  });

  it('records heading depth, link, list, blockquote and table contexts', () => {
    const source = [
      '# Report **summary**',
      'Plain *emphasis* and [a link](https://example.com/path) here.',
      '- first item',
      '- second **item**',
      '> quoted **text** here',
      '',
      '| Term | Meaning |',
      '|---|---|',
      '| cell | **value** |',
    ].join('\n');
    const parsed = parseMarkdownDocument(source);
    expect(parsed.blocks.find((b) => b.type === 'heading')?.depth).toBe(1);
    expect(nodeWithText(source, 'summary')?.context).toMatchObject({ headingDepth: 1, inStrong: true });
    expect(nodeWithText(source, 'emphasis')?.context.inEmphasis).toBe(true);
    expect(nodeWithText(source, 'a link')?.context.inLink).toBe(true);
    expect(nodeWithText(source, 'first item')?.context.inListItem).toBe(true);
    expect(nodeWithText(source, 'text')?.context).toMatchObject({ inBlockquote: true, inStrong: true });
    expect(nodeWithText(source, 'value')?.context).toMatchObject({ inTableCell: true, inStrong: true });
    expect(parsed.blocks.filter((b) => b.type === 'list-item')).toHaveLength(2);
    expect(parsed.blocks.some((b) => b.type === 'table-cell')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'link-destination' && s.raw === 'https://example.com/path')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'link-text' && s.raw === 'a link')).toBe(true);
  });

  it('supports setext headings', () => {
    const source = 'Title words\n===\n\nBody text follows here today.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.blocks[0]?.type).toBe('heading');
    expect(parsed.blocks[0]?.depth).toBe(1);
    expect(nodeWithText(source, 'Title words')?.context.headingDepth).toBe(1);
  });

  it('protects inline and fenced code and excludes code from prose', () => {
    const source = 'Text with `x = y` inline.\n\n```ts\nconst photosynthesis = 1;\n```\n\nAfter code word entropy.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.some((s) => s.kind === 'inline-code' && s.raw === '`x = y`')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'code-block' && s.raw.includes('const photosynthesis'))).toBe(true);
    expect(parsed.blocks.some((b) => b.type === 'code-block')).toBe(true);
    expect(parsed.textNodes.some((n) => n.text.includes('photosynthesis'))).toBe(false);
    expect(parsed.wordCount).toBe(7);
  });

  it('protects inline and display math', () => {
    const source = 'Value $x=2$ and $$y=3$$ end.\n\n$$\nz=4\n$$\n\nDone now.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.some((s) => s.kind === 'inline-math' && s.raw === '$x=2$')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'display-math' && s.raw === '$$y=3$$')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'display-math' && s.raw.includes('z=4'))).toBe(true);
    expect(parsed.textNodes.some((n) => n.text.includes('x=2'))).toBe(false);
    expect(parsed.wordCount).toBe(5);
  });

  it('protects \\(...\\) and \\[...\\] math written as escaped delimiters', () => {
    const inline = parseMarkdownDocument('Result \\(a+b\\) holds true.');
    expect(inline.protectedSpans.some((s) => s.kind === 'inline-math' && s.raw === '\\(a+b\\)')).toBe(true);
    expect(inline.warnings.some((w) => w.code === 'UNCLOSED_MATH')).toBe(false);
    const display = parseMarkdownDocument('Before \\[x+y\\] after.');
    expect(display.protectedSpans.some((s) => s.kind === 'display-math' && s.raw === '\\[x+y\\]')).toBe(true);
  });

  it('warns on and protects unclosed inline math', () => {
    const source = 'Entropy rises when $value = rate is broken';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.warnings.some((w) => w.code === 'UNCLOSED_MATH')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'inline-math' && s.raw === '$value = rate is broken')).toBe(true);
    expect(parsed.wordCount).toBe(3);
  });

  it('warns on and protects unclosed inline code', () => {
    const parsed = parseMarkdownDocument('Use `broken code here today');
    expect(parsed.warnings.some((w) => w.code === 'UNCLOSED_CODE')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'inline-code' && s.raw === '`broken code here today')).toBe(true);
    expect(parsed.wordCount).toBe(1);
  });

  it('warns on an unclosed fenced code block', () => {
    const parsed = parseMarkdownDocument('```\nlet x = 1;\nlet y = 2;');
    expect(parsed.warnings.some((w) => w.code === 'UNCLOSED_CODE')).toBe(true);
    expect(parsed.protectedSpans.some((s) => s.kind === 'code-block')).toBe(true);
  });

  it('protects bare URLs and autolinks as link destinations', () => {
    const source =
      'Visit https://example.com/docs or <https://example.org> today for details in the [guide](https://example.com/guide).';
    const parsed = parseMarkdownDocument(source);
    const dests = parsed.protectedSpans.filter((s) => s.kind === 'link-destination').map((s) => s.raw);
    expect(dests).toContain('https://example.com/docs');
    expect(dests).toContain('<https://example.org>');
    expect(dests).toContain('https://example.com/guide');
    expect(parsed.textNodes.some((n) => n.text.includes('example.com/docs'))).toBe(false);
    expect(parsed.textNodes.some((n) => n.text === 'guide')).toBe(true);
  });

  it('protects HTML but keeps intervening prose as text nodes', () => {
    const source = 'Text <b>bold</b> more.\n\n<div>raw html block</div>\n\nAfter html text here.';
    const parsed = parseMarkdownDocument(source);
    const htmlRaws = parsed.protectedSpans.filter((s) => s.kind === 'html').map((s) => s.raw);
    expect(htmlRaws).toContain('<b>');
    expect(htmlRaws).toContain('</b>');
    expect(htmlRaws).toContain('<div>raw html block</div>');
    expect(parsed.textNodes.some((n) => n.text === 'bold')).toBe(true);
    expect(parsed.wordCount).toBe(7);
  });

  it('keeps escaped characters as raw source slices', () => {
    const source = 'This \\*important\\* word matters.';
    const parsed = parseMarkdownDocument(source);
    for (const node of parsed.textNodes) {
      expect(node.text).toBe(source.slice(node.range.start, node.range.end));
    }
    expect(parsed.textNodes.some((n) => n.text.includes('\\*important\\*'))).toBe(true);
    expect(parsed.wordCount).toBe(4);
  });

  it('treats a lone dollar amount as currency, not unclosed math', () => {
    const source = 'The ticket costs $5 and includes a guided tour.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.filter((s) => s.kind === 'inline-math')).toHaveLength(0);
    expect(parsed.warnings.some((w) => w.code === 'UNCLOSED_MATH')).toBe(false);
    expect(nodeWithText(source, 'The ticket costs $5 and includes a guided tour.')).toBeTruthy();
  });

  it('does not treat a currency pair as math', () => {
    const source = 'Tickets cost $5 and $10 today for everyone here.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.some((s) => s.kind === 'inline-math')).toBe(false);
    expect(parsed.wordCount).toBe(9);
  });

  it('handles reference links, definitions and image alt text', () => {
    const source = 'A [ref link][id] and ![diagram](pic.png) appear here.\n\n[id]: https://example.com/ref';
    const parsed = parseMarkdownDocument(source);
    expect(nodeWithText(source, 'ref link')?.context.inLink).toBe(true);
    expect(nodeWithText(source, 'diagram')).toBeTruthy();
    expect(nodeWithText(source, 'diagram')?.context.inLink).toBe(false);
    const dests = parsed.protectedSpans.filter((s) => s.kind === 'link-destination').map((s) => s.raw);
    expect(dests).toContain('pic.png');
    expect(
      parsed.protectedSpans.some(
        (s) => s.kind === 'link-definition' && s.raw === '[id]: https://example.com/ref',
      ),
    ).toBe(true);
    expect(parsed.textNodes.some((n) => n.text.includes('pic.png'))).toBe(false);
    expect(
      parsed.protectedSpans.some((s) => s.kind === 'image-alt' && s.raw === 'diagram'),
    ).toBe(true);
  });

  it('protects HTML character references from becoming blanks', () => {
    const source = 'Use &amp; carefully in Markdown text with enough words here.';
    const parsed = parseMarkdownDocument(source);
    expect(
      parsed.protectedSpans.some((s) => s.kind === 'html' && s.raw === '&amp;'),
    ).toBe(true);
    expect(parsed.textNodes.some((n) => n.text.includes('&amp;'))).toBe(true);
  });

  it('protects YAML and TOML front matter as metadata', () => {
    const yamlSource = [
      '---',
      'title: Thermodynamics study guide',
      'tags: [entropy, enthalpy]',
      '---',
      '',
      '# Entropy',
      '',
      'Entropy measures disorder in a system.',
    ].join('\n');
    const yamlParsed = parseMarkdownDocument(yamlSource);
    const yamlSpan = yamlParsed.protectedSpans.find((s) => s.kind === 'frontmatter');
    expect(yamlSpan).toBeTruthy();
    expect(yamlSpan?.raw.startsWith('---\ntitle:')).toBe(true);
    expect(yamlParsed.textNodes.some((n) => n.text.includes('title:'))).toBe(false);
    expect(yamlParsed.blocks.some((b) => b.type === 'heading' && b.range.start === 0)).toBe(false);

    const tomlSource = ['+++', 'title = "Cell biology notes"', '+++', '', 'Cells store energy.'].join('\n');
    const tomlParsed = parseMarkdownDocument(tomlSource);
    expect(tomlParsed.protectedSpans.some((s) => s.kind === 'frontmatter')).toBe(true);
    expect(tomlParsed.textNodes.some((n) => n.text.includes('title ='))).toBe(false);
  });

  it('keeps a leading thematic break as prose when no closing delimiter follows', () => {
    const source = ['---', '', 'First paragraph with enough words to study entropy and enthalpy here.'].join('\n');
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.some((s) => s.kind === 'frontmatter')).toBe(false);
    expect(parsed.textNodes.some((n) => n.text.includes('First paragraph'))).toBe(true);
  });

  it('protects a whole reference definition so labels keep resolving', () => {
    const source = [
      'Entropy is explained in the [guide][entropy-ref] and in the [notes][entropy-ref].',
      '',
      '[entropy-ref]: https://example.com/entropy',
    ].join('\n');
    const parsed = parseMarkdownDocument(source);
    expect(
      parsed.protectedSpans.some(
        (s) => s.kind === 'link-definition' && s.raw === '[entropy-ref]: https://example.com/entropy',
      ),
    ).toBe(true);
    expect(parsed.textNodes.some((n) => n.text.includes('[entropy-ref]:'))).toBe(false);
  });

  it('handles GFM strikethrough and task list items', () => {
    const source = 'This ~~old~~ term stays.\n\n- [x] finished task';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.textNodes.some((n) => n.text === 'old')).toBe(true);
    expect(parsed.textNodes.some((n) => n.text.includes('finished task'))).toBe(true);
  });

  it('handles empty and whitespace-only input', () => {
    for (const source of ['', '   \n\n  ']) {
      const parsed = parseMarkdownDocument(source);
      expect(parsed.blocks).toHaveLength(0);
      expect(parsed.textNodes).toHaveLength(0);
      expect(parsed.protectedSpans).toHaveLength(0);
      expect(parsed.wordCount).toBe(0);
    }
  });

  it('parses deeply nested blockquotes without overflowing the stack', () => {
    const source = '> '.repeat(2000) + 'photosynthesis chloroplast energy.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.wordCount).toBe(3);
    expect(parsed.textNodes.some((n) => n.text.includes('photosynthesis'))).toBe(true);
    for (const node of parsed.textNodes) {
      expect(node.text).toBe(source.slice(node.range.start, node.range.end));
    }
  });

  it('skips bracket-dense input instead of parsing quadratically', { retry: 2 }, () => {
    const source = '['.repeat(5000) + ' photosynthesis ' + ']'.repeat(5000);
    const started = Date.now();
    const parsed = parseMarkdownDocument(source);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(parsed.textNodes).toHaveLength(0);
    expect(parsed.warnings.some((w) => w.code === 'UNSUPPORTED_MARKDOWN_SKIPPED')).toBe(true);
  });

  it('still parses ordinary citations and brackets inside fenced code', () => {
    const cited = parseMarkdownDocument(
      '[1] '.repeat(500) + 'Photosynthesis converts sunlight in chloroplast cells.',
    );
    expect(cited.warnings.some((w) => w.code === 'UNSUPPORTED_MARKDOWN_SKIPPED')).toBe(false);
    expect(cited.wordCount).toBeGreaterThan(0);

    const fenced = parseMarkdownDocument(
      '```\n' + '['.repeat(5000) + '\n```\nPhotosynthesis converts sunlight in chloroplast cells daily.',
    );
    expect(fenced.warnings.some((w) => w.code === 'UNSUPPORTED_MARKDOWN_SKIPPED')).toBe(false);
    expect(fenced.wordCount).toBe(7);
  });

  it('treats sentence-ending currency amounts as prose, not math', () => {
    for (const source of [
      'It costs $5. The other costs $10. Photosynthesis converts sunlight in chloroplast cells.',
      'It costs $5! The other costs $10! Photosynthesis converts sunlight in chloroplast cells.',
      'Costs ($5) and ($10) total; photosynthesis converts sunlight in chloroplast cells.',
    ]) {
      const parsed = parseMarkdownDocument(source);
      expect(parsed.protectedSpans.filter((s) => s.kind === 'inline-math'), source).toEqual([]);
    }
    // Real math starting with a number keeps its protection.
    const math = parseMarkdownDocument(
      'The formula $5 + 3$ works; photosynthesis converts sunlight in chloroplast cells.',
    );
    expect(math.protectedSpans.map((s) => s.raw)).toContain('$5 + 3$');
  });

  it('keeps a formula with an escaped dollar as one protected span', () => {
    const source = 'Formula $a \\$ b$ costs $5; photosynthesis converts sunlight in chloroplast cells.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.protectedSpans.map((s) => `${s.kind}:${s.raw}`)).toEqual(['inline-math:$a \\$ b$']);
  });

  it('keeps protected spans sorted, non-overlapping, and inside the source', () => {
    const source = [
      '# Title **bold**',
      'Para with `code $x$` and $y=2$ math and $$display$$ end.',
      '',
      '- item one',
      '- item two with https://example.com/path',
      '',
      '```',
      'const x = 1;',
      '```',
    ].join('\n');
    const parsed = parseMarkdownDocument(source);
    let prevEnd = -1;
    for (const span of parsed.protectedSpans) {
      expect(span.raw).toBe(source.slice(span.range.start, span.range.end));
      expect(span.range.start).toBeGreaterThanOrEqual(prevEnd);
      prevEnd = span.range.end;
    }
  });
});
