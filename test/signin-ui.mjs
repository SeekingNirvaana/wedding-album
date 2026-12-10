// 1) normal sign-in lands on face setup; 2) a browser that drops the cookie gets the explanation, not the gate;
// 3) admin overview health card and People faces
import puppeteer from 'puppeteer-core';
const B = 'http://localhost:8787', admin = process.argv[2];
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const errs = [];
async function signIn(phone, dropCookie) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.on('pageerror', (e) => errs.push(e.message));
  if (dropCookie) {
    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      if (!req.url().endsWith('/api/auth/verify')) return req.continue();
      const r = await fetch(req.url(), { method: 'POST', headers: { 'content-type': 'application/json', origin: B }, body: req.postData() });
      req.respond({ status: r.status, contentType: 'application/json', body: await r.text() }); // same answer, cookie thrown away
    });
  }
  await page.goto(B, { waitUntil: 'networkidle0' }); await wait(3000);
  await page.click('.gate-inner .btn.primary'); await wait(700);
  await page.type('.signin input[autocomplete=name]', 'Test');
  await page.type('.signin input[type=tel]', phone);
  await page.click('#consent'); await page.click('.signin button[type=submit]'); await wait(1200);
  await page.type('.field.otp', '000000'); await wait(2500);
  return page;
}
let p = await signIn('9999900201', false);
console.log('normal sign-in →', await p.evaluate(() => document.querySelector('.face-screen h2, .gate h1')?.textContent));
p = await signIn('9999900202', true);
console.log('cookie dropped →', await p.evaluate(() => document.querySelector('main h2')?.textContent));
await p.screenshot({ path: '/tmp/wow/k1-not-kept.png' });
const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const k = admin.slice(0, admin.indexOf('=')), v = admin.slice(admin.indexOf('=') + 1);
await page.setCookie({ name: k, value: v, domain: 'localhost', path: '/', httpOnly: true });
await page.goto(B + '/admin.html', { waitUntil: 'networkidle0' }); await wait(800);
const card = await page.$('.health'); await card.screenshot({ path: '/tmp/wow/k2-health.png' });
await page.click('.health .btn'); await wait(1200);
console.log('stuck filter on:', await page.evaluate(() => document.querySelector('.side-toggle .seg.on')?.textContent));
await page.click('.side-toggle .seg'); await wait(1200);
await page.screenshot({ path: '/tmp/wow/k3-people.png', fullPage: false });
console.log(errs.join('\n') || 'no page errors'); await browser.close();
