// Drives the website in Microsoft Edge at phone size, with a fake cloud behind it. Screenshots go to SHOTS if it is set.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { respond } from '../tools/serve.js';

// The browser gets the files straight from tools/serve.js, without a network connection that could fail.
const site = 'http://127.0.0.1:8080/';
const browser = await chromium.launch({ channel: 'msedge' });
after(async () => { await browser.close(); });
const shots = process.env.SHOTS;
const people = JSON.parse(fs.readFileSync('www/data/family.json', 'utf8')).map((p) => ({ name_en: null, mother_name: null, notes: null, ...p }));
let d3;
const loadD3 = async () => (d3 ??= await (await fetch('https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js')).text());

async function open(path = 'tree.html', { lang = 'en', width = 390, signedIn = false, aws = true } = {}) {
  await loadD3();
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [], sent = [];
  let rows = structuredClone(people);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
  await page.route('**/*', (r) => r.fulfill({ status: 200, contentType: 'text/css', headers: cors, body: '' }));
  await page.route(`${site}**`, async (r) => r.fulfill(await respond(r.request().url())));
  if (aws) await page.route('**/js/aws.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "window.FARAH_AWS = { region: 'eu-central-1', clientId: 'x' };" }));
  await page.route('https://cdn.jsdelivr.net/**', (r) => r.fulfill({ contentType: 'text/javascript', body: d3 }));
  await page.route('https://api.github.com/**', (r) => r.fulfill({ headers: cors, json: [
    { type: 'file', name: '01.jpg', path: 'assets/photos/01.jpg', download_url: 'https://raw.githubusercontent.com/farahz/FarahFamilyTree/main/assets/photos/01.jpg' },
    { type: 'file', name: '01.txt', path: 'assets/photos/01.txt', download_url: 'https://raw.githubusercontent.com/farahz/FarahFamilyTree/main/assets/photos/01.txt' }] }));
  await page.route('https://raw.githubusercontent.com/**', (r) => r.fulfill(r.request().url().endsWith('.txt')
    ? { headers: cors, contentType: 'text/plain', body: 'The wedding\n\nIn 1965.' } : { path: 'www/assets/farah-family.jpg', contentType: 'image/jpeg' }));
  await page.route('https://cognito-idp.*/**', (r) => {
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 200, headers: cors });
    const action = r.request().headers()['x-amz-target'].split('.')[1], body = r.request().postDataJSON(), a = body.AuthParameters;
    sent.push([action, body]);
    if (a?.PASSWORD === 'wrong' || a?.REFRESH_TOKEN === 'old') return r.fulfill({ status: 400, headers: cors, json: { __type: 'NotAuthorizedException' } });
    if (a?.PASSWORD === 'temporary') return r.fulfill({ headers: cors, json: { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 's', ChallengeParameters: { USER_ID_FOR_SRP: 'u' } } });
    r.fulfill({ headers: cors, json: { AuthenticationResult: { AccessToken: 'a', RefreshToken: 'r', ExpiresIn: 3600 } } });
  });
  await page.route('**/api/trees/**', (r) => {
    const q = r.request(), m = q.method(), id = Number(q.url().split('/people/')[1]), body = q.postDataJSON();
    sent.push([m, id || null, body, q.headers().authorization]);
    if (m === 'POST') { const p = { ...people[0], notes: null, ...body, id: 900 }; rows.push(p); return r.fulfill({ json: p }); }
    if (m === 'PATCH') { const p = rows.find((x) => x.id === id); Object.assign(p, body); return r.fulfill({ json: p }); }
    if (m === 'DELETE') { rows = rows.filter((x) => x.id !== id); return r.fulfill({ json: {} }); }
    r.fulfill({ json: rows });
  });
  await page.addInitScript(([l, s]) => { localStorage.setItem('farah-lang', l); if (s && !sessionStorage.getItem('once')) { sessionStorage.setItem('once', 1); localStorage.setItem('farah-login', JSON.stringify({ email: 'me@example.com', refresh: s })); } }, [lang, signedIn === true ? 'r' : signedIn]);
  await page.goto(site + path);
  await page.waitForSelector(path.startsWith('tree') ? '#tree-canvas svg' : '#branches a');
  const shot = async (name) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: `${shots}/tree-${lang}-${name}.png` }); } };
  return { page, sent, errors, shot, done: async () => { assert.deepEqual(errors, []); await ctx.close(); } };
}

test('the home page shows the family and the photos from GitHub', async () => {
  const { page, shot, done } = await open('index.html');
  assert.equal(await page.textContent('[data-stat=persons]'), '480');
  await page.waitForSelector('.slide.active');
  assert.match(await page.textContent('.about-figure figcaption'), /The wedding/);
  assert.ok(await page.$eval('.slide', (i) => i.decode().then(() => i.naturalWidth > 0)));
  assert.equal(await page.$('.demo-banner'), null);
  await shot('home');
  await done();
});

test('every text exists in both languages', async () => {
  const src = fs.readFileSync('www/js/i18n.js', 'utf8'), at = src.indexOf('\n    en: {');
  const keys = [src.slice(src.indexOf('\n    ar: {'), at), src.slice(at, src.indexOf('\n    },', at))].map((s) => [...s.matchAll(/^ {6}(\w+):/gm)].map((m) => m[1]).sort());
  assert.ok(keys[0].length > 80);
  assert.deepEqual(keys[0], keys[1]);
});

for (const [lang, width] of [['en', 390], ['ar', 320]]) {
  test(`first sign-in, ${lang}: temporary password, own password, signed in`, async () => {
    const { page, sent, shot, errors } = await open('tree.html', { lang, width });
    await page.click('#login-btn');
    await page.fill('#login-email', 'me@example.com');
    await page.fill('#login-password', 'wrong');
    await page.click('#login-form [type=submit]');
    await page.waitForFunction(() => document.querySelector('#login-error').textContent);
    await shot('login');
    await page.fill('#login-password', 'temporary');
    await page.click('[data-eye]');
    assert.equal(await page.getAttribute('#login-password', 'type'), 'text');
    await page.click('#login-form [type=submit]');
    await page.fill('#login-new', 'my own password');
    await shot('new-password');
    await page.click('#login-form [type=submit]');
    await page.waitForSelector('#logout-btn');
    assert.equal(sent.find(([a]) => a === 'RespondToAuthChallenge')[1].ChallengeResponses.USERNAME, 'u');
    assert.equal(await page.$('#login-modal.open'), null);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.click('#logout-btn');
    await page.waitForSelector('#login-btn');
    assert.equal(await page.evaluate(() => localStorage.getItem('farah-login')), null);
    assert.deepEqual(errors.filter((e) => !/status of 400/.test(e)), []);
    await page.context().close();
  });
}

test('forgot password', async () => {
  const { page, sent, shot, done } = await open('tree.html', { lang: 'ar', width: 320 });
  await page.click('#login-btn');
  await page.fill('#login-email', 'me@example.com');
  await page.click('#login-link');
  assert.equal(await page.inputValue('#login-email'), 'me@example.com');
  await page.click('#login-form [type=submit]');
  await page.fill('#login-code', ' 123456 ');
  await page.fill('#login-new', 'my own password');
  await shot('code');
  await page.click('#login-form [type=submit]');
  await page.waitForSelector('#logout-btn');
  assert.equal(sent.find(([a]) => a === 'ConfirmForgotPassword')[1].ConfirmationCode, '123456');
  await done();
});

test('add, edit and delete a person', async () => {
  const leaf = people.find((p) => !people.some((c) => c.father_id === p.id));
  const { page, sent, shot, done } = await open(`tree.html?id=${leaf.id}`, { signedIn: true });
  page.on('dialog', (d) => d.accept());
  await page.click('[data-action=add]');
  await page.fill('#f-name', 'زهير');
  await page.fill('#f-name-alt', 'Zuhier');
  await page.click('#person-form [type=submit]');
  await page.waitForFunction(() => document.querySelector('.panel h2')?.textContent === 'Zuhier');
  await shot('added');
  const post = sent.find(([m]) => m === 'POST');
  assert.equal(post[2].father_id, leaf.id);
  assert.equal(post[3], 'Bearer a');
  await page.click('[data-action=edit]');
  await page.fill('#f-notes', 'Line 1\nLine 2');
  await page.click('#person-form [type=submit]');
  await page.waitForSelector('.panel .notes');
  assert.equal(await page.$eval('.panel .notes', (e) => getComputedStyle(e).whiteSpaceCollapse || getComputedStyle(e).whiteSpace), 'preserve-breaks');
  await page.click('[data-action=delete]');
  await page.waitForFunction((n) => !document.querySelector('.panel h2')?.textContent.includes(n), 'Zuhier');
  assert.deepEqual(sent.filter(([m]) => ['PATCH', 'DELETE'].includes(m)).map(([m, id]) => [m, id]), [['PATCH', 900], ['DELETE', 900]]);
  await done();
});

test('an expired login asks to sign in again', async () => {
  const { page } = await open('tree.html?id=1', { signedIn: 'old' });
  await page.click('[data-action=edit]');
  await page.click('#person-form [type=submit]');
  await page.waitForFunction(() => /signed out/.test(document.querySelector('#person-error').textContent));
  await page.waitForSelector('#login-btn', { state: 'attached' });
  await page.context().close();
});

test('without AWS settings it is a read-only demo', async () => {
  const { page, sent, done } = await open('tree.html?tree=799', { aws: false });
  assert.ok(await page.$('.demo-banner'));
  assert.deepEqual(sent, []);
  await done();
});

test('the page runs under the live security policy', async () => {
  const { page, errors } = await open('index.html');
  await page.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.hacked = 1'; document.head.append(s); });
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  assert.ok(errors.some((e) => /Content Security Policy/.test(e)));
  assert.equal((await respond(`${site}..%2fpackage.json`)).status, 404);
  await page.context().close();
});
