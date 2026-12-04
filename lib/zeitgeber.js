'use strict';

/**
 * Zeitgeber fuer die Module unter lib/: im Adapter immer dessen setTimeout/clearTimeout - die raeumt der
 * js-controller beim Beenden selbst ab (Repository-Checker S5005, Issue #21). Nur ohne Adapter (Tests,
 * Werkzeuge) die von Node.
 *
 * Achtung: Waehrend der Adapter sich beendet, verweigert sein setTimeout (Rueckgabe undefined, der
 * Rueckruf laeuft nie). `warten()` lehnt dann sofort ab, damit Warteschleifen abbrechen, statt ewig zu
 * haengen oder ohne Pause weiterzudrehen.
 */

const timers = require('node:timers');

/**
 * Zeitgeber: der des Adapters (raeumt beim Beenden selbst ab), sonst die von Node.
 *
 * @param {object | null | undefined} [t] Adapter oder ein Objekt mit setTimeout und clearTimeout
 * @returns {{setTimeout: (fn: () => void, ms: number) => unknown, clearTimeout: (h: unknown) => void}} Zeitgeber
 */
function zeitgeber(t) {
    if (t && typeof t.setTimeout === 'function' && typeof t.clearTimeout === 'function') {
        return { setTimeout: t.setTimeout.bind(t), clearTimeout: t.clearTimeout.bind(t) };
    }
    // Nur ohne Adapter (Tests, Werkzeuge) - im Adapter kommt immer dessen Zeitgeber herein.
    return { setTimeout: (fn, ms) => timers.setTimeout(fn, ms), clearTimeout: h => timers.clearTimeout(h) };
}

/**
 * Promise, das nach `ms` erfuellt wird - ueber den Zeitgeber des Adapters. Verweigert der ihn (der
 * Adapter beendet sich gerade), lehnt es sofort ab: Eine Schleife um `await warten()` bricht so ab,
 * statt ohne Pause weiterzulaufen (Pruefung 04.12.2026).
 *
 * @param {object | null | undefined} t Adapter oder Zeitgeber
 * @param {number} ms Wartezeit in ms
 * @returns {Promise<void>} erfuellt nach der Wartezeit; abgelehnt, wenn der Adapter sich beendet
 */
function warten(t, ms) {
    const z = zeitgeber(t);
    return new Promise((resolve, reject) => {
        const h = z.setTimeout(() => resolve(), ms);
        if (h === undefined || h === null) {
            reject(new Error('adapter is stopping'));
        }
    });
}

module.exports = { zeitgeber, warten };
