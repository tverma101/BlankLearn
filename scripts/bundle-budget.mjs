#!/usr/bin/env node
/**
 * Check the client's initial JavaScript against the checked-in baseline.
 *
 * The initial set is what the built index.html loads: its module script plus
 * every module that script imports statically. Dynamic imports (lazy screens
 * and the Markdown/math renderer) are listed separately and never counted.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = process.cwd();
const dist = join(root, 'dist');
const baselinePath = join(root, 'scripts', 'bundle-baseline.json');

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    fail(`bundle budget: cannot read ${relative(root, file)}. Run \`npm run build:client\` first.`);
    return null;
  }
}

/** Every JavaScript file a file imports statically. Dynamic imports are ignored. */
function staticJavaScriptImports(file, text) {
  const out = [];
  for (const match of text.matchAll(/\bfrom\s*["']([^"']+)["']/g)) out.push(match[1]);
  for (const match of text.matchAll(/\bimport\s*["']([^"']+)["']/g)) out.push(match[1]);
  return out
    .filter((specifier) => /^[./].*\.js$/.test(specifier))
    .map((specifier) => resolve(dirname(file), specifier));
}

function initialScripts(html) {
  return [...html.matchAll(/<script[^>]+src=["']([^"']+\.js)["']/g)].map((match) => match[1]);
}

function collectInitial(html) {
  const seen = new Set();
  const files = [];
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readText(file);
    if (text === null) return;
    files.push({ file, bytes: Buffer.byteLength(text) });
    for (const child of staticJavaScriptImports(file, text)) visit(child);
  };
  for (const src of initialScripts(html)) {
    visit(resolve(dist, src.replace(/^\//, '')));
  }
  return files;
}

function formatBytes(bytes) {
  return `${bytes.toLocaleString('en-US')} B`;
}

const html = readText(join(dist, 'index.html'));
if (html === null) process.exit(1);

let baseline;
try {
  baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
} catch (error) {
  fail(`bundle budget: cannot read ${relative(root, baselinePath)}: ${String(error)}`);
  process.exit(1);
}
if (typeof baseline.initialBytes !== 'number' || !Number.isFinite(baseline.initialBytes) || baseline.initialBytes <= 0) {
  fail('bundle budget: scripts/bundle-baseline.json needs a positive initialBytes number.');
  process.exit(1);
}

const initial = collectInitial(html);
const initialBytes = initial.reduce((sum, entry) => sum + entry.bytes, 0);
const limit = Math.floor(baseline.initialBytes * 1.05);

console.log(`Initial JavaScript: ${formatBytes(initialBytes)} (baseline ${formatBytes(baseline.initialBytes)}, limit ${formatBytes(limit)})`);
for (const entry of initial.sort((a, b) => b.bytes - a.bytes)) {
  console.log(`  ${relative(dist, entry.file)}: ${formatBytes(entry.bytes)}`);
}

const assets = join(dist, 'assets');
let chunks = [];
try {
  chunks = readdirSync(assets)
    .filter((name) => name.endsWith('.js'))
    .map((name) => ({ name, bytes: statSync(join(assets, name)).size }))
    .sort((a, b) => b.bytes - a.bytes);
} catch {
  fail('bundle budget: dist/assets is missing.');
}

if (chunks.length) {
  console.log('Largest JavaScript chunks:');
  for (const chunk of chunks.slice(0, 12)) console.log(`  ${chunk.name}: ${formatBytes(chunk.bytes)}`);
}

if (initialBytes > limit) {
  fail(
    `\nBUNDLE BUDGET: FAIL — initial JavaScript is ${formatBytes(initialBytes)}, over the ${formatBytes(limit)} limit ` +
      `(baseline ${formatBytes(baseline.initialBytes)} + 5%).`
  );
  process.exit(1);
}

console.log('\nBUNDLE BUDGET: PASS');
