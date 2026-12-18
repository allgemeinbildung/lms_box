// Summative Liveview-Bewertung, Skala 0-5 (seit 06.11.2026), Gegenstück zu evaluator/bewertung.py.
//
// Ein Ergebnis mit `skala: 5` trägt completeness_score und correctness_score (0-5),
// elements_total/elements_found und `score` = round((2V + K) / 3). Ergebnisse ohne `skala`
// sind Altformat 0-3: nur `score` (= Korrektheit). Sie werden nie umgerechnet und zählen
// nicht in einen Gesamtwert. Gerundet wird «halb auf», ganzzahlig, wie im Evaluator.

export const SKALA = 5;
export const ALT_SKALA = 3;

export const istSkala5 = (r) => Number(r?.skala) === SKALA;
export const skalaVon = (r) => (istSkala5(r) ? SKALA : ALT_SKALA);

/** Ganze Zahl 0..max oder null (ungültig). */
export function ganzzahl(wert, max = SKALA) {
    if (wert === null || wert === undefined || typeof wert === 'boolean' || wert === '') return null;
    const n = Number(typeof wert === 'string' ? wert.trim().replace(',', '.') : wert);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(max, Math.floor(n + 0.5)));
}

/** score = round((2V + K) / 3), halb auf. V = 0 ⇒ K = 0. */
export function scoreAus(v, k) {
    const vv = ganzzahl(v) ?? 0;
    const kk = vv === 0 ? 0 : (ganzzahl(k) ?? 0);
    return Math.floor((2 * (2 * vv + kk) + 3) / 6);
}

/** Gesamtwert über alle 0-5-Ergebnisse: { wert, prozent, fragen } oder null. */
export function gesamtwert(results) {
    const neue = (Array.isArray(results) ? results : []).filter(istSkala5);
    if (neue.length === 0) return null;
    const n = neue.length;
    let summe = 0;
    for (const r of neue) {
        const v = ganzzahl(r.completeness_score) ?? 0;
        const k = v === 0 ? 0 : (ganzzahl(r.correctness_score) ?? 0);
        summe += 2 * v + k;
    }
    const zehntel = Math.floor((20 * summe + 3 * n) / (6 * n));
    const prozent = Math.floor((200 * summe + 15 * n) / (30 * n));
    return { wert: zehntel / 10, prozent, fragen: n };
}

/** «3.8/5 · 77 %» */
export const gesamtText = (g) => (g ? `${g.wert.toFixed(1)}/5 · ${g.prozent} %` : '');

/** Farbe nach Anteil an der eigenen Skala: ab 80 % grün, ab 40 % orange, sonst rot. */
export function farbe(wert, skala) {
    const anteil = (Number(wert) || 0) / (skala || ALT_SKALA);
    if (anteil >= 0.8) return '#22c55e';
    if (anteil >= 0.4) return '#f59e0b';
    return '#ef4444';
}
/** Gleiche Schwellen als Klassenname für den Druck. */
export function farbKlasse(wert, skala) {
    const anteil = (Number(wert) || 0) / (skala || ALT_SKALA);
    if (anteil >= 0.8) return 'score-high';
    if (anteil >= 0.4) return 'score-mid';
    return 'score-low';
}

/** Ein Eintrag (history[i]) ist 0-5, wenn er selbst oder alle seine Ergebnisse die Marke tragen. */
export const eintragSkala5 = (entry) => Number(entry?.skala) === SKALA
    || (Array.isArray(entry?.results) && entry.results.length > 0 && entry.results.every(istSkala5));
