// Cold first visit over a throttled connection: when the gate appears, when Enter can be tapped, and what was downloaded
import puppeteer from 'puppeteer-core';
const B = process.argv[2] || 'http://localhost:8787';
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
for (const [name, net] of [['4G', { download: 9e6 / 8, upload: 3e6 / 8, latency: 170 }], ['slow 3G', { download: 400e3 / 8, upload: 400e3 / 8, latency: 400 }]]) {
  for (const visit of ['first', 'repeat']) {
    const ctx = visit === 'first' ? await browser.createBrowserContext() : globalThis.lastCtx;
    globalThis.lastCtx = ctx;
    const page = await ctx.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const cdp = await page.createCDPSession();
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, ...net, downloadThroughput: net.download, uploadThroughput: net.upload });
    const reqs = [];
    page.on('requestfinished', async (r) => { const res = r.response(); reqs.push({ url: r.url().replace(B, ''), from: res?.fromServiceWorker() ? 'sw' : res?.fromCache() ? 'cache' : 'net' }); });
    const t0 = Date.now();
    await page.goto(B, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.gate .btn.primary', { timeout: 60000 });
    const gate = Date.now() - t0;
    await page.waitForFunction(() => document.fonts.status === 'loaded', { timeout: 60000 }).catch(() => {});
    const fonts = Date.now() - t0;
    const fcp = await page.evaluate(() => Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime || 0));
    await new Promise((r) => setTimeout(r, 1500));
    const net_ = reqs.filter((r) => r.from === 'net');
    console.log(`${name.padEnd(8)} ${visit.padEnd(7)} first paint ${fcp} ms | Enter button ready ${gate} ms | fonts in ${fonts} ms | ${reqs.length} files, ${net_.length} over the network`);
    if (visit === 'first' && name === 'slow 3G') console.log('   ', net_.map((r) => r.url).join(' '));
    await page.close();
  }
}
await browser.close();
