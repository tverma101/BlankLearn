// Renders the film: `node scripts/film/render.mjs out.mp4 [score.wav]`, or stills
// for a look: `node scripts/film/render.mjs --stills dir 1.5 4.8 ...`.
// `--cues file.json` writes what score.py needs to stay in time.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const args = process.argv.slice(2);
const here = import.meta.dirname;
const types = { html: 'text/html', js: 'text/javascript' };
const server = createServer(async (request, response) => {
  const name = request.url === '/film.js' ? 'film.js' : 'film.html';
  response.setHeader('Content-Type', types[name.split('.')[1]]);
  response.end(await readFile(join(here, name)));
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch();
// Any frame can be drawn on its own, so a few pages share them out.
const PAGES = args[0].startsWith('--') ? 1 : 4;
const pages = await Promise.all(Array.from({ length: PAGES }, async () => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', (error) => { console.error(error); process.exitCode = 1; });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.film);
  return page;
}));
const page = pages[0];
const png = async (time, on = page) => Buffer.from(await on.evaluate((t) => {
  window.film.frame(t);
  return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
}, time), 'base64');

if (args[0] === '--stills') {
  for (const time of args.slice(2)) await writeFile(join(args[1], `${time}.png`), await png(Number(time)));
} else if (args[0] === '--cues') {
  await writeFile(args[1], JSON.stringify(await page.evaluate(() => window.film.cues)));
} else {
  const [out, score] = args;
  const frames = Math.round((await page.evaluate(() => window.film.DURATION)) * 60);
  const ffmpeg = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', '60', '-c:v', 'png', '-i', '-',
    ...(score ? ['-i', score, '-c:a', 'aac', '-b:a', '192k', '-shortest'] : []),
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-movflags', '+faststart', out
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = once(ffmpeg, 'close');
  for (let i = 0; i < frames; i += PAGES) {
    const batch = await Promise.all(pages.slice(0, frames - i).map((on, k) => png((i + k) / 60, on)));
    if (!ffmpeg.stdin.write(Buffer.concat(batch))) await once(ffmpeg.stdin, 'drain');
  }
  ffmpeg.stdin.end();
  await done;
}
await browser.close();
server.close();
