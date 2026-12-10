import { useEffect, useRef, useState } from 'react';
import mermaid from 'mermaid';
import { themeVar, useThemeKey } from './context';

let counter = 0;

/**
 * Mermaid 12 defaults every diagram to the ELK layout, which downloads a
 * further ~460 KB (gzip) engine. The classic layouts draw chat-sized diagrams
 * just as well, so use them, and list `layout` as secure so a diagram's own
 * config can't switch ELK back on.
 */
const layoutFor = (source: string) => (/^\s*(?:---[\s\S]*?---\s*)?(?:%%.*\n\s*)*mindmap\b/.test(source) ? 'cose-bilkent' : 'dagre');

/** The first line of Mermaid's parse error, without its ASCII pointer art. */
function cleanError(err: unknown): string {
  const text = err instanceof Error ? err.message : typeof err === 'string' ? err : 'The diagram has a syntax error';
  const line = text.split('\n').find((l) => l.trim() && !/^[-\s^]+$/.test(l)) ?? text;
  return line.replace(/^Error:\s*/, '').slice(0, 200);
}

/**
 * A Mermaid diagram drawn from the AI's text. `securityLevel: 'strict'`
 * sanitises labels and disables click handlers, so a reply can't add links
 * or scripts; the drawing uses the app's fonts and colours.
 */
export default function MermaidView({ source, expanded, onError, label }: { source: string; expanded: boolean; onError: (message: string) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const theme = useThemeKey();
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const id = `bl-mermaid-${(counter += 1)}`;
    const fg = themeVar('--fg', '#eff3f0');
    const card = themeVar('--card', '#101512');
    const stage = themeVar('--stage', '#0a0e0c');
    const line = themeVar('--line-strong', '#34403a');
    const accent = themeVar('--cobalt', '#2f6fff');
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      layout: layoutFor(source),
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'layout'],
      theme: 'base',
      fontFamily: themeVar('--font-sans', 'sans-serif'),
      maxTextSize: 20_000,
      maxEdges: 400,
      themeVariables: {
        darkMode: theme !== 'light',
        background: stage,
        primaryColor: card,
        primaryTextColor: fg,
        primaryBorderColor: accent,
        secondaryColor: themeVar('--card-strong', card),
        tertiaryColor: stage,
        lineColor: themeVar('--fg-2', fg),
        textColor: fg,
        mainBkg: card,
        nodeBorder: accent,
        clusterBkg: stage,
        clusterBorder: line,
        edgeLabelBackground: stage,
        titleColor: fg,
        noteBkgColor: themeVar('--card-strong', card),
        noteTextColor: fg,
        noteBorderColor: line,
        fontSize: expanded ? '16px' : '14px'
      }
    });
    (async () => {
      try {
        await mermaid.parse(source);
        const { svg } = await mermaid.render(id, source);
        if (cancelled || !ref.current) return;
        ref.current.innerHTML = svg;
        const el = ref.current.querySelector('svg');
        if (el) {
          el.setAttribute('role', 'img');
          el.setAttribute('aria-label', label);
          el.removeAttribute('height');
          el.style.height = 'auto';
          // In the narrow chat panel, shrink a wide diagram only so far that its
          // labels stay readable; past that it scrolls sideways.
          const natural = el.viewBox?.baseVal?.width ?? 0;
          if (expanded) el.style.maxWidth = 'none';
          else if (natural > 0) el.style.minWidth = `${Math.round(natural * 0.8)}px`;
        }
        setDrawn(true);
      } catch (err) {
        if (!cancelled) onError(cleanError(err));
      } finally {
        // Mermaid leaves a scratch element in <body> when rendering fails.
        document.getElementById(`d${id}`)?.remove();
      }
    })();
    return () => {
      cancelled = true;
    };
    // onError is stable per block; redraw only when the source, size or theme changes.
  }, [source, expanded, theme, label]);

  return <div ref={ref} className={`vis-mermaid${drawn ? ' is-drawn' : ''}${expanded ? ' is-expanded' : ''}`} />;
}
