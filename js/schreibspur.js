//
//  js/schreibspur.js — Schreibspur je Antwortfeld, nach dem Vorbild von hko-deploy
//  (missions-renderer/src/lib/schreibspur.js, Pietro 15./18.12.2026).
//
//  Das Einfügen bleibt gesperrt (pasteGuard.js). Kommt trotzdem Text an, oder tippt ein
//  Programm statt einer Person, wird das am Feld sichtbar — am Bildschirm und im Druck:
//  «📋 2 Textteile eingefügt», «⌨ Tippmuster auffällig».
//
//  Bestehende Antworten: Text, der beim Laden schon im Feld steht, zählt als «vorher
//  geschrieben» und wird nie markiert. Eine Spur entsteht erst mit einer neuen Eingabe.
//  Kein «Text ohne Schreibspur» wie in hko: Entwürfe kommen hier aus der Cloud und dürfen
//  auf einem anderen Gerät gewachsen sein.
//
//  Gespeichert wird nur im Browser (localStorage), nie Inhalte oder einzelne Zeiten — nur
//  Anzahl und Länge der eingefügten Teile und der längste Lauf zu schneller Tasten.
//  Die Lehrperson sieht Funde weiterhin über pasteEvents in der Liveview.
//

const PREFIX = 'lmsbox_spur_';

// Tippmuster: Programme senden Tastendrücke im Abstand weniger Millisekunden (gemessen ca. 2 ms).
// Menschen schaffen nie acht Tasten hintereinander unter 15 ms.
export const SCHNELL_MS = 15;
export const SCHNELL_LAUF = 8;

export function spurId(assignmentId, subId, questionId) {
    return `${assignmentId}_sub_${subId}_q_${questionId}`;
}

function leer() {
    return { einf: [], schnell: 0 };
}

export function ladeSpur(id) {
    try {
        const raw = window.localStorage.getItem(PREFIX + id);
        if (!raw) return null;
        const s = JSON.parse(raw);
        if (!s || typeof s !== 'object') return null;
        return {
            einf: Array.isArray(s.einf) ? s.einf.map((n) => Number(n) || 0) : [],
            schnell: Number(s.schnell) || 0,
        };
    } catch {
        return null;
    }
}

function speichere(id, s) {
    try {
        if (!s.einf.length && !s.schnell) window.localStorage.removeItem(PREFIX + id);
        else window.localStorage.setItem(PREFIX + id, JSON.stringify(s));
    } catch {
        /* Speicher voll oder gesperrt: dann eben ohne Spur */
    }
}

/** Eingefügter (oder per Skript/Autotyper gesetzter) Textteil mit `chars` Zeichen. */
export function spurEingefuegt(id, chars) {
    const s = ladeSpur(id) || leer();
    s.einf.push(Math.max(0, Number(chars) || 0));
    speichere(id, s);
}

/** Längster Lauf zu schneller Tasten; nur ein grösserer Wert ändert etwas. */
export function spurSchnell(id, lauf) {
    const s = ladeSpur(id) || leer();
    if (lauf <= s.schnell) return;
    s.schnell = lauf;
    speichere(id, s);
}

/** Feld ganz geleert: der fremde Text ist weg, die Spur beginnt von vorn. */
export function spurZuruecksetzen(id) {
    speichere(id, leer());
}

/**
 * Grund, warum die KI-Rückmeldung (formativ) zu diesem Feld gesperrt ist, sonst null:
 * 'eingefuegt' oder 'tippmuster'. Gleiche Regel wie hko-deploy (Pietro 18.12.2026).
 */
export function spurSperre(id) {
    const s = ladeSpur(id);
    if (!s) return null;
    if (s.einf.length > 0) return 'eingefuegt';
    if (s.schnell >= SCHNELL_LAUF) return 'tippmuster';
    return null;
}

/** Kurztext für Hinweis und Druck; leer, wenn nichts auffällt. */
export function spurText(id) {
    const s = ladeSpur(id);
    if (!s) return '';
    const teile = [];
    const n = s.einf.length;
    if (n > 0) teile.push(`📋 ${n} ${n === 1 ? 'Textteil' : 'Textteile'} eingefügt`);
    if (s.schnell >= SCHNELL_LAUF) teile.push('⌨ Tippmuster auffällig');
    return teile.join(' · ');
}

/**
 * Zählt den längsten Lauf von Tasten, die schneller als SCHNELL_MS aufeinander folgen.
 * `melden(lauf)` wird bei jedem neuen Höchstwert des laufenden Laufs gerufen.
 */
export function beobachteTasten(element, melden) {
    let letzte;
    let lauf = 0;
    element.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (!((e.key && e.key.length === 1) || e.key === 'Enter' || e.keyCode === 229)) return;
        const t = e.timeStamp;
        if (!e.repeat && typeof t === 'number' && letzte !== undefined && t >= letzte && t - letzte < SCHNELL_MS) {
            lauf += 1;
            melden(lauf);
        } else {
            lauf = 0;
        }
        if (typeof t === 'number') letzte = t;
    }, true);
}
