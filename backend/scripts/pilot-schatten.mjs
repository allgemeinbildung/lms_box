#!/usr/bin/env node
// Pilot: Schattenlauf. Die mit pilot-fangen.mjs erfassten Texte laufen nachträglich durch Gemma 4 31B
// bei Infomaniak — mit derselben Anfrage wie im Livepfad (buildRequest) und demselben Hinweisstil
// «fragen» —, damit zu jedem Versuch das tatsächliche Feedback und das Infomaniak-Feedback
// nebeneinanderstehen. Die Lernenden sehen davon nichts; es schreibt nichts in Firestore.
//
//   node scripts/pilot-schatten.mjs --key <firebase-admin.json> --faelle <.../faelle.json>
//        [--max <n>] [--trocken] [--stil fragen|keiner] [--pause <ms>]
//
// ÜBERMITTLUNG (Router §4): Echte, maskierte Lernendentexte gehen an Infomaniak (Genf). Voraussetzung ist
// die Einwilligung von Lernenden UND Schule, die Infomaniak nennt (Pietro bestätigt am 02.11.2026).
// Es geht NIE ein Name oder eine uid mit: nur Aufgabe, Rubrik und der bereits maskierte Text.
// Braucht INFOMANIAK_API_TOKEN und FORMATIV_INFOMANIAK_PRODUKT in der Umgebung.
import { readFileSync, writeFileSync, appendFileSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildRequest, findQuestion } = require('../functions/formativ.js');

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..', '..', '..');
const REPOS = [resolve(here, '..', '..'), resolve(ROOT, 'evaluator')];
const KERN = resolve(ROOT, '..', 'formativ', 'kern', 'src');
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const die = (m) => { console.error(`pilot-schatten: ${m}`); process.exit(1); };
const innerhalbRepo = (p) => {
    let real; try { real = realpathSync(p); } catch { real = resolve(p); }
    return REPOS.some((repo) => { try { const rel = relative(realpathSync(repo), real); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)); } catch { return false; } });
};

const trocken = has('--trocken');
const faellePfad = val('--faelle'); if (!faellePfad) die('--faelle <faelle.json> fehlt');
if (innerhalbRepo(resolve(faellePfad))) die('--faelle liegt in einem Repository; Pilotdaten gehören nach .secrets/');
const stil = val('--stil') ?? 'fragen';
if (!['fragen', 'keiner'].includes(stil)) die('--stil kennt fragen oder keiner');
const max = val('--max') ? Number(val('--max')) : Infinity;
const pause = val('--pause') ? Number(val('--pause')) : 0;
if (!trocken && (!process.env.INFOMANIAK_API_TOKEN || !process.env.FORMATIV_INFOMANIAK_PRODUKT)) die('INFOMANIAK_API_TOKEN und FORMATIV_INFOMANIAK_PRODUKT fehlen in der Umgebung');

const { bewerten } = await import(pathToFileURL(join(KERN, 'index.js')).href);
const { erstelleInfomaniakAdapter } = await import(pathToFileURL(join(KERN, 'adapter', 'infomaniak.js')).href);
const { erstelleSimulationsAdapter, FALL } = await import(pathToFileURL(join(KERN, 'adapter', 'simulation.js')).href);
const adapter = trocken
    ? erstelleSimulationsAdapter({ standardFall: FALL.ERFOLG })
    : erstelleInfomaniakAdapter({ modell: 'google/gemma-4-31B-it', produktId: process.env.FORMATIV_INFOMANIAK_PRODUKT, temperatur: 0.2 });

const key = val('--key'); if (!key) die('--key <firebase-admin.json> fehlt');
if (innerhalbRepo(resolve(key))) die('--key liegt in einem Repository');
if (process.env.FIRESTORE_EMULATOR_HOST) die('FIRESTORE_EMULATOR_HOST ist gesetzt');
const { initializeApp, cert } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const box = getFirestore(initializeApp({ credential: cert(JSON.parse(readFileSync(key, 'utf8'))), projectId: 'interactive-media-2a1fc' }, 'schatten'), 'lmsbox');

const faelle = JSON.parse(readFileSync(faellePfad, 'utf8')).faelle.filter((f) => f.text_erfasst && f.text);
const ordner = dirname(resolve(faellePfad));
const AUSGABE = join(ordner, trocken ? 'schatten-trocken.jsonl' : 'schatten.jsonl');
const fertig = new Set(existsSync(AUSGABE) ? readFileSync(AUSGABE, 'utf8').split('\n').filter(Boolean).map((z) => JSON.parse(z).request_id) : []);

const auftraege = new Map();
async function auftrag(id) {
    if (!auftraege.has(id)) auftraege.set(id, (await box.doc(`assignments/${encodeURIComponent(id)}`).get()).data() ?? null);
    return auftraege.get(id);
}

let n = 0, ok = 0, fehler = 0, uebersprungen = 0;
for (const f of faelle) {
    if (n >= max) break;
    if (fertig.has(f.request_id)) { uebersprungen += 1; continue; }
    n += 1;
    const assignment = await auftrag(f.assignmentId);
    const found = assignment ? findQuestion(assignment, f.subId, f.questionId) : null;
    if (!found) { fehler += 1; appendFileSync(AUSGABE, `${JSON.stringify({ request_id: f.request_id, fehler: 'frage_nicht_gefunden' })}\n`); continue; }
    let body;
    try { body = buildRequest({ assignmentId: f.assignmentId, subId: f.subId, assignment, ...found }, f.text); }
    catch (e) { fehler += 1; appendFileSync(AUSGABE, `${JSON.stringify({ request_id: f.request_id, fehler: e.code || e.message })}\n`); continue; }

    const t0 = Date.now();
    const { status, koerper } = await bewerten({ rohkoerper: JSON.stringify(body), adapter, hinweisStil: stil === 'fragen' ? 'fragen' : null });
    const eintrag = {
        request_id: f.request_id, pseudonym: f.pseudonym, assignmentId: f.assignmentId, subId: f.subId,
        questionId: f.questionId, versuch: f.versuch, textHash: f.textHash,
        original: { prompt_version: f.prompt_version, zustand: f.zustand, kriterien: f.kriterien, duration_ms: f.duration_ms },
        schatten: { anbieter: 'infomaniak', modell: 'google/gemma-4-31B-it', stil, trocken, http: status, dauer_ms: Date.now() - t0,
                    prompt_version: koerper?.meta?.prompt_version ?? null, zustand: koerper?.zustand ?? null, kriterien: koerper?.kriterien ?? null },
    };
    appendFileSync(AUSGABE, `${JSON.stringify(eintrag)}\n`);
    if (status === 200) ok += 1; else fehler += 1;
    process.stdout.write(`  ${n}/${Math.min(faelle.length - fertig.size, max)}  ${status}  ${Date.now() - t0} ms\r`);
    if (pause) await new Promise((r) => setTimeout(r, pause));
}
console.log(`\nSchattenlauf${trocken ? ' (trocken)' : ''}: ${n} Aufrufe, ${ok} ok, ${fehler} Fehler, ${uebersprungen} schon vorhanden. Ausgabe: ${AUSGABE}`);
