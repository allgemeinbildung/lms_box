// Browser test of the student page (index.html) against the EMULATORS.
// Run: npm run test:e2e:student
//   (= emulators:exec --only auth,firestore; this file seeds, serves app/ itself and drives the installed Chrome)
//
// Needs internet for the two CDNs the page loads (gstatic Firebase SDK, Quill). Every other
// outside request is blocked and fails the run - the page must talk to the emulators only.
// Fictional people and texts only.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { publicCopy } from '../scripts/public-assignment.mjs';

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/;
for (const name of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
    if (!LOCAL.test(process.env[name] || '')) {
        console.error(`Refusing to run: ${name} does not point at a local emulator. Run through: npm run test:e2e:student`);
        process.exit(1);
    }
}

// Seed (fictional accounts, one assignment). The script carries its own emulator guard.
await import('../scripts/seed-emulator.mjs');
const adminApp = getApps()[0];
const auth = getAuth(adminApp);
const box = getFirestore(adminApp, 'lmsbox');
const roster = getFirestore(adminApp);

const PASSWORD = process.env.SEED_PASSWORD || 'lmsbox-test-1234';   // emulator only, same default as the seed
const LOGIN_URL = 'https://allgemeinbildung.web.app/login';
const enc = encodeURIComponent;
const A1 = '0.1 Testauftrag Müller';
const A1_SUB = 'A. Grundsätze der Übung';
const A3 = '0.2 E2E Drei Teile «Übung»';
const A3_SUBS = ['A. Erster Teil', 'B. Zweiter Teil (v1.2)', 'C. Dritter Teil – Übersicht'];
const draftId = (uid, a, s) => `${uid}__${enc(a)}__${enc(s)}`;


// ---- fixture: one sub-assignment with two questions, shown in two frames (?q=) ----------------
const AQ = '0.3 E2E Fragen einzeln';
const SQ = 'A. Zwei Fragen';
const aq = {
    assignmentId: AQ, assignmentTitle: 'Fragen einzeln (E2E)', formativ: false, solution_keys: [],
    subAssignments: { [SQ]: { type: 'quill', questions: [
        { id: 'qa', text: 'Erste Frage: Was fällt Ihnen auf?' }, { id: 'qb', text: 'Zweite Frage: Was folgt daraus?' }] } },
};
await box.doc(`assignments/${enc(AQ)}`).set(aq);
await box.doc(`publicAssignments/${enc(AQ)}`).set(publicCopy(aq));
try { await auth.deleteUser('e2e-qfilter'); } catch { /* not there */ }
await auth.createUser({ uid: 'e2e-qfilter', email: 'q.filter@lernende.bbw.ch', password: PASSWORD, displayName: 'Quirin Filter' });
await roster.doc('students/e2e-qfilter').set({ name: 'Quirin Filter', username: 'q.filter', bbwEmail: 'q.filter@lernende.bbw.ch', classId: 'TestB', classIds: ['TestB'], mustSetPassword: false, active: true });
for (const d of (await box.collection('drafts').get()).docs) await d.ref.delete();

// ---- static server for app/ (both names: localhost = host page, 127.0.0.1 = the iframes) ---

const APP = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
let hostPage = '';
const handler = async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/__host.html') {
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
        res.end(hostPage);
        return;
    }
    const file = normalize(join(APP, path));
    if (!file.startsWith(APP + sep) || !/^\/(index\.html|js\/[\w.-]+\.js|css\/[\w.-]+\.css)$/.test(path)) {
        res.writeHead(404); res.end(); return;
    }
    try {
        const body = await readFile(file);
        res.writeHead(200, { 'Content-Type': MIME[extname(file)], 'Cache-Control': 'no-store' });
        res.end(body);
    } catch { res.writeHead(404); res.end(); }
};
const listen = (host, port) => new Promise((resolve, reject) => {
    const s = http.createServer(handler);
    s.once('error', reject);
    s.listen(port, host, () => resolve(s));
});
const servers = [await listen('127.0.0.1', 0)];
const PORT = servers[0].address().port;
try { servers.push(await listen('::1', PORT)); } catch { /* localhost resolves to 127.0.0.1 then */ }

const pageUrl = (a, s, extra = '') => `http://127.0.0.1:${PORT}/index.html?assignmentId=${enc(a)}&subId=${enc(s)}${extra}`;
// ---- helpers ---------------------------------------------------------------------------

const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', 'www.gstatic.com', 'cdn.quilljs.com']);
const blocked = [];
const browserLog = [];

async function newContext(browser) {
    const context = await browser.newContext();
    context.setDefaultTimeout(20000);
    await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (!/^https?:$/.test(url.protocol) || ALLOWED_HOSTS.has(url.host.replace(/:\d+$/, ''))) return route.continue();
        blocked.push(route.request().url());
        return route.abort();
    });
    context.on('page', (page) => {
        page.on('pageerror', (e) => browserLog.push(`pageerror: ${e.message}`));
        page.on('console', (m) => { if (m.type() === 'error') browserLog.push(`console: ${m.text()}`); });
    });
    return context;
}

/** Signs in; a guest page first opens the dialog through its banner. */
async function login(scope, username, password = PASSWORD) {
    if (await scope.locator('#auth-dialog').count() === 0) await scope.locator('#guest-login').click();
    await scope.locator('#auth-username').fill(username);
    await scope.locator('#auth-password').fill(password);
    await scope.locator('#auth-login-btn').click();
}
const editor = (scope, n = 0) => scope.locator('.ql-editor').nth(n);
async function typeInto(page, scope, n, text) {
    await editor(scope, n).click();
    await page.keyboard.type(text);
}
const saved = (scope) => scope.locator('#save-status[data-state="cloud"]').waitFor();
const state = (scope, s, timeout = 20000) => scope.locator(`#save-status[data-state="${s}"]`).waitFor({ timeout });
/** Types at the very end of the editor's text. */
async function appendTo(page, scope, text) {
    await editor(scope).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(text);
}
const shows = (frameOrPage, text, timeout = 20000) =>
    frameOrPage.waitForFunction((t) => document.querySelector('.ql-editor')?.innerText.includes(t), text, { timeout, polling: 100 });   // not rAF: an iframe that is not painted gets no frames
/**
 * Makes every draft write fail as it does without a connection (Firestore Lite: the commit
 * request). Reads keep working. Returns the function that lets writes through again.
 */
async function blockWrites(context) {
    const isCommit = (url) => url.pathname.endsWith(':commit');
    const abort = (route) => route.abort('internetdisconnected');
    await context.route(isCommit, abort);
    return () => context.unroute(isCommit, abort);
}
/** Host page with the three iframes of A3, signed in, one saved text per frame. */
async function threeFrames(context, username, texts) {
    const host = await context.newPage();
    await host.goto(`http://localhost:${PORT}/__host.html`);
    const frames = [0, 1, 2].map((i) => host.frameLocator(`iframe[name="f${i}"]`));
    for (const f of frames) await f.locator('#guest-banner').waitFor();
    await login(frames[0], username);
    for (const f of frames) await f.locator('#auth-user').waitFor();
    for (const [i, f] of frames.entries()) await typeInto(host, f, 0, texts[i]);
    for (const f of frames) await saved(f);
    return { host, frames };
}


const hostFor = (...qs) => `<!doctype html><html lang="de"><meta charset="utf-8"><body>${qs.map((q, i) =>
    `<iframe name="f${i}" src="${pageUrl(AQ, SQ, `&q=${q}`)}" width="100%" height="320"></iframe>`).join('')}</body></html>`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
const step = async (name, fn) => { await fn(); results.push(name); console.log('PASS', name); };
try {
    const context = await newContext(browser);
    hostPage = hostFor('qa', 'qb');
    const host = await context.newPage();
    await host.goto(`http://localhost:${PORT}/__host.html`);
    const f = [0, 1].map((i) => host.frameLocator(`iframe[name="f${i}"]`));

    await step('each frame shows only its own question, no title, no numbering', async () => {
        for (const x of f) await x.locator('.ql-editor').first().waitFor();
        assert.equal(await f[0].locator('.ql-editor').count(), 1);
        assert.equal(await f[1].locator('.ql-editor').count(), 1);
        assert.match(await f[0].locator('#content-renderer').innerText(), /Erste Frage/);
        assert.doesNotMatch(await f[0].locator('#content-renderer').innerText(), /Zweite Frage/);
        assert.match(await f[1].locator('#content-renderer').innerText(), /Zweite Frage/);
        assert.equal(await f[0].locator('#assignment-header').isVisible(), false);
    });

    await step('answers of both frames reach the server without overwriting each other', async () => {
        await login(f[0], 'q.filter');
        for (const x of f) await x.locator('#auth-user').waitFor();
        await typeInto(host, f[0], 0, 'Antwort A zuerst');
        await saved(f[0]);
        await typeInto(host, f[1], 0, 'Antwort B danach');
        await saved(f[1]);
        await typeInto(host, f[0], 0, ' und mehr zu A');   // A saves again after B: must keep B
        await state(f[0], 'cloud');
        const doc = (await box.doc(`drafts/${draftId('e2e-qfilter', AQ, SQ)}`).get()).data();
        const by = Object.fromEntries(doc.answers.map((a) => [a.questionId, a.answer]));
        assert.match(by.qa, /Antwort A zuerst.*und mehr zu A/);
        assert.match(by.qb, /Antwort B danach/);
        assert.equal(doc.questions.length, 2, 'the question list of the draft stays complete');
    });

    await step('after a reload each frame shows its saved answer', async () => {
        await host.reload();
        for (const x of f) await x.locator('#auth-user').waitFor();
        await host.frameLocator('iframe[name="f0"]').locator('.ql-editor').first().waitFor();
        await shows(host.frame({ name: 'f0' }), 'Antwort A zuerst');
        await shows(host.frame({ name: 'f1' }), 'Antwort B danach');
    });

    await step('the plain page (no ?q=) shows both questions and both answers', async () => {
        const page = await context.newPage();
        await page.goto(pageUrl(AQ, SQ));
        await page.locator('.ql-editor').nth(1).waitFor();
        assert.equal(await page.locator('.ql-editor').count(), 2);
        await shows(page, 'Antwort A zuerst');
        assert.match(await page.locator('.ql-editor').nth(1).innerText(), /Antwort B danach/);
    });

    await step('an unknown ?q= gives a message', async () => {
        const page = await context.newPage();
        await page.goto(pageUrl(AQ, SQ, '&q=gibtsnicht'));
        await page.locator('#content-renderer').getByText('nicht gefunden').waitFor();
    });
    assert.deepEqual(blocked, [], 'no outside requests');
    console.log(`${results.length} PASS, 0 FAIL`);
} catch (e) {
    console.error('FAIL', e.message);
    console.error(browserLog.slice(0, 10).join(' | '));
    process.exitCode = 1;
} finally {
    await browser.close();
    servers.forEach((s) => s.close());
}
