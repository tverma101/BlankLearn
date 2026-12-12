/**
 * Draws a deck's diagrams and graphs off screen and takes a picture of each,
 * for the PowerPoint file. They are drawn by the same view the slides use. One
 * that fails, isn't a drawing, or that the browser won't let be read back
 * (Safari, for diagrams with HTML labels) is left out, and the file says so.
 */

import { createRoot } from 'react-dom/client';
import type { Picture } from '../exportPptx';
import Markdown from '../components/Markdown';
import { DrawAll } from '../useNearViewport';

const WIDTH = 900;
/** Pixels a picture is saved at across: sharp on a projector, small enough to mail. */
const PIXELS = 1800;
const GIVE_UP_MS = 12_000;
const LOOKS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline'];
const HTML_LOOKS = ['color', 'background-color', 'display', 'margin', 'padding', 'line-height', 'text-align', 'white-space', 'align-items', 'justify-content', 'width', 'max-width', 'box-sizing'];

/** The drawing in `root`: its tallest SVG, unless most of what is shown isn't in it (sliders, tables). */
function drawingIn(root: HTMLElement): SVGSVGElement | null {
  const body = root.querySelector('.vis-body');
  if (!body || root.querySelector('.vis-error, .vis-placeholder')) return null;
  // By height: a top-to-bottom flowchart is narrow, but still all there is.
  const tall = (el: Element) => el.getBoundingClientRect().height;
  const largest = [...body.querySelectorAll('svg')].sort((a, b) => tall(b) - tall(a))[0];
  return largest && tall(largest) > tall(body) * 0.5 ? largest : null;
}

async function pictureOf(svg: SVGSVGElement): Promise<Picture | null> {
  const box = svg.getBoundingClientRect();
  if (box.width < 8 || box.height < 8) return null;
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const copies = copy.querySelectorAll<SVGElement | HTMLElement>('*');
  svg.querySelectorAll('*').forEach((el, i) => {
    const look = getComputedStyle(el);
    for (const key of el instanceof HTMLElement ? [...LOOKS, ...HTML_LOOKS] : LOOKS) copies[i]?.style.setProperty(key, look.getPropertyValue(key));
  });
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', String(box.width));
  copy.setAttribute('height', String(box.height));
  copy.style.cssText = '';
  if (!copy.getAttribute('viewBox')) copy.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);

  const image = new Image();
  // A data URL, not a blob one: Chrome refuses to read back a picture with HTML in it from a blob.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  await image.decode();
  const pad = 16;
  const scale = PIXELS / Math.max(box.width, box.height * 1.4);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((box.width + pad * 2) * scale);
  canvas.height = Math.round((box.height + pad * 2) * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // Its colours are the app's, not the slide's, so it brings the background they were chosen for.
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--stage').trim() || '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, pad * scale, pad * scale, box.width * scale, box.height * scale);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return blob && { png: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}

/** A picture for each slide in `needed` whose drawing could be made, by slide position. */
export async function drawPictures(needed: ReadonlyArray<{ index: number; visual: string }>): Promise<Map<number, Picture>> {
  const pictures = new Map<number, Picture>();
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${WIDTH}px`;
  document.body.append(host);
  const root = createRoot(host);
  try {
    root.render(
      <DrawAll.Provider value>
        {needed.map(({ index, visual }) => (
          <div key={index} className="dz-visual" data-slide={index}>
            <Markdown text={visual} />
          </div>
        ))}
      </DrawAll.Provider>
    );
    const frames = () => [...host.querySelectorAll<HTMLElement>('[data-slide]')];
    const drawn = (frame: HTMLElement) => frame.querySelector('.vis-error') !== null || (frame.querySelector('.vis-body') !== null && !frame.querySelector('.vis-placeholder') && !frame.querySelector('.vis-mermaid:not(.is-drawn)') && !frame.querySelector('.vis-vega:empty'));
    const started = Date.now();
    while ((frames().length < needed.length || !frames().every(drawn)) && Date.now() - started < GIVE_UP_MS) await new Promise((resolve) => setTimeout(resolve, 60));
    // One more beat for a chart to settle into the width it measured.
    await new Promise((resolve) => setTimeout(resolve, 120));
    for (const frame of frames()) {
      const svg = drawingIn(frame);
      const picture = svg && (await pictureOf(svg).catch(() => null));
      if (picture) pictures.set(Number(frame.dataset.slide), picture);
    }
  } finally {
    root.unmount();
    host.remove();
  }
  return pictures;
}
