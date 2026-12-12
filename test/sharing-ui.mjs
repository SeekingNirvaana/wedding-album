// Screenshots of admin Sharing (from People, the Sharing tab, picked photos) and the guest's "Shared with you".
// Usage: node test/sharing-ui.mjs <admin wa_session=...> <guest wa_session=...>
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
const B = 'http://localhost:8787';
const [adminCookie, guestCookie] = process.argv.slice(2);
mkdirSync('/tmp/wow', { recursive: true });
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const errs = [];
async function open(cookie) {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/img/crop/')) errs.push(`${r.status()} ${r.url()}`); });
  page.on('dialog', (d) => d.accept());
  const i = cookie.indexOf('=');
  await page.setCookie({ name: cookie.slice(0, i), value: cookie.slice(i + 1), domain: 'localhost', path: '/', httpOnly: true });
  return page;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const page = await open(adminCookie);
const tab = (name) => page.evaluate((n) => [...document.querySelectorAll('.admin-tabs .chip')].find((b) => b.textContent === n).click(), name);
const clickText = (sel, text) => page.evaluate((s, t) => { const el = [...document.querySelectorAll(s)].find((b) => b.textContent.includes(t)); if (!el) throw new Error('no ' + t); el.click(); }, sel, text);
const shot = (name, full) => page.screenshot({ path: `/tmp/wow/share-${name}.png`, fullPage: !!full });

await page.goto(B + '/admin.html', { waitUntil: 'networkidle0' });
// 1. People → Asha → Share Asha's photos with… → pick a whole group, then Share
await tab('People'); await wait(1000);
await clickText('.prow', 'Asha'); await wait(900);
await page.evaluate(() => document.querySelector('.sheet').scrollTo(0, 99999)); await wait(200);
await shot('1-person-sheet');
await clickText('.sheet .btn', "Share Asha's photos with"); await wait(1000);
await shot('2-share-sheet');
await clickText('.sheet .seg', '+ Family · Maternal side'); await wait(300);
await shot('3-share-picked');
await clickText('.sheet .btn.primary', 'Share'); await wait(1200);
// 2. Sharing tab
await tab('Sharing'); await wait(1000);
await shot('4-sharing-tab', true);
// 3. + Share photos → a whole event for Karan
await clickText('.btn', '+ Share photos'); await wait(800);
await page.select('.sheet select', 'event'); await wait(300);
await page.type('.sheet .share-picker input.field', 'Karan'); await wait(400);
await page.click('.sheet .share-row input'); await wait(200);
await shot('5-share-event');
await clickText('.sheet .btn.primary', 'Share'); await wait(1200);
// 4. Photos → Select → Share…
await tab('Photos'); await wait(1200);
await clickText('.btn', 'Select'); await wait(200);
await page.click('.tile'); await page.click('.tile:nth-child(2)'); await wait(300);
await clickText('.bulk-btns .btn', 'Share'); await wait(800);
await page.type('.sheet .share-picker input.field', 'Rohit'); await wait(400);
await page.click('.sheet .share-row input'); await wait(200);
await shot('6-share-photos');
await clickText('.sheet .btn.primary', 'Share'); await wait(1200);
await tab('Sharing'); await wait(1000);
await shot('7-sharing-after', true);

// Guest: Neha's album
const g = await open(guestCookie);
await g.goto(B + '/', { waitUntil: 'networkidle0' }); await wait(1500);
await g.screenshot({ path: '/tmp/wow/share-8-guest-you.png' });
await g.evaluate(() => { const b = document.querySelector('.confirm-bar'); if (!b) throw new Error('no shared bar'); b.click(); }); await wait(2000);
await g.screenshot({ path: '/tmp/wow/share-9-guest-shared.png', fullPage: true });
const n = await g.evaluate(() => document.querySelectorAll('.tile').length);
console.log('guest shared tiles:', n);
console.log(errs.join('\n') || 'no page errors'); await browser.close();
