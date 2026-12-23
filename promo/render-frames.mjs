#!/usr/bin/env node
/**
 * Render the deterministic DeepSleep promo stage to JPEG frames.
 *
 * Usage:
 *   node promo/render-frames.mjs --fps 30 --out ../promo-build/frames
 *
 * Set CHROME_CDP_URL to attach to an already-running Chrome (useful in sandboxes);
 * otherwise Playwright launches the installed Chrome channel.
 * After this finishes, mux the frames with your audio using ffmpeg.
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key.startsWith('--')) continue;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) result[key.slice(2)] = true;
    else {
      result[key.slice(2)] = value;
      index += 1;
    }
  }
  return result;
}

const args = parseArgs(process.argv.slice(2));
const fps = Number.parseInt(args.fps || '30', 10);
if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new Error('--fps must be between 1 and 60');
const outputDir = resolve(process.env.PROMO_FRAMES_OUT || args.out || join(REPO, 'promo-build', 'frames'));
mkdirSync(outputDir, { recursive: true });
for (const name of readdirSync(outputDir)) {
  if (/^frame-\d{5}\.jpg$/.test(name) || name === 'capture.json') rmSync(join(outputDir, name));
}

const cdpUrl = process.env.CHROME_CDP_URL || '';
const browser = cdpUrl
  ? await chromium.connectOverCDP(cdpUrl)
  : await chromium.launch({ channel: 'chrome', headless: true });

const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));

const playerUrl = `${pathToFileURL(join(HERE, 'player.html')).href}?capture=1`;
await page.goto(playerUrl, { waitUntil: 'load' });
await page.waitForFunction(() => document.documentElement.dataset.ready === 'true');
await page.evaluate(async () => {
  await document.fonts.ready;
  await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
});

const duration = await page.evaluate(() => window.PROMO_DURATION);
const totalFrames = Math.round(duration * fps);
const client = await context.newCDPSession(page);
const started = Date.now();

for (let frame = 0; frame < totalFrames; frame += 1) {
  const timeMs = (frame / fps) * 1000;
  await page.evaluate((value) => window.renderAt(value), timeMs);
  const result = await client.send('Page.captureScreenshot', {
    format: 'jpeg',
    quality: 93,
    fromSurface: true,
    optimizeForSpeed: true,
  });
  const fileName = `frame-${String(frame).padStart(5, '0')}.jpg`;
  writeFileSync(join(outputDir, fileName), Buffer.from(result.data, 'base64'));
  if (frame === 0 || (frame + 1) % 150 === 0 || frame === totalFrames - 1) {
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[DeepSleep promo] frame ${frame + 1}/${totalFrames} (${elapsed}s)`);
  }
}

writeFileSync(join(outputDir, 'capture.json'), JSON.stringify({
  fps,
  totalFrames,
  durationSeconds: duration,
  width: 1920,
  height: 1080,
  pageErrors,
  elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
}, null, 2));

console.log(`[DeepSleep promo] complete: ${totalFrames} frames @ ${fps} fps in ${((Date.now() - started) / 1000).toFixed(1)}s`);
if (pageErrors.length) console.error('Page errors:', pageErrors);

await context.close();
if (!cdpUrl) await browser.close();
await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
process.exit(pageErrors.length ? 1 : 0);
