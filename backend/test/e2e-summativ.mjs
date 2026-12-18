// Browser test of the Liveview area «Summative Bewertung» (dashboard/modules/summativ.js) against
// the EMULATORS and a fake evaluator, plus the student page with the summative display switched off.
// Run: npm run test:e2e:summativ
//   (= emulators:exec --only auth,firestore; this file seeds, serves app/ itself, starts a fake
//      evaluator for /summativ_assess, /summativ_get, /summativ_update and drives the installed Chrome)
//
// CONTRACT.md, «Summative assessment: Liveview area» and «Switched off for students».
// The fake evaluator computes like evaluator/summativ.py, with dashboard/modules/summativRechnen.js
// (the Python side has its own tests: evaluator/test_summativ.py). Its «model» reads markers in the
// fictional answers: #v1 / #v2 = completeness deduction 0.2 / 0.4, #k2 = correctness deduction 0.4.
// SUMMATIV_DRUCK_AUSGABE=<folder>: the print windows are also written there as HTML (for a PDF check).
// Fictional people and texts only.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { publicCopy } from '../scripts/public-assignment.mjs';
import { gesamt, pruefeAbzuege } from '../../dashboard/modules/summativRechnen.js';

const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/;
for (const name of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
    if (!LOCAL.test(process.env[name] || '')) {
        console.error(`Refusing to run: ${name} does not point at a local emulator. Run through: npm run test:e2e:summativ`);
        process.exit(1);
    }
}

await import('../scripts/seed-emulator.mjs');   // carries its own emulator guard (teacher tina.test)
const adminApp = getApps()[0];
const auth = getAuth(adminApp);
const box = getFirestore(adminApp, 'lmsbox');
const roster = getFirestore(adminApp);

const PASSWORD = process.env.SEED_PASSWORD || 'lmsbox-test-1234';
const enc = encodeURIComponent;
const HERE = dirname(fileURLToPath(import.meta.url));
const APP = normalize(join(HERE, '..', '..'));
const DRUCK_AUSGABE = process.env.SUMMATIV_DRUCK_AUSGABE || '';

// ---- fixtures -------------------------------------------------------------------------------

const KLASSE = 'SumTest';
const A = '0.5 E2E Summativ «Seite»';
const SUBS = ['A. Sprachen (v1)', 'B. Steuern'];
const ASSIGNMENT = {
    assignmentId: A, assignmentTitle: 'Summative Probe (E2E)', formativ: false, solution_keys: [],
    subAssignments: {
        [SUBS[0]]: { type: 'quill', questions: [{ id: 'q1', text: 'Nennen Sie die vier Landessprachen.' }, { id: 'q2', text: 'Was ist die AHV?' }],
            solution: { solutions: [{ id: 'q1', answer: '<p>Deutsch, Französisch, Italienisch, Rätoromanisch</p>' }, { id: 'q2', answer: '<p>Obligatorische Versicherung</p>' }] } },
        [SUBS[1]]: { type: 'quill', questions: [{ id: 'q1', text: 'Warum zahlt man Steuern?' }],
            solution: { solutions: [{ id: 'q1', answer: '<p>Finanzierung staatlicher Aufgaben</p>' }] } },
    },
};
const QUESTIONS = Object.entries(ASSIGNMENT.subAssignments).flatMap(([subId, s]) =>
    s.questions.map((q, i) => ({ subId, id: q.id, text: q.text, loesung: s.solution.solutions[i].answer.replace(/<[^>]+>/g, '') })));

const XSS = 'window.__xss=1';
const PEOPLE = [
    { uid: 'e2e-sm-ada', name: 'Ada Fiktiv', answers: { [SUBS[0]]: { q1: 'Deutsch, Französisch, Italienisch #v1', q2: 'Eine Versicherung' }, [SUBS[1]]: { q1: 'Für Schulen und Strassen' } } },
    { uid: 'e2e-sm-bo', name: 'Bo Probe', answers: { [SUBS[0]]: { q1: `Deutsch #v2 <img src="http://xss.invalid/a.png" onerror="${XSS}">` }, [SUBS[1]]: { q1: 'Weil es Spass macht #k2' } } },
    { uid: 'e2e-sm-cy', name: 'Cy Leer', answers: null },
];
await box.doc(`assignments/${enc(A)}`).set(ASSIGNMENT);
await box.doc(`publicAssignments/${enc(A)}`).set(publicCopy(ASSIGNMENT));
for (const c of ['drafts', 'feedback', 'feedbackReleased', 'formativUsage', 'pasteEvents']) {
    for (const d of (await box.collection(c).get()).docs) await d.ref.delete();
}
const setDraft = (p, subId, answers) => box.doc(`drafts/${p.uid}__${enc(A)}__${enc(subId)}`).set({
    uid: p.uid, classId: KLASSE, assignmentId: A, subId, title: subId, type: 'quill',
    questions: Object.keys(answers).map((id) => ({ id, text: id })),
    answers: Object.entries(answers).map(([questionId, t]) => ({ questionId, answer: `<p>${t}</p>` })),
    updatedAt: FieldValue.serverTimestamp(),
});
for (const p of PEOPLE) {
    const username = p.name.toLowerCase().replace(' ', '.');
    try { await auth.deleteUser(p.uid); } catch { /* not there */ }
    await auth.createUser({ uid: p.uid, email: `${username}@lernende.bbw.ch`, password: PASSWORD, displayName: p.name });
    await roster.doc(`students/${p.uid}`).set({ name: p.name, username, bbwEmail: `${username}@lernende.bbw.ch`, classId: KLASSE, classIds: [KLASSE], mustSetPassword: false, active: true });
    for (const [subId, answers] of Object.entries(p.answers || {})) await setDraft(p, subId, answers);
}

// ---- fake evaluator: the three summativ routes ---------------------------------------------

const KATEGORIEN = [
    { ab: 81, key: 'uebertroffen', text: 'Erwartungen übertroffen' },
    { ab: 66, key: 'erfuellt', text: 'Erwartungen erfüllt' },
    { ab: 50, key: 'teilweise', text: 'Erwartungen teilweise erfüllt' },
    { ab: 0, key: 'nicht', text: 'Erwartungen nicht erfüllt' },
];
const evaluatorCalls = [];
const records = new Map();   // `${class}/${assignment}/${name}` -> record
const failOnce = new Set(['Cy Leer']);
let delayMs = 0;
const key = (b) => `${b.className}/${b.assignmentId}/${b.studentName}`;
const plain = (html) => String(html ?? '').replace(/<\/?p>/g, '').trim();
const stamp = () => new Date().toLocaleString('de-CH');

function assess(body) {
    const subs = body.studentData?.assignments?.[body.assignmentId] || {};
    const fragen = QUESTIONS.map((q, i) => {
        const raw = (subs[q.subId]?.answers || []).find((a) => a.questionId === q.id)?.answer;
        const antwort = plain(raw);
        const f = { question_id: `${q.subId}_${q.id}`, nr: i + 1, question_text: q.text, antwort, musterloesung: q.loesung,
            beantwortet: !!antwort, werte: null, hinweise: [], abzuege: [] };
        if (!antwort) f.abzuege.push({ art: 'vollstaendigkeit', betrag: 1, begruendung: 'nicht beantwortet', quelle: 'ki' });
        if (/#v1/.test(antwort)) f.abzuege.push({ art: 'vollstaendigkeit', betrag: 0.2, begruendung: 'Es fehlen: Rätoromanisch', quelle: 'ki' });
        if (/#v2/.test(antwort)) f.abzuege.push({ art: 'vollstaendigkeit', betrag: 0.4, begruendung: `Es fehlen: Französisch, Italienisch <b onmouseover="${XSS}">fett</b>`, quelle: 'ki' });
        if (/#k2/.test(antwort)) f.abzuege.push({ art: 'korrektheit', betrag: 0.4, begruendung: 'Sachfehler: Zweck falsch angegeben', quelle: 'ki' });
        return f;
    });
    const prev = records.get(key(body));
    const rec = { format: 'summativ-v1', student_name: body.studentName, class_name: body.className, assignment_id: body.assignmentId,
        titel: ASSIGNMENT.assignmentTitle, erstellt: '06.11.2026 10:00', geaendert: null, entwurf_stand: body.entwurfStand ?? null,
        manuell: false, fragen, frueher: prev ? [prev] : [] };
    rec.gesamt = gesamt(fragen, KATEGORIEN);
    return rec;
}

const evaluator = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const route = new URL(req.url, 'http://x').pathname;
    evaluatorCalls.push({ route, body });
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (route === '/summativ_assess') {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        if (failOnce.delete(body.studentName)) return send(500, { error: 'Modell nicht erreichbar (Test)' });
        const rec = assess(body);
        records.set(key(body), rec);
        return send(200, { status: 'success', data: rec, kategorien: KATEGORIEN });
    }
    if (route === '/summativ_get') {
        const data = {};
        for (const n of body.studentNames || []) { const r = records.get(key({ ...body, studentName: n })); if (r) data[n] = r; }
        return send(200, { data, kategorien: KATEGORIEN });
    }
    if (route === '/summativ_update') {
        const rec = records.get(key(body));
        const f = rec?.fragen.find((x) => x.question_id === body.questionId);
        if (!f) return send(rec ? 400 : 404, { error: 'nicht gefunden' });
        const p = pruefeAbzuege(body.abzuege);
        if (!p.ok) return send(400, { error: p.fehler });
        const alt = new Map(f.abzuege.map((a) => [`${a.art}|${a.betrag}|${a.begruendung}`, a.quelle]));
        f.abzuege = body.abzuege.map((a) => ({ ...a, quelle: alt.get(`${a.art}|${a.betrag}|${a.begruendung}`) || 'lehrperson' }));
        Object.assign(rec, { manuell: true, geaendert: stamp(), gesamt: gesamt(rec.fragen, KATEGORIEN) });
        return send(200, { status: 'success', data: rec, kategorien: KATEGORIEN });
    }
    return send(404, { error: 'unknown route' });
});
await new Promise((resolve, reject) => { evaluator.once('error', reject); evaluator.listen(0, '127.0.0.1', resolve); });
const EVALUATOR = `http://127.0.0.1:${evaluator.address().port}`;

// ---- static server for app/ ------------------------------------------------------------------

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const SERVED = /^\/(index\.html|js\/[\w.-]+\.js|css\/[\w.-]+\.css|dashboard\/(liveview\.html|liveview\.js|teacher\.css|summativ\.css|modules\/[\w.-]+\.js))$/;
const server = http.createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(APP, path));
    if (!file.startsWith(APP + sep) || !SERVED.test(path)) { res.writeHead(404); res.end(); return; }
    try {
        const body = await readFile(file);
        res.writeHead(200, { 'Content-Type': MIME[extname(file)], 'Cache-Control': 'no-store' });
        res.end(body);
    } catch { res.writeHead(404); res.end(); }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const PORT = server.address().port;
const DASHBOARD_URL = `http://127.0.0.1:${PORT}/dashboard/liveview.html`;

// ---- helpers ---------------------------------------------------------------------------------

const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', 'www.gstatic.com', 'cdn.quilljs.com']);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const blocked = [];
const browserLog = [];
async function newContext(browser, label) {
    const context = await browser.newContext({ acceptDownloads: true });
    context.setDefaultTimeout(20000);
    await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (/^https?:$/.test(url.protocol) && url.port !== '5000' && ALLOWED_HOSTS.has(url.hostname)) return route.continue();
        if (!/^https?:$/.test(url.protocol)) return route.continue();
        blocked.push(route.request().url());
        return route.abort();
    });
    await context.route('http://localhost:5000/**', async (route) => {
        const request = route.request();
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
        const answer = await fetch(`${EVALUATOR}${new URL(request.url()).pathname}`, {
            method: request.method(), headers: { 'Content-Type': 'application/json' }, body: request.postData(),
        });
        return route.fulfill({ status: answer.status, headers: { ...CORS, 'Content-Type': 'application/json' }, body: await answer.text() });
    });
    context.on('page', (page) => {
        page.on('pageerror', (e) => browserLog.push(`${label} pageerror: ${e.message}`));
        page.on('console', (m) => { if (m.type() === 'error') browserLog.push(`${label} console: ${m.text()}`); });
        page.on('dialog', (d) => d.accept());   // the «replace?» confirmations
    });
    return context;
}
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
const docCount = async (c) => (await box.collection(c).get()).size;

// ---- the run ---------------------------------------------------------------------------------

let failed = false;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const ctx = await newContext(browser, 'teacher');
    const tp = await ctx.newPage();
    const row = (name) => tp.locator(`.sm-zeile[data-name="${name}"]`);
    const frage = (name, n) => row(name).locator('.sm-frage').nth(n);

    await step('(a) the area opens instead of the cards; class and page are chosen; every roster member is listed «nicht bewertet»', async () => {
        await tp.goto(DASHBOARD_URL);
        await tp.locator('#login-username').fill('tina.test');
        await tp.locator('#login-password').fill(PASSWORD);
        await tp.locator('#login-btn').click();
        await tp.locator('#login-overlay').waitFor({ state: 'hidden' });
        await tp.locator(`#class-select option[value="${KLASSE}"]`).waitFor({ state: 'attached' });
        assert.equal(await tp.locator('#summativ-view').isHidden(), true);
        await tp.locator('#summativ-btn').click();
        await tp.locator('#summativ-view').waitFor();
        assert.equal(await tp.locator('#live-content-renderer').isHidden(), true, 'the cards are hidden');
        await tp.locator(`.sm-klasse option[value="${KLASSE}"]`).waitFor({ state: 'attached' });
        await tp.locator('.sm-klasse').selectOption(KLASSE);
        await tp.locator(`.sm-seite option[value="${A}"]`).waitFor({ state: 'attached' });
        await tp.locator('.sm-seite').selectOption(A);
        await until('three rows', async () => (await tp.locator('.sm-zeile').count()) === 3);
        assert.deepEqual(await tp.locator('.sm-zeile').evaluateAll((z) => z.map((e) => [e.dataset.name, e.dataset.status])),
            [['Ada Fiktiv', 'nicht'], ['Bo Probe', 'nicht'], ['Cy Leer', 'nicht']]);
        assert.match(await row('Cy Leer').locator('.sm-name').innerText(), /keine Antworten/);
        assert.ok(evaluatorCalls.some((c) => c.route === '/summativ_get' && c.body.studentNames.length === 3));
    });

    await step('(b) «Bewertung erstellen» for one person: request without uid, deductions per question, points, percent and category', async () => {
        await row('Ada Fiktiv').locator('.sm-erstellen').click();
        await until('Ada assessed', async () => (await row('Ada Fiktiv').getAttribute('data-status')) === 'bewertet');
        const call = evaluatorCalls.filter((c) => c.route === '/summativ_assess').at(-1);
        assert.deepEqual(Object.keys(call.body).sort(), ['assignmentId', 'className', 'entwurfStand', 'studentData', 'studentName']);
        assert.equal(call.body.className, KLASSE);
        assert.equal(call.body.studentName, 'Ada Fiktiv');
        assert.match(call.body.entwurfStand, /^\d{4}-\d\d-\d\dT/);
        assert.doesNotMatch(JSON.stringify(call.body), /e2e-sm-ada/, 'no uid goes to the evaluator');
        // 0.8 + 1 + 1 = 2.8 / 3 = 93.3 % -> 93 -> übertroffen
        assert.equal(await row('Ada Fiktiv').locator('.sm-total').innerText(), '2.8 / 3 · 93 %');
        assert.equal(await row('Ada Fiktiv').locator('.sm-kategorie').innerText(), 'Erwartungen übertroffen');
        assert.equal(await row('Bo Probe').getAttribute('data-status'), 'nicht');
    });

    await step('(c) whole class: one after the other with progress; an error is shown for that person and the run goes on; «Abbrechen» stops before the next', async () => {
        delayMs = 700;
        await tp.locator('.sm-klasse-btn').click();   // confirmation for Ada's existing record: accepted
        await tp.locator('.sm-abbrechen').waitFor();
        await until('first done', async () => /^1 \/ 3/.test(await tp.locator('.sm-fortschritt').innerText()));
        await tp.locator('.sm-abbrechen').click();
        await until('stopped', async () => /abgebrochen/.test(await tp.locator('.sm-fortschritt').innerText()));
        assert.match(await tp.locator('.sm-fortschritt').innerText(), /^2 \/ 3 · abgebrochen$/, 'the running request finished, the third was not started');
        assert.equal(await row('Cy Leer').getAttribute('data-status'), 'nicht');
        delayMs = 0;

        await tp.locator('.sm-klasse-btn').click();
        await until('finished', async () => /fertig/.test(await tp.locator('.sm-fortschritt').innerText()));
        assert.match(await tp.locator('.sm-fortschritt').innerText(), /^3 \/ 3 · 1 Fehler · fertig$/);
        assert.match(await row('Cy Leer').locator('.sm-fehler').innerText(), /Modell nicht erreichbar/);
        assert.equal(await row('Bo Probe').getAttribute('data-status'), 'bewertet');
        // Bo: 0.6 + 0 (not answered) + 0.6 = 1.2 / 3 = 40 %
        assert.equal(await row('Bo Probe').locator('.sm-total').innerText(), '1.2 / 3 · 40 %');
        assert.equal(await row('Bo Probe').locator('.sm-kategorie').innerText(), 'Erwartungen nicht erfüllt');

        await row('Cy Leer').locator('.sm-erstellen').click();
        await until('Cy assessed', async () => (await row('Cy Leer').getAttribute('data-status')) === 'bewertet');
        assert.equal(await row('Cy Leer').locator('.sm-fehler').innerText(), '');
        assert.equal(await row('Cy Leer').locator('.sm-total').innerText(), '0 / 3 · 0 %');
    });

    await step('(d) edit: a deduction added changes points, total and category live; an invalid sum blocks saving; saved through /summativ_update', async () => {
        await row('Ada Fiktiv').locator('.sm-oeffnen').click();
        await row('Ada Fiktiv').locator('.sm-detail').waitFor();
        assert.equal(await frage('Ada Fiktiv', 0).locator('.sm-punkte').innerText(), '0.8 / 1');
        assert.equal(await frage('Ada Fiktiv', 0).locator('.sm-grund').inputValue(), 'Es fehlen: Rätoromanisch');
        // add Korrektheit −0.6 on question 2: 2.2 / 3 = 73.3 % -> erfüllt (before saving)
        await frage('Ada Fiktiv', 1).locator('.sm-plus').click();
        await frage('Ada Fiktiv', 1).locator('.sm-art').selectOption('korrektheit');
        await frage('Ada Fiktiv', 1).locator('.sm-betrag').selectOption('0.6');
        await frage('Ada Fiktiv', 1).locator('.sm-grund').fill('Sachfehler: AHV als freiwillig bezeichnet');
        assert.equal(await frage('Ada Fiktiv', 1).locator('.sm-punkte').innerText(), '0.4 / 1');
        assert.equal(await row('Ada Fiktiv').locator('.sm-total').innerText(), '2.2 / 3 · 73 %');
        assert.equal(await row('Ada Fiktiv').locator('.sm-kategorie').innerText(), 'Erwartungen erfüllt');
        // invalid: 0.8 more on question 1 -> 1.0 + … > 1
        await frage('Ada Fiktiv', 0).locator('.sm-plus').click();
        await frage('Ada Fiktiv', 0).locator('.sm-abzug').nth(1).locator('.sm-betrag').selectOption('1');
        assert.match(await frage('Ada Fiktiv', 0).locator('.sm-meldung').innerText(), /mehr als 1 Punkt/);
        assert.equal(await frage('Ada Fiktiv', 0).locator('.sm-speichern').isDisabled(), true);
        await frage('Ada Fiktiv', 0).locator('.sm-abzug').nth(1).locator('.sm-weg').click();
        await frage('Ada Fiktiv', 0).locator('.sm-verwerfen').click();
        assert.equal(await frage('Ada Fiktiv', 0).locator('.sm-speichern').isDisabled(), true);

        const before = evaluatorCalls.length;
        await frage('Ada Fiktiv', 1).locator('.sm-speichern').click();
        await until('saved', async () => /gespeichert/.test(await frage('Ada Fiktiv', 1).locator('.sm-meldung').innerText()));
        const call = evaluatorCalls.slice(before).find((c) => c.route === '/summativ_update');
        assert.deepEqual(call.body, { className: KLASSE, assignmentId: A, studentName: 'Ada Fiktiv', questionId: `${SUBS[0]}_q2`,
            abzuege: [{ art: 'korrektheit', betrag: 0.6, begruendung: 'Sachfehler: AHV als freiwillig bezeichnet' }] });
        assert.equal(await row('Ada Fiktiv').locator('.sm-total').innerText(), '2.2 / 3 · 73 %');
        assert.match(await row('Ada Fiktiv').locator('.sm-status').innerText(), /✎/);
        // a reload of the list reads the stored state
        await tp.locator('.sm-laden').click();
        await until('reloaded', async () => (await row('Ada Fiktiv').locator('.sm-kategorie').innerText()) === 'Erwartungen erfüllt');
    });

    await step('(e) answers and model texts are text only: markup in a draft and in a reason runs nothing and creates no element', async () => {
        await row('Bo Probe').locator('.sm-oeffnen').click();
        await row('Bo Probe').locator('.sm-detail').waitFor();
        assert.match(await frage('Bo Probe', 0).locator('.sm-antwort-voll').evaluate((e) => e.textContent), /<img src=/);
        assert.match(await frage('Bo Probe', 0).locator('.sm-grund').inputValue(), /<b onmouseover=/);
        assert.equal(await frage('Bo Probe', 1).locator('.sm-antwort summary').innerText(), 'Antwort: – (nicht beantwortet)');
        assert.equal(await frage('Bo Probe', 1).locator('.sm-grund').inputValue(), 'nicht beantwortet');
        const bad = await tp.evaluate(() => {
            const out = [];
            for (const e of document.querySelectorAll('#summativ-view *')) {
                if (['img', 'b', 'script', 'svg', 'iframe'].includes(e.localName)) out.push(e.localName);
                for (const a of e.attributes) if (/^on/i.test(a.name)) out.push(a.name);
            }
            return out;
        });
        assert.deepEqual(bad, []);
        assert.equal(await tp.evaluate(() => window.__xss ?? null), null);
    });

    const drucke = async (modus, mitKategorie, datei) => {
        await tp.locator('.sm-drucken').click();
        await tp.locator('.sm-druck-dialog').waitFor();
        await tp.locator(`.sm-druck-dialog input[value="${modus}"]`).check();
        if (!mitKategorie) await tp.locator('.sm-druck-kategorie').uncheck();
        const [popup] = await Promise.all([ctx.waitForEvent('page'), tp.locator('.sm-druck-los').click()]);
        await popup.waitForLoadState();
        const html = await popup.content();
        const text = await popup.locator('body').innerText();
        const blaetter = await popup.locator('.blatt').count();
        const bad = await popup.evaluate(() => [...document.querySelectorAll('body *')].flatMap((e) =>
            [...(['img', 'b', 'script', 'svg', 'iframe'].includes(e.localName) ? [e.localName] : []),
                ...[...e.attributes].filter((a) => /^on/i.test(a.name)).map((a) => a.name)]));
        if (DRUCK_AUSGABE) { mkdirSync(DRUCK_AUSGABE, { recursive: true }); writeFileSync(join(DRUCK_AUSGABE, datei), html); }
        await popup.close();
        return { html, text, blaetter, bad };
    };

    await step('(f) print «Nur Abzüge»: one sheet per person, deductions with kind and reason, no points or percent, «Ohne Abzug» line, category', async () => {
        const { text, blaetter, html, bad } = await drucke('abzuege', true, 'summativ-nur-abzuege.html');
        assert.equal(blaetter, 3);
        assert.match(html, /@page \{ size: A4/);
        assert.match(text, /−0\.2 Vollständigkeit · Es fehlen: Rätoromanisch/);
        assert.match(text, /−0\.6 Korrektheit · Sachfehler: AHV als freiwillig bezeichnet/);
        assert.match(text, /Ohne Abzug: Frage 3/);
        assert.match(text, /Beurteilung: Erwartungen erfüllt/);
        assert.match(text, /Beurteilung: Erwartungen nicht erfüllt/);
        assert.doesNotMatch(text, /Punkt|Total|%|\/ 1\b|\/ 3\b/, 'no points and no percent in this mode');
        assert.deepEqual(bad, [], 'markup from drafts or the model is printed as text');
        assert.match(text, /<b onmouseover=/, 'the reason with markup is visible as text');
    });

    await step('(g) print «Abzüge und Punkte»: points per question, total and percent; without the category tick no category', async () => {
        const mit = await drucke('punkte', true, 'summativ-mit-punkten.html');
        assert.match(mit.text, /Frage 1\s+0\.8 \/ 1 Punkte/);
        assert.match(mit.text, /Frage 3\s+1 \/ 1 Punkt\b/);
        assert.match(mit.text, /Total: 2\.2 \/ 3 Punkte · 73 %/);
        assert.match(mit.text, /Total: 1\.2 \/ 3 Punkte · 40 %/);
        assert.match(mit.text, /Beurteilung: Erwartungen erfüllt/);
        assert.doesNotMatch(mit.text, /Ohne Abzug:/);
        const ohneKat = await drucke('punkte', false, 'summativ-ohne-kategorie.html');
        assert.doesNotMatch(ohneKat.text, /Beurteilung|Erwartungen/);
        assert.match(ohneKat.text, /Total:/);
        // only the ticked persons
        await row('Bo Probe').locator('.sm-wahl').check();
        const nurBo = await drucke('abzuege', true, 'summativ-nur-bo.html');
        assert.equal(nurBo.blaetter, 1);
        assert.match(nurBo.text, /Bo Probe/);
        await row('Bo Probe').locator('.sm-wahl').uncheck();
    });

    await step('(h) CSV: one row per person with points per question, total, max, percent and category', async () => {
        const [download] = await Promise.all([tp.waitForEvent('download'), tp.locator('.sm-csv').click()]);
        const csv = await readFile(await download.path(), 'utf8');
        const lines = csv.replace(/^﻿/, '').split('\r\n');
        assert.equal(lines[0], 'Name;F1;F2;F3;Total;Max;Prozent;Kategorie');
        assert.equal(lines[1], 'Ada Fiktiv;0,8;0,4;1;2,2;3;73;Erwartungen erfüllt');
        assert.equal(lines[2], 'Bo Probe;0,6;0;0,6;1,2;3;40;Erwartungen nicht erfüllt');
        assert.equal(lines[3], 'Cy Leer;0;0;0;0;3;0;Erwartungen nicht erfüllt');
    });

    await step('(i) a newer draft marks the person «geändert»; nothing of the area was written to Firestore', async () => {
        await setDraft(PEOPLE[0], SUBS[1], { q1: 'Für Schulen, Strassen und Polizei' });
        await tp.locator('.sm-laden').click();
        await until('geändert', async () => (await row('Ada Fiktiv').getAttribute('data-status')) === 'geaendert');
        assert.equal(await row('Bo Probe').getAttribute('data-status'), 'bewertet');
        for (const c of ['feedback', 'feedbackReleased']) assert.equal(await docCount(c), 0, `${c} is empty`);
        await tp.locator('.sm-zurueck').click();
        assert.equal(await tp.locator('#live-content-renderer').isVisible(), true);
        assert.equal(await tp.locator('#summativ-view').isHidden(), true);
    });

    await step('(j) switched off for students (js/summativ-flag.js false): a released 0-5 document shows nothing and locks nothing', async () => {
        const ada = PEOPLE[0];
        await box.doc(`feedbackReleased/${ada.uid}__${enc(A)}`).set({
            uid: ada.uid, assignmentId: A, date_str: '05.11.2026 10:15', skala: 5,
            releaseSettings: { kurzbericht: true, ausfuehrlich: true, punkte: true, loesung: false },
            gesamt: { wert: 4, prozent: 80, fragen: 3, skala: 5 },
            results: [{ question_id: `${SUBS[0]}_q1`, question_text: 'x', skala: 5, score: 4, completeness_score: 4, correctness_score: 5,
                concise_feedback: '◐ teilweise – es fehlt Rätoromanisch', detailed_feedback: 'Summativ.' }],
            publishedAt: Timestamp.now(),
        });
        const sctx = await newContext(browser, 'student');
        const sp = await sctx.newPage();
        await sp.goto(`http://127.0.0.1:${PORT}/index.html?assignmentId=${enc(A)}&subId=${enc(SUBS[0])}`);
        await sp.locator('#guest-login').click();
        await sp.locator('#auth-username').fill('ada.fiktiv');
        await sp.locator('#auth-password').fill(PASSWORD);
        await sp.locator('#auth-login-btn').click();
        await sp.locator('#auth-user').waitFor();
        await sp.locator('.ql-editor', { hasText: 'Italienisch' }).first().waitFor();
        await sp.waitForTimeout(2000);   // the released feedback is read after the draft
        assert.equal(await sp.locator('.released-feedback, .rm-badge, .gesamt-aufgabe, .bewertet-hinweis').count(), 0);
        assert.deepEqual(await sp.locator('.ql-editor').evaluateAll((e) => e.map((x) => x.getAttribute('contenteditable'))), ['true', 'true']);
        assert.equal(await sp.evaluate(() => document.documentElement.hasAttribute('data-bewertet')), false);
        assert.doesNotMatch(await sp.locator('#content-renderer').innerText(), /Rätoromanisch|\/5|Bewertet/);
        await sctx.close();
    });

    assert.deepEqual(blocked, [], 'requests to hosts other than the emulators and the two CDNs');
} catch (e) {
    failed = true;
    console.error(`\nFAILED after ${results.length} step(s): ${e.stack || e}`);
    if (blocked.length) console.error(`blocked requests:\n  ${blocked.join('\n  ')}`);
    if (browserLog.length) console.error(`browser log (last 15):\n  ${browserLog.slice(-15).join('\n  ')}`);
} finally {
    await browser.close();
    server.close();
    evaluator.close();
}

if (!failed) console.log(`\ne2e-summativ: ${results.length} steps passed.`);
process.exit(failed ? 1 : 0);
