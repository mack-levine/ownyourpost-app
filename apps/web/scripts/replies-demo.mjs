/* global fetch */
// Acceptance 9: the whole Own Your Replies journey in a real browser, at phone (390 px) and desktop width, against
// the two practice copies on this computer (docs/replies.md, "Try it on your computer"). Saves screenshots.
// Local only: both apps on localhost, synthetic data, nothing is sent. Start from fresh practice data each run.
//   npm i --no-save playwright-core@1
//   CHROME=/usr/bin/google-chrome OUT=/tmp/replies-shots node apps/web/scripts/replies-demo.mjs
// Step 8 stops the Own Your Email practice copy to show an outage, then starts it again from EMAIL_REPO.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
const OUT = process.env.OUT ?? '/tmp/replies-shots';
mkdirSync(OUT, { recursive: true });
const EMAIL_REPO = process.env.EMAIL_REPO ?? '../ownyouremail';
const POST = 'http://localhost:3111', EMAIL = 'http://localhost:4455';
const W = '00000000-0000-4000-8000-000100000004';
const step = process.argv[2] ?? 'all';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: (process.env.CHROME_ARGS ?? '').split(' ').filter(Boolean) });
const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const shot = async (page, name, full = true) => { await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full }); console.log('saved', name); };
const log = (...a) => console.log(...a);
const ep = await desk.newPage();
ep.on('pageerror', (e) => log('email page error', e.message));

async function emailLogin(page) {
  await page.goto(EMAIL + '/');
  await page.getByLabel('Email').fill('practice-owner@example.test');
  await page.getByLabel('Password').fill('practice-only-password');
  await page.locator('button[type=submit]').click();
  await page.waitForTimeout(800);
}
async function emailApi(page, path) {
  return page.evaluate(async (p) => (await fetch(p)).json(), path);
}

await emailLogin(ep);
await ep.goto(EMAIL + '/#/b/1/replies'); await ep.waitForTimeout(800);
await shot(ep, '01-email-replies-start');
if (step === 'look') { await browser.close(); process.exit(0); }

// ---- 1. Pair: code in Own Your Email, paste in Own Your Post, confirm the brand ----
await ep.getByRole('button', { name: 'Connect Own Your Post' }).click(); await ep.waitForTimeout(400);
await shot(ep, '02-email-connect-dialog', false);
await ep.getByRole('button', { name: 'Make a connection code' }).click(); await ep.waitForTimeout(600);
const code = (await ep.locator('[aria-label="Connection code"]').textContent()).trim();
await shot(ep, '03-email-connection-code', false);
await ep.getByRole('button', { name: 'Done' }).click();

const pp = await desk.newPage();
pp.on('pageerror', (e) => log('post page error', e.message));
await pp.goto(`${POST}/w/${W}/settings/replies`);
await shot(pp, '04-post-connect-start');
await pp.getByLabel('Connection code').fill(code);
await pp.getByRole('button', { name: 'Continue' }).click(); await pp.waitForURL(/notice=check|problem=/);
await shot(pp, '05-post-connect-check-brand');
await pp.getByRole('button', { name: 'Yes, connect' }).click(); await pp.waitForURL(/notice=connected|problem=/);
await shot(pp, '06-post-connected');
if (step === 'pair') { await browser.close(); process.exit(0); }

// ---- 2. Compose: Instagram post with an offer ----
pp.on('console', (m) => { if (m.type() === 'error') log('post console error:', m.text().slice(0, 300)); });
await pp.goto(`${POST}/w/${W}/posts/new`); await pp.waitForTimeout(1500);
const ig = pp.getByRole('group', { name: 'Accounts to post to' }).locator('label', { hasText: /instagram/i }).locator('input');
if (!(await ig.isChecked())) await ig.check();
await pp.getByRole('button', { name: 'Pick from the library' }).click();
await pp.locator('ul.lib-pick button').first().click();
await pp.getByRole('button', { name: /^Add 1 photo$/ }).click();
await pp.waitForTimeout(500);
const consent = pp.getByLabel(/No child appears/);
if (await consent.count()) await consent.check();
await pp.locator('#caption').fill("This week's cookie menu is here. Brown butter chocolate chip is back.");
await pp.getByLabel('Add an offer people get when they comment').check();
await pp.getByLabel('Title').fill("This week's cookie menu");
await pp.getByLabel(/What the page says/).fill('Brown butter chocolate chip\nOatmeal raisin\nLemon sugar\nPickup Saturday 9 to noon at the shop');
await pp.getByLabel('What people agree to').fill("Email me Jack's Cookies pickup dates and new flavors.");
await pp.getByRole('button', { name: 'Add this line to the caption' }).click();
await pp.getByLabel(/Try a comment/).fill('Menu!! 🍪');
await pp.waitForTimeout(300);
await shot(pp, '07-composer-offer-desktop');
await pp.getByLabel(/Try a comment/).fill('menu please');
await pp.locator('summary', { hasText: 'Preview the page' }).click();
await pp.waitForTimeout(300);
await shot(pp, '08-composer-preview-desktop');
await pp.getByRole('button', { name: /^Schedule$|Send for approval/ }).click();
await pp.waitForTimeout(4000);
if (!/\/posts\/[0-9a-f-]{36}\?/.test(pp.url())) log('NOT SAVED:', await pp.locator('[role=alert]').first().innerText());
await pp.waitForURL(/\/posts\/[0-9a-f-]{36}\?/, { timeout: 30000 });
log('after save:', pp.url());
await pp.waitForTimeout(800);
await shot(pp, '09-post-offer-ready-desktop');
const offerUrl = (await pp.locator('[aria-label="Offer link"]').textContent()).trim();
log('offer url', offerUrl);
if (step === 'compose') { await browser.close(); process.exit(0); }

// ---- 3. Public offer page on a phone, two sign-ups, confirmation from the Outbox ----
const ph = await phone.newPage();
ph.on('pageerror', (e) => log('offer page error', e.message));
await ph.goto(offerUrl + '?preview=1'); await shot(ph, '10-offer-preview-phone');
await ph.goto(offerUrl); await shot(ph, '11-offer-page-phone');
async function signUp(email) {
  await ph.goto(offerUrl);
  await ph.locator('input[type=email]').fill(email);
  await ph.locator('input[type=checkbox]').first().check();
  await ph.locator('form button[type=submit], form button').last().click();
  await ph.waitForLoadState('load'); await ph.waitForTimeout(500);
}
await signUp('casey.new@example.com'); await shot(ph, '12-offer-check-your-email-phone');
await signUp('ava.alder@example.com');
await ep.waitForTimeout(2500); // the Email worker writes the confirmation emails to the Outbox (test mode: not sent)
const msgs = (await emailApi(ep, '/api/admin/b/1/messages?kind=confirm')).rows ?? [];
log('outbox confirm messages:', msgs.map((m) => `${m.to_email} ${m.status}`).join(', '));
for (const m of msgs) {
  const full = await emailApi(ep, `/api/admin/b/1/messages/${m.id}`);
  const link = /https?:\/\/[^"'\s<>]*\/rc\/[A-Za-z0-9_-]+/.exec(full.message.html || full.message.text || '')?.[0];
  if (!link) { log('no link in', m.to_email); continue; }
  await ph.goto(link); await ph.waitForTimeout(300);
  if (m.to_email.startsWith('casey')) await shot(ph, '13-confirm-page-phone');
  const btn = ph.locator('form button');
  if (await btn.count()) { await btn.first().click(); await ph.waitForLoadState('load'); }
  if (m.to_email.startsWith('casey')) await shot(ph, '14-confirmed-phone');
}

// ---- 4. Report on the post, desktop and phone ----
const postUrl = pp.url().split('?')[0];
await pp.goto(postUrl); await pp.getByRole('button', { name: 'Refresh' }).click(); await pp.waitForURL(/replies_/);
await pp.locator('#replies').scrollIntoViewIfNeeded(); await shot(pp, '15-post-report-desktop', false);
await pp.locator('#replies').screenshot({ path: `${OUT}/15b-post-report-card.png` });
const pph = await phone.newPage();
await pph.goto(postUrl + '#replies'); await pph.waitForTimeout(800); await pph.locator('#replies').scrollIntoViewIfNeeded();
await shot(pph, '16-post-report-phone', false);
await ep.goto(EMAIL + '/#/b/1/replies'); await ep.waitForTimeout(800); await shot(ep, '17-email-replies-offers');

// ---- 5. Pause ----
await pp.getByRole('button', { name: 'Pause sign-ups' }).click(); await pp.waitForURL(/replies_notice=paused|replies_problem/);
await pp.locator('#replies').screenshot({ path: `${OUT}/18-post-paused-card.png` });
await ph.goto(offerUrl); await shot(ph, '19-offer-paused-phone');
await pp.getByRole('button', { name: 'Resume' }).click(); await pp.waitForURL(/replies_notice=active|replies_problem/);

// ---- 6. Calendar marker ----
await pp.goto(`${POST}/w/${W}/posts`); await pp.waitForTimeout(800); await shot(pp, '20-calendar-offer-mark', false);

// ---- 7. Composer on a phone ----
await pph.goto(`${POST}/w/${W}/posts/new`); await pph.waitForTimeout(1200);
const ig2 = pph.getByRole('group', { name: 'Accounts to post to' }).locator('label', { hasText: /instagram/i }).locator('input');
if (!(await ig2.isChecked())) await ig2.check();
await pph.locator('#caption').fill('Comment MENU for this week’s list.');
await pph.getByLabel('Add an offer people get when they comment').check();
await pph.getByLabel('Title').fill("This week's cookie menu");
await pph.getByLabel(/Try a comment/).fill('MENU 🍪');
await pph.locator('#replies-panel-title').scrollIntoViewIfNeeded(); await shot(pph, '21-composer-offer-phone', false);
if (step === 'report') { await browser.close(); process.exit(0); }

// ---- 7b. A second offer with different results, and what stays untouched ----
const lastWeek = `${POST}/w/${W}/posts/00000000-0000-4000-8000-000400000023`;
await pp.goto(lastWeek + '#replies'); await pp.waitForTimeout(800);
await pp.locator('#replies summary', { hasText: 'Add an offer' }).click();
await pp.getByLabel('Title').fill('Catering guide');
await pp.getByLabel(/What the page says/).fill('Boxes of 24, 48 or 96. Order two days ahead.');
await pp.getByLabel('What people agree to').fill("Email me Jack's Cookies catering news.");
await pp.getByRole('button', { name: 'Save and get the link' }).click(); await pp.waitForURL(/replies_/);
const secondUrl = (await pp.locator('[aria-label="Offer link"]').textContent()).trim();
if (secondUrl === offerUrl) throw new Error('second offer reused the first link');
await ph.goto(secondUrl);
await ph.locator('input[type=email]').fill('dana.waits@example.com');
await ph.locator('input[type=checkbox]').first().check();
await ph.locator('form button').last().click(); await ph.waitForLoadState('load');
await pp.goto(lastWeek); await pp.getByRole('button', { name: 'Refresh' }).click(); await pp.waitForURL(/replies_/);
await pp.locator('#replies').screenshot({ path: `${OUT}/23-second-offer-card.png` }); log('saved 23-second-offer-card');
const second = await pp.locator('#replies .stats strong').allTextContents();
log('second offer totals (new, already, waiting, still):', second.join(', '));
if (second.join(',') !== '0,0,1,0') throw new Error('second offer should show 0 new, 0 already, 1 waiting');
await pp.goto(postUrl); await pp.locator('#replies summary', { hasText: 'Recent offers' }).click();
await pp.locator('#replies').screenshot({ path: `${OUT}/24-recent-offers-compared.png` }); log('saved 24-recent-offers-compared');
const first = await pp.locator('#replies .stats strong').allTextContents();
if (first.join(',') !== '1,1,0,1') throw new Error(`first offer changed: ${first.join(',')}`);
// An ordinary post with no Instagram destination: no Replies card at all.
await pp.goto(`${POST}/w/00000000-0000-4000-8000-000100000002/posts/00000000-0000-4000-8000-000400000019`);
if (await pp.locator('#replies').count()) throw new Error('a post with no Instagram destination shows Replies');
// Another business (Pine Hill Pottery) is not connected: its Instagram post only offers to connect, and has no offer.
await pp.goto(`${POST}/w/00000000-0000-4000-8000-000100000001/posts/00000000-0000-4000-8000-000400000006#replies`);
const pine = await pp.locator('#replies').innerText();
if (!/Connect Own Your Email/.test(pine) || /Offer link|New confirmed/.test(pine)) throw new Error('Pine Hill Pottery shows Jack\'s offer data');
await pp.locator('#replies').screenshot({ path: `${OUT}/25-other-business-untouched.png` }); log('saved 25-other-business-untouched');
log('checks: ordinary post has no Replies card; Pine Hill Pottery untouched; first offer still 1 new, 1 already');

// ---- 8. Failure: Own Your Email is down ----
const { execSync } = await import('node:child_process');
execSync('pkill -f "tools/replies-practic[e].js"; sleep 1');
await pp.goto(postUrl); await pp.getByRole('button', { name: 'Refresh' }).click(); await pp.waitForURL(/replies_/, { timeout: 60000 });
await pp.locator('#replies').screenshot({ path: `${OUT}/22-post-email-down-card.png` }); log('saved 22');
await ph.goto(`${POST}/w/${W}/settings/replies`).catch(() => {});
execSync(`cd ${EMAIL_REPO} && (nohup node tools/replies-practice.js > /tmp/email-practice.log 2>&1 &) ; sleep 3`);
await pp.goto(postUrl); await pp.getByRole('button', { name: 'Refresh' }).click(); await pp.waitForURL(/replies_/);
log('after restart:', decodeURIComponent(pp.url().split('?')[1]));
await browser.close();
