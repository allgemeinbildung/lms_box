//
//  dashboard/modules/summativRechnen.js — the arithmetic of the area «Summative Bewertung»,
//  counterpart of evaluator/summativ.py (CONTRACT.md, «Summative assessment»). Pure functions.
//
//  Every question is 1 point in steps of 0.2; everything is counted in whole fifths. The category
//  labels and limits are NOT here: they come with every evaluator response (`kategorien`), so
//  they live in one place (KATEGORIEN in evaluator/summativ.py).
//

export const SCHRITTE = 5;
export const MAX_ABZUEGE = 10;
export const MAX_BEGRUENDUNG = 500;
export const ARTEN = ['vollstaendigkeit', 'korrektheit'];
export const ART_TEXT = { vollstaendigkeit: 'Vollständigkeit', korrektheit: 'Korrektheit' };
/** The amounts a deduction can have. */
export const BETRAEGE = [0.2, 0.4, 0.6, 0.8, 1];

/** 0.2 -> 1 … 1 -> 5; null for anything that is not a positive multiple of 0.2 up to 1. */
export function schritte(betrag) {
    if (betrag === null || betrag === undefined || typeof betrag === 'boolean' || betrag === '') return null;
    const n = Number(typeof betrag === 'string' ? betrag.trim().replace(',', '.') : betrag);
    if (!Number.isFinite(n)) return null;
    const s = n * SCHRITTE;
    const ganz = Math.round(s);
    if (Math.abs(s - ganz) > 1e-6 || ganz < 1 || ganz > SCHRITTE) return null;
    return ganz;
}

/** Fifths -> number with one decimal (3 -> 0.6). */
export const zahl = (fuenftel) => Math.round(fuenftel * 2) / 10;

/** «0.6», «1», «12.4» — dot as decimal mark, no trailing «.0» only for whole numbers in fifths. */
export const zahlText = (fuenftel) => {
    const z = zahl(fuenftel);
    return Number.isInteger(z) ? String(z) : z.toFixed(1);
};

/**
 * Checks a deduction list. `{ ok: true, summe }` (fifths) or `{ ok: false, fehler }` — the same
 * rules the evaluator enforces on /summativ_update.
 */
export function pruefeAbzuege(abzuege) {
    if (!Array.isArray(abzuege)) return { ok: false, fehler: 'keine Liste' };
    if (abzuege.length > MAX_ABZUEGE) return { ok: false, fehler: `höchstens ${MAX_ABZUEGE} Abzüge pro Frage` };
    let summe = 0;
    for (const a of abzuege) {
        if (!a || typeof a !== 'object') return { ok: false, fehler: 'ungültiger Abzug' };
        if (!ARTEN.includes(a.art)) return { ok: false, fehler: 'Art fehlt' };
        const s = schritte(a.betrag);
        if (s === null) return { ok: false, fehler: 'Betrag muss 0.2, 0.4, 0.6, 0.8 oder 1 sein' };
        if (typeof (a.begruendung ?? '') !== 'string') return { ok: false, fehler: 'Begründung ist kein Text' };
        if (String(a.begruendung ?? '').length > MAX_BEGRUENDUNG) return { ok: false, fehler: `Begründung länger als ${MAX_BEGRUENDUNG} Zeichen` };
        summe += s;
    }
    if (summe > SCHRITTE) return { ok: false, fehler: 'Die Abzüge betragen zusammen mehr als 1 Punkt' };
    return { ok: true, summe };
}

/** Points of one question in fifths (0 when its deductions are invalid). */
export function punkteFrage(frage) {
    const p = pruefeAbzuege(frage?.abzuege || []);
    return p.ok ? SCHRITTE - p.summe : 0;
}

/** Rounded percent, half up: floor((40·S + n) / (2n)); null without questions. */
export const prozentAus = (s, n) => (n > 0 ? Math.floor((40 * s + n) / (2 * n)) : null);

/** The category of a rounded percent, from the server's list `[{ ab, key, text }]`. */
export function kategorieAus(prozent, kategorien) {
    if (prozent === null || prozent === undefined) return null;
    const liste = (Array.isArray(kategorien) ? kategorien : []).filter((k) => Number.isFinite(k?.ab)).sort((a, b) => b.ab - a.ab);
    return liste.find((k) => prozent >= k.ab) || liste.at(-1) || null;
}

/** `{ fuenftel, punkte, max, prozent, kategorie, kategorie_text }` of a page (list of questions). */
export function gesamt(fragen, kategorien) {
    const liste = Array.isArray(fragen) ? fragen.filter((f) => f && typeof f === 'object') : [];
    const s = liste.reduce((sum, f) => sum + punkteFrage(f), 0);
    const prozent = prozentAus(s, liste.length);
    const k = kategorieAus(prozent, kategorien);
    return { fuenftel: s, punkte: zahl(s), max: liste.length, prozent, kategorie: k?.key ?? null, kategorie_text: k?.text ?? null };
}
