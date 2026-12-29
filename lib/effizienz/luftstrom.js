'use strict';

/**
 * Luftstrom des Innengeraets aus Luefterstufe bzw. gemeldeter Drehzahl.
 *
 * Datenblaetter nennen den Luftstrom je Stufe (m³/min), meist fuer Leise (SL), Niedrig (L), Mittel (M)
 * und Hoch (H), Heizen und Kuehlen getrennt. Die Anlage kennt dazwischen noch zwei Stufen (ML, MH) und
 * "Auto". Was das Datenblatt nicht nennt, wird hier aus den Nachbarn gebildet und GEKENNZEICHNET.
 *
 * Die eingestellte Stufe legt die Drehzahl NICHT fest: Auch bei fester Stufe regelt die Anlage den Luefter
 * selbst nach (gemessen 12.-19.12.2026 an zwei Daikin-Innengeraeten, Heizen auf Stufe 4: 650 / 750 / 950 1/min
 * bzw. 300 / 450 / 550 / 650 1/min, je nach Verdichterlast; dazu Anlauf, Abtauen, Pause). Massgeblich ist
 * deshalb immer die gemeldete Drehzahl, die Stufe nur noch Rueckfall, solange keine Drehzahl da ist.
 *
 * Nennt das Datenbuch des Modells die Drehzahl je Stufe (modelle.json, drehzahlHeizen/-Kuehlen), gelten diese
 * festen Punkte fuer alle Stufen und Auto; gelernt wird dann nicht. Sonst lernte der Adapter falsch, wenn eine
 * Anlage auf "hoch" lange von selbst langsam laeuft - er hielte die langsame Drehzahl fuer die volle Luftmenge.
 *
 * Kennlinie Drehzahl -> Luftstrom ohne Datenbuch (Annahmen):
 *  - Affinitaetsgesetz: Bei unveraendertem Luftweg ist der Volumenstrom eines Luefters proportional zur
 *    Drehzahl (V ~ n; Druck ~ n², Wellenleistung ~ n³). Die Wellenleistung braucht die Rechnung nicht -
 *    sie steckt schon in der gemessenen elektrischen Leistung (status.consumption) im Nenner des COP.
 *  - Bezug: Der Datenblattwert einer Stufe gilt fuer die TYPISCHE Drehzahl dieser Stufe. Der Adapter lernt
 *    sie je fest eingestellter Stufe als Median ueber viele Betriebsstunden (lernen(): hoechstens eine Probe
 *    je Minute, Haeufigkeitstabelle in 10er-Schritten, die aeltere Proben langsam vergisst). Im Mittel ueber
 *    die Zeit bleibt der Luftstrom damit beim bisherigen Stufenwert; im Augenblick folgt er der Drehzahl.
 *  - Feste Stufe mit gelernter Drehzahl: V = V_Stufe · n / n_Stufe.
 *  - Auto bzw. Stufe ohne eigene gelernte Drehzahl: stueckweise linear ueber die gelernten Punkte aller
 *    Stufen, durch den Ursprung, oberhalb des hoechsten Punkts proportional weiter.
 *
 * Frueher (bis 1.2.9) galten nur die letzten 30 Proben als "gelernt". Weil die Anlage oft lange auf einer
 * Drehzahl bleibt, folgte der Bezugswert der gerade gefahrenen Drehzahl - der Luftstrom blieb so praktisch
 * beim Stufenwert, die echte Drehzahl ging verloren.
 */

/** Stufen von leise nach hoch. */
const STUFEN = ['SL', 'L', 'ML', 'M', 'MH', 'H'];

/** Wert von control.fan -> Stufe; "auto" hat keine. */
const AUS_FAN = { night: 'SL', low: 'L', lowMedium: 'ML', medium: 'M', mediumHigh: 'MH', high: 'H' };

/** Generische Vorgabe (Wandgeraet der 3,5-kW-Klasse), wenn kein Modell gewaehlt ist - m³/min. */
const GENERISCH = {
    heizen: { SL: 4.5, L: 6.0, M: 8.0, H: 9.8 },
    kuehlen: { SL: 4.2, L: 5.8, M: 7.6, H: 10.5 },
};

/**
 * Haeufigkeitstabelle je Stufe: Uebersteigt die Summe der Proben diesen Wert, werden alle Zaehler halbiert
 * (vergisst Altes langsam; bei einer Probe je Minute rund ein Tag Laufzeit auf dieser Stufe).
 */
const PROBEN = 1440;
/** Ab so vielen Proben gilt die Drehzahl einer Stufe als gelernt. */
const PROBEN_MIN = 5;
/** Schrittweite der Tabelle in 1/min (das Modul meldet ohnehin in 10er-Schritten). */
const RASTER = 10;

const zahl = x => (typeof x === 'number' && isFinite(x) && x > 0 ? x : null);

/**
 * Stufe zu einem Wert von control.fan.
 *
 * @param {unknown} fan  Wert des Datenpunkts
 * @returns {string|null} Stufe oder null (Auto, unbekannt)
 */
function stufeVon(fan) {
    return AUS_FAN[String(fan)] || null;
}

/**
 * Vollstaendige Kennlinie Stufe -> Luftstrom mit Herkunft je Stufe.
 *
 * @param {Record<string, number|null>|null|undefined} datenblatt  Werte des Modells (SL, L, M, H), m³/min
 * @param {Record<string, number|null>|null|undefined} eigen       ueberschriebene Werte je Stufe
 * @param {'heizen'|'kuehlen'} art  Betriebsart (fuer die generische Vorgabe)
 * @returns {{werte: Record<string, number>, herkunft: Record<string, string>, generisch: boolean}} Kennlinie
 */
function kennlinie(datenblatt, eigen, art) {
    const db = datenblatt || {};
    const hatDatenblatt = STUFEN.some(s => zahl(db[s]));
    const basis = hatDatenblatt ? db : GENERISCH[art] || GENERISCH.heizen;
    const werte = {};
    const herkunft = {};
    const quelle = hatDatenblatt ? 'datenblatt' : 'generisch';
    const meins = s => (eigen && zahl(eigen[s]) ? eigen[s] : null);
    // Die vier Stufen des Datenblatts; ein eigener Wert geht vor (und traegt dann auch die Zwischenstufen).
    for (const s of ['SL', 'L', 'M', 'H']) {
        if (meins(s)) {
            werte[s] = meins(s);
            herkunft[s] = 'eigen';
        } else if (zahl(basis[s])) {
            werte[s] = basis[s];
            herkunft[s] = quelle;
        }
    }
    // Was fehlt, aus den Nachbarn: M zwischen L und H, L bzw. H vom Nachbarn, SL wie L.
    const luecke = (s, w) => {
        if (!zahl(werte[s]) && zahl(w)) {
            werte[s] = Math.round(w * 100) / 100;
            herkunft[s] = 'interpoliert';
        }
    };
    luecke('M', zahl(werte.L) && zahl(werte.H) ? (werte.L + werte.H) / 2 : null);
    luecke('H', werte.M);
    luecke('L', werte.M);
    luecke('SL', werte.L);
    for (const [s, unten, oben] of [
        ['ML', 'L', 'M'],
        ['MH', 'M', 'H'],
    ]) {
        if (meins(s)) {
            werte[s] = meins(s);
            herkunft[s] = 'eigen';
        } else {
            luecke(s, (werte[unten] + werte[oben]) / 2);
        }
    }
    return { werte, herkunft, generisch: !hatDatenblatt };
}

/**
 * Haeufigkeitstabelle einer Stufe {Drehzahl: Anzahl}; liest auch das alte Format (Liste der letzten Proben).
 *
 * @param {unknown} eintrag  gespeicherter Eintrag einer Stufe
 * @returns {Record<string, number>} Tabelle (Kopie)
 */
function tabelle(eintrag) {
    const t = {};
    if (Array.isArray(eintrag)) {
        for (const x of eintrag) {
            if (zahl(x)) {
                const k = String(Math.round(x / RASTER) * RASTER);
                t[k] = (t[k] || 0) + 1;
            }
        }
    } else if (eintrag && typeof eintrag === 'object') {
        for (const [k, n] of Object.entries(eintrag)) {
            if (zahl(Number(k)) && zahl(n)) {
                t[k] = n;
            }
        }
    }
    return t;
}

/**
 * Merkt sich eine Drehzahl der fest eingestellten Stufe (Haeufigkeitstabelle, aeltere Proben verblassen).
 * Wie oft geprobt wird, entscheidet der Aufrufer (index.js: hoechstens einmal je Minute).
 *
 * @param {Record<string, Record<string, number>|number[]>|null|undefined} drehzahlen  bisherige Tabellen je Stufe
 * @param {string} stufe   Stufe
 * @param {number} rpm     gemeldete Drehzahl
 * @returns {Record<string, Record<string, number>>} neue Tabellen (Kopie)
 */
function lernen(drehzahlen, stufe, rpm) {
    const neu = { ...(drehzahlen || {}) };
    if (!STUFEN.includes(stufe) || !zahl(rpm) || rpm < RPM_MOEGLICH[0] || rpm > RPM_MOEGLICH[1]) {
        return neu;
    }
    const t = tabelle(neu[stufe]);
    const k = String(Math.round(rpm / RASTER) * RASTER);
    t[k] = (t[k] || 0) + 1;
    if (Object.values(t).reduce((a, b) => a + b, 0) > PROBEN) {
        for (const x of Object.keys(t)) {
            t[x] = Math.floor(t[x] / 2);
            if (!t[x]) {
                delete t[x];
            }
        }
    }
    neu[stufe] = t;
    return neu;
}

/** Moegliche Luefterdrehzahl eines Innengeraets (1/min), wie in modelle.js. */
const RPM_MOEGLICH = [100, 2500];

/**
 * Unmoegliche Eintraege aus den gelernten Tabellen entfernen. Bis 1.4.0 konnte die Einheit der Meldung verwechselt
 * werden: 10 Hz galten dann als 10 1/min, 750 1/min als 45.000. Solche Proben verfaelschten Luftstrom und COP.
 *
 * @param {Record<string, Record<string, number>|number[]>|null|undefined} drehzahlen  Tabellen je Stufe
 * @returns {{drehzahlen: Record<string, Record<string, number>>, verworfen: number}} saubere Tabellen, Anzahl der
 *   verworfenen Proben
 */
function bereinigen(drehzahlen) {
    const neu = {};
    let verworfen = 0;
    for (const [stufe, eintrag] of Object.entries(drehzahlen || {})) {
        const t = tabelle(eintrag);
        for (const [rpm, n] of Object.entries(t)) {
            if (Number(rpm) < RPM_MOEGLICH[0] || Number(rpm) > RPM_MOEGLICH[1]) {
                verworfen += n;
                delete t[rpm];
            }
        }
        if (Object.keys(t).length) {
            neu[stufe] = t;
        }
    }
    return { drehzahlen: neu, verworfen };
}

/**
 * Gelernte Drehzahl je Stufe (Median der Tabelle), nur Stufen mit genug Proben.
 *
 * @param {Record<string, Record<string, number>|number[]>|null|undefined} drehzahlen  Tabellen je Stufe
 * @returns {Record<string, number>} Drehzahl je Stufe
 */
function gelernt(drehzahlen) {
    const r = {};
    for (const s of STUFEN) {
        const t = tabelle((drehzahlen || {})[s]);
        const punkte = Object.entries(t)
            .map(([k, n]) => [Number(k), n])
            .sort((a, b) => a[0] - b[0]);
        const summe = punkte.reduce((a, p) => a + p[1], 0);
        if (summe >= PROBEN_MIN) {
            let bis = 0;
            for (const [rpm, n] of punkte) {
                bis += n;
                if (bis > summe / 2) {
                    r[s] = rpm;
                    break;
                }
            }
        }
    }
    return r;
}

/**
 * Wie weit streut die Drehzahl einer fest eingestellten Stufe? Halbe Spanne zwischen dem 10. und dem 90. Perzentil
 * der Tabelle, bezogen auf den Median. Daraus wird die Unsicherheit des Luftstroms: Welche der gefahrenen
 * Drehzahlen der Datenblattwert der Stufe meint, ist nicht bekannt - der Median ist eine Annahme, und sie ist
 * umso unsicherer, je weiter die Anlage die Drehzahl auf dieser Stufe verstellt (650 / 750 / 950 -> 0,2).
 *
 * @param {unknown} eintrag  gespeicherte Tabelle einer Stufe
 * @returns {number} relative Streuung (0 = immer dieselbe Drehzahl oder nichts gelernt)
 */
function streuung(eintrag) {
    const punkte = Object.entries(tabelle(eintrag))
        .map(([k, n]) => [Number(k), n])
        .sort((a, b) => a[0] - b[0]);
    const summe = punkte.reduce((a, p) => a + p[1], 0);
    if (!summe) {
        return 0;
    }
    const bei = anteil => {
        let bis = 0;
        for (const [rpm, n] of punkte) {
            bis += n;
            if (bis > summe * anteil) {
                return rpm;
            }
        }
        return punkte[punkte.length - 1][0];
    };
    const mitte = bei(0.5);
    return mitte > 0 ? (bei(0.9) - bei(0.1)) / 2 / mitte : 0;
}

/**
 * Luftstrom zu einer Drehzahl: stueckweise linear ueber die gelernten Punkte, durch den Ursprung,
 * oberhalb des hoechsten Punkts proportional weiter.
 *
 * @param {Record<string, number>} werte  Kennlinie Stufe -> m³/min
 * @param {Record<string, number>} rpmJeStufe  gelernte Drehzahl je Stufe
 * @param {number} rpm  gemeldete Drehzahl
 * @returns {number|null} Luftstrom in m³/min oder null, wenn nichts gelernt ist
 */
function ausDrehzahl(werte, rpmJeStufe, rpm) {
    const punkte = STUFEN.filter(s => zahl(rpmJeStufe[s]) && zahl(werte[s]))
        .map(s => [rpmJeStufe[s], werte[s]])
        .sort((a, b) => a[0] - b[0]);
    if (!punkte.length || typeof rpm !== 'number' || !isFinite(rpm)) {
        return null;
    }
    if (rpm <= 0) {
        return 0;
    }
    let [x0, y0] = [0, 0];
    for (const [x1, y1] of punkte) {
        if (rpm <= x1) {
            return y0 + ((y1 - y0) * (rpm - x0)) / (x1 - x0);
        }
        [x0, y0] = [x1, y1];
    }
    return (y0 * rpm) / x0;
}

/**
 * Welcher Stufe liegt ein Luftstrom am naechsten?
 *
 * @param {Record<string, number>} werte  Kennlinie Stufe -> m³/min
 * @param {number} m3min  Luftstrom
 * @returns {string} Stufe
 */
function naechsteStufe(werte, m3min) {
    let beste = 'M';
    let abstand = Infinity;
    for (const s of STUFEN) {
        if (zahl(werte[s]) && Math.abs(werte[s] - m3min) < abstand) {
            abstand = Math.abs(werte[s] - m3min);
            beste = s;
        }
    }
    return beste;
}

/**
 * Luftstrom im Augenblick.
 *
 * Vorrang hat die Drehzahl (sie stimmt auch bei fester Stufe, Auto, Anlauf und Abtauen), sobald fuer
 * mindestens eine Stufe eine Drehzahl gelernt ist: bei fester Stufe mit eigener gelernter Drehzahl
 * V = V_Stufe · n / n_Stufe, sonst stueckweise linear ueber alle gelernten Punkte. Ohne Drehzahl gilt die
 * eingestellte Stufe; bei Auto ohne gelernte Drehzahl bleibt nur die Mitte der Kennlinie - mit
 * entsprechend grosser Unsicherheit.
 *
 * @param {object} o  Eingang
 * @param {unknown} o.fan  Wert von control.fan
 * @param {number|null} [o.rpm]  gemeldete Drehzahl (null = die Anlage meldet keine)
 * @param {Record<string, number>} o.werte  Kennlinie Stufe -> m³/min
 * @param {Record<string, Record<string, number>|number[]>|null} [o.drehzahlen]  gelernte Tabellen je Stufe
 * @param {Record<string, number>|null} [o.feste]  Drehzahl je Stufe aus dem Datenbuch (geht dem Gelernten vor)
 * @returns {{m3min: number|null, stufe: string|null, quelle: 'drehzahl'|'stufe'|'mitte'|'steht'|'fehlt', unsicherheit: number}}
 *   Luftstrom, zugeordnete Stufe, Herkunft und relative Unsicherheit (0..1)
 */
function bestimmen(o) {
    const werte = o.werte || {};
    const stufe = stufeVon(o.fan);
    const hatRpm = typeof o.rpm === 'number' && isFinite(o.rpm);
    if (hatRpm && o.rpm <= 0) {
        return { m3min: 0, stufe, quelle: 'steht', unsicherheit: 0 };
    }
    if (hatRpm && o.feste) {
        const v = ausDrehzahl(werte, o.feste, o.rpm);
        if (v !== null) {
            // die Stufe folgt der Luft, die wirklich stroemt - nicht der Einstellung (die Anlage regelt selbst nach)
            return { m3min: v, stufe: naechsteStufe(werte, v), quelle: 'drehzahl', unsicherheit: 0.1 };
        }
    }
    const rpmJeStufe = gelernt(o.drehzahlen);
    if (hatRpm && stufe && zahl(rpmJeStufe[stufe]) && zahl(werte[stufe])) {
        // Affinitaetsgesetz an der eigenen Stufe: Luftstrom proportional zur Drehzahl
        return {
            m3min: (werte[stufe] * o.rpm) / rpmJeStufe[stufe],
            stufe,
            quelle: 'drehzahl',
            // mindestens wie bisher, hoechstens 30 % - je nachdem, wie weit die Stufe streut (streuung())
            unsicherheit: Math.min(0.3, Math.max(0.1, streuung((o.drehzahlen || {})[stufe]))),
        };
    }
    if (hatRpm) {
        const v = ausDrehzahl(werte, rpmJeStufe, o.rpm);
        if (v !== null) {
            return { m3min: v, stufe: stufe || naechsteStufe(werte, v), quelle: 'drehzahl', unsicherheit: 0.1 };
        }
    }
    if (stufe && zahl(werte[stufe])) {
        return { m3min: werte[stufe], stufe, quelle: 'stufe', unsicherheit: 0.1 };
    }
    if (String(o.fan) === 'auto' && zahl(werte.M)) {
        // Auto ohne gelernte Drehzahl: irgendwo zwischen leise und hoch
        const spanne = zahl(werte.SL) && zahl(werte.H) ? (werte.H - werte.SL) / 2 / werte.M : 0.4;
        return { m3min: werte.M, stufe: null, quelle: 'mitte', unsicherheit: Math.max(0.2, spanne * 0.6) };
    }
    return { m3min: null, stufe, quelle: 'fehlt', unsicherheit: 1 };
}

module.exports = {
    bereinigen,
    STUFEN,
    AUS_FAN,
    GENERISCH,
    PROBEN,
    PROBEN_MIN,
    RASTER,
    stufeVon,
    tabelle,
    kennlinie,
    lernen,
    gelernt,
    streuung,
    ausDrehzahl,
    naechsteStufe,
    bestimmen,
};
