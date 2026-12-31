// Every sentence somebody can read has a German version: t('...') in the client's modules and the static text of the pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
// a data: address, because .js without a package "type" is no module for every Node version
const { GERMAN } = await import('data:text/javascript,' + encodeURIComponent(read('texts.js')));

const STRING = `('(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*")`;
const DIRECT = new RegExp(`(?<![\\w.])t\\(\\s*${STRING}`, 'g');
const CHOICE = new RegExp(`(?<![\\w.])t\\([^'"()]*(?:'[\\w-]*'\\s*)?\\?\\s*${STRING}\\s*:\\s*${STRING}`, 'g');
const value = (literal) => literal.slice(1, -1).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');

test('every t() sentence of the client is in the table', () => {
  const missing = [];
  for (const file of fs.readdirSync(ROOT).filter((f) => f.endsWith('.js') && f !== 'texts.js')) {
    const code = read(file);
    if (!/from '\.\/texts\.js'/.test(code)) continue;
    for (const found of [...code.matchAll(DIRECT), ...code.matchAll(CHOICE)]) {
      for (const literal of found.slice(1)) if (!Object.hasOwn(GERMAN, value(literal))) missing.push(`${file}: ${value(literal)}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the German sentences have the same gaps as the English ones', () => {
  const gaps = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const [english, german] of Object.entries(GERMAN)) assert.equal(gaps(german), gaps(english), english);
});

test('the static text of the pages is in the table', () => {
  // names, addresses and the words of the technical readout
  const SAME = /^(CADS-Tunnel|bunsenbrenner\.org|Bunsenbrenner|\.org|© .*|\S+@example\.com|\/request-access\.html|ct-video-call-grant .*|\?ws=.*|webrtc|ICE:|signaling:|new|idle)$/;
  const missing = [];
  for (const page of ['index.html', 'request-access.html']) {
    const html = read(page).replace(/<!--[\s\S]*?-->|<(script|style)[\s\S]*?<\/\1>/g, '');
    const texts = html.split(/<[^>]*>/);
    for (const [, , attribute] of html.matchAll(/\s(aria-label|placeholder|title|alt)="([^"]*)"/g)) texts.push(attribute);
    for (const text of texts) {
      const key = text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
      if (/[a-z]{2}/i.test(key) && !SAME.test(key) && !Object.hasOwn(GERMAN, key)) missing.push(`${page}: ${key}`);
    }
  }
  assert.deepEqual(missing, []);
});
