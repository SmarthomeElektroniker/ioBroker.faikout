'use strict';

/**
 * Hinweis, wenn nach dem Start keine Daten ankommen - fuer die Faelle, die bisher niemand meldete:
 *  - `noModule`:     eigener Broker, aber kein Modul hat sich angemeldet (Adresse von Hand eingetragen und vertippt,
 *                    falscher Port, Anmeldung abgelehnt)
 *  - `externNoData`: mit dem externen Broker verbunden, aber keine einzige Meldung eines Moduls (anderer Broker,
 *                    anderer Themen-Vorsatz)
 *  - `clientSilent`: ein Modul haengt am eigenen Broker, schickt aber keine Statusmeldung
 *  - `noValues`:     ein Modul meldet sich, liefert aber keine Werte der Klimaanlage (nicht an der Anlage
 *                    angesteckt, Anlage stromlos, falsche Schnittstelle)
 *
 * Was es schon gab und bleibt: Das Anbinden ueber "Module finden" wartet selbst bis 90 s auf die Meldung
 * (lib/anbinden.js), die Liste dort zeigt "eingestellt, aber nicht verbunden", der Reiter "Einrichtung" zeigt
 * "noch kein Modul". Das alles sieht nur, wer die Einstellungsseite offen hat.
 *
 * Der Hinweis steht im Datenpunkt `info.setupHint` (leer = alles in Ordnung) und EINMAL im Log: Eine Zeile gibt es
 * nur, wenn sich der Hinweis gegenueber dem gespeicherten Datenpunkt aendert - auch ueber Neustarts hinweg.
 *
 * pruefen() ist rein: alles kommt herein.
 */

/** So lange nach dem Start wird gewartet, bevor etwas gemeldet wird (ms). */
const WARTEN_MS = 5 * 60 * 1000;
/** So lange darf ein angemeldetes Modul ohne Statusmeldung sein (ms). */
const STILL_MS = 3 * 60 * 1000;

// Client-ID "<App>:<Hostname>[_<Ende der ID>]" und Geraetename werden nachsichtig verglichen (Gross-/Kleinschreibung,
// Leer- und Sonderzeichen): ein falscher Hinweis waere schlimmer als keiner.
const norm = s =>
    String(s)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_');
const passt = (client, name) => norm(client) === norm(name) || norm(client).startsWith(`${norm(name)}_`);

/**
 * @param {object} e  Lage
 * @param {number} e.seitStartMs  Zeit seit dem Start des Adapters
 * @param {boolean} e.extern  externer Broker
 * @param {boolean} [e.brokerVerbunden]  externer Broker: Verbindung steht
 * @param {string} [e.ziel]  externer Broker: Adresse:Port
 * @param {number} [e.port]  eigener Broker: Port
 * @param {number} e.nachrichten  ausgewertete Meldungen von Modulen in diesem Lauf
 * @param {Array<{name: string, seitMs: number}>} [e.clients]  eigener Broker: angemeldete Module (Name aus der
 *   Client-ID "<App>:<Name>") und seit wann
 * @param {Array<{name: string, gemeldet: boolean, werte: boolean, seitErsterMs: number|null}>} [e.geraete]  bekannte
 *   Geraete: in diesem Lauf gemeldet? mit Werten der Anlage (power)? seit wann die erste Meldung dieses Laufs
 * @returns {{code: string, text: string}|null} Hinweis (englisch, mit Handlungsanweisung) oder null
 */
function pruefen(e) {
    if (!(e.seitStartMs >= WARTEN_MS)) {
        return null;
    }
    const geraete = e.geraete || [];
    if (e.extern) {
        if (e.brokerVerbunden && !e.nachrichten) {
            return {
                code: 'externNoData',
                text:
                    `Connected to the external MQTT broker ${e.ziel || ''}, but no message of a faikout module has arrived. ` +
                    'Check that the modules use the same broker (module web page, field "MQTT host"), that the topic prefix ' +
                    'in the adapter settings (tab "MQTT broker") matches the one of the modules, and that the broker ' +
                    'account of the adapter may read the topics "state/#".',
            };
        }
    } else {
        const clients = e.clients || [];
        if (!clients.length && !e.nachrichten) {
            return {
                code: 'noModule',
                text:
                    `No faikout module has connected to the MQTT broker of the adapter (port ${e.port}). ` +
                    'Enter "<address of the ioBroker host>:' +
                    `${e.port}" as "MQTT host" on the web page of the module, or let the tab "Find modules" do it. ` +
                    'If the broker requires a login, user and password must be the same in the module.',
            };
        }
        const lange = clients.filter(c => c.seitMs >= STILL_MS);
        const meldend = geraete.filter(g => g.gemeldet);
        const still = lange.find(c => !meldend.some(g => passt(c.name, g.name)));
        // Nur wenn auch der Zahl nach ein Modul fehlt: Melden so viele Geraete, wie Module angemeldet sind,
        // heisst ein Modul bloss anders als seine Client-ID.
        if (still && lange.length > meldend.length) {
            return {
                code: `clientSilent:${still.name}`,
                text:
                    `The module "${still.name}" is connected to the MQTT broker but sends no status message. ` +
                    'Check on the web page of the module that the MQTT topics are the defaults (state, command) and ' +
                    'that "Reporting" is not 0; a restart of the module sends everything again.',
            };
        }
    }
    const ohne = geraete.find(g => g.gemeldet && !g.werte && g.seitErsterMs !== null && g.seitErsterMs >= STILL_MS);
    if (ohne) {
        return {
            code: `noValues:${ohne.name}`,
            text:
                `"${ohne.name}" reports to the adapter but delivers no values of the air conditioner. ` +
                'Check that the module is plugged into the service connector of the indoor unit, that the unit has ' +
                'power, and what the module web page shows (protocol found, data point "info.online").',
        };
    }
    return null;
}

/** Laufzeit am Adapter. */
class Datenwache {
    /**
     * @param {object} adapter  Adapter (startZeit, config, broker, brokerZiel, geraete, getStateAsync, setState, log)
     */
    constructor(adapter) {
        this.adapter = adapter;
        /** ausgewertete Meldungen von Modulen in diesem Lauf */
        this.nachrichten = 0;
        /** Client-ID -> Zeit der Anmeldung */
        this.clients = new Map();
        /** Geraetename -> {erste: Zeit, werte: boolean} */
        this.gemeldet = new Map();
        /** zuletzt geschriebener Code (undefined = noch nicht mit dem Datenpunkt abgeglichen) */
        this.code = undefined;
    }

    /**
     * An- oder Abmeldung am eigenen Broker.
     *
     * @param {string} clientId  Client-ID
     * @param {boolean} verbunden  angemeldet
     * @param {number} [jetzt]  Zeit in ms
     */
    client(clientId, verbunden, jetzt = Date.now()) {
        if (verbunden) {
            this.clients.set(String(clientId), jetzt);
        } else {
            this.clients.delete(String(clientId));
        }
    }

    /**
     * Eine ausgewertete Meldung eines Moduls.
     *
     * @param {string} name  Name des Moduls
     * @param {boolean} werte  enthaelt Werte der Anlage (power)
     * @param {number} [jetzt]  Zeit in ms
     */
    meldung(name, werte, jetzt = Date.now()) {
        this.nachrichten++;
        const g = this.gemeldet.get(name) || { erste: jetzt, werte: false };
        g.werte = g.werte || !!werte;
        this.gemeldet.set(name, g);
    }

    /**
     * Lage zusammenstellen.
     *
     * @param {number} jetzt  Zeit in ms
     * @returns {object} Eingang fuer pruefen()
     */
    lage(jetzt) {
        const a = this.adapter;
        const ziel = typeof a.brokerZiel === 'function' ? a.brokerZiel() : { extern: false, port: 1888 };
        return {
            seitStartMs: jetzt - (Number(a.startZeit) || jetzt),
            extern: !!ziel.extern,
            brokerVerbunden: !!(a.broker && a.broker.verbunden),
            ziel: ziel.extern ? `${ziel.adresse}:${ziel.port}` : '',
            port: ziel.port,
            nachrichten: this.nachrichten,
            // nur Module (Client-ID "<App>:<Name>"); andere MQTT-Programme am Broker sind kein Befund
            clients: [...this.clients]
                .filter(([c]) => c.includes(':'))
                .map(([c, seit]) => ({ name: c.slice(c.indexOf(':') + 1), seitMs: jetzt - seit })),
            geraete: [...this.gemeldet].map(([name, g]) => ({
                name,
                gemeldet: true,
                werte: g.werte,
                seitErsterMs: jetzt - g.erste,
            })),
        };
    }

    /**
     * Zeittakt (alle 30 s): Hinweis bilden, bei Aenderung Datenpunkt schreiben und einmal ins Log.
     *
     * @param {number} [jetzt]  Zeit in ms
     */
    async takt(jetzt = Date.now()) {
        const a = this.adapter;
        const lage = this.lage(jetzt);
        if (lage.seitStartMs < WARTEN_MS) {
            return;
        }
        const h = pruefen(lage);
        const code = h ? h.code : '';
        if (code === this.code) {
            return;
        }
        const erstes = this.code === undefined;
        this.code = code;
        let alt = '';
        try {
            const s = await a.getStateAsync('info.setupHint');
            alt = s && typeof s.val === 'string' ? s.val : '';
        } catch {
            // nicht lesbar: wie leer
        }
        const text = h ? h.text : '';
        if (text === alt) {
            return; // derselbe Hinweis stand schon da (auch aus dem letzten Lauf): keine zweite Logzeile
        }
        await a.setState('info.setupHint', { val: text, ack: true });
        if (h) {
            a.log.warn(h.text);
        } else if (!erstes || alt) {
            a.log.info('Setup hint cleared: the modules deliver data.');
        }
    }
}

module.exports = { WARTEN_MS, STILL_MS, pruefen, Datenwache };
