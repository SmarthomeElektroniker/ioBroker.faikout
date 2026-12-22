'use strict';

/**
 * Zusammenarbeit mit einem History-Adapter: alles mit `common.getHistory`, so wie der Admin es erkennt
 * (history, influxdb 1.x/2.x/3.x, sql mit MySQL/MariaDB, PostgreSQL, SQLite, MS-SQL; Issue #12).
 * Geprueft am Quellcode von ioBroker.history 5.5.0, ioBroker.influxdb 5.5.0 und ioBroker.sql 4.7.0.
 *
 * Drei Stellen:
 *   1. Welche Instanz: die eingestellte, wenn es sie (mit getHistory) gibt; sonst die Standard-History des
 *      Systems (`system.config` common.defaultHistory); sonst keine.
 *   2. Anmelden: Zaehler-Datenpunkte (consumption.*, efficiency.heat/cold.*) bekommen beim ersten Anlegen
 *      `common.custom[<Instanz>] = {enabled, changesOnly}`. Alles andere (Aufbewahrung, Entprellen, maxLength)
 *      bleibt bei der Vorgabe der Instanz - ein ausdrueckliches `retention: 0` hiesse bei history und sql
 *      "fuer immer" und ueberstimmte die Einstellung der Instanz; bei influxdb gibt es keine Aufbewahrung je
 *      Datenpunkt. Danach entscheidet der Nutzer: eine im Admin geaenderte oder abgeschaltete Aufzeichnung wird
 *      bei einem Neustart NICHT wieder ueberschrieben (Marke native.historyRegistered).
 *   3. Lesen (Handmessung im Reiter Effizienz): nur Datenpunkte, die diese Instanz wirklich aufzeichnet (sql
 *      antwortet sonst mit einem Fehler bzw. legt die ID in seiner Tabelle an). Gefragt wird nach dem juengsten
 *      Wert vor dem Zeitpunkt (`aggregate: 'none'`, `returnNewestEntries`, `count` und `limit`); history,
 *      influxdb und sql liefern dann aufsteigend sortiert, Randwerte werden hier selbst verworfen.
 */

const { zeitgeber } = require('./zeitgeber');

/** Anmelden: nur das Noetigste - der Rest kommt aus den Vorgaben der Instanz. */
const EINSTELLUNG = { enabled: true, changesOnly: true };

/**
 * Lesen: so alt darf der juengste Wert vor dem Zeitpunkt hoechstens sein (ms). Mit "nur Aenderungen" steht ein Wert,
 * der sich tagelang nicht aendert (control.mode, control.fan im Dauerbetrieb), nur einmal in der Datenbank - ein
 * Fenster von 24 h fand ihn nicht (1.2.1, an history, influxdb 1.x/2.x/3.x und sql belegt). Die Abfrage bleibt billig:
 * `returnNewestEntries` mit `count` liest bei allen dreien von hinten und hoert nach `count` Eintraegen auf.
 */
const LESEN_VORHER_MS = 30 * 24 * 3600 * 1000;
/** Lesen: so weit nach dem Zeitpunkt darf ein Wert liegen (ms) - die Module melden nur bei Aenderung. */
const LESEN_NACHHER_MS = 60 * 1000;
/** Lesen: hoechstens so viele Eintraege je Datenpunkt (die juengsten). */
const LESEN_ANZAHL = 10;
/** Lesen: so lange wird auf die Antwort gewartet (ms). */
const LESEN_WARTEN_MS = 5000;

const text = v => String(v === undefined || v === null ? '' : v).trim();

/**
 * Instanz und Haken aus der Konfiguration (Schluessel bis 0.0.13: historyInstanz/historyAnmelden).
 *
 * @param {object} [cfg]  adapter.config
 * @returns {{instanz: string, anmelden: boolean}} gewaehlte Instanz (z. B. "influxdb.0"), Haken "aufzeichnen"
 */
function konfig(cfg) {
    const c = cfg || {};
    return {
        instanz: text(c.historyInstance ?? c.historyInstanz),
        anmelden: !!(c.historyRegister ?? c.historyAnmelden),
    };
}

/**
 * Welche Instanz gilt? Rein, ohne ioBroker.
 *
 * @param {string} gewaehlt  eingestellte Instanz ('' = keine)
 * @param {string[]} vorhanden  Instanzen mit common.getHistory (ohne "system.adapter.")
 * @param {string} [standard]  common.defaultHistory aus system.config
 * @returns {{instanz: string, art: 'gewaehlt'|'standard'|'keine'}} geltende Instanz
 */
function waehlen(gewaehlt, vorhanden, standard) {
    const liste = vorhanden || [];
    if (gewaehlt && liste.includes(gewaehlt)) {
        return { instanz: gewaehlt, art: 'gewaehlt' };
    }
    const s = text(standard);
    if (s && liste.includes(s)) {
        return { instanz: s, art: 'standard' };
    }
    return { instanz: '', art: 'keine' };
}

/**
 * Ermittelt die geltende Instanz am laufenden Adapter und merkt sie sich in `adapter.historyInstanz`.
 *
 * @param {object} adapter  Adapter
 * @returns {Promise<string>} Instanz ('' = keine)
 */
async function ermitteln(adapter) {
    const { instanz } = konfig(adapter.config);
    let vorhanden;
    let standard = '';
    try {
        const sicht = await adapter.getObjectViewAsync('system', 'instance', {
            startkey: 'system.adapter.',
            endkey: 'system.adapter.香',
        });
        // alle Instanzen (nicht nur History): fuer altlasten() - nur bei vollstaendig gelesener Liste
        adapter.instanzenAlle = (sicht.rows || []).map(z => z.id.slice('system.adapter.'.length));
        vorhanden = (sicht.rows || [])
            .filter(z => z.value && z.value.common && z.value.common.getHistory)
            .map(z => z.id.slice('system.adapter.'.length));
        const sys = await adapter.getForeignObjectAsync('system.config');
        standard = text(sys && sys.common && sys.common.defaultHistory);
    } catch (e) {
        // Ungeprueft wird NICHT angemeldet (Issue #24: sonst entstuende wieder ein Eintrag fuer eine Instanz,
        // die es vielleicht nicht gibt). Gelesen wird weiter bei der eingestellten - wertLesen() fragt nur,
        // was diese Instanz wirklich aufzeichnet.
        adapter.log.debug(
            `History instances not readable (${e.message}) - reading from "${instanz}", nothing is registered in this run.`,
        );
        adapter.historyInstanz = instanz;
        adapter.historyUngeprueft = true;
        adapter.instanzenAlle = null;
        return instanz;
    }
    adapter.historyUngeprueft = false;
    const w = waehlen(instanz, vorhanden, standard);
    if (instanz && w.art === 'standard') {
        adapter.log.info(`History instance "${instanz}" not found - using the default history "${w.instanz}" instead.`);
    } else if (instanz && w.art === 'keine') {
        adapter.log.info(
            `History instance "${instanz}" not found and no default history set - nothing is recorded or read.`,
        );
    }
    adapter.historyInstanz = w.instanz;
    return w.instanz;
}

/**
 * Geltende Instanz eines Adapters: die ermittelte, sonst die eingestellte.
 *
 * @param {object} adapter  Adapter
 * @returns {string} Instanz ('' = keine)
 */
function instanzVon(adapter) {
    return typeof adapter.historyInstanz === 'string' ? adapter.historyInstanz : konfig(adapter.config).instanz;
}

/**
 * Was beim Anlegen eines Zaehler-Datenpunkts fuer die Aufzeichnung dazukommt.
 *
 * @param {object|null|undefined} vorhanden  bestehendes Objekt (oder nichts)
 * @param {{instanz: string, anmelden: boolean}} wahl  geltende Instanz und Haken
 * @returns {{custom?: object, native?: object}} Ergaenzung fuer common.custom bzw. native (leer = nichts tun)
 */
function anmeldung(vorhanden, wahl) {
    const instanz = text(wahl && wahl.instanz);
    if (!(wahl && wahl.anmelden) || !instanz) {
        return {};
    }
    const native = (vorhanden && vorhanden.native) || {};
    if (native.historyRegistered === instanz) {
        return {}; // schon einmal angemeldet: was der Nutzer seitdem eingestellt hat, gilt
    }
    const custom = vorhanden && vorhanden.common && vorhanden.common.custom;
    if (custom && custom[instanz]) {
        // bis 1.2.0 angemeldet (ohne Marke): Einstellung unangetastet lassen, nur die Marke setzen
        return { native: { historyRegistered: instanz } };
    }
    return { custom: { [instanz]: { ...EINSTELLUNG } }, native: { historyRegistered: instanz } };
}

/** Bis 1.2.0 schrieb der Adapter genau diesen Eintrag - auch fuer eine Instanz, die es nicht gab (Issue #24). */
const EINSTELLUNG_ALT = { enabled: true, changesOnly: false, debounce: 0, retention: 0 };

const gleich = (a, b) => {
    const ka = Object.keys(a || {}).sort();
    const kb = Object.keys(b).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
};

/**
 * Altlasten in `common.custom` eines eigenen Datenpunkts (Issue #24).
 *
 * Bis 1.2.0 meldete der Adapter seine Zaehler ungeprueft bei der eingestellten Instanz an (Vorgabe "history.0") -
 * auch wenn es diese Instanz gar nicht gab. Der Admin zeigt den Datenpunkt dann als "verwendet von history.0".
 * Seit 1.2.1 wird nur noch bei einer vorhandenen Instanz angemeldet; die alten Eintraege blieben aber stehen.
 *
 * Entfernt wird ein Eintrag nur, wenn ALLES zutrifft:
 *  - der Schluessel sieht wie eine Instanz aus (`name.zahl`),
 *  - es gibt diese Instanz nicht (weder als History- noch als irgendeine andere Instanz),
 *  - der Eintrag ist unveraendert genau der, den der Adapter geschrieben hat (bis 1.2.0 bzw. seit 1.2.1).
 * Alles, was ein Nutzer oder ein anderer Adapter eingetragen oder veraendert hat, bleibt.
 *
 * @param {object|null|undefined} obj  Objekt des Datenpunkts
 * @param {string[]|null|undefined} instanzen  ALLE vorhandenen Instanzen (ohne "system.adapter."); null = unbekannt
 * @returns {string[]} zu entfernende Schluessel aus common.custom
 */
function altlasten(obj, instanzen) {
    const custom = obj && obj.common && obj.common.custom;
    if (!custom || typeof custom !== 'object' || !Array.isArray(instanzen) || !instanzen.length) {
        return [];
    }
    return Object.keys(custom).filter(
        k =>
            /^[A-Za-z0-9_-]+\.\d+$/.test(k) &&
            !instanzen.includes(k) &&
            custom[k] &&
            typeof custom[k] === 'object' &&
            (gleich(custom[k], EINSTELLUNG_ALT) || gleich(custom[k], EINSTELLUNG)),
    );
}

/**
 * Raeumt die Altlasten aller eigenen Datenpunkte weg (einmal beim Start, nach ermitteln()).
 *
 * @param {object} adapter  Adapter (namespace, getObjectViewAsync, getForeignObjectAsync, setForeignObjectAsync,
 *   instanzenAlle)
 * @returns {Promise<{objekte: number, instanzen: string[]}>} wie viele Datenpunkte, welche Instanzen
 */
async function aufraeumen(adapter) {
    const ergebnis = { objekte: 0, instanzen: [] };
    const instanzen = adapter.instanzenAlle;
    if (!Array.isArray(instanzen) || !instanzen.length) {
        return ergebnis;
    }
    let sicht;
    try {
        sicht = await adapter.getObjectViewAsync('system', 'state', {
            startkey: `${adapter.namespace}.`,
            endkey: `${adapter.namespace}.\u9999`,
        });
    } catch (e) {
        adapter.log.debug(`History clean-up skipped: ${e.message}`);
        return ergebnis;
    }
    for (const zeile of (sicht && sicht.rows) || []) {
        const weg = altlasten(zeile.value, instanzen);
        if (!weg.length) {
            continue;
        }
        try {
            // Frisch lesen und als GANZES Objekt mit setObject zurueckschreiben - nur dort loescht der js-controller
            // einen Eintrag, der auf `null` steht (objectsInRedisClient: null = loeschen, fehlend = alten behalten).
            // extendObject liesse den Schluessel mit dem Wert null stehen (js-controller 8.0.2, in der Testinstanz
            // gesehen). Alle uebrigen Eintraege gehen unveraendert mit.
            const id = zeile.id || zeile.value._id;
            const obj = await adapter.getForeignObjectAsync(id);
            const nochWeg = altlasten(obj, instanzen);
            if (!obj || !nochWeg.length) {
                continue;
            }
            for (const k of nochWeg) {
                obj.common.custom[k] = null;
            }
            if (obj.native && nochWeg.includes(obj.native.historyRegistered)) {
                // kommt die Instanz spaeter (wieder), darf dort neu angemeldet werden
                obj.native.historyRegistered = '';
            }
            await adapter.setForeignObjectAsync(id, obj);
            ergebnis.objekte++;
            for (const k of weg) {
                if (!ergebnis.instanzen.includes(k)) {
                    ergebnis.instanzen.push(k);
                }
            }
        } catch (e) {
            adapter.log.debug(`History clean-up of ${zeile.id} failed: ${e.message}`);
        }
    }
    if (ergebnis.objekte) {
        adapter.log.info(
            `Removed the recording entry of ${ergebnis.instanzen.join(', ')} from ${ergebnis.objekte} state(s): this instance does not exist, the entry had been written by the adapter itself (up to 1.2.0 without checking). Entries changed by you or belonging to existing instances are untouched.`,
        );
    }
    return ergebnis;
}

/**
 * Optionen fuer `getHistory`: die juengsten Rohwerte vor dem Zeitpunkt.
 *
 * - `aggregate: 'none'`: Rohwerte. Ohne Angabe waere es bei allen dreien 'average' mit erfundenen Zwischenwerten.
 * - `returnNewestEntries`: sonst liefern history, influxdb und sql bei `count` die AELTESTEN Eintraege.
 * - `count` und `limit`: aeltere Fassungen kennen nur count, neuere limit; ohne beides gilt 500 bzw. 2000.
 * - `removeBorderValues`: influxdb haengt sonst den Wert vor dem Beginn und nach dem Ende an (sql tut es
 *   trotzdem) - verworfen wird ohnehin in wertBei().
 *
 * @param {number} zeit  Zeitpunkt in ms
 * @returns {object} Optionen
 */
function anfrage(zeit) {
    return {
        start: zeit - LESEN_VORHER_MS,
        end: zeit + LESEN_NACHHER_MS,
        aggregate: 'none',
        count: LESEN_ANZAHL,
        limit: LESEN_ANZAHL,
        returnNewestEntries: true,
        removeBorderValues: true,
        ignoreNull: true,
    };
}

/**
 * Zeitstempel eines Eintrags in ms (alle drei liefern Zahlen; zur Sicherheit auch Text oder Date).
 *
 * @param {unknown} ts  Zeitstempel
 * @returns {number} ms oder NaN
 */
function zeitVon(ts) {
    if (typeof ts === 'number') {
        return ts;
    }
    if (ts instanceof Date) {
        return ts.getTime();
    }
    if (typeof ts === 'string' && ts.trim()) {
        const n = Number(ts);
        return Number.isFinite(n) ? n : Date.parse(ts);
    }
    return NaN;
}

/**
 * Der zum Zeitpunkt geltende Wert aus einer `getHistory`-Antwort: der juengste Eintrag im Fenster
 * [Zeitpunkt - 30 Tage, Zeitpunkt + 60 s), unabhaengig von Reihenfolge und Randwerten der Antwort. Eine Antwort mit
 * `error` (sql: "Please wait till next data record is logged", Datenbank getrennt) oder leerem `result` ergibt null.
 *
 * @param {{result?: Array<{val: unknown, ts: unknown}>}|null|undefined} antwort  Antwort des History-Adapters
 * @param {number} zeit  Zeitpunkt in ms
 * @returns {unknown} Wert oder null
 */
function wertBei(antwort, zeit) {
    const liste = ((antwort && Array.isArray(antwort.result) && antwort.result) || [])
        .map(e => (e ? { val: e.val, ts: zeitVon(e.ts) } : null))
        .filter(
            e =>
                e &&
                e.val !== null &&
                e.val !== undefined &&
                Number.isFinite(e.ts) &&
                e.ts >= zeit - LESEN_VORHER_MS &&
                e.ts < zeit + LESEN_NACHHER_MS,
        )
        .sort((a, b) => a.ts - b.ts);
    return liste.length ? liste[liste.length - 1].val : null;
}

/**
 * Zeichnet die Instanz diesen Datenpunkt auf?
 *
 * @param {object|null|undefined} obj  Objekt des Datenpunkts
 * @param {string} instanz  Instanz
 * @returns {boolean} true, wenn custom[instanz].enabled
 */
function zeichnetAuf(obj, instanz) {
    const c = obj && obj.common && obj.common.custom && obj.common.custom[instanz];
    return !!(c && c.enabled !== false && c.enabled !== 'false');
}

/**
 * Wert eines eigenen Datenpunkts zum Zeitpunkt aus dem History-Adapter.
 *
 * @param {object} adapter  Adapter (namespace, getForeignObjectAsync, sendToAsync)
 * @param {string} instanz  History-Instanz
 * @param {string} rel  ID ohne Namensraum
 * @param {number} zeit  Zeitpunkt in ms
 * @returns {Promise<unknown>} Wert oder null
 */
async function wertLesen(adapter, instanz, rel, zeit) {
    const id = `${adapter.namespace}.${rel}`;
    try {
        if (!zeichnetAuf(await adapter.getForeignObjectAsync(id), instanz)) {
            return null;
        }
        // Zeitgeber des Adapters (S5005); verweigert er beim Beenden, gibt es sofort null.
        const z = zeitgeber(adapter);
        let uhr;
        const antwort = await Promise.race([
            adapter.sendToAsync(instanz, 'getHistory', { id, options: anfrage(zeit) }),
            new Promise(res => {
                uhr = z.setTimeout(() => res(null), LESEN_WARTEN_MS);
                if (uhr === undefined || uhr === null) {
                    res(null);
                }
            }),
        ]);
        z.clearTimeout(uhr);
        return wertBei(antwort, zeit);
    } catch {
        return null;
    }
}

module.exports = {
    EINSTELLUNG,
    LESEN_VORHER_MS,
    konfig,
    waehlen,
    ermitteln,
    instanzVon,
    anmeldung,
    EINSTELLUNG_ALT,
    altlasten,
    aufraeumen,
    anfrage,
    wertBei,
    zeitVon,
    zeichnetAuf,
    wertLesen,
};
