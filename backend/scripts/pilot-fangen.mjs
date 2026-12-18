#!/usr/bin/env node
// Pilot: Antworttexte der Lernenden und die formativ-Rückmeldungen dazu festhalten — nur lokal.
//
// Warum ein eigenes Skript: formativUsage speichert je Versuch nur den HASH des Textes (textHash),
// den Text selbst nicht. Der Text steht im Entwurf (drafts), und der wird überschrieben. Wer den
// Text zu JEDEM Versuch haben will, muss die Entwürfe während der Stunde mehrfach lesen und die
// Version zu ihrem Hash legen. Dieses Skript tut das und verbindet danach Text und Rückmeldung.
//
//   node scripts/pilot-fangen.mjs --key <firebase-admin.json> [--seit YYYY-MM-DD] [--watch <Sekunden>]
//
//   --seit    nur Versuche ab diesem Tag (Vorgabe: heute, lokale Zeit)
//   --watch   alle <Sekunden> wiederholen, bis Strg+C; ohne: ein Durchgang
//   --out     Ordner (Vorgabe ../../.secrets/pilot/<seit>); innerhalb eines Repos verweigert
//
// Nur LESEN (Firestore). Schreibt zwei Dateien nach .secrets/pilot/<seit>/:
//   versionen.jsonl  fortlaufend: jede neue Textfassung einer Antwort (Hash → Text)
//   faelle.json      je Versuch: Rückmeldung (Zustand, Kriterien, Hinweise) + Text, wenn erfasst
// Personenbezug: KEIN Name, KEINE uid — nur das Pseudonym, das formativ selbst vergeben hat. Der
// eigene Name im Text wird wie im Livepfad zu «[Name]» (maskOwnName). Das ist Pseudonymisierung,
// keine Anonymisierung (formativ KONZEPT §9.3): Freitext kann weitere Personenbezüge enthalten.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { htmlToText, maskOwnName } = require('../functions/formativ.js');
const MAX_CHARS = 16000; // wie functions/formativ.js (dort nicht exportiert)

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..', '..', '..');                       // obs-allgemeinbildung (kein Repo)
const REPOS = [resolve(here, '..', '..'), resolve(ROOT, 'evaluator')];
const args = process.argv.slice(2);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const die = (m) => { console.error(`pilot-fangen: ${m}`); process.exit(1); };

function insideRepo(p) {
    let real;
    try { real = realpathSync(p); } catch { real = resolve(p); }
    return REPOS.some((repo) => {
        let r;
        try { r = realpathSync(repo); } catch { return false; }
        const rel = relative(r, real);
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    });
}

const heute = new Date(); const pad = (n) => String(n).padStart(2, '0');
const seit = val('--seit') || `${heute.getFullYear()}-${pad(heute.getMonth() + 1)}-${pad(heute.getDate())}`;
if (!/^\d{4}-\d{2}-\d{2}$/.test(seit)) die('--seit muss YYYY-MM-DD sein');
const seitMs = new Date(`${seit}T00:00:00`).getTime();
const watch = val('--watch') ? Number(val('--watch')) : 0;
if (watch && (!Number.isFinite(watch) || watch < 20)) die('--watch braucht Sekunden >= 20 (Lesekosten, Rate)');

const keyPfad = val('--key');
if (!keyPfad) die('--key <firebase-admin.json> fehlt');
if (insideRepo(resolve(keyPfad))) die('--key liegt in einem Repository; Schlüssel ausserhalb halten');
if (process.env.FIRESTORE_EMULATOR_HOST) die('FIRESTORE_EMULATOR_HOST ist gesetzt; für echte Daten entfernen');

const out = resolve(val('--out') || join(ROOT, '.secrets', 'pilot', seit));
if (insideRepo(out)) die('--out liegt in einem Repository; Pilotdaten gehören nach .secrets/');
mkdirSync(out, { recursive: true });
const VERSIONEN = join(out, 'versionen.jsonl');
const FAELLE = join(out, 'faelle.json');

const { initializeApp, cert } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const app = initializeApp({ credential: cert(JSON.parse(readFileSync(keyPfad, 'utf8'))), projectId: 'interactive-media-2a1fc' }, 'pilot');
const box = getFirestore(app, 'lmsbox');
const rosterDb = getFirestore(app);

const hash = (plain) => createHash('sha256').update(plain).digest('hex').slice(0, 16);
const zuMs = (t) => (t == null ? null : typeof t.toMillis === 'function' ? t.toMillis() : typeof t === 'number' ? t : Date.parse(t) || null);

// Bereits gespeicherte Fassungen (Schlüssel: pseudonym|assignment|sub|frage|hash) — Durchgänge sind idempotent.
const bekannt = new Set();
const versionen = new Map(); // hash-Schlüssel → Eintrag
if (existsSync(VERSIONEN)) {
    for (const z of readFileSync(VERSIONEN, 'utf8').split('\n').filter(Boolean)) {
        const e = JSON.parse(z);
        bekannt.add(e.k); versionen.set(e.k, e);
    }
}
const nameCache = new Map();
async function name(uid) {
    if (!nameCache.has(uid)) { const s = await rosterDb.doc(`students/${uid}`).get(); nameCache.set(uid, s.exists ? (s.get('name') || '') : ''); }
    return nameCache.get(uid);
}

async function durchgang() {
    const usage = (await box.collection('formativUsage').get()).docs;
    const faelle = [];
    let neu = 0, ohneText = 0;
    for (const doc of usage) {
        const d = doc.data();
        const uid = d.uid, assignmentId = d.assignmentId;
        for (const [slotKey, slot] of Object.entries(d.slots || {})) {
            const [subId, questionId] = slotKey.split('::');
            const versuche = [slot, ...(Array.isArray(slot.frueher) ? slot.frueher : [])];
            if (!versuche.some((v) => (zuMs(v.at) ?? 0) >= seitMs)) continue;

            // Aktuellen Entwurf lesen und seine Fassung festhalten (auch ohne neuen Versuch: das ist der Punkt).
            const draft = await box.doc(`drafts/${uid}__${encodeURIComponent(assignmentId)}__${encodeURIComponent(subId)}`).get();
            const pseudo = slot.pseudonym || versuche.find((v) => v.pseudonym)?.pseudonym || null;
            if (draft.exists) {
                const a = (draft.get('answers') || []).find((x) => x.questionId === questionId);
                if (a && a.answer) {
                    const plain = htmlToText(a.answer).slice(0, MAX_CHARS);
                    const h = hash(plain);
                    const k = `${pseudo}|${assignmentId}|${subId}|${questionId}|${h}`;
                    if (!bekannt.has(k)) {
                        const { text: maskiert, masked } = maskOwnName(plain, await name(uid));
                        const eintrag = { k, gesehen: new Date().toISOString(), pseudonym: pseudo, assignmentId, subId, questionId, textHash: h, text: maskiert, names_masked: masked };
                        appendFileSync(VERSIONEN, `${JSON.stringify(eintrag)}\n`);
                        bekannt.add(k); versionen.set(k, eintrag); neu += 1;
                    }
                }
            }

            // Versuche verbinden: Rückmeldung + Text, wenn die Fassung zum Hash erfasst wurde.
            versuche.slice().reverse().forEach((v, i) => {
                if ((zuMs(v.at) ?? 0) < seitMs) return;
                const k = `${v.pseudonym || pseudo}|${assignmentId}|${subId}|${questionId}|${v.textHash}`;
                const fassung = versionen.get(k) || null;
                if (!fassung) ohneText += 1;
                faelle.push({
                    pseudonym: v.pseudonym || pseudo, assignmentId, subId, questionId, versuch: i + 1,
                    at: zuMs(v.at), request_id: v.request_id ?? null, prompt_version: v.prompt_version ?? null,
                    duration_ms: v.duration_ms ?? null, textHash: v.textHash ?? null,
                    text: fassung ? fassung.text : null, text_erfasst: !!fassung,
                    zustand: v.result?.zustand ?? null, kriterien: v.result?.kriterien ?? null,
                });
            });
        }
    }
    writeFileSync(FAELLE, JSON.stringify({ stand: new Date().toISOString(), seit, anzahl: faelle.length, ohne_text: ohneText, faelle }, null, 2));
    console.log(`${new Date().toLocaleTimeString('de-CH')}  Versuche ${faelle.length}  neue Textfassungen ${neu}  Versuche ohne erfassten Text ${ohneText}`);
}

await durchgang();
while (watch) {
    await new Promise((r) => setTimeout(r, watch * 1000));
    try { await durchgang(); } catch (e) { console.error(`pilot-fangen: Durchgang fehlgeschlagen (${e.message}) — nächster Versuch in ${watch}s`); }
}
console.log(`Ausgabe: ${out}`);
