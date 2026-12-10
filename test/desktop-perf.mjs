// Desktop responsiveness: frame rate, long main-thread tasks and click latency on the gate, the album and the admin page
import puppeteer from 'puppeteer-core';
const B = 'http://localhost:8787', c0 = process.argv[2];
const k = c0.slice(0, c0.indexOf('=')), v = c0.slice(c0.indexOf('=') + 1);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function measure(page, label, ms = 4000) {
  const r = await page.evaluate((ms) => new Promise((res) => {
    let frames = 0, longest = 0, long = 0, last = performance.now();
    const obs = new PerformanceObserver((l) => l.getEntries().forEach((e) => { long += e.duration; longest = Math.max(longest, e.duration); }));
    try { obs.observe({ type: 'longtask', buffered: false }); } catch {}
    const tick = (t) => { frames++; last = t; if (t - start < ms) requestAnimationFrame(tick); else { obs.disconnect(); res({ fps: Math.round(frames / (ms / 1000)), longTaskMs: Math.round(long), longest: Math.round(longest) }); } };
    const start = performance.now(); requestAnimationFrame(tick);
  }), ms);
  const m = await page.metrics();
  console.log(label.padEnd(28), JSON.stringify(r), 'nodes', m.Nodes, 'heapMB', Math.round(m.JSHeapUsedSize / 1e6), 'layouts', m.LayoutCount, 'styleRecalcs', m.RecalcStyleCount);
}
for (const [w, h] of [[1440, 900], [1920, 1080]]) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport({ width: w, height: h });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(B, { waitUntil: 'networkidle0' }); await wait(200);
  await measure(page, `gate intro ${w}`, 3000);
  await measure(page, `gate ${w}`);
  const t0 = Date.now(); await page.click('.gate-inner .btn.primary'); await page.waitForSelector('.sheet-wrap.open', { timeout: 10000 }).catch(() => {}); console.log('  open sign-in took', Date.now() - t0, 'ms');
  await measure(page, `sign-in sheet ${w}`);
  await page.setCookie({ name: k, value: v, domain: 'localhost', path: '/', httpOnly: true });
  await page.goto(B, { waitUntil: 'networkidle0' }); await wait(1500);
  await measure(page, `album For you ${w}`);
  const t1 = Date.now(); await page.click('.nav-btn[data-tab=highlights]'); await wait(50); console.log('  tab click handled in', Date.now() - t1, 'ms');
  await measure(page, `album Highlights ${w}`);
  console.log('  errors:', errs.join(' | ') || 'none');
  await page.screenshot({ path: `/tmp/wow/desk-${w}.png` });
  await ctx.close();
}
await browser.close();
