// Progressive photo loading over slow and fast connections: what loads first, how far ahead, and what the viewer upgrades to.
// Usage: node test/progressive.mjs "wa_session=..."   (a signed-in user with ~70 uploads; see test/seed.py)
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const B = 'http://localhost:8787';
const out = '/tmp/ui'; fs.mkdirSync(out, { recursive: true });
const cookie = process.argv[2];
const NETS = {
  'slow 3G': { downloadThroughput: 400e3 / 8, uploadThroughput: 400e3 / 8, latency: 400 },
  '4G': { downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8, latency: 120 },
};
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = false;
const check = (ok, msg) => { console.log(ok ? 'ok  ' : 'FAIL', msg); if (!ok) failed = true; };

for (const [name, net] of Object.entries(NETS)) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const k = cookie.slice(0, cookie.indexOf('=')), v = cookie.slice(cookie.indexOf('=') + 1);
  await page.setCookie({ name: k, value: v, domain: 'localhost', path: '/', httpOnly: true });
  const imgs = [];
  page.on('request', (r) => { const m = r.url().match(/\/img\/(thumb|view|full)\//); if (m) imgs.push({ size: m[1], t: Date.now() }); });
  const count = (s) => imgs.filter((x) => x.size === s).length;
  await page.goto(B, { waitUntil: 'networkidle2' });
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...net });
  // Service worker would serve thumbnails from its cache; start clean
  await page.evaluate(async () => { for (const k of await caches.keys()) await caches.delete(k); });
  imgs.length = 0;
  await page.click('.nav-btn[data-tab=mine]');
  await page.waitForSelector('.tile', { timeout: 30000 });
  const lq = await page.$$eval('.tile .lq', (els) => els.length);
  await page.screenshot({ path: `${out}/prog-${name.replace(' ', '')}-0.png` });
  const shown = await page.$$eval('.tile img.in', (els) => els.length);
  check(lq > 20, `${name}: ${lq} tiles show a blurred preview the moment the list arrives (${shown} thumbnails in by then)`);
  await sleep(name === 'slow 3G' ? 9000 : 3000);
  await page.screenshot({ path: `${out}/prog-${name.replace(' ', '')}-1.png` });
  const tier = await page.evaluate(async () => (await import('/js/core.js')).down.tier());
  const thumbs = count('thumb');
  console.log(`     measured tier: ${tier}; thumbnails requested with the page still: ${thumbs}`);
  // fast flick to the bottom and back on slow: photos that fly past should mostly not be fetched
  await page.evaluate(() => window.scrollTo(0, 99999));
  await sleep(120);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(1500);
  console.log(`     after a quick flick down and back: ${count('thumb')} thumbnails requested`);
  // open the first photo and stay on it
  await page.click('.tile');
  await sleep(name === 'slow 3G' ? 12000 : 4000);
  const src = await page.$eval('.v-img', (i) => i.getAttribute('src').replace(/^data:.{0,30}.*/, 'blurred preview'));
  console.log(`     viewer after staying on one photo: showing ${src}; view requests ${count('view')}, full requests ${count('full')}`);
  check(/\/img\/(view|full)\//.test(src), `${name}: the viewer climbed past the thumbnail`);
  if (name === '4G') check(count('full') >= 1, '4G: full-size copy fetched while staying on a photo');
  if (name === 'slow 3G') check(count('full') === 0 || /full/.test(src), 'slow 3G: no full-size download competing with the sharper copy');
  await page.screenshot({ path: `${out}/prog-${name.replace(' ', '')}-viewer.png` });
  check(!errors.length, `${name}: no page errors ${errors.join(' | ')}`);
  await ctx.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
