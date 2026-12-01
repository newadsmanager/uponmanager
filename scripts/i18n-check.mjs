#!/usr/bin/env node
/**
 * scripts/i18n-check.mjs — verifies translations are complete.
 *   npm run i18n:check
 *
 * 1. Every key in en.js exists in ar.js (and vice versa).
 * 2. Every data-i18n / data-i18n-attr key used in HTML exists.
 * 3. Every literal t('key') used in JS exists.
 * Exits with code 1 when something is missing, so it can run in CI.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../public', import.meta.url)));
const en = (await import(join(ROOT, 'assets/js/i18n/en.js'))).default;
const ar = (await import(join(ROOT, 'assets/js/i18n/ar.js'))).default;

function flatten(obj, prefix = '') {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [`${prefix}${k}`]);
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(p));
    else out.push(p);
  }
  return out;
}

const enKeys = new Set(flatten(en));
const arKeys = new Set(flatten(ar));
const problems = [];

for (const k of enKeys) if (!arKeys.has(k)) problems.push(`missing in ar.js: ${k}`);
for (const k of arKeys) if (!enKeys.has(k)) problems.push(`missing in en.js: ${k}`);

const files = await walk(ROOT);
for (const file of files) {
  if (file.includes(`${join('assets', 'js', 'i18n')}`)) continue;
  const text = await readFile(file, 'utf8').catch(() => '');
  const rel = file.slice(ROOT.length + 1);
  const used = [];
  if (file.endsWith('.html')) {
    for (const m of text.matchAll(/data-i18n="([^"]+)"/g)) used.push(m[1]);
    for (const m of text.matchAll(/data-i18n-attr="([^"]+)"/g)) {
      for (const pair of m[1].split(';')) used.push(pair.split(':')[1]?.trim());
    }
    for (const m of text.matchAll(/data-pattern-key="([^"]+)"/g)) used.push(m[1]);
  }
  if (file.endsWith('.js')) {
    for (const m of text.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) used.push(m[1]);
    for (const m of text.matchAll(/i18nError\('([a-zA-Z0-9_.]+)'\)/g)) used.push(m[1]);
    for (const m of text.matchAll(/new UploadError\('([a-zA-Z0-9_.]+)'/g)) used.push(m[1]);
    for (const m of text.matchAll(/(?:label|group|hint): '([a-z]+\.[a-zA-Z_.]+)'/g)) used.push(m[1]);
  }
  for (const key of used) if (key && !enKeys.has(key)) problems.push(`${rel}: unknown key "${key}"`);
}

if (problems.length) {
  console.error(`✗ ${problems.length} translation problem(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`✓ Translations complete: ${enKeys.size} keys in English and Arabic.`);
