// Browser test of the student page with a released SUMMATIVE assessment (0-5) against the EMULATORS.
// Run: npm run test:e2e:bewertung
//   (= emulators:exec --only auth,firestore; this file seeds, serves app/ itself and drives the installed Chrome)
//
// CONTRACT.md, «Release of a 0–5 entry»: badge colours (2/3/4/5 and old format), completeness and
// correctness, the overall value in every frame of a page, the lock with «Bewertet am …», unlock
// after the release is withdrawn, and that the lock neither changes nor saves the draft.
// The released documents are written here as the dashboard writes them (e2e-dashboard.mjs checks
// that the dashboard really writes them so). Fictional people and texts only.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { publicCopy } from '../scripts/public-assignment.mjs';

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/;
for (const name of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
    if (!LOCAL.test(process.env[name] || '')) {
        console.error(`Refusing to run: ${name} does not point at a local emulator. Run through: npm run test:e2e:bewertung`);
        process.exit(1);
    }
}

await import('../scripts/seed-emulator.mjs');   // carries its own emulator guard
const adminApp = getApps()[0];
const auth = getAuth(adminApp);
const box = getFirestore(adminApp, 'lmsbox');
const roster = getFirestore(adminApp);

const PASSWORD = process.env.SEED_PASSWORD || 'lmsbox-test-1234';
const enc = encodeURIComponent;
const UID = 'e2e-kim';
const USER = 'kim.wert';

// ---- fixtures -------------------------------------------------------------------------------

const A = '0.3 E2E Bewertung «Skala»';
const SUBS = ['A. Farben und Werte', 'B. Zweiter Teil (v1.2)', 'C. Ohne Rückmeldung'];
const ALT = '0.4 E2E Altformat';
const ALT_SUB = 'A. Alte Punkte';
const assignment = {
    assignmentId: A, assignmentTitle: 'Bewertung 0–5 (E2E)', formativ: false, solution_keys: [],
    subAssignments: {
        [SUBS[0]]: { type: 'quill', questions: ['q1', 'q2', 'q3', 'q4'].map((id, i) => ({ id, text: `Farbfrage ${i + 1}` })) },
        [SUBS[1]]: { type: 'quill', questions: [{ id: 'q1', text: 'Frage im zweiten Teil' }] },
        [SUBS[2]]: { type: 'quill', questions: [{ id: 'q1', text: 'Frage ohne Rückmeldung' }] },
    },
};
const altAssignment = {
    assignmentId: ALT, assignmentTitle: 'Altformat (E2E)', formativ: false, solution_keys: [],
    subAssignments: { [ALT_SUB]: { type: 'quill', questions: ['q1', 'q2', 'q3'].map((id) => ({ id, text: `Altfrage ${id}` })) } },
};
for (const a of [assignment, altAssignment]) {
    await box.doc(`assignments/${enc(a.assignmentId)}`).set(a);
    await box.doc(`publicAssignments/${enc(a.assignmentId)}`).set(publicCopy(a));
}
try { await auth.deleteUser(UID); } catch { /* not there */ }
await auth.createUser({ uid: UID, email: `${USER}@lernende.bbw.ch`, password: PASSWORD, displayName: 'Kim Wert' });
await roster.doc(`students/${UID}`).set({ name: 'Kim Wert', username: USER, bbwEmail: `${USER}@lernende.bbw.ch`, classId: 'TestB', classIds: ['TestB'], mustSetPassword: false, active: true });

const draftId = (a, s) => `${UID}__${enc(a)}__${enc(s)}`;
const pairId = (a) => `${UID}__${enc(a)}`;
const TEXT = (s, q) => `Kims Antwort ${s.slice(0, 1)}-${q} 5150`;
async function seedDraft(a, s, qids) {
    await box.doc(`drafts/${draftId(a, s)}`).set({
        uid: UID, classId: 'TestB', assignmentId: a, subId: s, title: s, type: 'quill',
        questions: qids.map((id) => ({ id, text: id })),
        answers: qids.map((q) => ({ questionId: q, answer: `<p>${TEXT(s, q)}</p>` })),
        updatedAt: FieldValue.serverTimestamp(),
    });
}
await seedDraft(A, SUBS[0], ['q1', 'q2', 'q3', 'q4']);
await seedDraft(A, SUBS[1], ['q1']);
await seedDraft(A, SUBS[2], ['q1']);
await seedDraft(ALT, ALT_SUB, ['q1', 'q2', 'q3']);

// As the dashboard writes it (api.js publishFeedback): 0-5, points released.
const r5 = (s, q, v, k, score) => ({
    question_id: `${s}_${q}`, question_text: q, skala: 5, score, completeness_score: v, correctness_score: k,
    concise_feedback: score === 5 ? '✔️ vollständig' : `◐ teilweise – es fehlt Element ${q}`,
    detailed_feedback: `Summativ zu ${q}.`,
});
const RELEASED_5 = {
    uid: UID, assignmentId: A, date_str: '05.11.2026 10:15', skala: 5,
    releaseSettings: { kurzbericht: true, ausfuehrlich: true, punkte: true, loesung: false },
    // 2·(2+3+4+5+3+0) + (3+3+4+5+5+0) = 34 + 20 = 54 over 6 questions: 54/18 = 3.0 -> 60 %
    gesamt: { wert: 3, prozent: 60, fragen: 6, skala: 5 },
    results: [
        r5(SUBS[0], 'q1', 2, 3, 2), r5(SUBS[0], 'q2', 3, 3, 3), r5(SUBS[0], 'q3', 4, 4, 4), r5(SUBS[0], 'q4', 5, 5, 5),
        r5(SUBS[1], 'q1', 3, 5, 4),
        // SUBS[2] was not answered when assessed: left out of the release, counted with 0 in `gesamt`
    ],
    publishedAt: Timestamp.fromDate(new Date('2026-11-05T12:00:00Z')),
};
const RELEASED_ALT = {
    uid: UID, assignmentId: ALT, date_str: '13.10.2026',
    releaseSettings: { kurzbericht: true, ausfuehrlich: false, punkte: true, loesung: false },
    gesamt: { wert: 4, prozent: 80, fragen: 3, skala: 5 },   // must be ignored: no `skala` on the document
    results: [1, 2, 3].map((score, i) => ({ question_id: `${ALT_SUB}_q${i + 1}`, question_text: 'x', score, concise_feedback: `Alt ${score}` })),
    publishedAt: Timestamp.now(),
};
const releasedRef = (a) => box.doc(`feedbackReleased/${pairId(a)}`);
for (const c of ['pasteEvents']) for (const d of (await box.collection(c).where('uid', '==', UID).get()).docs) await d.ref.delete();

// ---- static server for app/ (localhost = host page, 127.0.0.1 = the iframes) -----------------

const APP = normalize(join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
let hostPage = '';
// js/summativ-flag.js is false in the repo (students do not see 0-5). Steps (a)-(h) test the display
// behind it and get a copy with `true`; step (0) gets the file as it is (CONTRACT.md, «Switched off for students»).
let flagAn = false;
const FLAG_FILE = '/js/summativ-flag.js';
const handler = async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === FLAG_FILE) {
        const original = await readFile(join(APP, 'js', 'summativ-flag.js'), 'utf8');
        if (!/export const SUMMATIV_FUER_LERNENDE = false;/.test(original)) throw new Error('summativ-flag.js is not false in the repo');
        res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
        res.end(flagAn ? original.replace('SUMMATIV_FUER_LERNENDE = false', 'SUMMATIV_FUER_LERNENDE = true') : original);
        return;
    }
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
const pageUrl = (a, s) => `http://127.0.0.1:${PORT}/index.html?assignmentId=${enc(a)}&subId=${enc(s)}`;
hostPage = `<!doctype html><html lang="de"><meta charset="utf-8"><title>Host</title><body>
${SUBS.map((s, i) => `<iframe name="f${i}" src="${pageUrl(A, s)}" width="100%" height="600"></iframe>`).join('\n')}
</body></html>`;

// ---- helpers ----------------------------------------------------------------------------------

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
async function login(scope) {
    if (await scope.locator('#auth-dialog').count() === 0) await scope.locator('#guest-login').click();
    await scope.locator('#auth-username').fill(USER);
    await scope.locator('#auth-password').fill(PASSWORD);
    await scope.locator('#auth-login-btn').click();
}
const editors = (scope) => scope.locator('.ql-editor');
const shows = (scope, text) => scope.locator('.ql-editor', { hasText: text }).first().waitFor();
/** Waits until the released feedback was read (it comes after the draft); `hasFeedback` false: a fixed pause. */
async function feedbackDone(scope, hasFeedback = true) {
    if (hasFeedback) await scope.locator('.released-feedback').first().waitFor();
    else await new Promise((r) => setTimeout(r, 1500));
}
const badges = (scope, cls) => scope.locator(`.${cls}`).evaluateAll((els) => els.map((e) => [e.textContent, e.dataset.farbe]));
const editable = (scope) => editors(scope).evaluateAll((els) => els.map((e) => e.getAttribute('contenteditable')));
async function draftOf(a, s) {
    const snap = await box.doc(`drafts/${draftId(a, s)}`).get();
    return snap.exists ? snap.data() : null;
}
const cacheRows = (target) => target.evaluate(async () => {
    if (!(await indexedDB.databases()).some((d) => d.name === 'LMS_AssignmentsDB')) return null;
    return new Promise((resolve, reject) => {
        const open = indexedDB.open('LMS_AssignmentsDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const all = db.transaction('user_data').objectStore('user_data').getAll();
            all.onsuccess = () => { db.close(); resolve(all.result); };
            all.onerror = () => { db.close(); reject(all.error); };
        };
    });
});
const putCacheRow = (target, key, value) => target.evaluate(([k, v]) => new Promise((resolve, reject) => {
    const open = indexedDB.open('LMS_AssignmentsDB');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('user_data', 'readwrite');
        tx.objectStore('user_data').put({ key: k, value: v });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
    };
}), [key, value]);
async function until(what, fn, ms = 15000) {
    const end = Date.now() + ms;
    for (;;) {
        const value = await fn();
        if (value) return value;
        if (Date.now() > end) throw new Error(`Timeout: ${what}`);
        await new Promise((r) => setTimeout(r, 150));
    }
}
const results = [];
async function step(name, fn) {
    const t = Date.now();
    await fn();
    results.push(name);
    console.log(`ok  ${name}  (${Date.now() - t} ms)`);
}

// ---- the run ----------------------------------------------------------------------------------

let failed = false;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const ctx = await newContext(browser);
    const p = await ctx.newPage();

    await step('(0) flag off (repo state): a released 0-5 document shows nothing and locks nothing (typing saves); old format still shown', async () => {
        flagAn = false;
        await releasedRef(A).set(RELEASED_5);
        await releasedRef(ALT).set(RELEASED_ALT);
        await p.goto(pageUrl(A, SUBS[0]));
        await login(p);
        await p.locator('#auth-user').waitFor();
        await shows(p, TEXT(SUBS[0], 'q4'));
        await feedbackDone(p, false);
        assert.equal(await p.locator('.released-feedback, .rm-badge, .gesamt-aufgabe, .bewertet-hinweis').count(), 0);
        assert.deepEqual(await editable(p), ['true', 'true', 'true', 'true']);
        assert.equal(await p.evaluate(() => document.documentElement.hasAttribute('data-bewertet')), false);
        assert.doesNotMatch(await p.locator('#content-renderer').innerText(), /\/5|Bewertet am|Gesamt Aufgabe|teilweise/);
        // typing still saves
        const before = await draftOf(A, SUBS[0]);
        await editors(p).nth(3).click();
        await p.keyboard.press('Control+End');
        await p.keyboard.type(' x');
        await p.locator('#save-status[data-state="cloud"]').waitFor();
        assert.notEqual((await draftOf(A, SUBS[0])).updatedAt.toMillis(), before.updatedAt.toMillis());
        await seedDraft(A, SUBS[0], ['q1', 'q2', 'q3', 'q4']);   // back to the fixture text for the next steps
        // old format: unchanged
        await p.goto(pageUrl(ALT, ALT_SUB));
        await shows(p, TEXT(ALT_SUB, 'q3'));
        await feedbackDone(p);
        assert.deepEqual(await badges(p, 'rm-score'), [['1 Punkte', 'rot'], ['2 Punkte', 'gelb'], ['3 Punkte', 'gruen']]);
        await releasedRef(ALT).delete();
        // a document with a 0-5 and an old-format result: only the old one is shown
        await releasedRef(ALT).set({ ...RELEASED_ALT, results: [{ ...RELEASED_ALT.results[0], skala: 5 }, ...RELEASED_ALT.results.slice(1)] });
        await p.reload();
        await shows(p, TEXT(ALT_SUB, 'q3'));
        await feedbackDone(p);
        assert.deepEqual(await badges(p, 'rm-score'), [['2 Punkte', 'gelb'], ['3 Punkte', 'gruen']]);
        await releasedRef(ALT).delete();
        flagAn = true;
    });

    await step('(a) 0-5 released: badges x/5 with red <3, yellow 3, green 4/5; completeness and correctness; overall value; «Bewertet am»', async () => {
        await releasedRef(A).set(RELEASED_5);
        await p.goto(pageUrl(A, SUBS[0]));
        await p.locator('#auth-user, #guest-banner').first().waitFor();
        if (await p.locator('#auth-user').count() === 0) await login(p);   // still signed in from step (0)
        await p.locator('#auth-user').waitFor();
        await shows(p, TEXT(SUBS[0], 'q4'));
        await feedbackDone(p);
        assert.deepEqual(await badges(p, 'rm-score'), [['2/5', 'rot'], ['3/5', 'gelb'], ['4/5', 'gruen'], ['5/5', 'gruen']]);
        assert.deepEqual(await badges(p, 'rm-v'), [['Vollständigkeit 2/5', 'rot'], ['Vollständigkeit 3/5', 'gelb'], ['Vollständigkeit 4/5', 'gruen'], ['Vollständigkeit 5/5', 'gruen']]);
        assert.deepEqual(await badges(p, 'rm-k'), [['Korrektheit 3/5', 'gelb'], ['Korrektheit 3/5', 'gelb'], ['Korrektheit 4/5', 'gruen'], ['Korrektheit 5/5', 'gruen']]);
        const colours = await p.locator('.rm-score').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
        assert.deepEqual(colours, ['rgb(239, 68, 68)', 'rgb(245, 158, 11)', 'rgb(34, 197, 94)', 'rgb(34, 197, 94)']);
        assert.deepEqual(await p.locator('.rm-kurz').allInnerTexts(), ['◐ teilweise – es fehlt Element q1', '◐ teilweise – es fehlt Element q2', '◐ teilweise – es fehlt Element q3', '✔️ vollständig']);
        assert.equal(await p.locator('.gesamt-aufgabe').count(), 1);
        assert.match(await p.locator('.gesamt-aufgabe').innerText(), /^Gesamt Aufgabe:\s*3\.0\/5 · 60 %$/);
        assert.deepEqual(await badges(p, 'rm-gesamt'), [['3.0/5 · 60 %', 'gelb']]);
        assert.equal(await p.locator('.bewertet-hinweis').innerText(), 'Bewertet am 05.11.2026');
        // the overall value comes after the questions, the hint before them
        assert.equal(await p.evaluate(() => document.querySelector('#content-renderer').lastElementChild.className), 'gesamt-aufgabe');
        assert.equal(await p.evaluate(() => document.querySelector('#content-renderer').firstElementChild.className), 'bewertet-hinweis');
        assert.doesNotMatch(await p.locator('#content-renderer').innerText(), /Kim Wert|kim\.wert|Punkte/, 'no name in the feedback (the header shows the own account, as before)');
    });

    await step('(b) the lock: editors read-only, typing changes nothing, no save, the draft stays exactly as it was', async () => {
        const before = await draftOf(A, SUBS[0]);
        assert.deepEqual(await editable(p), ['false', 'false', 'false', 'false']);
        assert.equal(await p.evaluate(() => document.documentElement.hasAttribute('data-bewertet')), true);
        await editors(p).nth(1).click({ force: true });
        await p.keyboard.type('Nachträglich geändert');
        await p.keyboard.press('Control+a');
        await p.keyboard.press('Delete');
        await p.waitForTimeout(3000);   // longer than the 2 s debounce
        for (const [i, q] of ['q1', 'q2', 'q3', 'q4'].entries()) assert.equal((await editors(p).nth(i).innerText()).trim(), TEXT(SUBS[0], q));
        const after = await draftOf(A, SUBS[0]);
        assert.deepEqual(after.answers, before.answers);
        assert.equal(after.updatedAt.toMillis(), before.updatedAt.toMillis(), 'no write at all');
        assert.ok(!(await cacheRows(p)).some((r) => String(r.key).startsWith('unsynced_')), 'no unsynced marker');
        assert.notEqual(await p.locator('#save-status').getAttribute('data-state'), 'saving');
    });

    await step('(c) a page with three frames: every frame shows the same overall value; a frame without released results is neither locked nor dated', async () => {
        const host = await ctx.newPage();
        await host.goto(`http://localhost:${PORT}/__host.html`);
        const frames = [0, 1, 2].map((i) => host.frameLocator(`iframe[name="f${i}"]`));
        for (const f of frames) await f.locator('#auth-user, #guest-banner').first().waitFor();
        if (await frames[0].locator('#guest-banner').count()) {
            await login(frames[0]);
            for (const f of frames) await f.locator('#auth-user').waitFor();
        }
        await feedbackDone(frames[0]);
        await feedbackDone(frames[1]);
        await feedbackDone(frames[2], false);
        for (const f of frames) {
            await f.locator('.gesamt-aufgabe').waitFor();
            assert.match(await f.locator('.gesamt-aufgabe').innerText(), /3\.0\/5 · 60 %/);
        }
        assert.deepEqual(await badges(frames[1], 'rm-score'), [['4/5', 'gruen']]);
        assert.deepEqual(await badges(frames[1], 'rm-v'), [['Vollständigkeit 3/5', 'gelb']]);
        assert.deepEqual(await badges(frames[1], 'rm-k'), [['Korrektheit 5/5', 'gruen']]);
        assert.equal(await frames[1].locator('.bewertet-hinweis').innerText(), 'Bewertet am 05.11.2026');
        assert.deepEqual(await editable(frames[1]), ['false']);
        assert.equal(await frames[2].locator('.bewertet-hinweis').count(), 0);
        assert.equal(await frames[2].locator('.released-feedback').count(), 0);
        assert.deepEqual(await editable(frames[2]), ['true']);
        await host.close();
    });

    await step('(d) without «Punkte»: no numbers, no overall value, still locked', async () => {
        const { gesamt, ...ohneGesamt } = RELEASED_5;   // what the dashboard writes without «Punkte»
        await releasedRef(A).set({
            ...ohneGesamt,
            releaseSettings: { ...RELEASED_5.releaseSettings, punkte: false },
            results: RELEASED_5.results.map(({ score, completeness_score, correctness_score, ...rest }) => rest),
        });
        await p.reload();
        await shows(p, TEXT(SUBS[0], 'q1'));
        await feedbackDone(p);
        assert.equal(await p.locator('.rm-badge').count(), 0);
        assert.equal(await p.locator('.gesamt-aufgabe').count(), 0);
        assert.equal(await p.locator('.bewertet-hinweis').innerText(), 'Bewertet am 05.11.2026');
        assert.deepEqual(await editable(p), ['false', 'false', 'false', 'false']);
    });

    await step('(e) «Bewertet am» falls back to publishedAt when date_str carries no date', async () => {
        await releasedRef(A).set({ ...RELEASED_5, date_str: 'Unknown', publishedAt: Timestamp.fromDate(new Date(2026, 10, 4, 9, 30)) });
        await p.reload();
        await shows(p, TEXT(SUBS[0], 'q1'));
        await feedbackDone(p);
        assert.equal(await p.locator('.bewertet-hinweis').innerText(), 'Bewertet am 04.11.2026');
    });

    await step('(f) a save waiting in the unsynced marker still runs under the lock and nothing is overwritten', async () => {
        const LOCAL_TEXT = 'Vor der Sperre getippt, noch nicht gespeichert 7070';
        const answers = [
            { questionId: 'q1', answer: `<p>${LOCAL_TEXT}</p>` },
            ...['q2', 'q3', 'q4'].map((q) => ({ questionId: q, answer: `<p>${TEXT(SUBS[0], q)}</p>` })),
        ];
        await putCacheRow(p, `unsynced_${A}_sub_${SUBS[0]}`, { rev: 'e2e-rev-1', state: 'local', answers });
        await p.reload();
        await shows(p, LOCAL_TEXT);
        await feedbackDone(p);
        assert.deepEqual(await editable(p), ['false', 'false', 'false', 'false']);
        await until('the local text reached the server', async () => (await draftOf(A, SUBS[0]))?.answers?.[0]?.answer === `<p>${LOCAL_TEXT}</p>`);
        await p.locator('#save-status[data-state="cloud"]').waitFor();
        assert.equal((await editors(p).first().innerText()).trim(), LOCAL_TEXT);
    });

    await step('(g) release withdrawn (document deleted): editable again on the next load, and typing saves', async () => {
        await releasedRef(A).delete();
        await p.reload();
        await shows(p, TEXT(SUBS[0], 'q2'));
        await feedbackDone(p, false);
        assert.equal(await p.locator('.bewertet-hinweis, .gesamt-aufgabe, .released-feedback').count(), 0);
        assert.deepEqual(await editable(p), ['true', 'true', 'true', 'true']);
        assert.equal(await p.evaluate(() => document.documentElement.hasAttribute('data-bewertet')), false);
        await editors(p).nth(1).click();
        await p.keyboard.press('Control+End');
        await p.keyboard.type(' wieder offen');
        await p.locator('#save-status[data-state="cloud"]').waitFor();
        assert.equal((await draftOf(A, SUBS[0])).answers.find((x) => x.questionId === 'q2').answer, `<p>${TEXT(SUBS[0], 'q2')} wieder offen</p>`);
    });

    await step('(h) old format (no skala): «x Punkte», 1 red, 2 orange, 3 green; no overall value, no lock', async () => {
        await releasedRef(ALT).set(RELEASED_ALT);
        await p.goto(pageUrl(ALT, ALT_SUB));
        await shows(p, TEXT(ALT_SUB, 'q3'));
        await feedbackDone(p);
        assert.deepEqual(await badges(p, 'rm-score'), [['1 Punkte', 'rot'], ['2 Punkte', 'gelb'], ['3 Punkte', 'gruen']]);
        assert.equal(await p.locator('.rm-v, .rm-k, .gesamt-aufgabe, .bewertet-hinweis').count(), 0);
        assert.deepEqual(await editable(p), ['true', 'true', 'true']);
    });

    assert.deepEqual(blocked, [], 'the page requested hosts other than the emulators and its two CDNs');
} catch (e) {
    failed = true;
    console.error(`\nFAILED after ${results.length} step(s): ${e.stack || e}`);
    if (blocked.length) console.error(`blocked requests:\n  ${blocked.join('\n  ')}`);
    if (browserLog.length) console.error(`browser log (last 15):\n  ${browserLog.slice(-15).join('\n  ')}`);
} finally {
    await browser.close();
    for (const s of servers) s.close();
}

if (!failed) console.log(`\ne2e-bewertung: ${results.length} steps passed.`);
process.exit(failed ? 1 : 0);
