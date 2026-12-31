#!/usr/bin/env node
// Test bench for the video filters. See "Test bench" in filters/CONTRACT.md. Needs no server: all files are answered
// from this folder by the test browser itself, with the CSP and headers of Caddyfile.selfservice.
import { chromium } from '@playwright/test';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const ORIGIN = 'https://filters.test';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2' };

// Answers every request of a browser context from this folder and records what happens.
export async function serveFolder(context) {
  const csp = (await readFile(path.join(ROOT, 'Caddyfile.selfservice'), 'utf8')).match(/Content-Security-Policy "(default-src[^"]+)"/)[1];
  const log = { console: [], external: [], csp: [], missing: [], files: new Map(), requests: [], block: null, slow: null };
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) { log.external.push(url.href); return route.abort(); }
    const file = path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(ROOT)) return route.abort();
    log.requests.push(url.pathname);
    if (log.slow?.path.test(url.pathname)) await new Promise((r) => setTimeout(r, log.slow.ms));
    if (log.block?.test(url.pathname)) { log.console.push(`blocked by the test: ${url.pathname}`); return route.abort(); }
    try {
      if (!(await stat(file)).isFile()) throw new Error('not a file');
      const body = await readFile(file);
      log.files.set(url.pathname, body.length);
      return await route.fulfill({ status: 200, body, headers: { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': csp, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' } });
    } catch { log.missing.push(url.pathname); return route.fulfill({ status: 404, body: '' }).catch(() => {}); }
  });
  context.on('page', (page) => {
    page.on('console', (m) => { const t = m.text(); if (/Content Security Policy/i.test(t)) log.csp.push(t); if (['error', 'warning'].includes(m.type())) log.console.push(`${m.type()}: ${t}`); });
    page.on('pageerror', (e) => log.console.push(`pageerror: ${e.stack || e}`));
  });
  return log;
}

// Always silent. The graphics card where there is one (Metal on a Mac), the software renderer elsewhere.
export const browserArgs = (gpu = process.platform === 'darwin') => ['--mute-audio', '--autoplay-policy=no-user-gesture-required',
  ...(gpu ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])];

export async function openBrowser({ gpu = true, w = 1400, h = 900 } = {}) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.E2E_CHROMIUM || undefined, args: browserArgs(gpu) });
  const context = await browser.newContext({ viewport: { width: w, height: h } });
  const log = await serveFolder(context);
  return { browser, context, page: await context.newPage(), log };
}

function parse(argv) {
  const flags = {}, words = [];
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { words.push(argv[i]); continue; }
    const k = argv[i].slice(2);
    flags[k] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') && ['out', 'poses', 'size', 'detail', 'seconds', 'scale', 'rounds'].includes(k) ? argv[++i] : true;
  }
  return { flags, words };
}

const HELP = `node test/filters/run.mjs <command> [filters] [options]
  sheet [ids | all | ref | demo | classic | group:tiere ...]   contact sheet PNG on synthetic input
        --poses frontal,turned  --size 480x640  --detail 0|1|2  --2d (no WebGL)  --seconds 1.6  --scale 0.5
  overview                            one picture of every filter; test/filters/overview.png is made with it
  real  [ids] [--poses frontal,two]   the real models on a synthetic camera, one PNG each
  leak  [ids] [--rounds 100]          switch filters repeatedly and compare GPU objects
  loss  [ids]                         lose and restore the WebGL context
  math                                head pose, expression and smoothing numbers
  uv                                  numbered map of the face texture
  common: --out <folder>  --software (no graphics card; the synthetic camera then runs at 5 fps)  --verbose (console)`;

async function main() {
  const { flags, words } = parse(process.argv.slice(2)), command = words.shift();
  if (!command) { console.log(HELP); return 0; }
  const outDir = path.resolve(flags.out ?? path.join(tmpdir(), 'filter-bench'));
  await mkdir(outDir, { recursive: true });
  const { browser, page, log } = await openBrowser({ gpu: !flags.software });
  let failed = false;
  const fail = (m) => { failed = true; console.log(`FAIL ${m}`); };
  const save = async (name) => {
    const data = await page.evaluate(() => document.getElementById('sheet').toDataURL('image/png'));
    const file = path.join(outDir, `${name}.png`);
    await (await import('node:fs/promises')).writeFile(file, Buffer.from(data.split(',')[1], 'base64'));
    console.log(file);
  };
  try {
    await page.goto(`${ORIGIN}/test/filters/bench.html`);
    await page.waitForFunction(() => window.bench, null, { timeout: 15000 });
    const [w, h] = (flags.size ?? '640x480').split('x').map(Number);
    const tag = `${words.join('_').replace(/[^a-z0-9_-]+/gi, '-') || 'all'}${flags['2d'] ? '-2d' : ''}${flags.detail !== undefined ? `-d${flags.detail}` : ''}${flags.size ? `-${flags.size}` : ''}`;
    for (const p of await page.evaluate(() => bench.problems)) fail(`registry: ${p}`);
    if (command === 'sheet') {
      const poses = flags.poses?.split(',') ?? ['frontal', 'turned', 'tilted', 'mouth', 'two', 'none'];
      const opts = { w, h, webgl: !flags['2d'], detail: Number(flags.detail ?? 2), seconds: Number(flags.seconds ?? 1.6), scale: Number(flags.scale ?? 0.5) };
      const report = await page.evaluate(([n, p, o]) => bench.sheet(n, p, o), [words, poses, opts]);
      for (const r of report) {
        if (r.errors.length || r.problem) fail(`${r.id}/${r.pose}: ${[...r.errors, r.problem].filter(Boolean).join('; ')}`);
      }
      console.log(`${report.length} pictures, unsupported: ${[...new Set(report.filter((r) => r.unsupported).map((r) => r.id))].join(', ') || 'none'}`);
      if (report.length) await save(`sheet-${tag}`);
    } else if (command === 'overview') {
      const r = await page.evaluate(() => bench.overview());
      r.errors.forEach(fail);
      console.log(`${r.count} filters`);
      await save('overview');
    } else if (command === 'real') {
      for (const id of words.length ? words : ['ref-mesh', 'ref-background']) for (const pose of flags.poses?.split(',') ?? ['frontal']) {
        const r = await page.evaluate(([i, p, o]) => bench.real(i, p, o), [id, pose, { seconds: Number(flags.seconds ?? 5), w, h, webgl: !flags['2d'], fps: flags.software ? 5 : 30 }]);
        console.log(JSON.stringify(r));
        if (r.detects && r.stats.detections === 0) fail(`${id}: no detection ran`);
        if (r.error || r.stats.drawErrors) fail(`${id}: ${r.error}`);
        await save(`real-${id}-${pose}`);
      }
    } else if (command === 'leak') {
      const r = await page.evaluate(([n, k]) => bench.leak(n, k), [words.length ? words : ['ref'], Number(flags.rounds ?? 100)]);
      console.log(JSON.stringify(r));
      if (JSON.stringify(r.before) !== JSON.stringify(r.after)) fail('GPU objects are left over');
      if (r.glError || r.problems.length) fail(`GL error ${r.glError} ${r.problems.join('; ')}`);
    } else if (command === 'loss') {
      for (const id of words.length ? words : ['ref-mesh', 'ref-shader', 'ref-expression']) {
        const r = await page.evaluate((i) => bench.contextLoss(i), id);
        console.log(id, JSON.stringify(r));
        if (!r.active || r.errors || r.backVsFirst > 6) fail(`${id}: did not come back`);
      }
    } else if (command === 'math') {
      console.log(JSON.stringify(await page.evaluate(() => bench.math()), null, 1));
    } else if (command === 'uv') {
      await page.evaluate(() => bench.uv());
      await save('uv-map');
    } else { console.log(HELP); failed = true; }
    if (log.external.length) fail(`requests to other hosts: ${log.external.join(', ')}`);
    if (log.csp.length) fail(`CSP: ${log.csp.join(' | ')}`);
    if (log.missing.length) fail(`missing files: ${log.missing.join(', ')}`);
  } catch (e) { fail(e.message); } finally {
    if (failed || flags.verbose) for (const l of log.console.slice(0, 20)) console.log('  ', l.slice(0, 600));
    await browser.close();
  }
  console.log(failed ? 'FAILED' : 'OK');
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
