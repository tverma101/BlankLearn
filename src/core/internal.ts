import type { ClozeWarning, ProtectedSpan, SourceRange } from './types.js';

export type BlockType =
  | 'paragraph'
  | 'heading'
  | 'list-item'
  | 'blockquote'
  | 'code-block'
  | 'table-cell'
  | 'other';

export type TextContext = {
  headingDepth?: number;
  inStrong: boolean;
  inEmphasis: boolean;
  inLink: boolean;
  inListItem: boolean;
  inBlockquote: boolean;
  inTableCell: boolean;
};

export type ParsedBlock = {
  blockId: string;
  type: BlockType;
  depth?: number;
  /** True for the first row of a GFM table; these cells are column labels. */
  isTableHeader?: boolean;
  range: SourceRange;
};

export type ParsedTextNode = {
  nodeId: string;
  blockId: string;
  /** Exact text content represented by this node; range points into the original Markdown source. */
  text: string;
  range: SourceRange;
  context: TextContext;
};

export type IllustrativeSpanKind =
  | 'example-section'
  | 'example-block'
  | 'example-sentence';

export type IllustrativeSpan = {
  range: SourceRange;
  kind: IllustrativeSpanKind;
  blockId: string;
};

export type ParsedDocument = {
  sourceMarkdown: string;
  blocks: ParsedBlock[];
  textNodes: ParsedTextNode[];
  protectedSpans: ProtectedSpan[];
  /** Example/sample ranges that must never be blanked automatically. */
  illustrativeSpans: IllustrativeSpan[];
  warnings: ClozeWarning[];
  wordCount: number;
};

export type CandidateExtraction = {
  candidates: import('./types.js').Candidate[];
  warnings: ClozeWarning[];
};

export type SelectionResult = {
  selected: import('./types.js').Candidate[];
  warnings: ClozeWarning[];
};
