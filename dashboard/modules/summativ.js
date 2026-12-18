//
//  dashboard/modules/summativ.js — the Liveview area «Summative Bewertung».
//
//  CONTRACT.md, «Summative assessment: Liveview area». One class and one page (assignmentId):
//  list of the roster members with status, «Bewertung erstellen» for one, the ticked or all
//  (one after the other, with progress and «Abbrechen»), deductions per question editable with
//  a live preview, print (one A4 sheet per student) and CSV.
//
//  Data: drafts from Firestore (read once, by roster uid, api.js fetchClassPageDrafts); the
//  records only in the local evaluator (/summativ_assess, /summativ_get, /summativ_update).
//  Nothing is written to Firestore, nothing is released to students.
//
//  Everything from drafts, the roster, the evaluator or the model goes into the DOM as text
//  (textContent / value / title), never as HTML. The print window is built from escaped strings.
//
import { state } from './state.js';
import {
    classMembers, listAssignmentIds, fetchClassPageDrafts, summativAssess, summativGet, summativUpdate,
} from './api.js';
import { escapeHtml } from './sanitize.js';
import {
    ARTEN, ART_TEXT, BETRAEGE, SCHRITTE, MAX_BEGRUENDUNG, pruefeAbzuege, punkteFrage, gesamt, zahl, zahlText, schritte,
} from './summativRechnen.js';

const KURZ = 160;   // characters of an answer shown before «mehr»

const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
};
const byNumber = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

const STATUS_TEXT = { nicht: 'nicht bewertet', bewertet: 'bewertet', geaendert: 'geändert' };

/** 'nicht' | 'bewertet' | 'geaendert' — «geändert»: a draft of the page is newer than the one assessed. */
export function statusVon(record, draftStand) {
    if (!record) return 'nicht';
    if (draftStand && (!record.entwurf_stand || String(draftStand) > String(record.entwurf_stand))) return 'geaendert';
    return 'bewertet';
}

/** «06.11.2026» from «06.11.2026 14:30» (or any text starting with a d.m.yyyy date). */
const nurDatum = (x) => (/^\s*(\d{1,2}\.\d{1,2}\.\d{4})/.exec(String(x ?? '')) || [, String(x ?? '').slice(0, 10)])[1];
const punkteText = (fuenftel, max) => `${zahlText(fuenftel)} / ${max}`;
const prozentText = (p) => (p === null || p === undefined ? '–' : `${p} %`);

// ---- print ------------------------------------------------------------------------------------

/**
 * HTML of the print window: one A4 sheet per record. `modus` 'abzuege' (no points, no percent)
 * or 'punkte' (points per question, total, percent); `mitKategorie` adds the category line.
 * Every value is escaped where it enters the template.
 */
export function druckHtml(records, { modus = 'abzuege', mitKategorie = true, klasse = '', kategorien = [] } = {}) {
    const mitPunkten = modus === 'punkte';
    const blaetter = records.map((rec) => {
        const fragen = Array.isArray(rec.fragen) ? rec.fragen : [];
        const g = gesamt(fragen, kategorien);
        const datum = rec.geaendert || rec.erstellt || '';
        const ohne = [];
        const teile = [];
        fragen.forEach((f, i) => {
            const nr = Number.isInteger(f.nr) ? f.nr : i + 1;
            const abzuege = Array.isArray(f.abzuege) ? f.abzuege : [];
            if (!abzuege.length && !mitPunkten) { ohne.push(nr); return; }
            const zeilen = abzuege.map((a) => `<li class="abzug"><span class="betrag">−${escapeHtml(zahlText(schritte(a.betrag) ?? 0))}</span>`
                + ` <span class="art">${escapeHtml(ART_TEXT[a.art] || a.art)}</span>`
                + `${a.begruendung ? ` <span class="grund">· ${escapeHtml(a.begruendung)}</span>` : ''}</li>`).join('');
            const p = punkteFrage(f);
            teile.push(`<section class="frage">
                <div class="frage-kopf"><span class="nr">Frage ${nr}</span>${mitPunkten ? ` <span class="fp">${escapeHtml(punkteText(p, 1))} ${p === SCHRITTE ? 'Punkt' : 'Punkte'}</span>` : ''}</div>
                <div class="ftext">${escapeHtml(f.question_text || '')}</div>
                ${zeilen ? `<ul class="abzuege">${zeilen}</ul>` : '<div class="kein-abzug">ohne Abzug</div>'}
            </section>`);
        });
        const ohneZeile = !mitPunkten && ohne.length
            ? `<p class="ohne-abzug">Ohne Abzug: ${ohne.length === 1 ? 'Frage' : 'Fragen'} ${ohne.join(', ')}</p>` : '';
        const total = mitPunkten ? `<p class="total">Total: ${escapeHtml(punkteText(g.fuenftel, g.max))} Punkte · ${escapeHtml(prozentText(g.prozent))}</p>` : '';
        const kat = mitKategorie && g.kategorie_text ? `<p class="kategorie">Beurteilung: <strong>${escapeHtml(g.kategorie_text)}</strong></p>` : '';
        return `<article class="blatt">
            <header>
                <h1>${escapeHtml(rec.titel || rec.assignment_id || '')}</h1>
                <p class="meta"><strong>${escapeHtml(rec.student_name || '')}</strong>${klasse ? ` · ${escapeHtml(klasse)}` : ''}${datum ? ` · bewertet am ${escapeHtml(nurDatum(datum))}` : ''}</p>
            </header>
            ${teile.join('')}
            ${ohneZeile}
            <footer>${total}${kat}</footer>
        </article>`;
    }).join('');
    const titel = `Summativ_${klasse}_${records[0]?.assignment_id || ''}`.replace(/[\s\W]+/g, '_');
    return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${escapeHtml(titel)}</title>
<style>
  @page { size: A4; margin: 16mm 16mm 18mm; }
  body { font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #1f2937; font-size: 10.5pt; line-height: 1.4; margin: 0; }
  .blatt { page-break-after: always; break-after: page; }
  .blatt:last-child { page-break-after: auto; break-after: auto; }
  header { border-bottom: 2px solid #1e3a8a; margin-bottom: 10px; padding-bottom: 4px; }
  h1 { font-size: 15pt; margin: 0 0 2px; color: #1e3a8a; }
  .meta { margin: 0; color: #374151; }
  .frage { margin: 0 0 8px; padding: 0 0 6px; border-bottom: 1px solid #e5e7eb; break-inside: avoid; }
  .frage-kopf { display: flex; justify-content: space-between; font-weight: 700; color: #1e3a8a; }
  .ftext { color: #374151; margin: 1px 0 3px; }
  .abzuege { margin: 0; padding-left: 16px; }
  .abzug { margin: 1px 0; }
  .betrag { font-weight: 700; color: #b91c1c; }
  .art { font-weight: 600; }
  .kein-abzug, .ohne-abzug { color: #4b5563; font-style: italic; }
  footer { margin-top: 10px; }
  .total, .kategorie { font-size: 11.5pt; margin: 4px 0; }
  .kategorie strong { color: #1e3a8a; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head>
<body>${blaetter}</body></html>`;
}

/** CSV rows (semicolon, decimal comma): Name; F1 … Fn; Total; Max; Prozent; Kategorie. */
export function csvText(records, kategorien = []) {
    const n = Math.max(0, ...records.map((r) => (Array.isArray(r.fragen) ? r.fragen.length : 0)));
    const q = (v) => {
        const s = String(v ?? '');
        return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const komma = (fuenftel) => zahlText(fuenftel).replace('.', ',');
    const kopf = ['Name', ...Array.from({ length: n }, (_, i) => `F${i + 1}`), 'Total', 'Max', 'Prozent', 'Kategorie'];
    const zeilen = records.map((r) => {
        const fragen = Array.isArray(r.fragen) ? r.fragen : [];
        const g = gesamt(fragen, kategorien);
        return [r.student_name, ...Array.from({ length: n }, (_, i) => (fragen[i] ? komma(punkteFrage(fragen[i])) : '')),
            komma(g.fuenftel), g.max, g.prozent ?? '', g.kategorie_text ?? ''].map(q).join(';');
    });
    return [kopf.join(';'), ...zeilen].join('\r\n');
}

function downloadCsv(content, filename) {
    const blob = new Blob(['﻿' + content], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---- the area -----------------------------------------------------------------------------------

/**
 * @param {{ openBtn: HTMLElement, view: HTMLElement, hide: HTMLElement[], getSelection: () => ({cls, assId}) }} opts
 */
export function setupSummativ({ openBtn, view, hide = [], getSelection = () => ({}) }) {
    const s = {
        cls: '', ass: '', members: [], drafts: new Map(), records: {}, kategorien: [],
        edits: new Map(),        // name -> Map(qid -> abzuege[]) not saved yet
        offen: new Set(),        // names whose detail is open
        laeuft: false, abbrechen: false, fehler: new Map(), ladeNr: 0,
    };

    // ---- skeleton (static text only) ----
    view.textContent = '';
    view.classList.add('sm-view');
    const kopf = el('div', 'sm-kopf');
    const titel = el('h2', 'sm-titel', '📝 Summative Bewertung');
    const zurueck = el('button', 'sm-zurueck', '← Live-Ansicht');
    zurueck.type = 'button';
    kopf.append(titel, zurueck);

    const wahl = el('div', 'sm-wahl-leiste');
    const klasseSel = el('select', 'sm-klasse');
    const seiteSel = el('select', 'sm-seite');
    const ladenBtn = el('button', 'sm-laden', '🔄 Laden');
    ladenBtn.type = 'button';
    const lbl = (text, ctl) => { const l = el('label', 'sm-feld'); l.append(el('span', null, text), ctl); return l; };
    wahl.append(lbl('Klasse', klasseSel), lbl('Seite', seiteSel), ladenBtn);

    const aktionen = el('div', 'sm-aktionen');
    const alleWahl = el('input', 'sm-alle-wahl');
    alleWahl.type = 'checkbox';
    alleWahl.title = 'Alle auswählen';
    const auswahlBtn = el('button', 'sm-auswahl-btn', '⚡ Ausgewählte bewerten');
    const klasseBtn = el('button', 'sm-klasse-btn', '⚡ Ganze Klasse bewerten');
    const abbrechenBtn = el('button', 'sm-abbrechen', 'Abbrechen');
    const fortschritt = el('span', 'sm-fortschritt');
    const druckBtn = el('button', 'sm-drucken', '🖨️ Drucken');
    const csvBtn = el('button', 'sm-csv', '📊 CSV');
    for (const b of [auswahlBtn, klasseBtn, abbrechenBtn, druckBtn, csvBtn]) b.type = 'button';
    abbrechenBtn.hidden = true;
    const alleLbl = el('label', 'sm-alle-lbl');
    alleLbl.append(alleWahl, el('span', null, 'alle'));
    aktionen.append(alleLbl, auswahlBtn, klasseBtn, abbrechenBtn, fortschritt, el('span', 'sm-luecke'), druckBtn, csvBtn);

    const meldung = el('div', 'sm-meldung-oben');
    const liste = el('div', 'sm-liste');
    const hinweis = el('p', 'sm-hinweis', 'Nur für die Lehrperson: die Bewertung bleibt im lokalen Evaluator, nichts geht an die Lernenden. Jede Frage 1 Punkt, Abzüge in Schritten von 0.2.');
    view.append(kopf, wahl, aktionen, meldung, liste, hinweis);

    // ---- open / close ----
    const zeigen = (an) => {
        view.hidden = !an;
        for (const h of hide) if (h) h.hidden = an;
        openBtn.classList.toggle('aktiv', an);
    };
    openBtn.addEventListener('click', async () => {
        if (!view.hidden) { zeigen(false); return; }
        zeigen(true);
        await fuelleWahl();
    });
    zurueck.addEventListener('click', () => zeigen(false));

    async function fuelleWahl() {
        const { cls, assId } = getSelection();
        const klassen = Object.keys(state.draftsMap || {}).sort(byNumber);
        const altK = klasseSel.value || cls || '';
        klasseSel.textContent = '';
        klasseSel.append(new Option('– Klasse –', ''));
        for (const k of klassen) klasseSel.append(new Option(k, k));
        if (klassen.includes(altK)) klasseSel.value = altK;
        let seiten = [];
        try { seiten = await listAssignmentIds(); } catch (e) { meldung.textContent = 'Seiten konnten nicht geladen werden.'; }
        const altS = seiteSel.value || assId || '';
        seiteSel.textContent = '';
        seiteSel.append(new Option('– Seite –', ''));
        for (const a of seiten) seiteSel.append(new Option(a, a));
        if (seiten.includes(altS)) seiteSel.value = altS;
        if (klasseSel.value && seiteSel.value && (klasseSel.value !== s.cls || seiteSel.value !== s.ass)) await laden();
        else zeichneListe();
    }
    klasseSel.addEventListener('change', () => laden());
    seiteSel.addEventListener('change', () => laden());
    ladenBtn.addEventListener('click', () => laden());

    // ---- load ----
    async function laden() {
        if (s.laeuft) return;
        const nr = ++s.ladeNr;
        s.cls = klasseSel.value;
        s.ass = seiteSel.value;
        s.records = {};
        s.edits = new Map();
        s.fehler = new Map();
        s.drafts = new Map();
        s.members = s.cls ? classMembers(s.cls) : [];
        meldung.textContent = '';
        if (!s.cls || !s.ass) { zeichneListe(); return; }
        liste.textContent = 'Lade …';
        try {
            const drafts = await fetchClassPageDrafts(s.cls, s.ass);
            if (nr !== s.ladeNr) return;
            s.drafts = drafts;
        } catch (e) {
            console.error('[summativ] drafts:', e);
            meldung.textContent = 'Antworten konnten nicht geladen werden.';
        }
        const antwort = await summativGet(s.cls, s.ass, s.members.map((m) => m.name));
        if (nr !== s.ladeNr) return;
        if (antwort.error) {
            meldung.textContent = `Evaluator: ${antwort.error}`;
        } else {
            s.records = antwort.data && typeof antwort.data === 'object' ? antwort.data : {};
            if (Array.isArray(antwort.kategorien)) s.kategorien = antwort.kategorien;
        }
        zeichneListe();
    }

    const recordVon = (name) => {
        const r = s.records[name];
        return r && typeof r === 'object' && Array.isArray(r.fragen) ? r : null;
    };
    /** The questions as shown: saved record with unsaved edits applied. */
    const fragenMitEdits = (name) => {
        const rec = recordVon(name);
        if (!rec) return [];
        const e = s.edits.get(name);
        return rec.fragen.map((f) => (e?.has(f.question_id) ? { ...f, abzuege: e.get(f.question_id) } : f));
    };

    // ---- list ----
    function zeichneListe() {
        liste.textContent = '';
        alleWahl.checked = false;
        const bereit = !!(s.cls && s.ass);
        for (const b of [auswahlBtn, klasseBtn, druckBtn, csvBtn]) b.disabled = !bereit || s.laeuft;
        if (!bereit) { liste.append(el('p', 'sm-leer', 'Klasse und Seite wählen.')); return; }
        if (!s.members.length) { liste.append(el('p', 'sm-leer', 'Diese Klasse hat keine Lernenden.')); return; }
        const zusammen = { nicht: 0, bewertet: 0, geaendert: 0 };
        for (const m of s.members) {
            const z = zeile(m);
            zusammen[z.dataset.status] += 1;
            liste.append(z);
        }
        fortschritt.textContent = s.laeuft ? fortschritt.textContent
            : `${zusammen.bewertet + zusammen.geaendert} von ${s.members.length} bewertet${zusammen.geaendert ? ` · ${zusammen.geaendert} geändert` : ''}`;
    }

    function zeile(m) {
        const rec = recordVon(m.name);
        const draft = s.drafts.get(m.uid);
        const status = statusVon(rec, draft?.stand);
        const z = el('div', 'sm-zeile');
        z.dataset.name = m.name;
        z.dataset.status = status;
        const kopfZ = el('div', 'sm-zeile-kopf');
        const wahlBox = el('input', 'sm-wahl');
        wahlBox.type = 'checkbox';
        wahlBox.title = 'auswählen';
        const name = el('span', 'sm-name', m.name);
        const st = el('span', `sm-status sm-status-${status}`, STATUS_TEXT[status]);
        if (rec?.manuell) st.append(el('span', 'sm-manuell', ' ✎'));
        if (!draft) name.append(el('span', 'sm-ohne', ' (keine Antworten)'));
        const total = el('span', 'sm-total');
        const kat = el('span', 'sm-kategorie');
        const fehler = el('span', 'sm-fehler', s.fehler.get(m.name) || '');
        const erstellen = el('button', 'sm-erstellen', rec ? 'Neu bewerten' : 'Bewertung erstellen');
        erstellen.type = 'button';
        erstellen.disabled = s.laeuft;
        const oeffnen = el('button', 'sm-oeffnen', s.offen.has(m.name) ? 'Schliessen ▴' : 'Bearbeiten ▾');
        oeffnen.type = 'button';
        oeffnen.hidden = !rec;
        kopfZ.append(wahlBox, name, st, total, kat, fehler, erstellen, oeffnen);
        z.append(kopfZ);
        const zeigeTotal = () => {
            const g = gesamt(fragenMitEdits(m.name), s.kategorien);
            total.textContent = rec ? `${punkteText(g.fuenftel, g.max)} · ${prozentText(g.prozent)}` : '';
            kat.textContent = rec && g.kategorie_text ? g.kategorie_text : '';
            kat.dataset.kategorie = rec && g.kategorie ? g.kategorie : '';
        };
        zeigeTotal();

        erstellen.addEventListener('click', async () => {
            if (rec && !window.confirm(`Die Bewertung von ${m.name} wird ersetzt (die bisherige bleibt als frühere Fassung gespeichert). Fortfahren?`)) return;
            await lauf([m]);
        });
        oeffnen.addEventListener('click', () => {
            if (s.offen.has(m.name)) s.offen.delete(m.name); else s.offen.add(m.name);
            z.replaceWith(zeile(m));
        });
        if (rec && s.offen.has(m.name)) z.append(detail(m, rec, zeigeTotal));
        return z;
    }

    // ---- detail: questions and deductions ----
    function detail(m, rec, zeigeTotal) {
        const box = el('div', 'sm-detail');
        if (rec.geaendert || rec.erstellt) box.append(el('p', 'sm-datum', `Bewertet am ${rec.erstellt || ''}${rec.geaendert ? ` · von Hand geändert am ${rec.geaendert}` : ''}`));
        for (const f of rec.fragen) box.append(frageBlock(m, f, zeigeTotal));
        return box;
    }

    function frageBlock(m, f, zeigeTotal) {
        const qid = f.question_id;
        const block = el('div', 'sm-frage');
        block.dataset.qid = String(qid);
        const k = el('div', 'sm-frage-kopf');
        const punkte = el('span', 'sm-punkte');
        k.append(el('span', 'sm-nr', `Frage ${f.nr ?? ''}`), el('span', 'sm-ftext', f.question_text || ''), punkte);
        block.append(k);

        const antwort = String(f.antwort ?? '');
        const ant = el('details', 'sm-antwort');
        const kurz = antwort.length > KURZ ? `${antwort.slice(0, KURZ)} …` : antwort;
        ant.append(el('summary', null, f.beantwortet ? `Antwort: ${kurz}` : 'Antwort: – (nicht beantwortet)'), el('div', 'sm-antwort-voll', antwort));
        const loe = el('details', 'sm-loesung');
        loe.append(el('summary', null, 'Musterlösung'), el('div', 'sm-loesung-text', f.musterloesung || '–'));
        block.append(ant, loe);
        for (const h of Array.isArray(f.hinweise) ? f.hinweise : []) block.append(el('p', 'sm-hinweis-ki', `Hinweis (ohne Abzug): ${h}`));
        if (f.werte?.unsicher) block.append(el('p', 'sm-hinweis-ki', '⚠ Modellangabe fehlte oder war ungültig – bitte prüfen.'));

        const abzugListe = el('div', 'sm-abzuege');
        const plus = el('button', 'sm-plus', '+ Abzug');
        plus.type = 'button';
        const speichern = el('button', 'sm-speichern', 'Speichern');
        speichern.type = 'button';
        const verwerfen = el('button', 'sm-verwerfen', 'Verwerfen');
        verwerfen.type = 'button';
        const info = el('span', 'sm-meldung');
        const fuss = el('div', 'sm-frage-fuss');
        fuss.append(plus, speichern, verwerfen, info);
        block.append(abzugListe, fuss);

        const aktuell = () => s.edits.get(m.name)?.get(qid) ?? (Array.isArray(f.abzuege) ? f.abzuege : []);
        const setze = (liste) => {
            if (!s.edits.has(m.name)) s.edits.set(m.name, new Map());
            s.edits.get(m.name).set(qid, liste);
            auffrischen();
        };
        const geaendert = () => s.edits.get(m.name)?.has(qid) ?? false;

        function auffrischen(neuZeichnen = false) {
            const liste = aktuell();
            const p = pruefeAbzuege(liste);
            punkte.textContent = p.ok ? `${zahlText(SCHRITTE - p.summe)} / 1` : '– / 1';
            punkte.dataset.fuenftel = p.ok ? String(SCHRITTE - p.summe) : '';
            info.textContent = p.ok ? (geaendert() ? 'nicht gespeichert' : '') : p.fehler;
            info.classList.toggle('sm-ungueltig', !p.ok);
            speichern.disabled = !geaendert() || !p.ok || s.laeuft;
            verwerfen.hidden = !geaendert();
            if (neuZeichnen) zeichneAbzuege();
            zeigeTotal();
        }

        function zeichneAbzuege() {
            abzugListe.textContent = '';
            const liste = aktuell();
            if (!liste.length) abzugListe.append(el('p', 'sm-kein-abzug', 'ohne Abzug'));
            liste.forEach((a, i) => {
                const zeileA = el('div', 'sm-abzug');
                const art = el('select', 'sm-art');
                for (const x of ARTEN) art.append(new Option(ART_TEXT[x], x));
                art.value = ARTEN.includes(a.art) ? a.art : ARTEN[0];
                const betrag = el('select', 'sm-betrag');
                for (const b of BETRAEGE) betrag.append(new Option(`−${zahlText(schritte(b))}`, String(b)));
                const sch = schritte(a.betrag);
                betrag.value = sch ? String(zahl(sch)) : '0.2';
                const grund = el('input', 'sm-grund');
                grund.type = 'text';
                grund.maxLength = MAX_BEGRUENDUNG;
                grund.placeholder = 'Begründung';
                grund.value = String(a.begruendung ?? '');
                const weg = el('button', 'sm-weg', '✕');
                weg.type = 'button';
                weg.title = 'Abzug löschen';
                const neu = () => aktuell().map((x, j) => (j === i
                    ? { art: art.value, betrag: Number(betrag.value), begruendung: grund.value } : { ...x }));
                art.addEventListener('change', () => setze(neu()));
                betrag.addEventListener('change', () => setze(neu()));
                grund.addEventListener('input', () => setze(neu()));
                weg.addEventListener('click', () => { setze(aktuell().filter((_, j) => j !== i)); zeichneAbzuege(); });
                zeileA.append(betrag, art, grund, weg);
                if (a.quelle === 'ki') zeileA.append(el('span', 'sm-quelle', 'KI'));
                abzugListe.append(zeileA);
            });
        }

        plus.addEventListener('click', () => {
            setze([...aktuell().map((x) => ({ ...x })), { art: 'vollstaendigkeit', betrag: 0.2, begruendung: '' }]);
            zeichneAbzuege();
            abzugListe.querySelector('.sm-abzug:last-child .sm-grund')?.focus();
        });
        verwerfen.addEventListener('click', () => {
            s.edits.get(m.name)?.delete(qid);
            auffrischen(true);
        });
        speichern.addEventListener('click', async () => {
            const liste = aktuell().map((a) => ({ art: a.art, betrag: Number(a.betrag), begruendung: String(a.begruendung ?? '').trim() }));
            if (!pruefeAbzuege(liste).ok) return;
            speichern.disabled = true;
            info.textContent = '⏳ speichere …';
            const r = await summativUpdate(s.cls, s.ass, m.name, qid, liste);
            if (r.error) { info.textContent = `❌ ${r.error}`; speichern.disabled = false; return; }
            s.records[m.name] = r.data;
            if (Array.isArray(r.kategorien)) s.kategorien = r.kategorien;
            s.edits.get(m.name)?.delete(qid);
            const zeileAlt = liste_zeile(m.name);
            if (zeileAlt) zeileAlt.replaceWith(zeile(m));
            liste_zeile(m.name)?.querySelector(`.sm-frage[data-qid="${CSS.escape(String(qid))}"] .sm-meldung`)?.replaceChildren('✓ gespeichert');
        });

        zeichneAbzuege();
        auffrischen();
        return block;
    }
    const liste_zeile = (name) => [...liste.querySelectorAll('.sm-zeile')].find((z) => z.dataset.name === name);

    // ---- making records: one after the other ----
    async function lauf(personen) {
        if (s.laeuft || !personen.length) return;
        s.laeuft = true;
        s.abbrechen = false;
        abbrechenBtn.hidden = false;
        abbrechenBtn.disabled = false;
        let fertig = 0;
        let fehlerZahl = 0;
        const zeigeStand = (extra = '') => {
            fortschritt.textContent = `${fertig} / ${personen.length}${fehlerZahl ? ` · ${fehlerZahl} Fehler` : ''}${extra}`;
        };
        zeichneListe();
        zeigeStand();
        for (const m of personen) {
            if (s.abbrechen) break;
            liste_zeile(m.name)?.classList.add('sm-in-arbeit');
            const draft = s.drafts.get(m.uid);
            const data = draft?.data || { assignments: { [s.ass]: {} } };
            const r = await summativAssess(s.cls, s.ass, m.name, data, draft?.stand || null);
            if (r.error) {
                fehlerZahl += 1;
                s.fehler.set(m.name, `❌ ${r.error}`);
            } else {
                s.fehler.delete(m.name);
                s.records[m.name] = r.data;
                s.edits.delete(m.name);
                if (Array.isArray(r.kategorien)) s.kategorien = r.kategorien;
            }
            fertig += 1;
            const alt = liste_zeile(m.name);
            if (alt) alt.replaceWith(zeile(m));
            zeigeStand();
        }
        const abgebrochen = s.abbrechen && fertig < personen.length;
        s.laeuft = false;
        abbrechenBtn.hidden = true;
        zeichneListe();
        zeigeStand(abgebrochen ? ' · abgebrochen' : ' · fertig');
    }
    abbrechenBtn.addEventListener('click', () => { s.abbrechen = true; abbrechenBtn.disabled = true; });

    const gewaehlte = () => [...liste.querySelectorAll('.sm-zeile')]
        .filter((z) => z.querySelector('.sm-wahl')?.checked)
        .map((z) => s.members.find((m) => m.name === z.dataset.name)).filter(Boolean);
    const bestaetigen = (personen) => {
        const mit = personen.filter((m) => recordVon(m.name)).length;
        return !mit || window.confirm(`${mit} bestehende Bewertung(en) werden ersetzt (die bisherige bleibt als frühere Fassung gespeichert). Fortfahren?`);
    };
    alleWahl.addEventListener('change', () => liste.querySelectorAll('.sm-wahl').forEach((c) => { c.checked = alleWahl.checked; }));
    auswahlBtn.addEventListener('click', async () => {
        const p = gewaehlte();
        if (!p.length) { meldung.textContent = 'Niemand ausgewählt.'; return; }
        meldung.textContent = '';
        if (bestaetigen(p)) await lauf(p);
    });
    klasseBtn.addEventListener('click', async () => {
        meldung.textContent = '';
        if (bestaetigen(s.members)) await lauf([...s.members]);
    });

    // ---- print and CSV ----
    const druckRecords = () => {
        const wahlNamen = new Set(gewaehlte().map((m) => m.name));
        return s.members.filter((m) => (!wahlNamen.size || wahlNamen.has(m.name)) && recordVon(m.name))
            .map((m) => ({ ...recordVon(m.name), fragen: fragenMitEdits(m.name) }));
    };

    druckBtn.addEventListener('click', () => {
        const recs = druckRecords();
        if (!recs.length) { meldung.textContent = 'Keine Bewertung zum Drucken (zuerst «Bewertung erstellen»).'; return; }
        meldung.textContent = '';
        druckDialog(recs.length, (modus, mitKategorie) => {
            const w = window.open('', '_blank');
            if (!w) { meldung.textContent = 'Das Druckfenster wurde blockiert.'; return; }
            w.document.write(druckHtml(recs, { modus, mitKategorie, klasse: s.cls, kategorien: s.kategorien }));
            w.document.close();
        });
    });
    csvBtn.addEventListener('click', () => {
        const recs = s.members.filter((m) => recordVon(m.name)).map((m) => ({ ...recordVon(m.name), fragen: fragenMitEdits(m.name) }));
        if (!recs.length) { meldung.textContent = 'Keine Bewertung für den Export.'; return; }
        downloadCsv(csvText(recs, s.kategorien), `Summativ_${s.cls}_${s.ass}.csv`.replace(/[^\w.äöüÄÖÜ-]+/g, '_'));
    });

    function druckDialog(anzahl, weiter) {
        const overlay = el('div', 'sm-druck-overlay');
        const box = el('div', 'sm-druck-dialog');
        box.append(el('h3', null, 'Summative Bewertung drucken'), el('p', null, `${anzahl} ${anzahl === 1 ? 'Blatt' : 'Blätter'} (A4, eines pro Person)`));
        const radio = (wert, text, an) => {
            const l = el('label', 'sm-druck-option');
            const r = el('input');
            r.type = 'radio';
            r.name = 'sm-druckmodus';
            r.value = wert;
            r.checked = an;
            l.append(r, el('span', null, text));
            return l;
        };
        const kat = el('input', 'sm-druck-kategorie');
        kat.type = 'checkbox';
        kat.checked = true;
        const katLbl = el('label', 'sm-druck-option');
        katLbl.append(kat, el('span', null, 'Kategorie drucken'));
        const los = el('button', 'sm-druck-los', 'Drucken');
        const nein = el('button', 'sm-druck-nein', 'Abbrechen');
        los.type = 'button';
        nein.type = 'button';
        const knoepfe = el('div', 'sm-druck-knoepfe');
        knoepfe.append(nein, los);
        box.append(radio('abzuege', 'Nur Abzüge', true), radio('punkte', 'Abzüge und Punkte', false), katLbl, knoepfe);
        overlay.append(box);
        document.body.append(overlay);
        const zu = () => overlay.remove();
        nein.addEventListener('click', zu);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) zu(); });
        los.addEventListener('click', () => {
            const modus = box.querySelector('input[name="sm-druckmodus"]:checked')?.value || 'abzuege';
            zu();
            weiter(modus, kat.checked);
        });
    }

    zeichneListe();
    return { laden, zeigen };
}
