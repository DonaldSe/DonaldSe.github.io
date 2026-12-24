// Verifies the published site: links, images, phone layout, theme, demos.
//   npm i playwright && npx playwright install chromium
//   node scripts/check-site.mjs [https://donaldse.github.io]
// Exits 1 if anything fails, so it can gate a publish.
import { chromium } from 'playwright';

const base = (process.argv[2] || 'https://donaldse.github.io').replace(/\/$/, '');
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage', '--disable-gpu'] });
let bad = 0;
const fail = (m) => { console.log('  FAIL ' + m); bad++; };
const ok = (m) => console.log('  ok   ' + m);

// A passing network failure must not crash the run: retry, then report it as a
// failed check instead of a stack trace.
async function fetchWithRetry(request, url, options = {}) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await request.get(url, options);
    } catch (e) {
      last = e;
      await new Promise(r => setTimeout(r, attempt * 5000));
    }
  }
  throw last;
}

// Google Fonts is often blocked on locked-down networks; that is not a site defect.
const ignorable = (u) => /fonts\.(googleapis|gstatic)\.com/.test(u);

async function page(ctx, path, ready) {
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push('pageerror: ' + e.message.slice(0, 80)));
  p.on('console', m => { if (m.type() === 'error' && !ignorable(m.text())) errors.push('console: ' + m.text().slice(0, 80)); });
  p.on('requestfailed', r => { if (!ignorable(r.url())) errors.push('request failed: ' + r.url().slice(0, 70)); });
  await p.goto(base + path, { waitUntil: 'load' });
  if (ready) await ready(p);
  return { p, errors };
}

console.log('1. Landing page');
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const { p, errors } = await page(ctx, '/');
  await p.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 400) {
      window.scrollTo(0, y);
      await new Promise(r => setTimeout(r, 100));
    }
    await Promise.all([...document.images].map(i => i.decode().catch(() => {})));
  });
  const imgs = await p.$$eval('img', els => els.map(e => ({ src: e.getAttribute('src'), ok: e.complete && e.naturalWidth > 0, alt: e.alt })));
  imgs.forEach(i => { if (!i.ok) fail('image not loaded: ' + i.src); if (!i.alt) fail('image without alt: ' + i.src); });
  ok(imgs.length + ' images load, all with alt text');

  const hrefs = await p.$$eval('a[href]', els => els.map(e => e.href));
  for (const h of hrefs.filter(h => h.startsWith(base))) {
    try {
      const r = await fetchWithRetry(p.request, h);
      if (!r.ok()) fail(`${r.status()} ${h}`);
    } catch (e) {
      fail('unreachable: ' + h);
    }
  }
  ok(hrefs.filter(h => h.startsWith(base)).length + ' internal links answer');

  const scheme = () => p.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  const before = await scheme();
  await p.click('#theme');
  const after = await scheme();
  if (before === after) fail('the theme toggle does nothing');
  await p.reload({ waitUntil: 'load' });
  if (await scheme() !== after) fail('the theme is forgotten on reload');
  else ok(`theme switches ${before} -> ${after} and is remembered`);

  errors.forEach(fail);
  await ctx.close();
}

console.log('2. Phone layout');
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const path of ['/', '/deep-neuro/', '/deep-neuro/digit.html', '/workschool/', '/bts-ciel-revision/', '/Hair-goNird/', '/Feur-8bit/', '/Calculatrice/']) {
    const { p, errors } = await page(ctx, path);
    await p.waitForTimeout(2500);
    const over = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 5) fail(`${path} scrolls sideways by ${over}px`);
    else ok(`${path} fits (${over}px)`);
    errors.forEach(e => fail(path + ' ' + e));
    await p.close();
  }
  await ctx.close();
}

console.log('3. The demos actually run');
{
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const { p } = await page(ctx, '/deep-neuro/index.html');
  await p.waitForTimeout(2500);
  const lit = await p.evaluate(() => [...document.querySelectorAll('canvas')].map(c => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  }));
  lit.some(n => n === 0) ? fail('a Deep Neuro canvas stayed blank') : ok('Deep Neuro draws on its canvases');
  await p.close();

  const { p: w } = await page(ctx, '/workschool/');
  await w.waitForFunction(() => document.querySelectorAll('app-root *').length > 5, null, { timeout: 20000 });
  await w.locator('button', { hasText: '+' }).first().click();
  await w.waitForTimeout(2000);
  const editor = w.locator('[contenteditable="true"]').first();
  await editor.click();
  await w.keyboard.type('check ');
  await w.locator('button[title="Notebook (Python)"]').first().click();
  await w.waitForTimeout(1500);
  await w.locator('.code-block textarea').first().fill('print(6*7)');
  await w.locator('.run-btn').first().click();
  let ran = false;
  for (let i = 0; i < 16 && !ran; i++) {
    await w.waitForTimeout(5000);
    ran = /\b42\b/.test(await w.evaluate(() => document.body.innerText));
  }
  ran ? ok('WorkSchool runs Python in the browser') : fail('WorkSchool never printed the Python result');
  await ctx.close();
}

console.log('4. The GitHub profile');
{
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  let readme = '';
  try {
    readme = await (await fetchWithRetry(p.request, 'https://raw.githubusercontent.com/DonaldSe/DonaldSe/main/README.md')).text();
  } catch (e) {
    fail('could not read the profile README: ' + e.message.split('\n')[0]);
  }
  // Only the live sources: the local ./*.svg files ship with the repository.
  const urls = [...readme.matchAll(/src="(https:\/\/[^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&'));
  let broken = 0;
  for (const u of urls) {
    let r;
    try {
      r = await fetchWithRetry(p.request, u, { headers: { 'user-agent': 'github-camo' } });
    } catch (e) {
      fail('unreachable: ' + u.slice(0, 80));
      broken++;
      continue;
    }
    if (!r.ok()) { fail(`${r.status()} ${u.slice(0, 80)}`); broken++; continue; }
    const body = (await r.text()).slice(0, 4000);
    if (/Something went wrong|Maximum retries exceeded|rate limit/i.test(body)) {
      fail('error card served for ' + u.slice(0, 80));
      broken++;
    }
  }
  if (!broken) ok(urls.length + ' profile images answer and none is an error card');
  await ctx.close();
}

console.log(bad ? `\n${bad} problem(s)` : '\nEverything passes');
await browser.close();
process.exit(bad ? 1 : 0);
