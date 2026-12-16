/**
 * Renders the README version of the terrain from the real built page, so the image and the
 * interactive view share every line of generation and shader code.
 *
 * Steps: serve dist/ locally -> open it in headless Chrome with ?export -> step the scene
 * through one seamless loop -> screenshot each frame -> encode an animated WebP plus a PNG still.
 *
 * Usage: node scripts/export.mjs [outDir]   (run `npm run build` first)
 * Env:   CHROME_PATH  path to Chrome/Chromium (auto-detected on Linux, macOS and Windows)
 *        FPS, SECONDS, WIDTH, HEIGHT, QUALITY  optional overrides
 */
import { createServer } from 'node:http';
import { readFile, mkdir, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const distDir = resolve('dist');
const outDir = resolve(process.argv[2] || 'out');
const framesDir = join(outDir, 'frames');
const fps = Number(process.env.FPS || 10);
const seconds = Number(process.env.SECONDS || 12);
const width = Number(process.env.WIDTH || 1400);
const height = Number(process.env.HEIGHT || 490);
const quality = Number(process.env.QUALITY || 60);

const mimeTypes = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.txt': 'text/plain',
};

/**
 * Finds a Chrome executable from CHROME_PATH or the usual install locations.
 */
function FindChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error('Chrome not found; set CHROME_PATH');
  return found;
}

/**
 * Starts a minimal static file server for dist/ on a free port and returns it with its URL.
 */
async function ServeDist() {
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
      let file = join(distDir, path);
      if (!file.startsWith(distDir)) throw new Error('outside dist');
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
      response.writeHead(200, { 'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream' });
      response.end(await readFile(file));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

/**
 * Runs ffmpeg with the given arguments and throws if it fails.
 */
function Ffmpeg(args) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`ffmpeg failed (${args.join(' ')})`);
}

/**
 * Entry point: renders every frame of the loop and encodes the outputs.
 */
async function Main() {
  if (!existsSync(join(distDir, 'contributions.json'))) {
    throw new Error('dist/contributions.json missing: run `npm run fetch` then `npm run build`');
  }
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });

  const { server, url } = await ServeDist();
  const browser = await puppeteer.launch({
    executablePath: FindChrome(),
    headless: true,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--hide-scrollbars'],
  });
  try {
    const page = await browser.newPage();
    page.on('console', (message) => console.log(`[page] ${message.text()}`));
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(`${url}?export`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('body[data-ready="true"], body.fallback', { timeout: 120000 });
    if (await page.$('body.fallback')) throw new Error('Page fell back (no WebGL or no data); nothing exported');
    const info = await page.evaluate(() => window.Topology.Ready);
    console.log(`Rendering ${info.points} points: ${info.total} contributions, ${info.activeDays} active days, ${info.from} to ${info.to} (${info.source})`);

    const frameCount = Math.round(fps * seconds);
    for (let i = 0; i < frameCount; i++) {
      await page.evaluate((t) => window.Topology.RenderAt(t), (i / frameCount) * seconds);
      await page.screenshot({ path: join(framesDir, `f${String(i).padStart(4, '0')}.png`), type: 'png' });
      if (i % 24 === 0) console.log(`frame ${i + 1}/${frameCount}`);
    }
  } finally {
    await browser.close();
    server.close();
  }

  const pattern = join(framesDir, 'f%04d.png');
  Ffmpeg(['-framerate', String(fps), '-i', pattern, '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', String(quality),
    '-compression_level', '6', '-loop', '0', '-pix_fmt', 'yuv420p', join(outDir, 'topology.webp')]);
  Ffmpeg(['-i', join(framesDir, 'f0000.png'), '-frames:v', '1', join(outDir, 'topology.png')]);
  for (const name of ['topology.webp', 'topology.png']) {
    const { size } = await stat(join(outDir, name));
    console.log(`${name}: ${(size / 1024 / 1024).toFixed(2)} MB`);
  }
}

Main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
