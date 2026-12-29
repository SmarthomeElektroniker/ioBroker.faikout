'use strict';

/*
 * ioBroker.faikout
 * Bindet Daikin-Klimaanlagen mit faikout-Modul rein ueber MQTT an - mit eigenem Broker.
 */

const utils = require('@iobroker/adapter-core');
const { FaikoutBroker } = require('./lib/broker');
const brokerextern = require('./lib/brokerextern');
const felder = require('./lib/fields');
const namen = require('./lib/namen');
const verbrauch = require('./lib/verbrauch');
const aufzeichnung = require('./lib/aufzeichnung');
const { Effizienz } = require('./lib/effizienz');
const { Verbund } = require('./lib/verbundlauf');
const { Abtauen } = require('./lib/abtauen');
const { Waechter } = require('./lib/waechter');
const { Datenwache } = require('./lib/datenwache');
const { Meldungsbremse } = require('./lib/meldungsbremse');
const { Verbindungsbremse } = require('./lib/verbindungsbremse');
const { FaikoutDeviceManagement } = require('./lib/devicemanager');
const discovery = require('./lib/discovery');
const suche = require('./lib/suche');
const modulzugang = require('./lib/modulzugang');
const anbinden = require('./lib/anbinden');
const { Bedarfsregelung } = require('./lib/regel');
const regelUmzug = require('./lib/regel/umzug');
const { registerUsedResource } = require('./lib/usedResources');

/** Topics, die der Adapter auswertet. Alles andere wird still verworfen. */
const BEKANNTE_ARTEN = new Set(['state', 'info', 'error', 'event']);

/** Kanaele der Felder unter jedem Geraet. */
const KANAELE = ['control', 'status', 'info'];

/** Kanal der Verbrauchswerte unter jedem Geraet. */
const CONSUMPTION = 'consumption';

/**
 * Die drei Lebensdauer-Zaehler und ihr Zweig im Objektbaum. Die Gesamtzaehler bleiben
 * erhalten (status.*), zusaetzlich entstehen daraus die Verbrauchswerte (consumption.*).
 * `alt` ist der Zweig bis 0.0.13 - siehe verbrauchUmziehen().
 */
const { ZAEHLER, VERBRAUCH_FELDER, VERBRAUCH_REIHEN } = require('./lib/verbrauchfelder');

/**
 * Ein unveraenderter Wert wird nicht bei jeder Nachricht neu geschrieben, aber spaetestens nach
 * dieser Zeit wieder - damit der Zeitstempel (ts) eines Datenpunkts nicht stehen bleibt und
 * Ueberwachungen wie device-watcher ein lebendes Geraet nicht fuer tot halten.
 */
const AUFFRISCHEN_MS = 5 * 60 * 1000;

/**
 * Zaehlerstaende (native.zaehler) werden ausser bei Stundenwechsel, Hinweisen und Beenden
 * hoechstens so oft gesichert. Was nach einem Absturz dazwischen fehlt, faengt verbrauch.js ab:
 * gerechnet wird immer Rohwert minus Basis, der Verbrauch landet also nur spaeter, nicht doppelt
 * und nicht verloren.
 */
const SICHERN_MS = 10 * 60 * 1000;

/** Laufwerte: hoechstens ein Schreibvorgang je Minute (siehe wertSchreiben). */
const LAUFWERTE = /\.info\.(ts|uptime|mqttUp)$/;
const LAUFWERT_MS = 60 * 1000;

class Faikout extends utils.Adapter {
    constructor(options) {
        super({ ...options, name: 'faikout' });

        /**
         * Geraete, die sich gemeldet haben.
         * Schluessel ist die ioBroker-taugliche ID, Wert enthaelt den ECHTEN Geraetenamen -
         * der enthaelt bei diesen Modulen ein Leerzeichen ("Wohnzimmer AC"), waehrend die
         * Objekt-ID einen Unterstrich braucht. Kommandos muessen den echten Namen treffen,
         * sonst hoert das Geraet nicht zu.
         *
         */
        this.geraete = new Map();

        /**
         * Einheiten von comp/fanfreq je Geraet aus der HA-Discovery (Hz oder rpm). Getrennt von
         * `geraete`, weil die Discovery vor der ersten Statusmeldung eintreffen kann.
         */
        this.einheiten = new Map();
        /** Einheit, in der das Modul MELDET (Discovery bzw. am Wert bewiesen); umgerechnet wird beim Uebernehmen. */
        this.quelleinheiten = new Map();
        /** Datenpunkte im Stillstand ohne Beleg angelegt: Ihre Einheit legt die erste Discovery fest. */
        this.vorlaeufigeEinheit = new Set();
        /** Felder, fuer die mangels Beleg der Werksstand angenommen wurde (Hinweis nur einmal) */
        this.einheitAngenommen = new Set();
        /** Felder, deren Werte umgerechnet werden (Hinweis je Einheit nur einmal) */
        this.umrechnungGemeldet = new Set();
        /**
         * Sollwertbereich aus der HA-Discovery fuer Geraete, die es noch nicht gibt: Das Modul sendet die
         * Discovery gleich nach dem Anmelden, die erste Statusmeldung erst danach (klimaConfig()).
         */
        this.grenzenVorab = new Map();

        /** Geraete, fuer die schon vor ausgeschaltetem ha.enable gewarnt wurde (einmal je Lauf). */
        this.haWarnung = new Set();
        /** Geraete, deren ha.enable aktuell AUS ist: ihre Klimawerte kommen aus state/<Name>/status. */
        this.haAus = new Set();
        /** Wiederholte Fehlermeldungen der Module (error/<Name>/comms ...) gebremst ins Log (Issue #15). */
        this.fehlerBremse = new Meldungsbremse();
        /** Flatternde An-/Abmeldungen der Module am eigenen Broker gebremst ins Log (Issue #15). */
        this.verbindungsBremse = new Verbindungsbremse();

        /** Letzte Warnung "Einstellung abgelehnt" je Geraet: {text, zeit} - gegen Wiederholungen im Log. */
        this.abgelehntWarnung = new Map();

        /**
         * Schreib-Zwischenspeicher: stateId -> {val, zeit} des zuletzt geschriebenen Werts.
         * Bis 0.0.18 schrieb der Adapter bei jeder Statusmeldung alle Datenpunkte samt drei
         * JSON-Reihen und dem Zaehlerstand ins Objekt - bei vier Geraeten 27 % CPU (Issue #5).
         * Beim Start leer, der erste Durchlauf schreibt also alles.
         */
        this.geschrieben = new Map();

        /** Stunde, fuer die die Stundenreihe (hoursJson) zuletzt geschrieben wurde, je stateId. */
        this.reihenStunde = new Map();

        /** Client-IDs der Module, die gerade am Broker haengen ("Faikout:<Hostname>[_<ID-Ende>]"). */
        this.mqttClients = new Set();
        /** Absenderadresse je MQTT-Client des eigenen Brokers (Client-Name -> IP) */
        this.clientAdressen = new Map();
        /** Zugang zu passwortgeschuetzten Modulen (gespeicherte und gepruefte Passwoerter). */
        this.modulzugang = new modulzugang.Modulzugang(this);

        /** Laeuft gerade eine Suche (Reiter "Module suchen")? Nur eine zur Zeit. */
        this.sucheLaeuft = false;

        /** Letzte Meldung je Modul-Hostname (Topic) - Erfolgskontrolle beim Anbinden. */
        this.gesehen = new Map();

        /** Module der letzten Suche (ohne Formularwerte) fuer die Auswahl "Modul anbinden". */
        this.letzteSuche = [];
        /** Ergebniszeilen der Tabelle (ohne Formularwerte) - Einzelpruefungen sammeln sich hier. */
        this.letzteZeilen = [];

        /**
         * Anbinden: Plan aus "Pruefen" und Rueckweg je IP. Nur im Speicher - enthaelt den alten
         * mqtthost/mqttuser des Moduls, der nie geloggt oder gespeichert wird.
         */
        this.anbindenPlaene = new Map();
        this.rueckwege = new Map();

        /** Laeuft gerade ein Anbinden/Zurueckstellen? Nur eins zur Zeit. */
        this.anbindenLaeuft = false;

        /** Bedarfsregelung (Leistungsgrenze demand), entsteht in onReady mit der Konfiguration. */
        this.regelung = null;

        this.broker = null;
        /** Zuletzt geschriebener Wert von info.connection (geschrieben wird nur bei Aenderung). */
        this.verbindungStand = false;
        this.stopping = false;
        this.stundenTimer = null;

        /**
         * Karten im Device-Manager des Admins: laufender Betrieb und Alltagsbedienung, bewusst
         * ohne Konfigurationsaktionen (siehe lib/devicemanager.js).
         */
        this.deviceManagement = new FaikoutDeviceManagement(this);

        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('objectChange', this.onObjectChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
        // dm:* beantwortet der Device-Manager selbst; hier nur die Befehle der Einstellungsseite.
        this.on('message', this.onMessage.bind(this));
    }

    // ---------------------------------------------------------------- Start

    async onReady() {
        // Startzeit: die Einrichtungsseite wartet kurz nach dem Start auf das erste Modul (oberflaeche.einrichtungStandHtml)
        this.startZeit = Date.now();
        await this.setState('info.connection', { val: false, ack: true });
        this.verbindungStand = false;
        // Der Umzug steht bewusst VOR allem anderen, vor allem vor dem Start des Brokers: Ein Altfall mit
        // `User` (grosses U) + `pass` liefe sonst einen Lauf lang als offener Broker. konfigUmziehen
        // stellt this.config vollstaendig um (im Speicher) und schreibt die Aenderung zurueck. Der Start
        // laeuft danach in JEDEM Fall weiter - mit der umgezogenen Konfiguration: Ob und wann der
        // Controller die Instanz wegen des geaenderten Objekts neu startet, ist seine Sache; darauf zu
        // warten hiesse, ohne Controller-Neustart (Testumgebung, compact mode, verzoegerter Host) ohne
        // Broker und ohne die folgenden Umzuege stehenzubleiben.
        await this.konfigUmziehen();
        // Geltende History-Instanz (eingestellt, sonst Standard-History des Systems) - vor dem ersten Anlegen der Zaehler
        await aufzeichnung.ermitteln(this);
        // Issue #24: Eintraege fuer eine History-Instanz, die es nicht gibt (bis 1.2.0 ungeprueft geschrieben)
        await aufzeichnung.aufraeumen(this);
        await this.verbrauchUmziehen();
        // Vorabstand von 1.0.0: Datenpunkte der Regelung von regel.* nach regulation.* (lib/regel/umzug.js)
        await regelUmzug.umziehen(this);
        // Start ohne Wissen ueber die Module - beim eigenen wie beim externen Broker: ein `up: true` aus
        // dem letzten Lauf gilt erst wieder, wenn das Modul sich meldet. Sonst bliebe ein beim Start
        // ausgeschaltetes Modul "erreichbar" (unreachable/acUnreachable false, Review 1.2.10). Vor dem
        // Brokerstart, damit keine Meldung eines Moduls ueberschrieben wird, und vor dem Abgleich, damit
        // neue Begleiter nicht erst false und gleich danach true werden (Pruefbefund K1).
        await this.moduleGetrenntMelden(true);
        await this.objekteAbgleichen();
        // Geloeschte Objekte mitbekommen (Issue #6): sonst schreibt der Adapter weiter in einen
        // Zweig, den er fuer angelegt haelt - "State ... has no existing object".
        await this.subscribeObjectsAsync('*');
        this.regelung = new Bedarfsregelung(this);
        // Instanzweiter Schalter fuer den Solarueberschuss (surplus.enabled, Forum 03.12.2026)
        await this.regelung.ueberschussFreigabeAnlegen();
        // Waermeleistung, COP und Mengen je Geraet (lib/effizienz)
        this.effizienz = new Effizienz(this);
        // Aussengeraete (Multisplit): Zuordnung aus der Konfiguration, Vorschlag aus den Daten (lib/verbund)
        this.verbund = new Verbund(this);
        // Abtauphasen aufzeichnen (lib/abtauen): je Geraet bzw. je Aussengeraet, gespeist aus dem Effizienzlauf
        this.abtauen = new Abtauen(this);
        // Kaelte- und Hitzewaechter (lib/waechter): ab Werk aus; fasst nie den Probelauf oder eine Einstellung an
        this.waechter = new Waechter(this);
        await this.waechter.spracheLesen();
        // Hinweis, wenn nach dem Start keine Daten ankommen (lib/datenwache): info.setupHint, einmal im Log.
        // Das Objekt steht in io-package.json; fuer Instanzen von vor 1.3.0 wird es hier nachgezogen.
        this.datenwache = new Datenwache(this);
        try {
            await this.setObjectNotExistsAsync('info.setupHint', {
                type: 'state',
                common: {
                    role: 'text',
                    name: require('./io-package.json').instanceObjects.find(o => o._id === 'info.setupHint').common
                        .name,
                    type: 'string',
                    read: true,
                    write: false,
                    def: '',
                },
                native: {},
            });
        } catch (e) {
            this.log.debug(`info.setupHint: ${e.message}`);
        }
        // Systemsprache im Betrieb umgestellt: Begruendungen und Szenennamen folgen ohne Neustart
        if (typeof this.subscribeForeignObjectsAsync === 'function') {
            await this.subscribeForeignObjectsAsync('system.config');
        }

        const ziel = this.brokerZiel();
        const onMessage = (topic, payload) => this.onMqtt(topic, payload);
        if (ziel.extern) {
            // Externer Broker: der Adapter ist Client, der eigene Broker wird NICHT gestartet.
            this.broker = new brokerextern.ExternerBroker({
                host: this.config.externHost,
                port: this.config.externPort,
                tls: this.config.externTls === true,
                user: this.config.externUser,
                pass: this.config.externPass,
                clientId: this.config.externClientId || brokerextern.standardClientId(this.instance),
                praefix: this.config.externPraefix,
                log: this.log,
                timer: this,
                onMessage,
                // Verbindung zum Broker da/weg -> info.connection nachfuehren. Ist sie weg, erfaehrt der
                // Adapter nichts mehr von den Modulen (auch deren Abmeldung nicht): <Geraet>.info.up
                // wird false, bis sich das Modul wieder meldet.
                onClient: (id, verbunden) => {
                    if (!verbunden) {
                        // erste Meldung nach dem Neuverbinden ist kein Handeingriff (lib/regel)
                        if (this.regelung) {
                            this.regelung.verbindungVerloren();
                        }
                        this.moduleGetrenntMelden().catch(e => this.log.debug(`info.up: ${e.message}`));
                    }
                    this.verbindungPruefen();
                },
            });
        } else {
            this.broker = new FaikoutBroker({
                port: ziel.port,
                user: this.config.user,
                pass: this.config.pass,
                log: this.log,
                timer: this,
                onMessage,
                onClient: (clientId, verbunden, adresse) => {
                    if (this.datenwache) {
                        this.datenwache.client(String(clientId), !!verbunden);
                    }
                    if (verbunden) {
                        this.mqttClients.add(String(clientId));
                        if (adresse) {
                            this.clientAdressen.set(String(clientId), String(adresse));
                        }
                    } else {
                        this.mqttClients.delete(String(clientId));
                    }
                    // An-/Abmeldung gebremst ins Log: ein flatterndes Modul (Stromausfall) fuellte das
                    // Log sonst mit einer Zeile je Wechsel (Issue #15).
                    this.fehlerLoggen(this.verbindungsBremse.verbindung(String(clientId), verbunden));
                    this.verbindungPruefen();
                },
            });
        }

        try {
            await this.broker.start();
        } catch (e) {
            this.log.error(`MQTT broker could not start: ${e.message}`);
            return;
        }

        if (ziel.extern) {
            this.log.info(
                `Ready. The faikout modules must point to the external broker ${ziel.adresse}:${ziel.port} (module setting "mqtthost").`,
            );
        } else {
            const adresse = ziel.adresse || '<ioBroker IP>';
            this.log.info(`Ready. Configure the faikout modules with MQTT host ${adresse}:${ziel.port}.`);
            // Eigener Broker lauscht: Port an js-controller 8 melden (warnt bei doppelt belegtem Port)
            registerUsedResource(this, 'tcpPort', { port: ziel.port }).catch(() => {});
        }
        this.subscribeStates('*.control.*');
        // `autoe` liegt im Kanal status, ist aber beschreibbar (Review 11.10.2026: Schreibbefehle
        // darauf gingen bisher ins Leere, weil nur control.* abonniert war).
        this.subscribeStates('*.status.autoe');
        // Schalter der Bedarfsregelung - laufen NICHT ueber den Befehlsweg ans Modul.
        this.subscribeStates('*.regulation.*');
        this.subscribeStates('surplus.enabled');
        // Zeittakt der Regelung: Schaltpunkte des Wochenplans, Ablauf von Sperren, Fuehleralter.
        this.regelTakt = this.setInterval(() => {
            // Externer Broker: "verbunden" haengt an der letzten Meldung der Module - ohne neue Meldung
            // faellt es nur ueber diesen Takt wieder ab.
            this.verbindungPruefen();
            this.fehlerLoggen(this.fehlerBremse.pruefen());
            this.fehlerLoggen(this.verbindungsBremse.pruefen());
            if (this.regelung) {
                this.regelung.takt().catch(e => this.log.warn(`Climate control: ${e.message}`));
            }
            if (this.effizienz) {
                this.effizienz.takt().catch(e => this.log.warn(`Efficiency: ${e.message}`));
            }
            if (this.verbund) {
                this.verbund.takt().catch(e => this.log.warn(`Outdoor units: ${e.message}`));
            }
            if (this.abtauen && !this.stopping) {
                this.abtauen.takt().catch(e => this.log.debug(`Defrost log: ${e.message}`));
            }
            if (this.datenwache && !this.stopping) {
                this.datenwache.takt().catch(e => this.log.debug(`Setup hint: ${e.message}`));
            }
            if (this.waechter && !this.stopping) {
                this.waechter.takt().catch(e => this.log.warn(`Guard: ${e.message}`));
            }
        }, 30000);
        this.stundenTaktStarten();
    }

    /**
     * Logzeilen der Fehlerbremse (lib/meldungsbremse) ausgeben.
     *
     * @param {{stufe: 'warn'|'info'|'debug', text: string}[]} zeilen  Logzeilen
     */
    fehlerLoggen(zeilen) {
        for (const z of zeilen) {
            this.log[z.stufe](z.text);
        }
    }

    /**
     * Weckt die Verbrauchsrechnung zur vollen Stunde.
     *
     * Noetig, weil die Module nur zyklisch senden (Einstellung "reporting", ab Werk 60 s):
     * ohne eigenen Takt wuerde ein Stundenwechsel erst mit der naechsten Nachricht bemerkt
     * und die Stunde bekaeme Verbrauch aus der falschen Periode zugerechnet.
     */
    stundenTaktStarten() {
        const jetzt = new Date();
        const naechste = new Date(jetzt);
        naechste.setHours(jetzt.getHours() + 1, 0, 5, 0); // 5 s nach der vollen Stunde
        this.stundenTimer = this.setTimeout(() => {
            this.stundenwechsel().catch(e => this.log.warn(`Hour change: ${e.message}`));
            this.stundenTaktStarten();
        }, naechste - jetzt);
    }

    async stundenwechsel() {
        // Kopie: geraetVergessen() nimmt waehrend der Schleife Eintraege heraus.
        for (const [id, g] of [...this.geraete]) {
            // Issue #6: Ein umbenanntes Modul blieb bis zum Neustart als Geist in this.geraete, und
            // jede volle Stunde gingen setState-Aufrufe auf die vom Nutzer geloeschten Objekte.
            if (!(await this.geraetNochDa(id, g))) {
                continue;
            }
            for (const z of ZAEHLER) {
                if (this.geraete.get(id) !== g) {
                    break; // inzwischen geloescht oder umbenannt
                }
                const ergebnis = verbrauch.pruefen(g.zaehler[z.feld], new Date());
                if (!ergebnis.werte) {
                    continue;
                }
                g.zaehler[z.feld] = ergebnis.stand;
                ergebnis.hinweise.forEach(h => this.log.info(`${g.name} ${z.name.en.toLowerCase()}: ${h}`));
                await this.verbrauchSchreiben(id, g, z, ergebnis.werte);
            }
            await this.zaehlerstandSichern(id, g);
        }
    }

    /**
     * Fuehrt info.connection nach: true heisst, dass wirklich mindestens ein Modul verbunden ist.
     *  - eigener Broker: mindestens ein Client haengt am Broker (An- und Abmeldung rufen hierher; eine
     *    abgelehnte Anmeldung erzeugt keinen Client). Bis 1.0.0-Vorabstand zaehlten die BEKANNTEN
     *    Geraete - die Anzeige blieb gruen, wenn alle Module weg oder abgelehnt waren.
     *  - externer Broker: die Verbindung zum Broker steht UND ein bekanntes Geraet hat in den letzten
     *    Minuten gemeldet (die Clients des fremden Brokers sind nicht sichtbar, siehe modulClients())
     *    und sich nicht abgemeldet (`up: false`, der "letzte Wille" des Moduls).
     * Geschrieben wird nur bei Aenderung; aufgerufen bei An-/Abmeldung, Brokerverbindung da/weg, neuem
     * oder vergessenem Geraet, der ersten Meldung nach "getrennt", Wechsel von `up` und im 30-s-Takt.
     */
    verbindungPruefen() {
        if (this.stopping) {
            return; // beim Beenden nichts mehr schreiben (die Verbindung zur Datenbank schliesst gerade)
        }
        let verbunden;
        if ((this.config || {}).brokerModus === 'extern') {
            const gemeldet = this.modulClients();
            verbunden =
                !!(this.broker && this.broker.verbunden) &&
                [...this.geraete.values()].some(g => g.up !== false && gemeldet.includes(g.name));
        } else {
            verbunden = this.mqttClients.size > 0;
        }
        if (verbunden === this.verbindungStand) {
            return;
        }
        this.verbindungStand = verbunden;
        this.setState('info.connection', { val: verbunden, ack: true });
    }

    /**
     * Setzt `<Geraet>.info.up` auf false - beim Start und beim Beenden (eigener und externer Broker)
     * und bei Verbindungsverlust zum externen Broker. Am eigenen Broker meldet der Broker die
     * Abmeldung eines Moduls im Betrieb selbst (dessen "letzter Wille" {"up":false}); haengt der
     * Adapter als Client an einem fremden Broker und verliert die Verbindung, kaeme nichts mehr an und
     * `up` bliebe true (Test Strang E). Beim Start weiss der Adapter in beiden Faellen nichts ueber die
     * Module: ein `up: true` aus dem letzten Lauf bliebe sonst stehen, solange ein Modul ausgeschaltet
     * ist (Review 1.2.10). Die naechste Meldung des Moduls schreibt wieder true: der
     * Schreib-Zwischenspeicher wird mitgefuehrt.
     *
     * @param {boolean} [ausObjekten]  auch Geraete aus frueheren Laeufen (beim Start ist this.geraete leer)
     */
    async moduleGetrenntMelden(ausObjekten = false) {
        const ids = new Map([...this.geraete.keys()].map(id => [id, null]));
        if (ausObjekten && typeof this.getDevicesAsync === 'function') {
            for (const o of (await this.getDevicesAsync()) || []) {
                const id = String((o && o._id) || '').slice(this.namespace.length + 1);
                if (id && !ids.has(id)) {
                    ids.set(id, o);
                }
            }
        }
        for (const [id, objekt] of ids) {
            const stateId = `${id}.info.up`;
            const g = this.geraete.get(id);
            const gemerkt = this.geschrieben.get(stateId);
            let war = gemerkt ? gemerkt.val : undefined;
            if (war === undefined) {
                const st = await this.getStateAsync(stateId);
                war = st ? st.val : undefined;
            }
            if (war !== true) {
                continue; // nie gemeldet oder schon getrennt
            }
            // vor dem await vormerken (wie wertSchreiben): eine gleichzeitige Meldung sieht den Stand sofort
            this.geschrieben.set(stateId, { val: false, zeit: Date.now() });
            await this.setState(stateId, { val: false, ack: true });
            // Begleiter fuer den Type-Detector (Issue #23): unreachable und acUnreachable = true
            await this.unerreichbarSetzen(id, 'up', false);
            // WLAN-Symbol der Geraetekarte (native.wlan) mitziehen
            if (g) {
                await this.wlanStufeAktualisieren(id, g, { up: false });
            } else if (objekt && objekt.native && objekt.native.wlan && objekt.native.wlan !== 'off') {
                await this.extendObject(id, { native: { wlan: 'off', wlanAn: '', wlanAus: true } });
            }
        }
    }

    /**
     * Schreibt die Begleiter fuer den Type-Detector (Issue #23, Rolle indicator.maintenance.unreach):
     *  - `info.unreachable`   = !up                (Modul nicht am Broker)
     *  - `info.acUnreachable` = !(up && online)    (Modul ODER Klimaanlage nicht erreichbar)
     * `acUnreachable` haengt also auch an `up`: Der Type-Detector nimmt beim Einstieg ueber den Kanal
     * `control` diesen Datenpunkt (erster Treffer in sortierter ID-Reihenfolge, Review 1.2.10); bei
     * totem Modul muss er deshalb ebenfalls true sein - `online` behaelt dann seinen letzten Wert.
     *
     * Der Begleiter der Quelle wird angelegt, wenn er fehlt - aber nur, solange der Ausgangsdatenpunkt
     * selbst noch existiert: ein geloeschtes Geraet wird nicht als Rumpf wiederbelebt (Issue #6).
     * Bei quelle 'up' wird `acUnreachable` mitgezogen, sofern es `online` gibt.
     * Aufgerufen direkt nach jedem Schreiben von up/online (werteUebernehmen), bei Start, Beenden und
     * Trennung vom externen Broker (moduleGetrenntMelden) und beim Start (unerreichbarAbgleichen).
     *
     * @param {string} id          Objekt-ID des Geraets
     * @param {string} quelle      Feld mit Rolle indicator.reachable ('up' oder 'online')
     * @param {boolean} erreichbar Wert des Ausgangsdatenpunkts
     * @returns {Promise<number>} Zahl der dabei neu angelegten Datenpunkte
     */
    async unerreichbarSetzen(id, quelle, erreichbar) {
        if (!felder.UNERREICHBAR[quelle] || typeof erreichbar !== 'boolean') {
            return 0;
        }
        const ziele = [quelle];
        if (quelle === 'up' && felder.UNERREICHBAR.online) {
            ziele.push('online');
        }
        const g = this.geraete.get(id);
        const vorhanden = [];
        let neu = 0;
        for (const q of ziele) {
            const stand = await this.begleiterSichern(id, q, g, q !== quelle);
            if (stand) {
                vorhanden.push(q);
                neu += stand === 'neu' ? 1 : 0;
            }
        }
        if (!vorhanden.length) {
            return neu;
        }
        // Stand der jeweils anderen Quelle aus der Datenbank, falls in diesem Lauf noch nicht geschrieben
        // (Start, Beenden) - nur, wenn acUnreachable sie braucht. Erst danach, nach allen await, wird
        // entschieden.
        const quellIdVon = q => `${id}.${felder.FELDER[q].kanal}.${felder.objektId(q)}`;
        const gespeichert = {};
        for (const q of vorhanden.includes('online') ? ['up', 'online'] : []) {
            if (q !== quelle && !this.geschrieben.has(quellIdVon(q))) {
                const st = await this.getStateAsync(quellIdVon(q));
                gespeichert[q] = st ? st.val : undefined;
                // gelesenen Stand merken, damit nicht jede Meldung erneut liest (Pruefbefund K2); zeit 0:
                // gilt fuer wertSchreiben nicht als frisch geschrieben, der naechste echte Wert wird geschrieben
                if (typeof gespeichert[q] === 'boolean' && !this.geschrieben.has(quellIdVon(q))) {
                    this.geschrieben.set(quellIdVon(q), { val: gespeichert[q], zeit: 0 });
                }
            }
        }
        // Massgeblich ist der zuletzt GESCHRIEBENE Ausgangswert, erst hier nach allen await gelesen:
        // Hat eine Trennung vom Broker (moduleGetrenntMelden) eine laufende Meldung ueberholt, passen
        // die Begleiter trotzdem zum Stand von up/online (Pruefbefund F1).
        const wertVon = q => {
            const letzt = this.geschrieben.get(quellIdVon(q));
            if (letzt && typeof letzt.val === 'boolean') {
                return letzt.val;
            }
            const v = q === quelle ? erreichbar : gespeichert[q];
            return typeof v === 'boolean' ? v : undefined;
        };
        for (const q of vorhanden) {
            const feld = felder.UNERREICHBAR[q];
            // je Begleiter direkt vor dem Schreiben neu gebildet (auch nach dem await des vorigen)
            const werte = felder.unerreichbarWerte(wertVon('up'), wertVon('online'));
            if (typeof werte[feld] === 'boolean') {
                await this.wertSchreiben(`${id}.${felder.FELDER[feld].kanal}.${felder.objektId(feld)}`, werte[feld]);
            }
        }
        return neu;
    }

    /**
     * Stellt sicher, dass der Begleiter einer Erreichbarkeits-Quelle existiert (Issue #23).
     *
     * @param {string} id          Objekt-ID des Geraets
     * @param {string} quelle      'up' oder 'online'
     * @param {object} [g]         gemerkter Zustand des Geraets (falls in diesem Lauf bekannt)
     * @param {boolean} mitgezogen nur mitgezogen (acUnreachable bei einer Meldung von up): fehlt die
     *                             Quelle, wird das gemerkt und nicht bei jeder Meldung neu nachgesehen
     * @returns {Promise<''|'da'|'neu'>} '' = gibt es nicht (Quelle fehlt), 'da' = vorhanden, 'neu' = angelegt
     */
    async begleiterSichern(id, quelle, g, mitgezogen) {
        const feld = felder.UNERREICHBAR[quelle];
        const def = felder.FELDER[feld];
        const stateId = `${id}.${def.kanal}.${felder.objektId(feld)}`;
        if (g && g.angelegt.has(stateId)) {
            return 'da';
        }
        if (mitgezogen && g && g.ohneBegleiter && g.ohneBegleiter.has(stateId)) {
            return '';
        }
        let stand = 'da';
        if (!(await this.getObjectAsync(stateId))) {
            const q = felder.FELDER[quelle];
            if (!(await this.getObjectAsync(`${id}.${q.kanal}.${felder.objektId(quelle)}`))) {
                if (mitgezogen && g) {
                    g.ohneBegleiter = g.ohneBegleiter || new Set();
                    g.ohneBegleiter.add(stateId);
                }
                return '';
            }
            await this.objektAnlegen(id, def, feld, stateId);
            stand = 'neu';
        }
        if (g) {
            g.angelegt.add(stateId);
            if (g.ohneBegleiter) {
                g.ohneBegleiter.delete(stateId);
            }
        }
        return stand;
    }

    /**
     * Beim Start: Begleiter zum gespeicherten Wert von up/online anlegen bzw. angleichen (nach dem
     * Update auf eine Version mit Issue #23 gibt es sie noch nicht). Geschrieben wird nur, wenn er
     * fehlt oder nicht zum Stand von up/online passt.
     *
     * @param {string} id      Objekt-ID des Geraets
     * @param {string} quelle  'up' oder 'online'
     * @returns {Promise<number>} Zahl der dabei neu angelegten Datenpunkte
     */
    async unerreichbarAbgleichen(id, quelle) {
        const feld = felder.UNERREICHBAR[quelle];
        if (!feld) {
            return 0;
        }
        const lies = async f => {
            const st = await this.getStateAsync(`${id}.${felder.FELDER[f].kanal}.${felder.objektId(f)}`);
            return st && typeof st.val === 'boolean' ? st.val : undefined;
        };
        const wert = await lies(quelle);
        if (wert === undefined) {
            return 0; // noch nie gemeldet: die erste Meldung legt beides an
        }
        const soll = felder.unerreichbarWerte(await lies('up'), await lies('online'))[feld];
        const ziel = await this.getStateAsync(`${id}.${felder.FELDER[feld].kanal}.${felder.objektId(feld)}`);
        if (ziel && ziel.val === soll) {
            return 0;
        }
        return this.unerreichbarSetzen(id, quelle, wert);
    }

    // ---------------------------------------------------------------- MQTT hinein

    /**
     * Zerlegt ein Topic in Art, Geraet und Unterpfad.
     * `state/Wohnzimmer AC` -> {art:'state', geraet:'Wohnzimmer AC', unter:''}
     * `info/Wohnzimmer AC/upgrade` -> {art:'info', geraet:'Wohnzimmer AC', unter:'upgrade'}
     *
     * @param {string} topic   Topic der Modulnachricht
     * @returns {{art: string, geraet: string, unter: string}} zerlegtes Topic
     */
    topicZerlegen(topic) {
        const teile = topic.split('/');
        if (teile.length < 2) {
            return null;
        }
        const [art, geraet, ...rest] = teile;
        if (!BEKANNTE_ARTEN.has(art)) {
            return null;
        }
        return { art, geraet, unter: rest.join('/') };
    }

    onMqtt(topic, payload) {
        // Beim Beenden nichts mehr uebernehmen: eine spaete Meldung setzte up sonst nach dem
        // Ruecksetzer in onUnload wieder auf true (Pruefbefund K3)
        if (this.stopping) {
            return;
        }
        const text = payload ? payload.toString('utf8') : '';
        if (!text) {
            return;
        }

        // Die Module veroeffentlichen ihre Faehigkeiten selbst als Home-Assistant-Discovery.
        // Daraus kommen Bereich und Schrittweite der Solltemperatur - die unterscheiden sich
        // je Anlage (eine nimmt halbe Grad, die andere nur ganze, Einstellung "ha1c").
        if (topic.startsWith('homeassistant/climate/') && topic.endsWith('/config')) {
            this.klimaConfig(text).catch(e => this.log.debug(`HA config: ${e.message}`));
            return;
        }
        // Aus den Sensor-Discoveries kommt die Einheit von comp/fanfreq (Hz ab Werk, rpm mit
        // ha.comprpm/ha.fanrpm) - der Statuswert selbst traegt keine Einheit.
        const sensor = felder.haSensorAuswerten(topic, text);
        if (sensor) {
            this.quelleSetzen(this.geraetId(sensor.geraet), sensor.geraet, sensor.feld, sensor.einheit).catch(e =>
                this.log.debug(`HA config: ${e.message}`),
            );
            return;
        }

        const t = this.topicZerlegen(topic);
        if (!t) {
            return;
        } // command/…, Faikout/… - nicht ausgewertet
        this.gesehen.set(t.geraet, Date.now());
        if (!this.verbindungStand) {
            // erste Meldung nach "getrennt" (externer Broker: hier zaehlt die Meldung, nicht die Anmeldung)
            this.verbindungPruefen();
        }

        if (t.art === 'error') {
            const abgelehnt = felder.abgelehntAuswerten(t.unter, text);
            if (abgelehnt) {
                this.einstellungAbgelehnt(t.geraet, abgelehnt).catch(e => this.log.warn(`${t.geraet}: ${e.message}`));
            } else if (
                t.unter === 'temp' &&
                /"description"\s*:\s*"Unknown"/.test(text) &&
                this.regelung &&
                this.regelung.autoAn(this.geraetId(t.geraet))
            ) {
                // Firmware-Eigenheit: Bei eingeschaltetem Faikout-Auto legt `command/<Name>/temp` das
                // Ziel als autot ab und meldet trotzdem "Unknown" - der Befehl hat gewirkt.
                this.log.debug(`${t.geraet}: temp stored as auto target (module reports "Unknown" - harmless)`);
            } else {
                // Der Unterpfad sagt, WAS schiefging (comms, unsupported, ...) - bis 0.0.18 fehlte er.
                // Gebremst: eine stromlose Anlage meldet "comms" etwa alle 0,5 s (Issue #15).
                this.fehlerLoggen(this.fehlerBremse.melden(t.geraet, t.unter || '', text));
            }
            return;
        }

        let daten;
        try {
            daten = JSON.parse(text);
        } catch {
            this.log.debug(`No JSON on "${topic}": ${text.slice(0, 80)}`);
            return;
        }
        if (!daten || typeof daten !== 'object') {
            return;
        }
        if (this.datenwache) {
            // Werte der Anlage: Klartext mit power bzw. die native Statusmeldung
            this.datenwache.meldung(t.geraet, typeof daten.power === 'boolean' || t.unter === 'status');
        }

        // state/<Name> ist die Hauptmeldung im Klartext. Mit ha.enable stehen hier alle Klimawerte.
        // OHNE ha.enable traegt state/<Name> nur Diagnose - dann werden die Werte aus der nativen
        // Meldung state/<Name>/status gelesen (siehe unten). Mit ha.enable ist state/<Name>/status
        // doppelt und wird uebergangen, bis auf die Betriebsart bei ausgeschalteter Anlage.
        if (t.art === 'state' && !t.unter) {
            if (felder.ohneHaEnable(daten)) {
                this.haAus.add(t.geraet);
                if (!this.haWarnung.has(t.geraet)) {
                    this.haWarnung.add(t.geraet);
                    this.log.warn(
                        `${t.geraet}: the module runs without "ha.enable" ("Home Assistant"). Temperatures, mode and energy are read from the native status (state/<name>/status); the setpoint range and step as well as the rpm unit for compressor and fan are not available then. Enabling "ha.enable" in the module is recommended for the complete set of values.`,
                    );
                }
            } else {
                this.haAus.delete(t.geraet);
            }
            // Die gewaehlte Betriebsart (ohne "off") laeuft als eigenes Feld mit.
            const gewaehlt = felder.gewaehlteBetriebsart(daten, false);
            // Dazu die Zahl-Zwillinge (modeNum, fanNum ...) fuer Lovelace und Co.
            const werte = felder.zahlZwillingeErgaenzen(gewaehlt ? { ...daten, selectedMode: gewaehlt } : daten);
            this.werteUebernehmen(t.geraet, werte)
                .then(() => this.regelung && this.regelung.meldung(this.geraetId(t.geraet), t.geraet, daten))
                .catch(e => this.log.warn(`${t.geraet}: ${e.message}`));
        } else if (t.art === 'state' && t.unter === 'status') {
            // autoe/autor/autot nennt nur die native Meldung zuverlaessig - immer an die Regelung.
            if (this.regelung) {
                this.regelung.nativ(this.geraetId(t.geraet), daten);
            }
            if (this.haAus.has(t.geraet)) {
                // ha.enable aus: state/<Name> hat keine Klimawerte. Die native Meldung wird in den
                // Klartext uebersetzt und wie die Hauptmeldung uebernommen (Temp, Energie, Modus ...).
                const klar = felder.nativUebersetzen(daten);
                this.werteUebernehmen(t.geraet, felder.zahlZwillingeErgaenzen(klar), true)
                    .then(() => this.regelung && this.regelung.meldung(this.geraetId(t.geraet), t.geraet, klar))
                    .catch(e => this.log.warn(`${t.geraet}: ${e.message}`));
            } else {
                // Mit ha.enable steht der Rest schon in state/<Name> - nur die Betriebsart einer
                // AUSGESCHALTETEN Anlage kommt zusaetzlich von hier (selectedMode).
                const gewaehlt = felder.gewaehlteBetriebsart(daten, true);
                if (gewaehlt) {
                    this.werteUebernehmen(t.geraet, { selectedMode: gewaehlt }).catch(e =>
                        this.log.warn(`${t.geraet}: ${e.message}`),
                    );
                }
            }
        } else if (t.art === 'info' && t.unter === 'upgrade') {
            this.werteUebernehmen(t.geraet, { version: daten.version, build: daten.build }).catch(() => {});
        }
    }

    /**
     * Die Klimaanlage hat eine Einstellung nicht uebernommen (Meldung error/<Name>/failed-set).
     *
     * Bis 0.0.18 stand dafuer nur die nackte Nutzlast im Log (`Daikin 1OG: {"demand":90}`) - nicht
     * zu erkennen, dass die ANLAGE abgelehnt hat und nicht der Adapter oder ein Skript den Wert
     * zurueckgestellt hat. Jetzt: Klartext-Warnung und der Datenpunkt `info.failedSet` mit Feld,
     * verlangtem Wert und Zeit. Den wirklichen Wert der Anlage liefert das Modul mit seiner
     * naechsten Statusmeldung selbst; `control.*` wird hier deshalb nicht angefasst.
     *
     * Dieselbe Ablehnung kommt bei einem zyklisch schreibenden Skript immer wieder. Als Warnung
     * erscheint sie hoechstens einmal je Stunde, dazwischen auf Debug-Stufe; der Datenpunkt wird
     * jedes Mal aktualisiert.
     *
     * @param {string} geraetName  Name des Moduls
     * @param {{settings: object, text: string, details?: object}} abgelehnt  Ergebnis von felder.abgelehntAuswerten()
     */
    async einstellungAbgelehnt(geraetName, abgelehnt) {
        const jetzt = Date.now();
        const letzte = this.abgelehntWarnung.get(geraetName);
        const wiederholt = letzte && letzte.text === abgelehnt.text && jetzt - letzte.zeit < 3600000;
        const stateId = `${this.geraetId(geraetName)}.info.${felder.objektId('failed-set')}`;
        const meldung = `${geraetName}: the air conditioner did not accept ${abgelehnt.text}. The module gave up after several attempts and reports the value of the unit again (data point ${this.namespace}.${stateId}).`;
        if (wiederholt) {
            this.log.debug(meldung);
        } else {
            this.abgelehntWarnung.set(geraetName, { text: abgelehnt.text, zeit: jetzt });
            this.log.warn(meldung);
        }
        const inhalt = { time: new Date(jetzt).toISOString(), settings: abgelehnt.settings };
        if (abgelehnt.details) {
            inhalt.details = abgelehnt.details;
        }
        await this.werteUebernehmen(geraetName, { 'failed-set': JSON.stringify(inhalt) });
        if (this.regelung) {
            await this.regelung.abgelehnt(this.geraetId(geraetName), abgelehnt.settings);
        }
    }

    /**
     * Wertet die HA-Discovery einer Klimaeinheit aus und uebernimmt Bereich und Schrittweite
     * der Solltemperatur ins Objekt `control.target`.
     *
     * @param {string} text   JSON der HA-Discovery-Nachricht
     */
    async klimaConfig(text) {
        const c = JSON.parse(text);
        // Der Geraetename steckt im Verfuegbarkeits-Topic: "state/Wohnzimmer AC".
        const geraetName = String(c.avty_t || '').replace(/^state\//, '');
        if (!geraetName) {
            return;
        }

        const id = this.geraetId(geraetName);
        const grenzen = {
            min: Number(c.min_temp),
            max: Number(c.max_temp),
            step: Number(c.temp_step),
        };
        if (!isFinite(grenzen.min) || !isFinite(grenzen.max) || !isFinite(grenzen.step)) {
            return;
        }

        const g = this.geraete.get(id);
        if (
            g &&
            g.grenzen &&
            g.grenzen.step === grenzen.step &&
            g.grenzen.min === grenzen.min &&
            g.grenzen.max === grenzen.max
        ) {
            return; // unveraendert - die Discovery wird regelmaessig wiederholt
        }
        if (g) {
            g.grenzen = grenzen;
        } else {
            // neues Geraet: merken, bis die erste Statusmeldung das Geraet anlegt (werteUebernehmen)
            this.grenzenVorab.set(id, grenzen);
        }

        const stateId = `${id}.control.target`;
        const vorhanden = await this.getObjectAsync(stateId);
        if (vorhanden) {
            await this.extendObject(stateId, { common: grenzen });
            this.log.info(
                `${geraetName}: target range ${grenzen.min}–${grenzen.max} °C in steps of ${grenzen.step} applied.`,
            );
        }
    }

    /**
     * In welcher Einheit MELDET das Modul dieses Feld (Discovery oder am Wert bewiesen)? Wird am Geraeteobjekt
     * gemerkt (native.quelleinheiten), damit die erste Meldung nach einem Neustart schon stimmt. Der Datenpunkt
     * behaelt seine eigene Einheit (this.einheiten) - umgerechnet wird in drehzahlenUmrechnen(). Einzige Ausnahme:
     * Stand das Geraet seit dem Anlegen des Datenpunkts still, ist dessen Einheit nur vorlaeufig.
     *
     * @param {string} id          Objekt-ID des Geraets
     * @param {string} geraetName  Name des Moduls
     * @param {string} feld        comp, compfreq oder fanfreq
     * @param {string} einheit     'Hz' oder 'rpm'
     */
    async quelleSetzen(id, geraetName, feld, einheit) {
        const quelle = this.quelleinheiten.get(id) || {};
        this.quelleinheiten.set(id, quelle);
        if (quelle[feld] === einheit) {
            return;
        }
        quelle[feld] = einheit;
        const einheiten = this.einheiten.get(id);
        const vorlaeufig = this.vorlaeufigeEinheit.has(`${id}.${feld}`);
        if (vorlaeufig && einheiten) {
            einheiten[feld] = einheit;
        }
        if (await this.getObjectAsync(id)) {
            await this.extendObject(id, {
                native: { quelleinheiten: { [feld]: einheit }, ...(einheiten ? { einheiten: { ...einheiten } } : {}) },
            });
        }
        if (vorlaeufig && einheiten) {
            await this.extendObject(`${id}.${felder.FELDER[feld].kanal}.${feld}`, { common: { unit: einheit } });
        }
    }

    /**
     * Drehzahlen einer Meldung in die Einheit ihrer Datenpunkte bringen (Issue #26).
     *
     * Regel: Der Datenpunkt behaelt seine Einheit, damit Verlauf und Skripte keinen Sprung bekommen. In welcher
     * Einheit die MELDUNG steht, sagt - in dieser Reihenfolge - die native Meldung (immer Hz), der Wert selbst (wenn
     * er in der anderen Einheit unmoeglich ist: dann ist die gemerkte Angabe veraltet) oder die Discovery. Fehlt
     * jeder Beleg, gilt der Werksstand Hz, einmal im Log vermerkt.
     *
     * Neuere Firmware meldet den Verdichter als `compfreq` statt `comp`. Liegt dort ein brauchbarer Wert, hat er
     * Vorrang - `comp` kann daneben auf 0 stehen bleiben.
     *
     * @param {string} id          Objekt-ID des Geraets
     * @param {string} geraetName  Name des Moduls
     * @param {object} daten       gemeldete Felder
     * @param {boolean} nativ      aus der nativen Meldung
     * @returns {Promise<{daten: object, compHz: number|undefined}>} Felder in der Einheit der Datenpunkte (Kopie,
     *   wenn sich etwas aendert) und die Verdichterdrehzahl in Hz
     */
    async drehzahlenUmrechnen(id, geraetName, daten, nativ) {
        const einheiten = this.einheiten.get(id) || {};
        this.einheiten.set(id, einheiten);
        const werksstand = f => felder.FELDER[f].unit;
        const neu = {};
        let compHz;
        for (const feld of felder.DREHZAHLEN) {
            const wert = daten[feld];
            if (typeof wert !== 'number' || !Number.isFinite(wert) || wert < 0) {
                continue;
            }
            const bewiesen = nativ ? null : felder.einheitAusWert(feld, wert);
            if (bewiesen) {
                await this.quelleSetzen(id, geraetName, feld, bewiesen);
            }
            const gemerkt = (this.quelleinheiten.get(id) || {})[feld];
            const belegt = nativ ? 'Hz' : gemerkt;
            const quelle = belegt || werksstand(feld);
            const merker = `${id}.${feld}`;
            if (!belegt && wert > 0 && !this.einheitAngenommen.has(merker)) {
                this.einheitAngenommen.add(merker);
                this.log.info(
                    `${geraetName}: the module does not tell the unit of "${feld}" (${wert}) - ${quelle} assumed.`,
                );
            }
            if (!einheiten[feld]) {
                einheiten[feld] = gemerkt || quelle;
                if (!belegt && wert === 0) {
                    this.vorlaeufigeEinheit.add(merker);
                }
                await this.extendObject(id, { native: { einheiten: { [feld]: einheiten[feld] } } });
            }
            if (wert > 0) {
                this.vorlaeufigeEinheit.delete(merker);
            }
            if (quelle !== einheiten[feld] && !this.umrechnungGemeldet.has(`${merker}.${quelle}`)) {
                this.umrechnungGemeldet.add(`${merker}.${quelle}`);
                this.log.info(
                    `${geraetName}: the module reports "${feld}" in ${quelle} - converted, the state stays in ${einheiten[feld]}.`,
                );
            }
            neu[feld] = felder.drehzahlUmrechnen(wert, quelle, einheiten[feld]);
            if (feld !== 'fanfreq') {
                compHz = felder.drehzahlUmrechnen(wert, quelle, 'Hz'); // compfreq kommt nach comp und geht vor
            }
        }
        if (neu.compfreq !== undefined) {
            if (!einheiten.comp) {
                einheiten.comp = werksstand('comp');
                await this.extendObject(id, { native: { einheiten: { comp: einheiten.comp } } });
            }
            neu.comp = felder.drehzahlUmrechnen(neu.compfreq, einheiten.compfreq, einheiten.comp);
        }
        return { daten: Object.keys(neu).length ? { ...daten, ...neu } : daten, compHz };
    }

    /**
     * Legt fehlende Objekte an und schreibt die Werte.
     *
     * @param {string} geraetName   Name des Moduls, wie es sich meldet
     * @param {object} daten        gemeldete Felder
     * @param {boolean} [nativ]     aus der nativen Meldung (ha.enable aus): Drehzahlen stehen dort immer in Hz
     */
    async werteUebernehmen(geraetName, daten, nativ = false) {
        const id = this.geraetId(geraetName);
        let g = this.geraete.get(id);
        if (!g) {
            // Frueheren Stand uebernehmen, falls es das Geraet aus einem vorherigen Lauf gibt -
            // vor allem den Merker, ob die Luftfeuchte echt ist.
            const alt = await this.getObjectAsync(id);
            g = {
                name: geraetName,
                // Geraeteobjekt gab es vor diesem Lauf nicht - Kandidat fuer die Uebernahme der
                // Zaehler eines umbenannten Moduls (siehe modulIdPruefen()).
                neu: !alt,
                // Hardware-ID des Moduls (Feld `id`, die MAC ohne Doppelpunkte). Erst gesetzt, wenn
                // sie in diesem Lauf gemeldet und gegen die anderen Geraete geprueft wurde.
                modulId: null,
                angelegt: new Set(),
                feuchteEcht: !!(alt && alt.native && alt.native.feuchteEcht),
                // Die Zaehlerstaende muessen den Adapter-Neustart ueberleben, sonst faengt
                // jede Zaehlung wieder bei null an.
                zaehler: (alt && alt.native && alt.native.zaehler) || {},
                grenzen: this.grenzenVorab.get(id) || (alt && alt.native && alt.native.grenzen) || null,
                // Zeitpunkt der letzten Sicherung von native.zaehler und ob seitdem etwas dazukam.
                gesichert: Date.now(),
                zaehlerGeaendert: false,
                // WLAN-Stufe fuer die Geraetekarte (native.wlan), dazu die letzten Rohwerte
                // (ohne native.wlanAus stammt das Objekt aus einem aelteren Stand: einmal neu schreiben)
                wlan: (alt && alt.native && typeof alt.native.wlanAus === 'boolean' && alt.native.wlan) || null,
                rssi: undefined,
                up: undefined,
            };
            // Einheit der Datenpunkte: die des vorhandenen Objekts, sonst die gemerkte. Einheit der Meldung: was
            // die Discovery in diesem Lauf schon geliefert hat, sonst die gemerkte; bis 1.4.0 war beides dasselbe.
            const gemerkt = (alt && alt.native && alt.native.einheiten) || {};
            const einheiten = { ...gemerkt };
            for (const feld of felder.DREHZAHLEN) {
                const def = felder.FELDER[feld];
                const obj = await this.getObjectAsync(`${id}.${def.kanal}.${feld}`);
                const unit = obj && obj.common && obj.common.unit;
                if (def.einheiten.includes(unit)) {
                    einheiten[feld] = unit;
                }
            }
            this.einheiten.set(id, einheiten);
            this.quelleinheiten.set(id, {
                ...((alt && alt.native && alt.native.quelleinheiten) || { ...einheiten, ...gemerkt }),
                ...(this.quelleinheiten.get(id) || {}),
            });
            this.geraete.set(id, g);
            this.grenzenVorab.delete(id);
            await this.extendObject(id, {
                type: 'device',
                common: { name: geraetName },
                native: {
                    faikoutName: geraetName,
                    einheiten: { ...einheiten },
                    quelleinheiten: { ...this.quelleinheiten.get(id) },
                },
            });
            this.log.info(`Device detected: "${geraetName}" -> ${this.namespace}.${id}`);
            this.verbindungPruefen();
        }
        // Der Name kann sich aendern, wenn der Hostname im Modul umgestellt wird.
        g.name = geraetName;

        // Hardware-ID: erkennt ein umbenanntes Modul, bevor die Zaehler verarbeitet werden.
        if (typeof daten.id === 'string' && daten.id && g.modulId !== daten.id) {
            await this.modulIdPruefen(id, g, daten.id);
        }

        const drehzahlen = await this.drehzahlenUmrechnen(id, geraetName, daten, nativ);
        daten = drehzahlen.daten;

        for (const [feld, wert] of Object.entries(daten)) {
            if (wert === null || wert === undefined) {
                continue;
            }
            // unreachable/acUnreachable bildet der Adapter selbst (Issue #23) - ein gleichnamiges Feld
            // einer kuenftigen Firmware darf die Umkehrung nicht ueberschreiben
            if (felder.FELDER[feld] && felder.FELDER[feld].umkehrVon) {
                continue;
            }
            if (felder.UEBERSPRINGEN.has(feld)) {
                continue;
            }
            if (typeof wert === 'object') {
                continue;
            } // verschachteltes (ble) - eigener Zweig, spaeter

            // Anlagen ohne Feuchtesensor melden dauerhaft 50 - das ist ein Platzhalter, kein
            // Messwert. Erst wenn einmal etwas anderes kam, gibt es wirklich einen Sensor.
            if (feld === 'hum') {
                const urteil = felder.feuchteBewerten(wert, g.feuchteEcht);
                if (urteil.echtAbJetzt && !g.feuchteEcht) {
                    g.feuchteEcht = true;
                    await this.extendObject(id, { native: { feuchteEcht: true } });
                    this.log.info(
                        `${geraetName}: humidity sensor detected (${wert} %) - state is maintained from now on.`,
                    );
                }
                if (!urteil.nehmen) {
                    continue;
                }
            }

            const def = felder.beschreibe(feld, wert);
            const stateId = `${id}.${def.kanal}.${felder.objektId(feld)}`;

            if (!g.angelegt.has(stateId)) {
                const einheit = def.einheiten ? (this.einheiten.get(id) || {})[feld] || def.unit : def.unit;
                await this.objektAnlegen(id, def, feld, stateId, einheit);
                g.angelegt.add(stateId);
            }
            await this.wertSchreiben(stateId, felder.umrechnen(def, wert));
            // up/online: die Begleiter unreachable (= !up) und acUnreachable (= !(up && online)) fuer
            // den Type-Detector (Issue #23) sofort danach und aus den zuletzt GESCHRIEBENEN Werten -
            // auch wenn eine Trennung vom Broker (moduleGetrenntMelden) diese Meldung ueberholt hat,
            // bleiben die Datenpunkte stimmig.
            if (def.unerreichbar) {
                await this.unerreichbarSetzen(id, feld, felder.umrechnen(def, wert));
            }
        }

        await this.zaehlerVerarbeiten(id, g, daten);
        if (this.verbund) {
            // Vergleich der Verdichter: immer in Hz, die Module koennen verschieden eingestellt sein
            this.verbund.melden(id, drehzahlen.compHz === undefined ? daten : { ...daten, comp: drehzahlen.compHz });
        }
        await this.wlanStufeAktualisieren(id, g, daten);
        if (this.effizienz) {
            try {
                await this.effizienz.status(id, g, daten);
            } catch (e) {
                this.log.warn(`${geraetName} efficiency: ${e.message}`);
            }
        }
    }

    /**
     * Haelt die WLAN-Stufe der Geraetekarte im Geraeteobjekt aktuell (native.wlan: s1..s4/off, dazu
     * native.wlanAn: s1..s4 oder leer und native.wlanAus: true/false).
     * Die Karte zeigt damit EIN WLAN-Symbol, das Signalstaerke und Verbindung zusammenfasst - dafuer
     * braucht sie rssi und up zugleich, eine Kartenanzeige haengt aber nur an einem Wert. Geschrieben
     * wird nur, wenn sich die Stufe aendert (selten), nicht bei jedem dBm.
     *
     * @param {string} id     Objekt-ID des Geraets
     * @param {object} g      gemerkter Zustand des Geraets
     * @param {object} daten  gemeldete Felder
     */
    async wlanStufeAktualisieren(id, g, daten) {
        if (typeof daten.rssi === 'number') {
            g.rssi = daten.rssi;
        }
        if (typeof daten.up === 'boolean' && g.up !== daten.up) {
            g.up = daten.up;
            // externer Broker: ein abgemeldetes Modul ({"up":false}) zaehlt nicht als verbunden
            this.verbindungPruefen();
        }
        if (!('rssi' in daten) && !('up' in daten)) {
            return;
        }
        const stufe = felder.wlanStufe(g.rssi, g.up);
        if (stufe && stufe !== g.wlan) {
            g.wlan = stufe;
            // wlanAn/wlanAus: die Karte zeigt verbunden (Stufe mit "… dBm") und getrennt (ohne Einheit)
            // als zwei Anzeigen, von denen immer nur eine einen Wert hat
            const aus = stufe === 'off';
            await this.extendObject(id, { native: { wlan: stufe, wlanAn: aus ? '' : stufe, wlanAus: aus } });
        }
    }

    /**
     * Schreibt einen Wert mit ack, aber nur, wenn er sich gegenueber dem zuletzt geschriebenen
     * geaendert hat oder dieser aelter als AUFFRISCHEN_MS ist. Bewusst kein setStateChanged -
     * das liest den Wert vorher aus der Datenbank und spart damit nichts.
     *
     * @param {string} stateId  Objekt-ID ohne Namensraum
     * @param {string|number|boolean|null} val         Wert
     */
    async wertSchreiben(stateId, val) {
        const jetzt = Date.now();
        const letzt = this.geschrieben.get(stateId);
        if (letzt && letzt.val === val && jetzt - letzt.zeit < AUFFRISCHEN_MS) {
            return;
        }
        // Laufwerte (Zeitstempel, Laufzeit) aendern sich mit JEDER Meldung. Ein Modul, das bei jeder
        // Leistungsaenderung meldet, erzeugte so mehrere Schreibvorgaenge je Minute ohne neuen
        // Inhalt - sie werden hoechstens einmal je Minute geschrieben.
        if (letzt && jetzt - letzt.zeit < LAUFWERT_MS && LAUFWERTE.test(stateId)) {
            return;
        }
        // Vor dem await vormerken: ein gleichzeitiger zweiter Schreiber (Trennung vom Broker, Beenden)
        // sieht so schon den laufenden Wert und wird nicht faelschlich als "unveraendert" verworfen
        // (Pruefbefund S1 zu Review 1.2.10). Schlaegt das Schreiben fehl, gilt der alte Stand wieder.
        const eintrag = { val, zeit: jetzt };
        this.geschrieben.set(stateId, eintrag);
        try {
            await this.setState(stateId, { val, ack: true });
        } catch (e) {
            if (this.geschrieben.get(stateId) === eintrag) {
                if (letzt) {
                    this.geschrieben.set(stateId, letzt);
                } else {
                    this.geschrieben.delete(stateId);
                }
            }
            throw e;
        }
    }

    /**
     * Bildet aus den Lebensdauer-Zaehlern die Stunden- und Tagesverbraeuche.
     *
     * @param {string} id      Objekt-ID des Geraets
     * @param {object} g       gemerkter Zustand des Geraets
     * @param {object} daten   gemeldete Felder mit den Lebensdauer-Zaehlern
     */
    async zaehlerVerarbeiten(id, g, daten) {
        const jetzt = new Date();
        let sofortSichern = false;
        for (const z of ZAEHLER) {
            const roh = daten[z.feld];
            if (typeof roh !== 'number') {
                continue;
            }
            const bisher = g.zaehler[z.feld] || null;
            // Frueh abbrechen: gleicher Rohwert in derselben Stunde - es kaeme dasselbe heraus.
            // Erst nachdem der Zweig in diesem Lauf einmal angelegt und geschrieben wurde.
            if (g.angelegt.has(`${id}.${CONSUMPTION}.${z.zweig}`) && verbrauch.unveraendert(bisher, roh, jetzt)) {
                continue;
            }
            const ergebnis = verbrauch.verarbeiten(bisher, roh, jetzt);
            g.zaehler[z.feld] = ergebnis.stand;
            g.zaehlerGeaendert = true;
            // Sofort sichern bei erstem Wert, Stundenwechsel (schliesst Tag und Monat ein) und
            // allem, was einen Hinweis erzeugt (neu basieren, Luecke).
            if (
                !bisher ||
                bisher.letzterWert === null ||
                bisher.stunde !== ergebnis.stand.stunde ||
                ergebnis.hinweise.length
            ) {
                sofortSichern = true;
            }
            ergebnis.hinweise.forEach(h => this.log.info(`${g.name} ${z.name.en.toLowerCase()}: ${h}`));
            await this.verbrauchSchreiben(id, g, z, ergebnis.werte);
        }
        if (sofortSichern || (g.zaehlerGeaendert && Date.now() - g.gesichert >= SICHERN_MS)) {
            await this.zaehlerstandSichern(id, g);
        }
    }

    async verbrauchSchreiben(id, g, z, werte) {
        const basis = `${id}.${CONSUMPTION}.${z.zweig}`;
        if (!g.angelegt.has(basis)) {
            await this.verbrauchAnlegen(id, z);
            g.angelegt.add(basis);
        }

        for (const f of VERBRAUCH_FELDER) {
            const wert = werte[f.id];
            if (wert === null || wert === undefined) {
                continue;
            }
            await this.wertSchreiben(`${basis}.${f.id}`, wert);
        }
        // Die Stundenreihe aendert sich nur beim Stundenwechsel; Tages- und Monatsreihe tragen den
        // laufenden Tag/Monat und werden ueber den Textvergleich in wertSchreiben() gefiltert.
        const stunde = g.zaehler[z.feld] && g.zaehler[z.feld].stunde;
        for (const r of VERBRAUCH_REIHEN) {
            const stateId = `${basis}.${r.id}`;
            if (r.quelle === 'hours' && stunde && this.reihenStunde.get(stateId) === stunde) {
                continue;
            }
            await this.wertSchreiben(stateId, JSON.stringify(werte[r.quelle] || []));
            if (r.quelle === 'hours') {
                this.reihenStunde.set(stateId, stunde);
            }
        }
    }

    /**
     * Legt Kanal und Datenpunkte eines Zaehlerzweigs an.
     *
     * @param {string} id   Objekt-ID des Geraets
     * @param {object} z    Eintrag aus ZAEHLER
     */
    async verbrauchAnlegen(id, z) {
        const basis = `${id}.${CONSUMPTION}.${z.zweig}`;
        await this.extendObject(`${id}.${CONSUMPTION}`, {
            type: 'channel',
            common: { name: namen.vollerName({ en: 'Consumption', de: 'Verbrauch' }) },
            native: {},
        });
        await this.extendObject(basis, {
            type: 'channel',
            common: { name: namen.vollerName(z.name) },
            native: {},
        });
        for (const f of VERBRAUCH_FELDER) {
            await this.zaehlerObjekt(`${basis}.${f.id}`, f.name, 'kWh', 'value.energy.consumed');
        }
        for (const r of VERBRAUCH_REIHEN) {
            await this.extendObject(`${basis}.${r.id}`, {
                type: 'state',
                common: {
                    name: namen.vollerName(r.name),
                    type: 'string',
                    role: 'json',
                    read: true,
                    write: false,
                },
                native: {},
            });
        }
    }

    /**
     * Zieht den Verbrauchszweig von den deutschen IDs bis 0.0.13 (`verbrauch.gesamt.heute` ...)
     * auf die englischen (`consumption.total.today` ...) um.
     *
     * Review vom 11.10.2026: Objekt-IDs muessen englisch sein. Damit beim Update nichts verloren
     * geht, werden die letzten Werte uebernommen; die alten Objekte werden NICHT geloescht (Nutzerregel:
     * nichts automatisch loeschen), sie bleiben stehen und der Umzug meldet das einmal. Uebernommen wird
     * nur, was unter consumption.* noch leer ist, damit ein zweiter Start keine Live-Werte ueberschreibt.
     * Die JSON-Reihen bekommen dabei ihre englischen Schluessel (hour/day/month). Was der
     * History-Adapter unter den alten IDs aufgezeichnet hat, bleibt dort stehen - die neuen
     * Datenpunkte werden wieder angemeldet und zeichnen ab jetzt auf.
     */
    async verbrauchUmziehen() {
        let geraete;
        try {
            geraete = await this.getDevicesAsync();
        } catch (e) {
            this.log.debug(`Consumption migration skipped: ${e.message}`);
            return;
        }
        const umbenennen = { stunde: 'hour', tag: 'day', monat: 'month' };
        for (const geraet of geraete) {
            const id = geraet._id.slice(this.namespace.length + 1);
            if (!(await this.getObjectAsync(`${id}.verbrauch`))) {
                continue;
            }
            // Nichts automatisch loeschen: der alte verbrauch.*-Zweig bleibt stehen. Damit ein zweiter
            // Start die Live-Werte nicht mit alten ueberschreibt, wird nur uebernommen, was unter
            // consumption.* noch leer ist; gemeldet wird einmal, falls wirklich etwas uebernommen wurde.
            let bewegt = false;
            for (const z of ZAEHLER) {
                const altBasis = `${id}.verbrauch.${z.alt}`;
                if (!(await this.getObjectAsync(altBasis))) {
                    continue;
                }
                await this.verbrauchAnlegen(id, z);
                const neuBasis = `${id}.${CONSUMPTION}.${z.zweig}`;
                for (const f of VERBRAUCH_FELDER) {
                    const neu = await this.getStateAsync(`${neuBasis}.${f.id}`);
                    if (neu && neu.val !== null && neu.val !== undefined) {
                        continue; // schon uebernommen - Live-Wert nicht ueberschreiben
                    }
                    const alt = await this.getStateAsync(`${altBasis}.${f.alt}`);
                    if (alt && alt.val !== null && alt.val !== undefined) {
                        await this.setState(`${neuBasis}.${f.id}`, { val: alt.val, ack: true });
                        bewegt = true;
                    }
                }
                for (const r of VERBRAUCH_REIHEN) {
                    const neu = await this.getStateAsync(`${neuBasis}.${r.id}`);
                    if (neu && neu.val !== null && neu.val !== undefined) {
                        continue; // schon uebernommen - nicht ueberschreiben
                    }
                    const alt = await this.getStateAsync(`${altBasis}.${r.alt}`);
                    if (!alt || typeof alt.val !== 'string') {
                        continue;
                    }
                    try {
                        const reihe = JSON.parse(alt.val).map(e => {
                            const neu2 = {};
                            for (const [k, v] of Object.entries(e)) {
                                neu2[umbenennen[k] || k] = v;
                            }
                            return neu2;
                        });
                        await this.setState(`${neuBasis}.${r.id}`, { val: JSON.stringify(reihe), ack: true });
                        bewegt = true;
                    } catch {
                        // unbrauchbare Reihe - sie entsteht mit der naechsten Meldung neu
                    }
                }
            }
            // Nutzerregel: den alten verbrauch.*-Zweig NICHT loeschen - er bleibt stehen, einmaliger Hinweis.
            if (bewegt) {
                this.log.info(
                    `${geraet.common && geraet.common.name}: consumption states moved from "verbrauch.*" to "${CONSUMPTION}.*". The old "verbrauch.*" objects are kept - delete them manually if no longer needed.`,
                );
            }
        }
    }

    /**
     * Legt einen Verbrauchs-Datenpunkt an und meldet ihn - wenn gewuenscht - beim ersten Anlegen beim
     * gewaehlten History-Adapter (history, influxdb, sql ...) zur Aufzeichnung an. Das erspart es, jeden Punkt
     * von Hand im Admin einzuschalten; was der Nutzer danach im Admin aendert, bleibt (lib/aufzeichnung.js).
     *
     * @param {string} stateId   vollstaendige Objekt-ID
     * @param {string} name      Anzeigename
     * @param {string} unit      Einheit
     * @param {string} role      ioBroker-Rolle
     */
    async zaehlerObjekt(stateId, name, unit, role) {
        const common = {
            name: namen.vollerName(name),
            type: 'number',
            role,
            unit,
            read: true,
            write: false,
        };
        let vorhanden = null;
        try {
            vorhanden = await this.getObjectAsync(stateId);
        } catch {
            // nicht lesbar: wie neu behandeln
        }
        const zusatz = aufzeichnung.anmeldung(vorhanden, {
            instanz: aufzeichnung.instanzVon(this),
            // Instanzliste nicht lesbar: in diesem Lauf nicht anmelden (Issue #24)
            anmelden: aufzeichnung.konfig(this.config).anmelden && !this.historyUngeprueft,
        });
        if (zusatz.custom) {
            common.custom = zusatz.custom;
        }
        await this.extendObject(stateId, { type: 'state', common, native: zusatz.native || {} });
    }

    /**
     * Namen und Rollen vorhandener Datenpunkte an die aktuelle Feldkunde angleichen.
     *
     * Objekte entstehen erst, wenn ein Wert kommt. Felder, die selten kommen (etwa `reason` aus
     * dem MQTT-Last-Will beim Trennen), behielten sonst nach einem Update ihre alte Beschreibung -
     * ein unbekannt angelegtes Feld blieb dann bei Namen nur in en/de (Objektpruefung E6001).
     * Geraetabhaengige Werte (min/max/step) bleiben unangetastet.
     */
    async objekteAbgleichen() {
        try {
            const sicht = await this.getObjectViewAsync('system', 'state', {
                startkey: `${this.namespace}.`,
                endkey: `${this.namespace}.\u9999`,
            });
            let angepasst = 0;
            let ergaenzt = 0;
            for (const zeile of sicht.rows) {
                const o = zeile.value;
                // Ein Fehler bei einem Datenpunkt bricht nicht den ganzen Abgleich ab (Review 1.2.10)
                try {
                    const feld = o && o.native && o.native.feld;
                    const def = feld && felder.FELDER[feld];
                    if (!def) {
                        // Unbekanntes Feld: Name in allen elf Sprachen nachtragen (bis 0.0.13 nur en/de).
                        const n = o && o.common && o.common.name;
                        if (feld && n && typeof n === 'object' && felder.SPRACHEN.some(l => !n[l])) {
                            await this.extendObject(o._id, {
                                common: {
                                    name: Object.fromEntries(felder.SPRACHEN.map(l => [l, n[l] || n.en || feld])),
                                },
                            });
                            angepasst++;
                        }
                        continue;
                    }
                    // Falscher Kanal: bis 0.0.16 unbekannte Felder (dma, restart) lagen unter status.*,
                    // gehoeren aber nach info.*. Wert in den richtigen Kanal uebernehmen - aber nur einmal,
                    // solange es den neuen Datenpunkt noch nicht gibt (das alte Objekt bleibt stehen).
                    const teile = o._id.slice(this.namespace.length + 1).split('.');
                    if (teile.length === 3 && teile[1] !== def.kanal && KANAELE.includes(teile[1])) {
                        const neuId = `${teile[0]}.${def.kanal}.${felder.objektId(feld)}`;
                        if (!(await this.getObjectAsync(neuId))) {
                            await this.objektUmziehen(o, teile[0], def, feld);
                            angepasst++;
                        }
                        continue;
                    }
                    const name = namen.vollerName(def.name);
                    if (JSON.stringify(o.common.name) !== JSON.stringify(name) || o.common.role !== def.role) {
                        await this.extendObject(o._id, { common: { name, role: def.role } });
                        angepasst++;
                    }
                    // up/online: die Begleiter (Issue #23) gleich nach dem Update anlegen bzw. angleichen,
                    // nicht erst mit der naechsten Meldung des Moduls
                    if (def.unerreichbar && teile.length === 3 && teile[1] === def.kanal) {
                        ergaenzt += await this.unerreichbarAbgleichen(teile[0], feld);
                    }
                } catch (e) {
                    this.log.warn(`Object update skipped for ${o && o._id}: ${e.message}`);
                }
            }
            if (angepasst) {
                this.log.info(`${angepasst} existing state(s) updated to the current field description.`);
            }
            if (ergaenzt) {
                this.log.info(
                    `${ergaenzt} state(s) with role "indicator.maintenance.unreach" (info.unreachable, info.acUnreachable) created.`,
                );
            }
        } catch (e) {
            this.log.debug(`Object update skipped: ${e.message}`);
        }
    }

    /**
     * Legt einen Datenpunkt im richtigen Kanal neu an und uebernimmt den letzten Wert. Das alte
     * Objekt im falschen Kanal wird NICHT geloescht (Nutzerregel: nichts automatisch loeschen) -
     * es bleibt stehen, der Hinweis erscheint einmal (der Aufrufer ruft dies nur auf, solange es den
     * neuen Datenpunkt noch nicht gibt).
     *
     * @param {object} alt       bisheriges Objekt
     * @param {string} geraetId  Objekt-ID des Geraets
     * @param {object} def       Feldbeschreibung
     * @param {string} feld      Feldname
     */
    async objektUmziehen(alt, geraetId, def, feld) {
        const neuId = `${geraetId}.${def.kanal}.${felder.objektId(feld)}`;
        await this.objektAnlegen(geraetId, def, feld, neuId, def.unit);
        const wert = await this.getForeignStateAsync(alt._id);
        if (wert && wert.val !== null && wert.val !== undefined) {
            await this.setState(neuId, { val: wert.val, ack: true });
        }
        this.log.warn(
            `State ${alt._id} is in the wrong channel; its value was copied to ${this.namespace}.${neuId}. The old object is kept - delete it manually if no longer needed.`,
        );
    }

    async zaehlerstandSichern(id, g) {
        // Nie ein geloeschtes Geraeteobjekt per extendObject als Rumpf wiederbeleben (Issue #6).
        if (!(await this.geraetNochDa(id, g))) {
            return;
        }
        g.gesichert = Date.now();
        g.zaehlerGeaendert = false;
        await this.extendObject(id, { native: { zaehler: g.zaehler } });
    }

    // ---------------------------------------------------------------- Umbenennen und Loeschen (Issue #6)
    // Grundsatz (Nutzerregel): Der Adapter loescht nie von sich aus Datenpunkte - auch nicht bei
    // Migrationen (verbrauch.*, regel.*, falscher Kanal) oder bei einem offline/nicht mehr konfigurierten
    // Geraet. Nicht mehr Benoetigtes bleibt stehen und wird nur im Log gemeldet. Geloescht wird nur, was
    // der NUTZER selbst entfernt - darauf reagieren die folgenden Funktionen (vergessen, nicht loeschen).

    /**
     * Ist das Geraet noch im Speicher UND sein Geraeteobjekt noch vorhanden? Fehlt das Objekt (vom
     * Nutzer geloescht), wird das Geraet vergessen. Meldet sich das Modul weiter, entsteht es mit
     * der naechsten Nachricht vollstaendig neu.
     *
     * @param {string} id  Objekt-ID des Geraets
     * @param {object} g   gemerkter Zustand des Geraets
     * @returns {Promise<boolean>} true, wenn weitergeschrieben werden darf
     */
    async geraetNochDa(id, g) {
        if (this.geraete.get(id) !== g) {
            return false;
        }
        if (await this.getObjectAsync(id)) {
            return true;
        }
        this.geraetVergessen(id, 'its objects were deleted');
        return false;
    }

    /**
     * Nimmt ein Geraet aus allen Speichern des laufenden Adapters, die am Geraet bzw. seinem Namen
     * haengen. Die Einheiten (this.einheiten) bleiben: sie stammen aus der Discovery, die nicht
     * wiederholt wird, und schaden ohne Geraet nicht.
     *
     * @param {string} id     Objekt-ID des Geraets
     * @param {string} grund  Grund fuers Log
     */
    geraetVergessen(id, grund) {
        const g = this.geraete.get(id);
        if (!g) {
            return;
        }
        this.geraete.delete(id);
        if (this.regelung) {
            this.regelung.geraete.delete(id);
        }
        if (this.effizienz) {
            this.effizienz.vergessen(id);
        }
        if (this.verbund) {
            this.verbund.vergessen(id);
        }
        if (this.abtauen) {
            this.abtauen.vergessen(id);
        }
        if (this.waechter) {
            this.waechter.vergessen(id);
        }
        const praefix = `${id}.`;
        for (const speicher of [this.geschrieben, this.reihenStunde]) {
            for (const schluessel of [...speicher.keys()]) {
                if (schluessel.startsWith(praefix)) {
                    speicher.delete(schluessel);
                }
            }
        }
        this.haWarnung.delete(g.name);
        this.abgelehntWarnung.delete(g.name);
        this.fehlerBremse.vergessen(g.name);
        this.log.info(`"${g.name}" (${this.namespace}.${id}) is no longer updated: ${grund}.`);
        this.verbindungPruefen();
    }

    /**
     * Ein Objekt im eigenen Namensraum wurde geloescht. Alles, was der Adapter darueber im Speicher
     * hat, muss weg - sonst haelt er den Datenpunkt fuer angelegt und schreibt per setState auf ein
     * Objekt, das es nicht mehr gibt. Ist es das Geraeteobjekt selbst, wird das Geraet vergessen.
     *
     * @param {string} volleId  Objekt-ID mit Namensraum
     * @param {ioBroker.Object | null | undefined} obj  neues Objekt, null/undefined beim Loeschen
     */
    onObjectChange(volleId, obj) {
        if (volleId === 'system.config') {
            if (obj && this.regelung && !this.stopping) {
                this.regelung.sprachWechsel().catch(e => this.log.warn(`Language change: ${e.message}`));
            }
            return;
        }
        if (obj || !volleId.startsWith(`${this.namespace}.`)) {
            return;
        }
        const id = volleId.slice(this.namespace.length + 1);
        const geraetId = id.split('.')[0];
        if (this.abtauen) {
            this.abtauen.geloescht(id);
        }
        if (this.waechter) {
            this.waechter.geloescht(id);
        }
        if (geraetId === 'outdoorUnits' && this.verbund) {
            this.verbund.angelegt.clear(); // geloeschte Datenpunkte eines Aussengeraets: beim naechsten Takt neu anlegen
        }
        if (geraetId === 'outdoorUnits') {
            this.geschrieben.delete(id);
        }
        const g = this.geraete.get(geraetId);
        if (!g) {
            return;
        }
        if (id === geraetId) {
            this.geraetVergessen(geraetId, 'its objects were deleted');
            return;
        }
        this.geschrieben.delete(id);
        this.reihenStunde.delete(id);
        // Den Eintrag selbst, alles darunter und die Zweige darueber (consumption.total steht fuer
        // den ganzen Zweig) - fehlt einer seiner Datenpunkte, wird der Zweig neu angelegt.
        for (const a of [...g.angelegt]) {
            if (a === id || a.startsWith(`${id}.`) || id.startsWith(`${a}.`)) {
                g.angelegt.delete(a);
            }
        }
    }

    /**
     * Prueft die Hardware-ID eines Moduls gegen die anderen Geraete. Der Objektbaum haengt am
     * Hostnamen; wird der im Modul umgestellt, meldet sich dasselbe Modul unter neuem Namen.
     * Bis 0.2.0 lief das alte Geraet dann im Speicher weiter (Issue #6).
     *
     * Ein anderes Geraet mit derselben ID ist der fruehere Name dieses Moduls. Es wird vergessen und
     * im Objekt als umbenannt markiert (native.renamedTo), damit es nicht bei jedem Start erneut
     * auffaellt; seine Objekte und Verlaufsdaten bleiben unangetastet - loeschen kann sie der Nutzer.
     * Die Zaehlerstaende (Basis fuer heute, Monat und die JSON-Reihen) werden uebernommen, wenn das
     * Geraet unter dem neuen Namen noch keine eigene Geschichte hat: Geraeteobjekt in diesem Lauf
     * neu angelegt, noch kein Zaehlerstand, oder selbst frueher als umbenannt markiert (Modul hat
     * seinen alten Namen zurueck). Sonst bleiben die eigenen Zaehler - nichts wird ueberschrieben.
     *
     * @param {string} id       Objekt-ID des Geraets
     * @param {object} g        gemerkter Zustand des Geraets
     * @param {string} modulId  gemeldete Hardware-ID
     */
    async modulIdPruefen(id, g, modulId) {
        g.modulId = modulId;
        const eigen = await this.getObjectAsync(id);
        const eigenNative = (eigen && eigen.native) || {};
        const ohneGeschichte = g.neu || !Object.keys(g.zaehler).length || !!eigenNative.renamedTo;

        // aid -> {name, zaehler, objekt}
        const frueher = new Map();
        // Im Speicher: das Modul lief in diesem Lauf schon unter dem alten Namen.
        for (const [aid, ag] of this.geraete) {
            if (aid !== id && ag.modulId === modulId) {
                frueher.set(aid, { name: ag.name, zaehler: ag.zaehler, objekt: false });
            }
        }
        // Im Objektbaum: alter Name aus einem frueheren Lauf. native.modulId gibt es erst nach 0.2.0, davor
        // steht die ID nur im Datenpunkt info.id.
        try {
            for (const geraet of await this.getDevicesAsync()) {
                const aid = geraet._id.slice(this.namespace.length + 1);
                const n = geraet.native || {};
                if (aid === id || n.renamedTo) {
                    continue;
                }
                let gleich = n.modulId === modulId;
                if (!gleich && !n.modulId) {
                    const st = await this.getStateAsync(`${aid}.info.id`);
                    gleich = !!st && st.val === modulId;
                }
                if (!gleich) {
                    continue;
                }
                const bekannt = frueher.get(aid);
                frueher.set(aid, {
                    name: bekannt ? bekannt.name : n.faikoutName || aid,
                    // Speicherstand ist aktueller als der zuletzt gesicherte im Objekt.
                    zaehler: bekannt ? bekannt.zaehler : n.zaehler || null,
                    objekt: true,
                });
            }
        } catch (e) {
            this.log.debug(`Device lookup for module ${modulId} skipped: ${e.message}`);
        }

        let uebernommen = null;
        for (const [aid, alt] of frueher) {
            this.geraetVergessen(aid, `module ${modulId} now reports as "${g.name}"`);
            if (alt.objekt) {
                await this.extendObject(aid, { native: { modulId, renamedTo: id } });
            }
            const hatZaehler = alt.zaehler && Object.keys(alt.zaehler).length;
            if (ohneGeschichte && hatZaehler && !uebernommen) {
                g.zaehler = JSON.parse(JSON.stringify(alt.zaehler));
                uebernommen = alt.name;
            }
            const zusatz = uebernommen === alt.name ? 'Consumption counters taken over. ' : '';
            this.log.info(
                `"${g.name}": module ${modulId} was known as "${alt.name}" (${this.namespace}.${aid}). ${zusatz}The old objects are no longer updated and can be deleted.`,
            );
        }

        const native = { modulId };
        if (eigenNative.renamedTo) {
            native.renamedTo = null;
        }
        if (uebernommen) {
            native.zaehler = g.zaehler;
            g.gesichert = Date.now();
            g.zaehlerGeaendert = false;
        }
        if (eigen && (eigenNative.modulId !== modulId || eigenNative.renamedTo || uebernommen)) {
            await this.extendObject(id, { native });
        }
    }

    async objektAnlegen(geraetId, def, feld, stateId, einheit = def.unit) {
        await this.extendObject(`${geraetId}.${def.kanal}`, {
            type: 'channel',
            common: { name: namen.vollerName(this.kanalName(def.kanal)) },
            native: {},
        });
        const common = {
            name: namen.vollerName(def.name),
            type: def.type,
            role: def.role,
            read: true,
            write: !!def.w,
        };
        if (einheit) {
            common.unit = einheit;
        }
        if (def.states) {
            common.states = def.states;
        }
        if (def.min !== undefined) {
            common.min = def.min;
        }
        if (def.max !== undefined) {
            common.max = def.max;
        }
        if (def.step !== undefined) {
            common.step = def.step;
        }
        if (feld === 'target') {
            // Bereich und Schrittweite der Solltemperatur meldet das Modul selbst (klimaConfig). Die festen
            // Vorgaben oben duerfen das nicht bei jedem Adapterstart wieder ueberschreiben - sonst blieb das
            // Objekt auf 16-29 Grad stehen, obwohl die Anlage bis 32 geht (Volltest 21.11.2026: Warnung
            // "value 32 greater than max 29").
            const g = this.geraete.get(geraetId);
            const vorhanden = g && g.grenzen ? null : await this.getObjectAsync(stateId);
            const quelle = (g && g.grenzen) || (vorhanden && vorhanden.common) || {};
            for (const k of ['min', 'max', 'step']) {
                if (typeof quelle[k] === 'number' && Number.isFinite(quelle[k])) {
                    common[k] = quelle[k];
                }
            }
        }

        await this.extendObject(stateId, { type: 'state', common, native: { feld } });
        if (def.unbekannt) {
            this.log.info(
                `Unknown field "${feld}" created (${def.type}) - please report it so it can be described properly.`,
            );
        }
    }

    kanalName(kanal) {
        return (
            {
                control: { en: 'Control', de: 'Steuerung' },
                status: { en: 'Readings', de: 'Messwerte' },
                info: { en: 'Device info', de: 'Geräteinfo' },
            }[kanal] || kanal
        );
    }

    /**
     * Objekttaugliche ID aus dem Geraetenamen - Leerzeichen und Sonderzeichen raus.
     *
     * @param {string} name   Geraetename aus dem Topic
     * @returns {string} ID-taugliche Schreibweise
     */
    geraetId(name) {
        const id = name.replace(/[\s.\][*,;'"`<>\\?]+/g, '_');
        // dazu alles, was ioBroker in Objekt-IDs nicht zulaesst (der Name kommt von aussen, aus dem MQTT-Topic).
        // Der js-controller ersetzte solche Zeichen beim Anlegen ohnehin - so stimmt die ID von Anfang an.
        return this.FORBIDDEN_CHARS instanceof RegExp ? id.replace(this.FORBIDDEN_CHARS, '_') : id;
    }

    // ---------------------------------------------------------------- MQTT hinaus

    async onStateChange(id, state) {
        if (!state || state.ack) {
            return;
        } // nur eigene Befehle, nicht die eigenen Rueckmeldungen

        // Instanzweiter Schalter des Solarueberschusses: nie ein Befehl ans Modul.
        if (id === `${this.namespace}.surplus.enabled`) {
            if (this.regelung) {
                await this.regelung.ueberschussFreigabe(state.val);
            }
            return;
        }

        // Schalter der Bedarfsregelung: nie ein Befehl ans Modul.
        const teileR = id.split('.');
        if (teileR[3] === 'regulation') {
            if (this.regelung) {
                await this.regelung.schalter(teileR[2], teileR.slice(4).join('.'), state.val);
            }
            return;
        }

        const obj = await this.getObjectAsync(id);
        if (!obj || !obj.common || !obj.common.write) {
            return;
        }
        // Der Befehl hat den Datenpunkt ueberschrieben. Die naechste Rueckmeldung des Moduls muss
        // ihn wieder mit ack setzen - auch wenn sie den alten Wert bringt (Anlage lehnt ab).
        this.geschrieben.delete(id.slice(this.namespace.length + 1));

        // faikout.0.<GeraetId>.control.<feld>
        const teile = id.split('.');
        const geraetId = teile[2];
        const feld = (obj.native && obj.native.feld) || teile[teile.length - 1];
        const g = this.geraete.get(geraetId);
        if (!g) {
            this.log.warn(`Command for unknown device ${geraetId} discarded.`);
            return;
        }

        // Manche Felder heissen beim Schreiben anders als beim Lesen: Der Sollwert kommt als
        // `target` herein, das Kommandotopic dafuer heisst aber `temp`.
        const def = felder.FELDER[feld];
        const suffix = (def && def.cmd) || feld;

        // Der ECHTE Geraetename gehoert ins Topic, nicht die bereinigte Objekt-ID.
        const topic = `command/${g.name}/${suffix}`;
        let nutzlast;
        if (def && def.zahlZu) {
            // Zahl-Zwilling (modeNum ...): das Modul versteht nur Text. Der Text-Datenpunkt
            // bleibt unberuehrt - beide ziehen mit der Bestaetigung des Moduls nach. Ihn hier
            // mitzuschreiben (ack=false) loeste einen zweiten Befehl aus.
            nutzlast = felder.zahlZuText(feld, state.val);
            if (nutzlast === null) {
                this.log.warn(
                    `${g.name}: value ${JSON.stringify(state.val)} for ${feld} is not valid (allowed: ${JSON.stringify(def.states)}) - command discarded.`,
                );
                return;
            }
        } else {
            nutzlast = this.nutzlast(feld, state.val);
        }
        if (suffix === 'temp' && this.regelung) {
            this.regelung.zielGesetzt(geraetId, state.val);
        }
        const ok = await this.broker.publish(topic, nutzlast);
        if (ok) {
            this.log.debug(`-> ${topic} = ${nutzlast}`);
            // Das Modul meldet seinen Zustand zyklisch (Einstellung "reporting", ab Werk 60 s)
            // und nicht sofort nach dem Befehl. Der Wert wird deshalb erst mit der naechsten
            // Statusmeldung bestaetigt - hier bewusst kein vorschnelles ack.
        }
    }

    /**
     * Wandelt einen ioBroker-Wert in die Nutzlast, die das Modul erwartet.
     *
     * @param {string} feld   Feldname des Moduls
     * @param {string|number|boolean} wert  Wert aus ioBroker
     * @returns {string} Nutzlast fuer die MQTT-Nachricht
     */
    nutzlast(feld, wert) {
        if (typeof wert === 'boolean') {
            return wert ? 'true' : 'false';
        }
        return String(wert);
    }

    // ---------------------------------------------------------------- Module suchen

    /**
     * Befehle aus den Instanzeinstellungen (Reiter "Module suchen").
     *
     * Nur lesend: Gesucht wird einmalig je Klick, nie im Hintergrund. Formularwerte der Module
     * (Broker, Benutzer) werden nicht geloggt und nicht gespeichert.
     *
     * @param {ioBroker.Message} obj Nachricht
     */
    async onMessage(obj) {
        if (!obj || !obj.command || obj.command.startsWith('dm:')) {
            return;
        }
        if (await require('./lib/oberflaeche').nachricht(this, obj)) {
            return;
        } // Oberflaeche der Regelung
        const antworten = antwort => {
            if (obj.callback) {
                this.sendTo(obj.from, obj.command, antwort, obj.callback);
            }
        };
        const msg = obj.message && typeof obj.message === 'object' ? obj.message : {};
        try {
            switch (obj.command) {
                case 'adresseVorschlag': {
                    // defaultSendTo: Rohwert = Vorbelegung des Felds "Adresse fuer Module"
                    const vorhanden = feldWert(msg.value) || String(this.config.moduleAddress || '').trim();
                    return antworten(vorhanden || discovery.adressenErmitteln().vorschlag || null);
                }
                case 'adresseHinweis': {
                    const sprache = await this.sprache();
                    const a = discovery.adressenErmitteln();
                    const liste = a.adressen.join(', ') || '-';
                    return antworten(
                        a.nurDocker
                            ? suche.text(suche.ERGEBNIS_TEXTE.dockerHinweis, sprache, { a: liste })
                            : suche.text(suche.ERGEBNIS_TEXTE.adressenErkannt, sprache, { a: liste }),
                    );
                }
                case 'brokerTesten': {
                    // Werte aus dem (ungespeicherten) Formular; zum Passwort siehe brokerextern.testPasswort()
                    const r = await brokerextern.testen(
                        {
                            host: feldWert(msg.host),
                            port: Number(feldWert(msg.port)) || undefined,
                            tls: msg.tls === true || msg.tls === 'true',
                            user: feldWert(msg.user),
                            pass: brokerextern.testPasswort(
                                feldWert(msg.pass),
                                msg.passUnveraendert,
                                this.config.externPass,
                            ),
                            clientId: feldWert(msg.clientId) || brokerextern.standardClientId(this.instance),
                        },
                        { timer: this },
                    );
                    return antworten(r);
                }
                case 'mqtthostWert': {
                    // Ohne Adresse nur ein Strich: das Feld ist schmal und laesst sich kopieren - der Weg
                    // zur fehlenden Adresse steht im Text daneben bzw. in der Anleitung darunter.
                    const z = this.zielAusFormular(msg);
                    return antworten(z.adresse ? `${z.adresse}:${z.port}` : '–');
                }
                case 'anleitung': {
                    const sprache = await this.sprache();
                    const z = this.zielAusFormular(msg);
                    if (!z.adresse) {
                        const o = require('./lib/oberflaeche');
                        return antworten(htmlZeilen(o.t(z.extern ? 'mqttWertFehltExtern' : 'mqttWertFehlt', sprache)));
                    }
                    return antworten(
                        htmlZeilen(
                            discovery.anleitung({
                                adresse: z.adresse,
                                port: z.port,
                                user: z.user,
                                sprache: sprache === 'de' ? 'de' : 'en',
                            }),
                        ),
                    );
                }
                case 'suchen':
                case 'adressePruefen': {
                    const sprache = await this.sprache();
                    const ziel = obj.command === 'adressePruefen' ? feldWert(msg.ziel) : '';
                    if (obj.command === 'adressePruefen' && !ziel) {
                        return antworten({ error: suche.text(suche.ERGEBNIS_TEXTE.adresseFehlt, sprache) });
                    }
                    if (this.sucheLaeuft) {
                        return antworten({ error: require('./lib/oberflaeche').t('sucheLaeuft', sprache) });
                    }
                    this.sucheLaeuft = true;
                    try {
                        const r = await suche.suchen({
                            ziel,
                            adressen: this.eigeneAdressen(feldWert(msg.adresse)),
                            port: this.brokerZiel().port,
                            geraete: this.geraeteFuerSuche(),
                            sprache,
                            timer: this,
                            fingerprint: (ip, o) => this.modulzugang.fingerprint(ip, o),
                        });
                        // Im Log nur die Anzahl - keine Adressen von Brokern, keine Formularwerte.
                        this.log.info(
                            ziel
                                ? `Module check: ${r.fingerprints.length ? 'faikout module answered' : 'no faikout module'}`
                                : `Module search: ${r.fingerprints.length} faikout module(s) among ${r.kandidaten} mDNS candidate(s)`,
                        );
                        this.sucheMerken(r, !!ziel);
                        const uhrzeit = new Date().toLocaleTimeString(sprache, {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                        });
                        // Ohne Treffer und bei leerer Tabelle: ein neutraler Hinweis als Statuszeile (wie bei
                        // "Adresse pruefen"), kein roter Fehlerdialog - nichts gefunden ist kein Fehler
                        // (Nutzerentscheid 21.11.2026). Die Tabelle bleibt unberuehrt. Bekannte Grenze: jeder
                        // Formularwert macht "Speichern" aktiv, auch dieser nicht gespeicherte Hinweis.
                        if (!ziel && !r.fingerprints.length && msg.leer === true && !this.letzteZeilen.length) {
                            return antworten({ native: { _foundText: '', _foundLeer: `${r.text} (${uhrzeit})` } });
                        }
                        return antworten({
                            native: {
                                _found: this.letzteZeilen,
                                _foundText: `${r.text} (${uhrzeit})`,
                                _foundLeer: '',
                            },
                        });
                    } finally {
                        this.sucheLaeuft = false;
                    }
                }
                case 'modulPasswortPruefen':
                    return antworten(await this.modulPasswortPruefen(msg));
                case 'anbindenPruefen':
                    return antworten(await this.anbindenPruefen(msg));
                case 'anbinden':
                case 'zurueckstellen': {
                    if (this.anbindenLaeuft) {
                        return antworten({
                            error: require('./lib/oberflaeche').t('anbindenLaeuft', await this.sprache()),
                        });
                    }
                    this.anbindenLaeuft = true;
                    try {
                        return antworten(
                            obj.command === 'anbinden'
                                ? await this.anbindenAusfuehren(msg)
                                : await this.zurueckstellen(msg),
                        );
                    } finally {
                        this.anbindenLaeuft = false;
                    }
                }
                default:
                    // Unbekanntes bleibt unbeantwortet (wie bisher), damit fremde Absender nicht haengen
                    // bleiben, sondern in ihr eigenes Zeitlimit laufen.
                    this.log.debug(`Unknown message "${obj.command}" ignored`);
                    return;
            }
        } catch (e) {
            this.log.warn(`${obj.command}: ${e.message}`);
            antworten({ error: e.message });
        }
    }

    /**
     * Vermutete Adresse eines Moduls aus seiner Verbindung zum eigenen Broker. Nur ein Kandidat: hinter
     * Docker-NAT ist es die Adresse des Gateways, und ein Simulator lauscht auf einem anderen Port -
     * die Einstellungsseite prueft sie deshalb, bevor sie sie verwendet.
     *
     * @param {string} name Name des Moduls (so meldet es sich am Broker)
     * @returns {string} IP oder ''
     */
    modulClientAdresse(name) {
        for (const [client, adresse] of this.clientAdressen) {
            const kurz = client.slice(client.indexOf(':') + 1);
            if (this.mqttClients.has(client) && (kurz === name || kurz.startsWith(`${name}_`))) {
                return adresse;
            }
        }
        return '';
    }

    /**
     * Ziel der Module aus dem (UNGESPEICHERTEN) Formular der Einstellungsseite: Die Seite schickt
     * Betriebsart, Adresse, Port und Benutzer mit, damit "Wert fuer MQTT host" und die Anleitung
     * sofort zu dem passen, was der Nutzer gerade eingestellt hat - auch beim Wechsel auf den
     * externen Broker vor dem Speichern. Fehlt die Betriebsart in der Nachricht, gilt die gespeicherte.
     *
     * @param {Record<string, unknown>} msg Formularwerte (modus, adresse, port, user, externHost, externPort, externTls, externUser)
     * @returns {{extern: boolean, adresse: string, port: number, user: string}} Ziel
     */
    zielAusFormular(msg) {
        const gespeichert = this.brokerZiel(feldWert(msg.adresse));
        const modus = feldWert(msg.modus);
        const extern = modus ? modus === 'extern' : gespeichert.extern;
        if (extern) {
            const tls = msg.externTls === undefined ? this.config.externTls === true : msg.externTls === true;
            return {
                extern: true,
                adresse:
                    msg.externHost === undefined
                        ? String(this.config.externHost || '').trim()
                        : feldWert(msg.externHost),
                port: Number(feldWert(msg.externPort)) || Number(this.config.externPort) || (tls ? 8883 : 1883),
                user: msg.externUser === undefined ? String(this.config.externUser || '') : feldWert(msg.externUser),
            };
        }
        return {
            extern: false,
            adresse: feldWert(msg.adresse) || String(this.config.moduleAddress || '').trim(),
            port: Number(feldWert(msg.port)) || Number(this.config.port) || 1888,
            user: msg.user === undefined ? String(this.config.user || '') : feldWert(msg.user),
        };
    }

    /**
     * Zieht Einstellungen aus aelteren Staenden um. Bisher: die Vorgabe-Kennlinien standen als Text
     * "-10:95, 0:75" in der Konfiguration; die Einstellungsseite fuehrt sie jetzt als Tabelle wie
     * beim Geraet. Ein alter Text wird einmal in die Tabelle uebertragen - sonst zeigte die Seite eine
     * leere Tabelle und das naechste Speichern verwuerfe die Kennlinie des Nutzers.
     *
     * @returns {Promise<boolean>} true, wenn die Konfiguration geschrieben wurde (der Controller startet die Instanz dann in der Regel einmal neu; der laufende Start geht mit der umgezogenen Konfiguration weiter)
     */
    async konfigUmziehen() {
        const kennlinie = require('./lib/regel/kennlinie');
        const neu = {};
        for (const feld of ['regelKennlinieHeizen', 'regelKennlinieKuehlen']) {
            const wert = this.config[feld];
            if (typeof wert !== 'string') {
                continue;
            }
            const punkte = (kennlinie.lesen(wert).punkte || []).filter(
                p => Number.isFinite(p[0]) && Number.isFinite(p[1]),
            );
            neu[feld] = punkte.map(([x, y]) => ({ x, y }));
            this.config[feld] = neu[feld];
        }
        // Client-ID fuer den externen Broker: der Standardwert wird EINMAL erzeugt, gespeichert und im
        // Feld vorbelegt (Nutzervorgabe 21.11.2026) - frei ueberschreibbar, "Standard wiederherstellen"
        // setzt ihn zurueck.
        if (!String(this.config.externClientIdStandard || '').trim()) {
            neu.externClientIdStandard = brokerextern.neueClientId(this.instance);
            this.config.externClientIdStandard = neu.externClientIdStandard;
        }
        if (!String(this.config.externClientId || '').trim()) {
            neu.externClientId = this.config.externClientIdStandard;
            this.config.externClientId = neu.externClientId;
        }
        const probelaufAngleichen = !(Number(this.config.regelUmzugStand) >= 2);
        Object.assign(neu, this.regelKonfigUmziehen());
        if (probelaufAngleichen) {
            // Stand 2: der Probelauf-Datenpunkt je Geraet ist kein Schalter mehr. Vorhandene Werte werden
            // EINMAL an die (eben ggf. festgeschriebene) Instanz-Einstellung angeglichen - auch fuer Geraete,
            // die gerade nicht erreichbar sind. Danach haelt die Regelung die Anzeige selbst aktuell.
            await this.probelaufUmziehen();
        }
        if (!Object.keys(neu).length || typeof this.extendForeignObjectAsync !== 'function') {
            return false;
        }
        this.log.info(
            `Settings completed (${Object.keys(neu).join(', ')}). The controller may restart the instance once.`,
        );
        const objektId = `system.adapter.${this.namespace}`;
        // Ganz schreiben statt erweitern: extendObject fuehrt Listen elementweise zusammen - ein aus einer
        // Geraetezeile entferntes Feld (szenen) bliebe stehen und der Umzug liefe bei jedem Start erneut.
        // Gelesen wird das gespeicherte Objekt (Passwoerter bleiben verschluesselt, wie sie sind).
        const objekt =
            typeof this.getForeignObjectAsync === 'function' && typeof this.setForeignObjectAsync === 'function'
                ? await this.getForeignObjectAsync(objektId)
                : null;
        if (objekt && objekt.native) {
            for (const [feld, wert] of Object.entries(neu)) {
                if (wert === null) {
                    delete objekt.native[feld];
                } else {
                    objekt.native[feld] = wert;
                }
            }
            await this.setForeignObjectAsync(objektId, objekt);
        } else {
            await this.extendForeignObjectAsync(objektId, { native: neu });
        }
        return true;
    }

    /**
     * Einmaliger Umzug (regelUmzugStand 2): `<Geraet>.regulation.demand.dryRun` war bis zum Vorabstand ein
     * eigener Schalter je Geraet (Bestand meist `true`). Jetzt gilt EIN Schalter - die Instanz-Einstellung
     * `regelProbelauf` (dazu bewusst je Geraetezeile `probelauf`). Alle vorhandenen Datenpunkte werden auf
     * "nur Anzeige" gestellt und auf den wirksamen Wert gesetzt. Fehler halten den Start nicht auf: die
     * Regelung gleicht jedes Geraet bei seiner ersten Meldung ohnehin noch einmal ab.
     *
     * @returns {Promise<number>} Zahl der angeglichenen Datenpunkte
     */
    async probelaufUmziehen() {
        const regel = require('./lib/regel');
        let anzahl = 0;
        try {
            const einstellung = regel.konfigAusInstanz(this.config);
            for (const geraet of (await this.getDevicesAsync()) || []) {
                const id = geraet._id.slice(this.namespace.length + 1);
                const n = geraet.common && geraet.common.name;
                const name = (n && typeof n === 'object' ? n.en || n.de : n) || id;
                const erg = await regel.probelaufAnzeigen(
                    this,
                    id,
                    regel.probelaufWirksam(einstellung, id, name),
                    name,
                );
                if (erg && (erg.umgestellt || erg.vorher !== null)) {
                    anzahl++;
                }
            }
        } catch (e) {
            this.log.debug(`Dry-run indicator migration skipped: ${e.message}`);
        }
        return anzahl;
    }

    /**
     * Umzug der Einstellungen auf den Stand von 1.0.0 (Teil von konfigUmziehen; aendert this.config und
     * nennt, was in die Instanzkonfiguration zu schreiben ist):
     *   - `User` -> `user`: der Vorabstand 0.5.0-alpha fuehrte den Benutzernamen des eigenen Brokers als
     *     `User`. 1.0.0 liest nur `user` - ohne Umzug verloeren die Module ihre Anmeldung.
     *   - `regelSzenen` -> `regelStufen`, je Geraet `szenen` -> `stufen` ("Szenen" heissen Temperaturstufen).
     *   - fehlendes `regelProbelauf` -> true: neue Instanzen starten seit 1.0.0 mit Probelauf AUS (io-package);
     *     ein gespeicherter Wert wird nie geaendert, ein fehlender (Bestand) galt als AN und bleibt es.
     *   - je Geraet fehlendes `fuehlerWeg` -> 'sollwert' (die Vorgabe, mit der die Regelung ohnehin rechnet);
     *     ebenso jedes andere fehlende Feld mit Vorgabe (lib/regel/vorlage.js ZEILEN_VORGABEN) - sonst traegt
     *     die Einstellungsseite es beim Oeffnen der Geraetekarte ein und "Speichern" ist ohne Aenderung aktiv.
     *   - einmalig (Merker `regelUmzugStand`): vorhandene Geraeteeintraege bekommen `individuell: true`
     *     (ihr Verhalten bleibt gleich); die Obergrenze 95 und die Heizkennlinie der alten Werksvorgabe
     *     werden auf die neue Werksvorgabe (100 bzw. -10 °C: 100 %) gehoben - nur bei exakter
     *     Uebereinstimmung, eigene Werte bleiben. Der Merker verhindert, dass ein spaeter ohne Haken
     *     angelegter Eintrag oder eine bewusst wieder auf 95 gestellte Obergrenze erneut angefasst wird.
     *   - einmalig (Merker-Stand 3): der Haken `individuell` entfaellt. Je Teil (Kennlinien, Grenzen,
     *     Temperaturstufen, Strategie, Feuchte-Massnahme) gilt der eigene Wert der Geraetezeile, sonst die
     *     Vorlage. Zeilen mit Haken behalten ihre Werte; Zeilen ohne Haken verlieren die bisher ignorierten
     *     Werte (sonst wuerden sie wirksam) - das Regelverhalten bleibt in beiden Faellen gleich.
     *   - einmalig (Merker-Stand 2): die Probelauf-Datenpunkte der Geraete folgen der Instanz-Einstellung
     *     (siehe probelaufUmziehen); die Geraetezeilen bekommen dabei KEIN `probelauf` - wer ein Geraet
     *     einzeln im Probelauf halten will, setzt den Schalter in der Geraetekarte bewusst selbst.
     *
     * @returns {Record<string, unknown>} geaenderte Felder der Instanzkonfiguration (leer = nichts zu tun)
     */
    regelKonfigUmziehen() {
        const kennlinie = require('./lib/regel/kennlinie');
        const regelVorlage = require('./lib/regel/vorlage');
        const c = this.config;
        const neu = {};
        const leer = v => v === undefined || v === null || String(v).trim() === '';
        if (leer(c.user) && !leer(c.User)) {
            neu.user = String(c.User);
            neu.User = '';
            c.user = neu.user;
            c.User = '';
        }
        if (typeof c.regelProbelauf !== 'boolean') {
            // Der Schluessel fehlt: das ist nie eine neue Instanz (die bringt `false` aus der io-package mit),
            // sondern Bestand - dort galt "alles ausser ausdruecklich false = Probelauf AN". Das wird einmal
            // ausdruecklich festgeschrieben, damit die neue Vorgabe AUS nie still scharf schaltet.
            neu.regelProbelauf = true;
            c.regelProbelauf = true;
        }
        const gefuellt = v => Array.isArray(v) && v.length > 0;
        if (c.regelSzenen !== undefined) {
            if (gefuellt(c.regelSzenen) && !gefuellt(c.regelStufen)) {
                neu.regelStufen = c.regelSzenen;
                c.regelStufen = neu.regelStufen;
            }
            // null: konfigUmziehen entfernt das alte Feld aus der Instanzkonfiguration - auch ein leeres,
            // sonst bleibt `regelSzenen: []` als toter Schluessel stehen
            neu.regelSzenen = null;
            delete c.regelSzenen;
        }
        const erster = !(Number(c.regelUmzugStand) >= 1);
        const dritter = !(Number(c.regelUmzugStand) >= 3);
        const verworfen = [];
        let geraeteNeu = false;
        const geraete = (Array.isArray(c.regelGeraete) ? c.regelGeraete : []).map(g => {
            if (!g || typeof g !== 'object') {
                return g;
            }
            let z = { ...g };
            if (gefuellt(z.szenen)) {
                if (!gefuellt(z.stufen)) {
                    z.stufen = z.szenen;
                }
                delete z.szenen;
                geraeteNeu = true;
            }
            if (erster && typeof z.individuell !== 'boolean') {
                z.individuell = true;
                geraeteNeu = true;
            }
            if (dritter) {
                // Stand 3: kein Haken mehr - je Teil gilt der eigene Wert der Zeile, sonst die Vorlage.
                // Mit Haken bleiben die Werte (sie galten schon), ohne Haken werden die bisher
                // ignorierten Werte geleert, damit sie nicht ploetzlich wirksam werden.
                const um = regelVorlage.zeileUmziehen(z);
                if (um.geaendert) {
                    geraeteNeu = true;
                }
                if (um.verworfen.length) {
                    verworfen.push(`${String(z.geraet || '?')}: ${um.verworfen.join(', ')}`);
                }
                z = um.zeile;
            }
            if (z.fuehlerWeg !== 'sollwert' && z.fuehlerWeg !== 'modul') {
                // Eintraege aus dem Vorabstand kennen das Feld nicht. Die Einstellungsseite traegt die Vorgabe
                // beim Oeffnen selbst ein - dann waere "Speichern" aktiv, ohne dass jemand etwas geaendert hat.
                z.fuehlerWeg = 'sollwert';
                geraeteNeu = true;
            }
            // dasselbe fuer jedes andere Feld mit Vorgabe (z. B. `vortagBezug`, seit die Strategie der Anlage
            // immer in der Karte steht): fehlende Felder bekommen den Wert, mit dem ohnehin gerechnet wird
            const voll = regelVorlage.zeileErgaenzen(z);
            if (voll.geaendert) {
                z = voll.zeile;
                geraeteNeu = true;
            }
            return z;
        });
        if (geraeteNeu) {
            neu.regelGeraete = geraete;
            c.regelGeraete = geraete;
        }
        if (erster) {
            if (Number(c.regelObergrenze) === 95) {
                neu.regelObergrenze = 100;
                c.regelObergrenze = 100;
            }
            const punkte = Array.isArray(c.regelKennlinieHeizen) ? c.regelKennlinieHeizen : [];
            const alt = kennlinie.VORGABE_HEIZEN_ALT;
            if (
                punkte.length === alt.length &&
                punkte.every((p, i) => p && Number(p.x) === alt[i][0] && Number(p.y) === alt[i][1])
            ) {
                neu.regelKennlinieHeizen = kennlinie.VORGABE_HEIZEN.map(([x, y]) => ({ x, y }));
                c.regelKennlinieHeizen = neu.regelKennlinieHeizen;
            }
        }
        if (verworfen.length) {
            this.log.info(
                `Settings migration: these units followed the template; their unused own values were cleared (${verworfen.join('; ')}).`,
            );
        }
        if (!(Number(c.regelUmzugStand) >= 3)) {
            // Stand 2: Probelauf-Datenpunkte der Geraete an die Instanz angeglichen (probelaufUmziehen)
            // Stand 3: Haken `individuell` entfernt (eigen = die Zeile hat fuer den Teil einen Wert)
            neu.regelUmzugStand = 3;
            c.regelUmzugStand = 3;
        }
        return neu;
    }

    /**
     * Ergebnis der Suche bzw. "Adresse pruefen" fuer Tabelle und Auswahllisten merken.
     *
     * @param {{zeilen: object[], fingerprints: object[]}} r Ergebnis von suche.suchen()
     * @param {boolean} einzeln nur eine Adresse: Einzeladressen sammeln sich in der Tabelle (im
     *        Docker-Bridge-Netz der normale Weg, ein Modul nach dem anderen); eine neue mDNS-Suche beginnt von vorn
     */
    sucheMerken(r, einzeln) {
        const gefunden = r.fingerprints.map(f => ({
            ip: f.adresse,
            name: f.titel || f.hostname || f.adresse,
            status: f.status,
        }));
        const zeilen = r.zeilen.map(({ code: _c, ...z }) => z);
        const ips = new Set([...gefunden, ...zeilen].map(z => z.ip));
        const bleibt = liste => (einzeln ? (liste || []).filter(z => !ips.has(z.ip)) : []);
        this.letzteSuche = [...bleibt(this.letzteSuche), ...gefunden];
        this.letzteZeilen = [...bleibt(this.letzteZeilen), ...zeilen];
    }

    /**
     * Prueft das eingetippte Passwort eines Moduls. Die Antwort nennt nie ein Passwort: Die Seite traegt
     * das eingetippte selbst in das (verschluesselt gespeicherte) Feld `modulPasswoerter` ein.
     *
     * @param {Record<string, unknown>} msg Formularwerte (ip, pass, einst, adresse)
     * @returns {Promise<object>} {ok, text, schutz, webOk, id, name, felder, zeilen}
     */
    async modulPasswortPruefen(msg) {
        const sprache = await this.sprache();
        const ip = feldWert(msg.ip);
        if (!ip) {
            return { ok: false, text: suche.text(suche.ERGEBNIS_TEXTE.adresseFehlt, sprache) };
        }
        const g = await this.modulzugang.pruefen(ip, msg, { timeoutMs: 4000, timer: this });
        const { fehler: _f, art, ...antwort } = g;
        this.log.info(`Module password check (${ip}): ${art}`);
        antwort.text = modulzugang.meldung(g, ip, sprache);
        if (g.ok) {
            // Tabelle auffrischen: jetzt ist der wirkliche Status des Moduls lesbar
            const r = await suche.suchen({
                ziel: ip,
                adressen: this.eigeneAdressen(feldWert(msg.adresse)),
                port: this.brokerZiel().port,
                geraete: this.geraeteFuerSuche(),
                sprache,
                timer: this,
                fingerprint: (a, o) => this.modulzugang.fingerprint(a, o),
            });
            this.sucheMerken(r, true);
            antwort.zeilen = this.letzteZeilen;
        }
        return antwort;
    }

    /**
     * "Pruefen": frischer Fingerprint der gewaehlten IP und Vorschau. Schreibt nichts.
     *
     * @param {Record<string, unknown>} msg Formularwerte (ip, adresse)
     * @returns {Promise<object>} Antwort fuer den Admin
     */
    async anbindenPruefen(msg) {
        const sprache = await this.sprache();
        const ip = feldWert(msg.ip);
        if (!ip) {
            return { error: anbinden.t('keinPlan', sprache) };
        }
        const adresse = this.brokerZiel(feldWert(msg.adresse)).adresse;
        if (!adresse) {
            return { error: anbinden.t('keineAdresse', sprache) };
        }
        const gelesen = await anbinden.lesen(ip, this.modulzugang, { timeoutMs: 3000, timer: this });
        const fehler = this.anbindenLesefehler(gelesen, ip, sprache);
        if (fehler) {
            this.anbindenPlaene.delete(ip);
            return {
                error: fehler,
                native: { _bindPlan: '', _bindPreview: '', _bindOther: false, ...this.schutzFeld(gelesen, ip) },
            };
        }
        const plan = anbinden.planen(gelesen, {
            ...this.anbindenZiel(adresse),
            verbunden: this.modulVerbunden(gelesen.fp.hostname),
        });
        if (plan.schonHier) {
            this.anbindenPlaene.delete(ip);
            const text = anbinden.t('schonHier', sprache, { name: plan.titel });
            return { result: text, native: { _bindPlan: '', _bindPreview: text, _bindOther: false, _bindSchutz: '' } };
        }
        this.anbindenPlaene.set(ip, plan);
        this.log.info(`Connect: module "${plan.titel}" (${ip}) checked, waiting for confirmation`);
        const text = anbinden.vorschau(plan, sprache);
        return {
            native: {
                _bindPlan: ip,
                _bindPreview: text,
                _bindOther: plan.anderer,
                _bindOtherOk: false,
                _bindSchutz: '',
            },
        };
    }

    /**
     * "Anbinden": frischer Fingerprint, Vergleich mit dem Plan, EIN POST, Erfolgskontrolle.
     *
     * @param {Record<string, unknown>} msg Formularwerte (ip, andererOk)
     * @returns {Promise<object>} Antwort fuer den Admin
     */
    async anbindenAusfuehren(msg) {
        const sprache = await this.sprache();
        const ip = feldWert(msg.ip);
        const plan = this.anbindenPlaene.get(ip);
        if (!plan || Date.now() - plan.zeit > anbinden.PLAN_MS) {
            this.anbindenPlaene.delete(ip);
            return { error: anbinden.t('keinPlan', sprache) };
        }
        if (plan.anderer && !(msg.andererOk === true || msg.andererOk === 'true')) {
            return { error: anbinden.t('andererNichtBestaetigt', sprache) };
        }
        // Unmittelbar vorher: dieselbe IP frisch lesen und mit dem Plan vergleichen.
        const gelesen = await anbinden.lesen(ip, this.modulzugang, { timeoutMs: 3000, timer: this });
        const fehler = this.anbindenLesefehler(gelesen, ip, sprache);
        if (fehler) {
            return { error: fehler, native: this.schutzFeld(gelesen, ip) };
        }
        const frisch = anbinden.planen(gelesen, {
            ...this.anbindenZiel(plan.neu.mqtthost.slice(0, plan.neu.mqtthost.lastIndexOf(':'))),
            verbunden: this.modulVerbunden(gelesen.fp.hostname),
        });
        const anders = anbinden.abweichung(plan, frisch);
        if (anders) {
            this.anbindenPlaene.delete(ip);
            return { error: anbinden.t('geaendert', sprache, { was: anders }), native: { _bindPlan: '' } };
        }
        this.anbindenPlaene.delete(ip);
        const benutzer = plan.neu.mqttuser !== undefined;
        const daten = anbinden.koerper({
            passwort: gelesen.zugang.einst,
            mqtthost: plan.neu.mqtthost,
            mqttuser: benutzer ? plan.neu.mqttuser : undefined,
            mqttpass: benutzer ? this.brokerZiel().pass : undefined,
        });
        const start = Date.now();
        this.log.info(
            plan.nurZugang
                ? `Connect: transferring the MQTT credentials to module "${plan.titel}" (${ip}), module restarts`
                : `Connect: setting MQTT host of module "${plan.titel}" (${ip}) to this adapter, module restarts`,
        );
        const r = await anbinden.posten(ip, daten, { timer: this, cookie: gelesen.zugang.cookie });
        if (!r.ok) {
            this.log.warn(`Connect: module "${plan.titel}" (${ip}) rejected the change: ${r.fehler}`);
            return { error: anbinden.t('modulFehler', sprache, { fehler: r.fehler }), native: { _bindPlan: '' } };
        }
        // Rueckweg: alte Werte, nur im Speicher.
        this.rueckwege.set(ip, {
            titel: plan.titel,
            hostname: plan.hostname,
            revkId: plan.revkId,
            mqtthost: plan.alt.mqtthost,
            mqttuser: benutzer ? plan.alt.mqttuser : undefined,
        });
        const ok = await anbinden.warten(() => this.modulGemeldetSeit(plan.hostname, start), {
            // wartenMs nur kuerzer als die Vorgabe (Tests/Werkzeuge), nie laenger
            maxMs: Math.min(Number(msg.wartenMs) > 0 ? Number(msg.wartenMs) : anbinden.ERFOLG_MS, anbinden.ERFOLG_MS),
            timer: this,
            abbruch: () => this.stopping,
        });
        const s = Math.round((Date.now() - start) / 1000);
        if (ok) {
            this.log.info(`Connect: module "${plan.titel}" (${ip}) connected after ${s} s`);
            const text = anbinden.t('erfolg', sprache, { name: plan.titel, s });
            return { result: text, native: { _bindPlan: '', _bindPreview: text } };
        }
        this.log.warn(`Connect: module "${plan.titel}" (${ip}) did not connect within ${s} s`);
        const text = anbinden.t('zeitueberschreitung', sprache, { name: plan.titel, s });
        return { error: text, native: { _bindPlan: '', _bindPreview: text } };
    }

    /**
     * "Zurueckstellen": vorher gelesenen alten mqtthost (ggf. mqttuser) zurueckschreiben.
     *
     * @param {Record<string, unknown>} msg Formularwerte (ip)
     * @returns {Promise<object>} Antwort fuer den Admin
     */
    async zurueckstellen(msg) {
        const sprache = await this.sprache();
        const ip = feldWert(msg.ip);
        const weg = this.rueckwege.get(ip);
        if (!weg) {
            return { error: anbinden.t('keinRueckweg', sprache, { ip: ip || '-' }) };
        }
        // Auch hier: frisch lesen - es muss noch dasselbe Modul sein.
        const gelesen = await anbinden.lesen(ip, this.modulzugang, { timeoutMs: 3000, timer: this });
        const fehler = this.anbindenLesefehler(gelesen, ip, sprache);
        if (fehler) {
            return { error: fehler, native: this.schutzFeld(gelesen, ip) };
        }
        if ((weg.revkId && gelesen.fp.revkId !== weg.revkId) || gelesen.fp.hostname !== weg.hostname) {
            return { error: anbinden.t('geaendert', sprache, { was: 'revkId/hostname' }) };
        }
        const benutzer = weg.mqttuser !== undefined;
        const daten = anbinden.koerper({
            passwort: gelesen.zugang.einst,
            mqtthost: weg.mqtthost,
            mqttuser: benutzer ? weg.mqttuser : undefined,
            // das alte Passwort ist nicht rueckholbar - mqttpass bleibt, wie es ist (Warnung unten)
        });
        this.log.info(`Restore: writing the previous MQTT host back to module "${weg.titel}" (${ip}), module restarts`);
        const r = await anbinden.posten(ip, daten, { timer: this, cookie: gelesen.zugang.cookie });
        if (!r.ok) {
            this.log.warn(`Restore: module "${weg.titel}" (${ip}) rejected the change: ${r.fehler}`);
            return { error: anbinden.t('modulFehler', sprache, { fehler: r.fehler }) };
        }
        this.rueckwege.delete(ip);
        let text = anbinden.t('zurueck', sprache, {
            name: weg.titel,
            alt: weg.mqtthost || anbinden.t('leer', sprache),
        });
        if (benutzer) {
            text += anbinden.t('passwortWarnung', sprache);
        }
        return { result: text, native: { _bindPlan: '', _bindPreview: text } };
    }

    /**
     * Fehlertext, wenn das gelesene Modul nicht angebunden werden kann.
     *
     * @param {{art: string, schutz?: string, webOk?: boolean, fehler?: string}} gelesen Ergebnis von anbinden.lesen()
     * @param {string} ip Adresse
     * @param {string} sprache Sprachkuerzel
     * @returns {string} '' = alles in Ordnung
     */
    anbindenLesefehler(gelesen, ip, sprache) {
        return modulzugang.meldung(gelesen, ip, sprache);
    }

    /**
     * Formularwert, der auf der Seite das Passwortfeld fuer dieses Modul einblendet ('' = keines).
     *
     * @param {{art: string, schutz?: string, webOk?: boolean, fp: object}} gelesen Ergebnis von anbinden.lesen()
     * @param {string} ip Adresse
     * @returns {{_bindSchutz: string}} Formularwert
     */
    schutzFeld(gelesen, ip) {
        return { _bindSchutz: modulzugang.schutzAngabe(gelesen, ip) };
    }

    /**
     * Der Broker, an dem die Module haengen sollen: der eigene (Vorgabe) oder der externe.
     * EINE Quelle fuer Suche, Anbinden, Anleitung und Logzeile - beide Betriebsarten laufen sonst gleich.
     *
     * @param {string} [adresse] ungespeicherte "Adresse fuer Module" aus dem Formular (nur eigener Broker)
     * @returns {{extern: boolean, adresse: string, port: number, user: string, pass: string}} Ziel
     */
    brokerZiel(adresse) {
        if (this.config.brokerModus === 'extern') {
            return {
                extern: true,
                adresse: String(this.config.externHost || '').trim(),
                port: Number(this.config.externPort) || (this.config.externTls === true ? 8883 : 1883),
                user: String(this.config.externUser || ''),
                pass: String(this.config.externPass || ''),
            };
        }
        return {
            extern: false,
            adresse: String(adresse || this.config.moduleAddress || '').trim(),
            port: Number(this.config.port) || 1888,
            user: String(this.config.user || ''),
            pass: String(this.config.pass || ''),
        };
    }

    /**
     * Namen der Module, die gerade am Broker haengen. Eigener Broker: aus den Client-IDs
     * ("<App>:<Hostname>[_<Ende der ID>]"). Externer Broker: dort sind die Clients nicht sichtbar -
     * es zaehlt, wer in den letzten fuenf Minuten gemeldet hat.
     *
     * @returns {string[]} Namen bzw. Client-Namen
     */
    modulClients() {
        if (this.config.brokerModus === 'extern') {
            const jetzt = Date.now();
            return [...this.gesehen].filter(([, zeit]) => jetzt - zeit < 5 * 60000).map(([name]) => name);
        }
        return [...this.mqttClients].map(c => c.slice(c.indexOf(':') + 1));
    }

    /**
     * Zielwerte fuer anbinden.planen().
     *
     * @param {string} adresse Adresse fuer Module
     * @returns {{adresse: string, port: number, user: string, eigeneAdressen: string[]}} Ziel
     */
    anbindenZiel(adresse) {
        const z = this.brokerZiel(adresse);
        return {
            adresse: z.adresse,
            port: z.port,
            user: z.user,
            eigeneAdressen: this.eigeneAdressen(adresse),
        };
    }

    /**
     * Haengt das Modul gerade am Broker (externer Broker: hat es in den letzten Minuten gemeldet)?
     *
     * @param {string} hostname Hostname = Topic des Moduls
     * @returns {boolean} verbunden
     */
    modulVerbunden(hostname) {
        const name = String(hostname || '');
        return !!name && this.modulClients().some(c => c === name || c.startsWith(`${name}_`));
    }

    /**
     * Hat sich das Modul seit `seit` am Broker gemeldet (verbunden UND eine Nachricht geschickt)?
     *
     * @param {string} hostname Hostname = Topic des Moduls
     * @param {number} seit Zeitpunkt (ms)
     * @returns {boolean} gemeldet
     */
    modulGemeldetSeit(hostname, seit) {
        const zuletzt = this.gesehen.get(hostname) || 0;
        return zuletzt > seit && this.modulVerbunden(hostname);
    }

    /**
     * Sprache der ioBroker-Installation (system.config), Rueckfall Englisch.
     *
     * @returns {Promise<string>} Sprachkuerzel
     */
    async sprache() {
        try {
            const cfg = await this.getForeignObjectAsync('system.config');
            return (cfg && cfg.common && cfg.common.language) || 'en';
        } catch {
            return 'en';
        }
    }

    /**
     * Adressen, unter denen die Module diesen Broker erreichen koennen: eingetragene "Adresse fuer
     * Module" (auch der ungespeicherte Wert aus dem Formular) und alle eigenen IPv4-Adressen.
     *
     * @param {string} [formular] ungespeicherter Wert aus dem Formular
     * @returns {string[]} Adressen
     */
    eigeneAdressen(formular) {
        // Externer Broker: "dieser Adapter" ist fuer die Module die Adresse des externen Brokers.
        const liste = (
            this.config.brokerModus === 'extern'
                ? [this.config.externHost]
                : [formular, this.config.moduleAddress, ...discovery.adressenErmitteln().adressen]
        )
            .map(a =>
                String(a || '')
                    .trim()
                    .toLowerCase(),
            )
            .filter(Boolean);
        return [...new Set(liste)];
    }

    /**
     * Geraete dieses Adapters fuer den Abgleich der Suchergebnisse.
     *
     * @returns {Array<{name: string, modulId: string|null, verbunden: boolean}>} Geraete
     */
    geraeteFuerSuche() {
        const clients = this.modulClients();
        return [...this.geraete.values()].map(g => ({
            name: g.name,
            modulId: g.modulId,
            // Client-ID der Module: "<App>:<Hostname>" oder "<App>:<Hostname>_<Ende der ID>"
            verbunden: clients.some(c => c === g.name || c.startsWith(`${g.name}_`)),
        }));
    }

    // ---------------------------------------------------------------- Ende

    async onUnload(callback) {
        this.stopping = true;
        try {
            if (this.stundenTimer) {
                this.clearTimeout(this.stundenTimer);
            }
            if (this.regelTakt) {
                this.clearInterval(this.regelTakt);
            }
            // Zustand der Regelung sichern (Sperren, Haltezeiten, laufender Feuchteeingriff).
            if (this.regelung) {
                await this.regelung.sichernAlle();
            }
            // Mengen, gelernte Drehzahlen und eine laufende Kalibriermessung sichern.
            if (this.effizienz) {
                this.effizienz.stoppen();
                await this.effizienz.sichernAlle();
            }
            // Multisplit-Erkennung: Zaehler-Beobachtung sichern, damit der Vorschlag nach dem Neustart nicht neu wartet.
            if (this.verbund) {
                await this.verbund.beobachtungSichern(true);
            }
            // Zaehlerstaende sichern, damit nach dem Neustart weitergezaehlt wird.
            for (const [id, g] of this.geraete) {
                await this.zaehlerstandSichern(id, g);
            }
            await this.setState('info.connection', { val: false, ack: true });
            if (this.broker) {
                try {
                    await this.broker.stop();
                } catch {
                    // up trotzdem zuruecksetzen (unten)
                }
            }
            // Nach dem Beenden erfaehrt niemand mehr, ob die Module noch da sind (eigener Broker: deren
            // letzter Wille kommt beim Abschalten nicht mehr sicher an; externer Broker: gar nicht).
            // Erst nach dem Broker: danach kommt keine Meldung mehr an (onMqtt verwirft ab `stopping`).
            await this.moduleGetrenntMelden();
        } catch {
            // beim Herunterfahren nicht weiter stoeren
        }
        callback();
    }
}

/**
 * Mehrzeiligen Text sicher als HTML ausgeben (Werte stammen aus dem Formular).
 *
 * @param {string} text Text mit Zeilenumbruechen
 * @returns {string} HTML
 */
function htmlZeilen(text) {
    const maskiert = String(text).replace(
        /[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
    return maskiert.split('\n').join('<br>');
}

/**
 * Wert aus jsonData des Admins: unaufgeloeste Platzhalter ("${data.x}") zaehlen als leer.
 *
 * @param {unknown} v Wert
 * @returns {string} bereinigter Text
 */
function feldWert(v) {
    const s = v === undefined || v === null ? '' : String(v).trim();
    return s.includes('${') || s === 'undefined' || s === 'null' ? '' : s;
}

if (require.main !== module) {
    module.exports = options => new Faikout(options);
} else {
    new Faikout();
}
