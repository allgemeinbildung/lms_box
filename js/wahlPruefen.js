//
//  js/wahlPruefen.js — pure checks for the Spielfeld choice bridge (wahl.html, js/wahl.js).
//  No DOM, no Firebase: tested with node (backend/test or by hand).
//

/** Host pages that may ask the bridge to save. Local origins only while the bridge itself runs locally. */
export const ALLOWED_PARENTS = ['https://spielfeld.web.app', 'https://spielfeld.firebaseapp.com'];
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)$/;
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;

/** subId and questionId of the one document the bridge writes (render/export_lmsbox.py in spielfeld). */
export const WAHL_SUB = 'Auftragswahl';
export const WAHL_FRAGE = 'wahl';

const ZEICHEN = /^[A-Za-z0-9 ._-]*$/;
const MAX = 100;

/** The parent origin from ?parent=, or null when it is not allowed. `hostname`: this page's own host. */
export function erlaubterParent(origin, hostname) {
    if (typeof origin !== 'string' || !origin) return null;
    if (ALLOWED_PARENTS.includes(origin)) return origin;
    if (LOCAL_HOST.test(String(hostname || '')) && LOCAL_ORIGIN.test(origin)) return origin;
    return null;
}

/**
 * Checks one request `{ assignmentId, auftrag }`. Returns `{ assignmentId, auftrag }` or null.
 * assignmentId: 1-100 characters of [A-Za-z0-9 ._-], ending in " Auftragswahl" (the bridge never writes
 * into an assignment that holds answers). auftrag: 0-100 such characters; "" = no choice.
 */
export function pruefeWahl(req) {
    if (!req || typeof req !== 'object') return null;
    const { assignmentId, auftrag } = req;
    if (typeof assignmentId !== 'string' || typeof auftrag !== 'string') return null;
    if (!assignmentId.length || assignmentId.length > MAX || !ZEICHEN.test(assignmentId)) return null;
    if (!assignmentId.endsWith(' ' + WAHL_SUB) || assignmentId.trim() !== assignmentId) return null;
    if (auftrag.length > MAX || !ZEICHEN.test(auftrag) || auftrag.trim() !== auftrag) return null;
    return { assignmentId, auftrag };
}
