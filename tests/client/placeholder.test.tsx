// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  buildBlankLookup,
  placeholderTokens,
  tokenizeText,
  transformChildren,
  type BlankToken
} from '../../src/client/placeholder';
import { makeBlank } from './fixtures';

describe('tokenizeText', () => {
  it('splits text around exact placeholder tokens', () => {
    expect(tokenizeText('The ⟦BL000001⟧ and ⟦BL000042⟧ end')).toEqual([
      { type: 'text', value: 'The ' },
      { type: 'blank', token: '⟦BL000001⟧', code: 'BL000001', digits: '000001', index: 1 },
      { type: 'text', value: ' and ' },
      { type: 'blank', token: '⟦BL000042⟧', code: 'BL000042', digits: '000042', index: 42 },
      { type: 'text', value: ' end' }
    ]);
  });

  it('leaves near-miss tokens untouched', () => {
    const value = '⟦BL1⟧ ⟦BL000001 ⟦XX000001⟧ [BL000001]';
    expect(tokenizeText(value)).toEqual([{ type: 'text', value }]);
  });

  it('handles adjacent tokens and empty input', () => {
    expect(tokenizeText('⟦BL000001⟧⟦BL000002⟧').map((p) => p.type)).toEqual(['blank', 'blank']);
    expect(tokenizeText('')).toEqual([{ type: 'text', value: '' }]);
  });
});

describe('placeholderTokens', () => {
  it('returns tokens in document order without duplicates', () => {
    const tokens = placeholderTokens('⟦BL000002⟧ x ⟦BL000001⟧ y ⟦BL000002⟧');
    expect(tokens.map((t) => t.code)).toEqual(['BL000002', 'BL000001']);
  });
});

describe('buildBlankLookup', () => {
  const markdown = 'A ⟦BL000001⟧ B ⟦BL000002⟧ C';

  it('matches blankId exactly equal to the token code', () => {
    const blanks = [makeBlank('BL000001'), makeBlank('BL000002')];
    const lookup = buildBlankLookup(markdown, blanks);
    expect(lookup.get('⟦BL000001⟧')?.blankId).toBe('BL000001');
    expect(lookup.get('⟦BL000002⟧')?.blankId).toBe('BL000002');
  });

  it('matches blankIds ending in the same number', () => {
    const blanks = [makeBlank('blank-1'), makeBlank('b2')];
    const lookup = buildBlankLookup(markdown, blanks);
    expect(lookup.get('⟦BL000001⟧')?.blankId).toBe('blank-1');
    expect(lookup.get('⟦BL000002⟧')?.blankId).toBe('b2');
  });

  it('falls back to ordinal position when ids carry no number', () => {
    const blanks = [makeBlank('alpha'), makeBlank('beta')];
    const lookup = buildBlankLookup(markdown, blanks);
    expect(lookup.get('⟦BL000001⟧')?.blankId).toBe('alpha');
    expect(lookup.get('⟦BL000002⟧')?.blankId).toBe('beta');
  });

  it('does not ordinal-map unmatched literal tokens when blank ids are numeric', () => {
    const blanks = [makeBlank('BL000002')];
    const lookup = buildBlankLookup('literal ⟦BL000001⟧ real ⟦BL000002⟧', blanks);
    expect(lookup.get('⟦BL000001⟧')).toBeUndefined();
    expect(lookup.get('⟦BL000002⟧')?.blankId).toBe('BL000002');
  });
});

describe('transformChildren', () => {
  const renderBlank = (part: BlankToken) => (
    <input key={part.token} aria-label={`input-${part.code}`} data-token={part.token} />
  );

  it('replaces tokens in strings and inside native emphasis elements', () => {
    const tree = (
      <p>
        The <strong>⟦BL000001⟧</strong> makes <em>⟦BL000002⟧ energy</em>.
      </p>
    );
    const transformed = transformChildren(tree.props.children, renderBlank);
    const { container } = render(<p>{transformed}</p>);
    expect(screen.getByLabelText('input-BL000001')).toBeTruthy();
    expect(screen.getByLabelText('input-BL000002')).toBeTruthy();
    expect(screen.getByLabelText('input-BL000001').closest('strong')).not.toBeNull();
    expect(container.textContent).not.toContain('⟦BL');
  });

  it('never transforms inside <code>', () => {
    const spy = vi.fn(renderBlank);
    const tree = (
      <p>
        Literal <code>⟦BL000001⟧</code> vs real ⟦BL000002⟧
      </p>
    );
    const transformed = transformChildren(tree.props.children, spy);
    render(<>{transformed}</>);
    expect(screen.getByText('⟦BL000001⟧')).toBeTruthy();
    expect(screen.getByLabelText('input-BL000002')).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].code).toBe('BL000002');
  });

  it('recurses through arrays and nested native elements', () => {
    const transformed = transformChildren(
      ['a ', <span key="s">⟦BL000007⟧</span>, ' b ⟦BL000008⟧'],
      renderBlank
    );
    render(<p>{transformed}</p>);
    expect(screen.getByLabelText('input-BL000007')).toBeTruthy();
    expect(screen.getByLabelText('input-BL000008')).toBeTruthy();
  });

  it('returns token-free children unchanged in content', () => {
    expect(transformChildren('plain text', renderBlank)).toBe('plain text');
    expect(transformChildren(42, renderBlank)).toBe(42);
    expect(transformChildren(null, renderBlank)).toBeNull();
  });
});
