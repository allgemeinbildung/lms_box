//
//  js/studentFeedback.js — the released assessment under each editor of this frame.
//
//  Reads feedbackReleased/{uid__assignmentId} once when the page loads (Firestore Lite: no
//  listener). The document is already filtered by the dashboard (CONTRACT.md, «Release
//  filter» and «Release of a 0–5 entry»); it carries no name. Every text goes into the DOM
//  as text, never as HTML.
//
//  0-5 (`skala: 5`): badge «x/5», «Vollständigkeit x/5», «Korrektheit x/5», the overall
//  value of the whole assignment, and the lock of this sub-assignment («Bewertet am …»).
//  Old format (no `skala`, 0-3): «x Punkte» as before, no overall value, no lock.
//
//  While SUMMATIV_FUER_LERNENDE (js/summativ-flag.js) is false, everything 0-5 is left out: no
//  badge, no values, no overall value, no «Bewertet am», no lock. Old format as before.
//
import { getReleasedFeedback } from './api.js';
import { setLocked, isLocked } from './renderer.js';
import { SUMMATIV_FUER_LERNENDE } from './summativ-flag.js';

const SKALA = 5;
const istSkala5 = (x) => Number(x?.skala) === SKALA;

const FARBE = { rot: '#ef4444', gelb: '#f59e0b', gruen: '#22c55e' };

/**
 * Colour name of one number. 0-5: below 3 red, 3 yellow, 4 and 5 green.
 * Old format 0-3: 2 orange («gelb»), 3 green, anything else red.
 */
export function farbName(wert, neu) {
    const n = Number(wert);
    if (neu) {
        if (n >= 4) return 'gruen';
        if (n >= 3) return 'gelb';
        return 'rot';
    }
    if (n === 3) return 'gruen';
    if (n === 2) return 'gelb';
    return 'rot';
}

const ganz05 = (v) => (Number.isInteger(v) && v >= 0 && v <= SKALA ? v : null);

function badge(text, farbe, cls, title = '') {
    const b = document.createElement('span');
    b.className = `rm-badge ${cls}`;
    b.dataset.farbe = farbe;
    b.style.cssText = `background:${FARBE[farbe]}; color:white; padding:2px 8px; border-radius:4px; font-size:0.8em; font-weight:bold; white-space:nowrap;`;
    b.textContent = text;
    if (title) b.title = title;
    return b;
}

/** `dd.mm.yyyy` from date_str («06.11.2026 14:30»), else from publishedAt, else null. */
export function bewertetAm(data) {
    const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(String(data?.date_str ?? '').trim());
    if (m) return `${m[1].padStart(2, '0')}.${m[2].padStart(2, '0')}.${m[3]}`;
    const d = data?.publishedAt?.toDate?.();
    if (d instanceof Date && !Number.isNaN(d.getTime())) {
        return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
    }
    return null;
}

/** A usable `gesamt` of a 0-5 document, or null. */
function gueltigerGesamt(g) {
    if (!g || typeof g !== 'object') return null;
    const wert = Number(g.wert);
    const prozent = Number(g.prozent);
    if (!Number.isFinite(wert) || wert < 0 || wert > SKALA) return null;
    if (!Number.isInteger(prozent) || prozent < 0 || prozent > 100) return null;
    return { wert, prozent };
}

/** Removes what an earlier call drew (the function is idempotent). */
function aufraeumen() {
    document.querySelectorAll('.released-feedback, .bewertet-hinweis, .gesamt-aufgabe').forEach((n) => n.remove());
}

export const fetchAndRenderStudentFeedback = async (assignmentId, subId) => {
    let data = null;
    try {
        const res = await getReleasedFeedback(assignmentId);
        data = res.found ? res.data : null;
    } catch (e) {
        return;   // silent: the page stays as it is, editable
    }
    aufraeumen();
    if (!data) {
        // No release (or it was withdrawn): nothing to show, nothing locked.
        if (isLocked()) setLocked(false);
        return;
    }
    try {
        render(data, subId);
    } catch (e) {
        // Rendering must never leave the page half locked without a reason shown.
        console.error('[feedback] render:', e);
    }
};

function render(data, subId) {
    // Summative 0-5 hidden from students: a 0-5 document shows nothing, 0-5 results are skipped.
    const docNeu = istSkala5(data);
    if (docNeu && !SUMMATIV_FUER_LERNENDE) {
        if (isLocked()) setLocked(false);
        return;
    }
    const results = (Array.isArray(data.results) ? data.results : []).filter((r) =>
        typeof r?.question_id === 'string' && r.question_id.startsWith(`${subId}_`)
        && (SUMMATIV_FUER_LERNENDE || !istSkala5(r)));
    const settings = data.releaseSettings || { kurzbericht: true, ausfuehrlich: true, punkte: true };
    const punkte = settings.punkte !== false;
    const sanitizedSubId = String(subId).replace(/[^a-zA-Z0-9-_]/g, '-');
    const renderer = document.getElementById('content-renderer');

    results.forEach((item) => {
        const questionId = item.question_id.substring(subId.length + 1);
        const sanitizedQuestionId = String(questionId).replace(/[^a-zA-Z0-9-_]/g, '-');
        const editorDiv = document.getElementById(`quill-editor-${sanitizedSubId}-${sanitizedQuestionId}`);
        const questionBlock = editorDiv?.closest('.question-block');
        if (!questionBlock) return;
        const neu = istSkala5(item);

        const block = document.createElement('div');
        block.className = 'released-feedback';
        block.style.cssText = 'margin-top: 8px; background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 6px; padding: 8px 12px; color: #334155;';

        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap;';

        if (punkte && item.score !== undefined && item.score !== null) {
            row.appendChild(neu
                ? badge(`${item.score}/5`, farbName(item.score, true), 'rm-score', 'Punkte (Vollständigkeit doppelt gezählt)')
                : badge(`${item.score} Punkte`, farbName(item.score, false), 'rm-score'));
        }
        if (punkte && neu) {
            const v = ganz05(item.completeness_score);
            const k = ganz05(item.correctness_score);
            if (v !== null) row.appendChild(badge(`Vollständigkeit ${v}/5`, farbName(v, true), 'rm-v', 'Wie viel von dem, was die Frage verlangt, angesprochen ist'));
            if (k !== null) row.appendChild(badge(`Korrektheit ${k}/5`, farbName(k, true), 'rm-k', 'Nur Sachfehler senken diesen Wert'));
        }

        if (settings.kurzbericht !== false && item.concise_feedback) {
            const concise = document.createElement('span');
            concise.className = 'rm-kurz';
            concise.style.cssText = 'font-size: 0.9em; font-weight: 600; color: #334155;';
            concise.textContent = item.concise_feedback;
            row.appendChild(concise);
        }

        if (row.hasChildNodes()) block.appendChild(row);

        if (settings.ausfuehrlich !== false && item.detailed_feedback) {
            const detail = document.createElement('div');
            detail.className = 'rm-lang';
            detail.style.cssText = 'font-size: 0.85em; color: #555; background: white; padding: 6px 8px; border-left: 3px solid #bae6fd; margin-top: 6px; border-radius: 0 4px 4px 0;';
            detail.textContent = item.detailed_feedback;
            block.appendChild(detail);
        }

        if (block.hasChildNodes()) questionBlock.appendChild(block);
    });

    // Lock: a released 0-5 assessment that covers this sub-assignment. Old format never locks.
    const gesperrt = docNeu && results.some(istSkala5);
    if (gesperrt && renderer) {
        const hinweis = document.createElement('div');
        hinweis.className = 'bewertet-hinweis';
        const am = bewertetAm(data);
        hinweis.textContent = am ? `Bewertet am ${am}` : 'Bewertet';
        hinweis.title = 'Diese Teilaufgabe ist bewertet. Die Antworten können nicht mehr geändert werden.';
        renderer.prepend(hinweis);
    }
    if (gesperrt !== isLocked()) setLocked(gesperrt);

    // Overall value of the whole assignment: the same document in every frame of the page.
    const g = docNeu && punkte ? gueltigerGesamt(data.gesamt) : null;
    if (g && renderer) {
        const box = document.createElement('div');
        box.className = 'gesamt-aufgabe';
        const label = document.createElement('span');
        label.textContent = 'Gesamt Aufgabe:';
        box.append(label, badge(`${g.wert.toFixed(1)}/5 · ${g.prozent} %`, farbName(g.wert, true), 'rm-gesamt',
            'Alle Fragen des Auftrags, auch unbeantwortete (mit 0); Vollständigkeit doppelt gezählt'));
        renderer.appendChild(box);
    }
}
