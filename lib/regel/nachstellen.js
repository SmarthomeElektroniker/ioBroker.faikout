'use strict';

/**
 * Nachstellen des Anlagen-Sollwerts, wenn die Anlage dauerhaft NEBEN ihrem eigenen Sollwert misst (Issue #29).
 * Rein: Uhr, Messwerte und Zustand kommen herein.
 *
 * Die Mittelung im Koordinator lernt nur, solange der Fuehler der Anlage hoechstens 0,7 K neben ihrem Sollwert
 * liegt. Manche Anlagen messen aber dauerhaft mehrere Grad daneben (warme Luft am Geraet) - dort begaenne die
 * Korrektur nie. Fuer sie gilt diese einfache Regel:
 *
 *   Raum lange genug neben dem Ziel UND nicht von selbst naeher gekommen -> EIN Schritt, dann fester Abstand.
 *
 * Damit nichts weglaeuft oder schwingt, ruht sie, wenn ein Schritt nichts bewirken kann oder falsch waere:
 *  - es fehlt Leistung, und die Anlage arbeitet selbst noch darauf hin (ihr Fuehler hat den Sollwert nicht erreicht):
 *    dann doppelte Frist, und nach zwei Schritten ohne Wirkung ist Schluss (die Anlage kann nicht mehr),
 *  - es ist zu viel, aber die Anlage ist nicht die Ursache (Verdichter meist aus: Ofen, Sonne),
 *  - der Raumfuehler aendert sich gerade schnell (Fenster offen).
 * Misst die Anlage schon jenseits ihres Sollwerts und der Raum hat trotzdem zu viel, wird nur die eigene Korrektur
 * zurueckgenommen, nie darueber hinaus.
 */

/** Ab dieser Abweichung zwischen Fuehler und Sollwert der Anlage gilt sie als "daneben" (sonst: Mittelung). */
const DANEBEN_K = 0.7;
/** So viel naeher muss der Raum dem Ziel kommen, damit das als "von selbst" zaehlt und die Frist neu beginnt. */
const NAEHER_K = 0.2;
/** Fruehestens nach dieser Zeit zeigt der Raum, ob ein Schritt wirkt - auch bei kuerzer eingestelltem Abstand. */
const WIRKUNG_MS = 10 * 60000;
/** So lange am eigenen Sollwert: Ab hier uebernimmt wieder die Mittelung, die Frist beginnt neu. */
const HARREN_MS = 5 * 60000;
/** So viele Schritte ohne Wirkung, solange die Anlage ihren eigenen Sollwert nicht erreicht. */
const VERSUCHE = 2;
/** Luecke in den Messungen: danach beginnt die Beobachtung neu. */
const LUECKE_MS = 10 * 60000;
/** Mindestanteil der Verdichterlaufzeit, ab dem die Anlage als Ursache gilt. */
const URSACHE_ANTEIL = 0.5;

const GRENZEN = { abweichungK: [0.3, 2], dauerMin: [10, 180], abstandMin: [1, 180] };
const VORGABEN = { abweichungK: 0.5, dauerMin: 30, abstandMin: 30 };

/**
 * @param {object|null} alt  bisheriger Zustand (null = keiner)
 * @param {object} e  Eingang
 * @param {number} e.fehler       Ziel minus Raum (K); > 0: zu kalt
 * @param {boolean} e.heizt       Heizen (false: Kuehlen)
 * @param {number|null} e.neben   Fuehler der Anlage minus ihr Sollwert (K), null = unbekannt
 * @param {boolean|null} e.laeuft Verdichter laeuft, null = unbekannt
 * @param {boolean} e.ruhig       Raumfuehler ist ruhig
 * @param {number} e.basis        Ziel im Raum
 * @param {number} e.korr         jetzige Korrektur (K)
 * @param {number} e.schritt      Schrittweite der Anlage (K)
 * @param {number} e.schrittZeit  Zeitpunkt des letzten Schritts (ms)
 * @param {object} k  {totK, maxK, abweichungK, dauerMs, abstandMs}
 * @param {number} jetzt  Uhr (ms)
 * @returns {{zustand: object, korr: number, gestellt: boolean, stand: {art: string, seit?: number, um?: number, korr?: number}}}
 *   art: passt | mittel | warten | ruhe | selbst | fremd | grenze; `korr` im Stand = Korrektur nach dem naechsten Schritt
 */
function verfolgen(alt, e, k, jetzt) {
    const betrag = Math.abs(e.fehler);
    const seite = Math.sign(e.fehler);
    const s = e.heizt ? 1 : -1;
    const daneben = Number.isFinite(e.neben) && Math.abs(e.neben) > DANEBEN_K;
    const totK = Math.max(k.totK, e.schritt * 0.6);
    const schwelle = Math.max(k.abweichungK, e.schritt * 0.6);
    const ergebnis = (zustand, art, mehr = {}) => ({
        zustand,
        korr: e.korr,
        gestellt: false,
        stand: { art, ...(zustand ? { seit: zustand.seit } : {}), ...mehr },
    });
    if (betrag <= Math.min(totK, schwelle)) {
        return ergebnis(null, 'passt');
    }
    let z = alt;
    if (!z || z.seite !== seite || z.basis !== e.basis || !(jetzt - z.zeit <= LUECKE_MS) || jetzt < z.zeit) {
        z = {
            seite,
            basis: e.basis,
            seit: jetzt,
            zeit: jetzt,
            gestellt: false,
            harrt: 0,
            still: 0,
            versuche: 0,
            vRef: betrag,
        };
        fristNeu(z, betrag, jetzt);
    } else {
        z = { ...z };
    }
    const dt = jetzt - z.zeit;
    z.zeit = jetzt;
    if (e.laeuft !== null) {
        z.gesamtMs += dt;
        z.laufMs += e.laeuft ? dt : 0;
        z.still = e.laeuft ? 0 : z.still || jetzt;
    } else {
        z.still = 0;
    }
    if (betrag <= z.ref - NAEHER_K + 1e-6) {
        fristNeu(z, betrag, jetzt);
    }
    const neu = Math.max(-k.maxK, Math.min(k.maxK, e.korr + seite * e.schritt));

    if (!daneben) {
        // Die Anlage steht an ihrem Sollwert: hier arbeitet die Mittelung des Koordinators wie bisher
        z.harrt = z.harrt || jetzt;
        if (jetzt - z.harrt >= HARREN_MS) {
            fristNeu(z, betrag, jetzt);
        }
        if (betrag <= totK) {
            return ergebnis(z, 'passt');
        }
        return neu === e.korr ? ergebnis(z, 'grenze') : ergebnis(z, 'mittel', { korr: neu });
    }
    z.harrt = 0;
    if (betrag < schwelle - 1e-6) {
        fristNeu(z, betrag, jetzt);
        return ergebnis(z, 'passt');
    }
    const fehlt = seite === s; // es fehlt Leistung (Heizen: zu kalt, Kuehlen: zu warm)
    const voraus = s * e.neben > 0; // die Anlage misst mehr, als sie soll - sie haelt sich fuer fertig
    let ziel = neu;
    let arbeitet = false;
    if (fehlt) {
        // haelt sich die Anlage fuer fertig? Sonst arbeitet sie noch: behutsamer (siehe oben)
        arbeitet = !voraus && !(z.still > 0 && jetzt - z.still >= WIRKUNG_MS);
        if (arbeitet) {
            if (betrag <= z.vRef - NAEHER_K + 1e-6) {
                z.vRef = betrag;
                z.versuche = 0;
            }
            if (z.versuche >= VERSUCHE) {
                return ergebnis(z, neu === e.korr ? 'grenze' : 'selbst');
            }
        }
    } else if (voraus) {
        // nur die eigene Korrektur zuruecknehmen
        ziel = s * Math.max(0, s * neu);
        if (s * e.korr <= 0) {
            return ergebnis(z, 'fremd');
        }
    }
    if (ziel === e.korr) {
        return ergebnis(z, 'grenze');
    }
    const frist = (z.gestellt ? Math.max(k.abstandMs, WIRKUNG_MS) : k.dauerMs) * (arbeitet ? 2 : 1);
    const um = Math.max(z.frist + frist, e.schrittZeit + k.abstandMs);
    if (jetzt < um) {
        return z.fremd ? ergebnis(z, 'fremd') : ergebnis(z, 'warten', { um, korr: ziel });
    }
    if (!fehlt && z.gesamtMs > 0 && z.laufMs / z.gesamtMs < URSACHE_ANTEIL) {
        // zu viel, obwohl der Verdichter meist stand: Ofen oder Sonne. Nach einer weiteren Frist neu pruefen.
        fristNeu(z, betrag, jetzt);
        z.fremd = true;
        return ergebnis(z, 'fremd');
    }
    if (fehlt && !e.ruhig) {
        return ergebnis(z, 'ruhe', { korr: ziel });
    }
    z.gestellt = true;
    z.versuche += arbeitet ? 1 : 0;
    fristNeu(z, betrag, jetzt);
    return { zustand: z, korr: ziel, gestellt: true, stand: { art: 'gestellt', seit: z.seit, korr: ziel } };
}

/**
 * Beobachtungsfrist neu beginnen.
 *
 * @param {object} z  Zustand (wird geaendert)
 * @param {number} betrag  Abweichung jetzt
 * @param {number} jetzt  Uhr (ms)
 */
function fristNeu(z, betrag, jetzt) {
    z.ref = betrag;
    z.frist = jetzt;
    z.laufMs = 0;
    z.gesamtMs = 0;
    z.fremd = false;
}

/**
 * Einstellung in ihre Grenzen bringen; leer oder Unsinn = Vorgabe.
 *
 * @param {'abweichungK'|'dauerMin'|'abstandMin'} feld  Einstellung
 * @param {unknown} wert  Eingabe
 * @returns {number} gueltiger Wert
 */
function einstellung(feld, wert) {
    const n = wert === undefined || wert === null || wert === '' ? NaN : Number(wert);
    return Number.isFinite(n) ? Math.min(GRENZEN[feld][1], Math.max(GRENZEN[feld][0], n)) : VORGABEN[feld];
}

module.exports = { verfolgen, einstellung, GRENZEN, VORGABEN, WIRKUNG_MS, DANEBEN_K };
