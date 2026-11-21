//
//  js/wahl.js — bridge for the Auftragswahl of Spielfeld ABU Plus (spielfeld.web.app, built with --lmsbox).
//
//  The Spielfeld page loads wahl.html?parent=<its origin> in a hidden iframe whenever a student chooses
//  or drops an Auftrag. This page reuses the LMS Box login (all iframes of one host site share it) and
//  writes ONE draft of the student's own: assignmentId «<Spielfeld aid> Auftragswahl», subId «Auftragswahl»,
//  answers [{ questionId: "wahl", answer: "<Auftrags-ID>" | "" }] — no name, nothing else. The teacher
//  reads it like every draft (Spielfeld-Liveview, dashboard/spielfeld.html).
//
//  Messages (postMessage, field `typ`):
//    bridge → page  { typ: 'spielfeld-wahl-bereit' }                        once the script runs
//    page → bridge  { typ: 'spielfeld-wahl-setzen', assignmentId, auftrag } the request
//    bridge → page  { typ: 'spielfeld-wahl', ok, auftrag, grund? }          after the save (or why not)
//  As in js/kurztest.js both directions are checked: a request counts only if it comes from window.parent
//  AND from the origin named in ?parent=, which must be on the list; answers go to that origin only, never
//  "*". Without that any website could embed this page and overwrite the choice of a signed-in student.
//  The URL carries no data: assignmentId and auftrag come only by message.
//
//  Sign-in checks as in js/auth.js authenticate(): signed in, a roster entry (getStudent, which also
//  supplies the classId saveDraft writes), no pending password change. The rules decide the rest
//  (draftOk: school account, own document). No UI: this page shows nothing.
//
import { onAuthChange, getStudent, saveDraft } from './api.js';
import { erlaubterParent, pruefeWahl, WAHL_SUB, WAHL_FRAGE } from './wahlPruefen.js';

const PARENT = window.parent !== window
    ? erlaubterParent(new URLSearchParams(window.location.search).get('parent'), window.location.hostname)
    : null;

let decided = false;        // the stored session is known
let user = null;            // { uid, email } | null
let request = null;         // the checked request, until answered
let busy = false;

function send(message) {
    window.parent.postMessage(message, PARENT);
}

async function work() {
    if (!decided || !request || busy) return;
    const { assignmentId, auftrag } = request;
    request = null;
    if (!user) return send({ typ: 'spielfeld-wahl', ok: false, auftrag, grund: 'nicht angemeldet' });
    busy = true;
    try {
        let student = null;
        try { student = await getStudent(); } catch (e) { console.error('Roster:', e); }
        if (!student) return send({ typ: 'spielfeld-wahl', ok: false, auftrag, grund: 'kein Lernendenkonto' });
        if (student.mustSetPassword === true) return send({ typ: 'spielfeld-wahl', ok: false, auftrag, grund: 'Passwort setzen' });
        await saveDraft(assignmentId, WAHL_SUB, {
            title: 'Gewählter Auftrag',
            questions: [{ id: WAHL_FRAGE, text: 'Gewählter Auftrag' }],
            answers: [{ questionId: WAHL_FRAGE, answer: auftrag }],
        });
        send({ typ: 'spielfeld-wahl', ok: true, auftrag });
    } catch (e) {
        console.error('Auftragswahl speichern:', e);
        send({ typ: 'spielfeld-wahl', ok: false, auftrag, grund: String(e?.code || 'fehler') });
    } finally {
        busy = false;
        work();     // a newer request arrived meanwhile
    }
}

function onMessage(event) {
    if (event.source !== window.parent || event.origin !== PARENT) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.typ !== 'spielfeld-wahl-setzen') return;
    const checked = pruefeWahl(data);
    if (!checked) {
        send({ typ: 'spielfeld-wahl', ok: false, auftrag: '', grund: 'ungültig' });
        return;
    }
    request = checked;
    work();
}

if (PARENT) {
    window.addEventListener('message', onMessage);
    onAuthChange((u) => {
        user = u;
        decided = true;
        work();
    });
    send({ typ: 'spielfeld-wahl-bereit' });
}
