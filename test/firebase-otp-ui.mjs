// Firebase sign-in screen: one code check only (no "code has expired" from the SMS route), friendly wrong-code message.
// Firebase itself is replaced by a stub, so this runs offline. Run after reset-dev.sh.
import puppeteer from 'puppeteer-core';
const B = 'http://localhost:8787';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const page = await (await browser.createBrowserContext()).newPage();
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
const errs = [], calls = [];
page.on('pageerror', (e) => errs.push(e.message));
const APP = 'export const initializeApp = () => ({});';
const AUTH = `export const getAuth = () => ({});
export class RecaptchaVerifier { constructor() {} }
export const signOut = async () => {};
export const signInWithPhoneNumber = async () => ({ confirm: async (c) => {
  if (c !== '123456') { const e = new Error('Firebase: Error (auth/invalid-verification-code).'); e.code = 'auth/invalid-verification-code'; throw e; }
  return { user: { getIdToken: async () => 'stub-token' } };
} });`;
await page.setRequestInterception(true);
page.on('request', async (req) => {
  const u = req.url();
  if (u.includes('gstatic.com/firebasejs/') ) return req.respond({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: u.endsWith('firebase-app.js') ? APP : AUTH });
  if (u.endsWith('/api/config')) {
    const r = await fetch(u); const j = await r.json();
    return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...j, otpProvider: 'firebase', firebase: { apiKey: 'x', projectId: 'p' } }) });
  }
  if (u.includes('/api/auth/')) calls.push(u.split('/api/auth/')[1]);
  if (u.endsWith('/api/auth/start')) return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ provider: 'firebase', resendAfter: 30 }) });
  if (u.endsWith('/api/auth/firebase')) return req.respond({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  req.continue();
});
await page.goto(B, { waitUntil: 'networkidle0' }); await wait(3000);
await page.click('.gate-inner .btn.primary'); await wait(700);
await page.type('.signin input[autocomplete=name]', 'Test');
await page.type('.signin input[type=tel]', '9999900301');
await page.click('#consent'); await page.click('.signin button[type=submit]'); await wait(1500);
await page.type('.field.otp', '111111'); await wait(1500);
const wrong = await page.$eval('.signin .err', (e) => e.textContent);
await page.evaluate(() => { const i = document.querySelector('.field.otp'); i.value = ''; i.dispatchEvent(new Event('input')); });
await page.type('.field.otp', '123456'); await wait(1500);
const ok = (c) => { if (!c[0]) { console.log('FAIL:', c[1]); process.exitCode = 1; } else console.log('ok  ', c[1]); };
ok([wrong.includes('not right'), `wrong code shows a friendly message: "${wrong}"`]);
ok([!calls.includes('verify'), `SMS code route never called: ${calls.join(', ')}`]);
ok([calls.filter((c) => c === 'firebase').length === 1, 'Firebase sign-in sent once']);
ok([!errs.length, 'no page errors ' + errs.join(' | ')]);
await browser.close();
