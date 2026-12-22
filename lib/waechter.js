'use strict';

/**
 * Kaelte- und Hitzewaechter: meldet (und greift auf Wunsch ein), wenn ein Raum zu lange zu kalt oder zu warm ist.
 *
 * Unabhaengig von der Regelung: Der Waechter rechnet nur mit einer Temperatur, einer Grenze und einer Dauer.
 * Er ist ab Werk AUS (Schalter der Instanz `guardEnabled` und je Zeile `coldOn`/`heatOn`) - ohne Aktivierung
 * liest und schreibt er nichts.
 *
 * Grundsaetze (Vorfall vom 17.12.2026 mit einem Skript, das den Probelauf der Instanz umlegte):
 *  - Der Waechter fasst NIE eine Einstellung der Instanz an - insbesondere nicht den Probelauf der Regelung
 *    (`regelProbelauf`, `regulation.demand.dryRun`). Er aendert auch keinen Sollwert und keine Leistungsgrenze.
 *  - Sein einziger Eingriff (nur mit `action: 'switch'`): die betroffene Anlage einschalten und, falls sie in der
 *    falschen Betriebsart steht, auf Heizen (Kaelte) bzw. Kuehlen (Hitze) stellen - ueber dieselben Datenpunkte
 *    `control.power` / `control.mode`, die auch ein Nutzer bedient. Fuer die Regelung ist das ein Handeingriff.
 *  - Je Kaelte- bzw. Hitzephase eine Meldung. Scharf ist er wieder, wenn der Raum 0,5 K jenseits der Grenze liegt.
 *    Ist die Anlage eine Stunde nach dem Eingriff wieder aus und der Raum noch jenseits der Grenze, schaltet er
 *    erneut ein (ohne neue Meldung).
 *
 * Lueften: Ein Fensterkontakt (optional) haelt den Waechter an, solange das Fenster offen ist. Ohne Kontakt erkennt
 * der Kaeltewaechter das Lueften am schnellen Temperatursturz (mindestens 1 K in 10 min). In beiden Faellen
 * wartet er danach die eingestellte Zeit (`ventMinutes`), bevor er wieder zaehlt.
 *
 * Der Kern (neuerZustand, schritt) ist rein: Uhr und Messwerte kommen herein.
 */

const namen = require('./namen');

/** Scharf wieder ab Grenze + bzw. - so viel (K). */
const ABSTAND_K = 0.5;
/** Lueften: so viel Sturz (K) innerhalb von STURZ_MS. */
const STURZ_K = 1;
const STURZ_MS = 10 * 60 * 1000;
/**
 * Ein Messwert darf hoechstens so alt sein (ms). Bewusst grosszuegig: Viele Sensoren melden nur bei Aenderung,
 * und gerade ein gleichbleibend kalter Raum liefert dann stundenlang nichts Neues. Erst nach einem Tag ohne
 * jede Meldung gilt der Sensor als ausgefallen (Zustand "noSensor").
 */
const ALT_MS = 24 * 60 * 60 * 1000;
/** Erneut eingreifen, wenn die Anlage so lange nach dem letzten Eingriff wieder aus ist (ms). */
const WIEDERHOLEN_MS = 60 * 60 * 1000;
/** Pruefabstand am Adapter (ms). */
const TAKT_MS = 60 * 1000;

const KANAL = 'guard';
const SPRACHEN = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];
const VORGABEN = { coldLimit: 18, coldMinutes: 20, heatLimit: 28, heatMinutes: 30, ventMinutes: 30 };

const istZahl = x => typeof x === 'number' && isFinite(x);
const text = v => String(v === undefined || v === null ? '' : v).trim();

/**
 * Zahl aus einem Formularwert (Komma erlaubt), mit Grenzen.
 *
 * @param {unknown} roh  Wert
 * @param {number} vorgabe  wenn leer oder keine Zahl
 * @param {number} min  kleinster Wert
 * @param {number} max  groesster Wert
 * @returns {number} gepruefte Zahl
 */
function zahl(roh, vorgabe, min, max) {
    const n = typeof roh === 'number' ? roh : text(roh) === '' ? NaN : Number(text(roh).replace(',', '.'));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : vorgabe;
}

/**
 * Gepruefte Zeilen aus der Konfiguration. Ungueltiges faellt auf die Vorgabe; eine Zeile ohne Geraet entfaellt.
 *
 * @param {object} [cfg]  adapter.config
 * @returns {{aktiv: boolean, zeilen: object[]}} Schalter der Instanz und Zeilen
 */
function konfig(cfg) {
    const c = cfg || {};
    const zeilen = (Array.isArray(c.guards) ? c.guards : [])
        .filter(z => z && typeof z === 'object' && text(z.device))
        .map((z, i) => ({
            nr: i,
            device: text(z.device),
            sensor: text(z.sensor),
            coldOn: z.coldOn === true,
            coldLimit: zahl(z.coldLimit, VORGABEN.coldLimit, -20, 40),
            coldMs: zahl(z.coldMinutes, VORGABEN.coldMinutes, 0, 1440) * 60000,
            heatOn: z.heatOn === true,
            heatLimit: zahl(z.heatLimit, VORGABEN.heatLimit, 0, 60),
            heatMs: zahl(z.heatMinutes, VORGABEN.heatMinutes, 0, 1440) * 60000,
            level: text(z.level),
            action: z.action === 'switch' ? 'switch' : 'notify',
            window: text(z.window),
            ventMs: zahl(z.ventMinutes, VORGABEN.ventMinutes, 0, 240) * 60000,
        }));
    return { aktiv: c.guardEnabled === true, zeilen };
}

/** @returns {object} leerer Zustand einer Zeile */
function neuerZustand() {
    const seite = () => ({ seit: null, ausgeloest: false, eingriff: null });
    return { proben: [], lueftenBis: 0, kalt: seite(), warm: seite() };
}

/**
 * Ist ein Fensterkontakt "offen"? true, Zahl > 0 (HomeMatic: 1 gekippt, 2 offen), "open"/"true"/"tilted".
 *
 * @param {unknown} wert  Wert des Datenpunkts
 * @returns {boolean} offen
 */
function fensterOffen(wert) {
    if (typeof wert === 'boolean') {
        return wert;
    }
    if (typeof wert === 'number') {
        return wert > 0;
    }
    return ['open', 'opened', 'true', 'tilted', 'offen', 'gekippt', '1', '2'].includes(text(wert).toLowerCase());
}

/**
 * Eine Seite (Kaelte oder Hitze) fortschreiben.
 *
 * @param {object} s  Zustand der Seite (wird veraendert)
 * @param {object} o  Lage
 * @param {boolean} o.an  Seite eingeschaltet
 * @param {boolean} o.jenseits  Temperatur jenseits der Grenze
 * @param {boolean} o.entwarnt  Temperatur um ABSTAND_K zurueck
 * @param {boolean} o.stufePasst  die verlangte Temperaturstufe gilt (oder keine verlangt)
 * @param {boolean} o.angehalten  Lueften
 * @param {boolean} o.wirkt  die Anlage laeuft schon in der passenden Betriebsart
 * @param {number} o.dauerMs  so lange muss es jenseits der Grenze sein
 * @param {number} jetzt  Zeit in ms
 * @returns {{neu: boolean, eingreifen: boolean}|null} Ereignis oder null
 */
function seite(s, o, jetzt) {
    if (!o.an || !o.stufePasst) {
        s.seit = null;
        s.ausgeloest = false;
        s.eingriff = null;
        return null;
    }
    if (s.ausgeloest && o.entwarnt) {
        s.ausgeloest = false;
        s.eingriff = null;
    }
    if (!o.jenseits || o.angehalten) {
        s.seit = null;
        return null;
    }
    s.seit = s.seit ?? jetzt;
    if (jetzt - s.seit < o.dauerMs) {
        return null;
    }
    if (!s.ausgeloest) {
        s.ausgeloest = true;
        s.eingriff = jetzt;
        return { neu: true, eingreifen: !o.wirkt };
    }
    if (!o.wirkt && jetzt - (s.eingriff ?? 0) >= WIEDERHOLEN_MS) {
        s.eingriff = jetzt;
        return { neu: false, eingreifen: true };
    }
    return null;
}

/**
 * Ein Pruefschritt einer Zeile.
 *
 * @param {object} z  Zustand (wird veraendert)
 * @param {object} k  Zeile aus konfig()
 * @param {object} e  Lage
 * @param {number|null} e.temp  Raumtemperatur (null = kein gueltiger Wert)
 * @param {boolean} [e.fenster]  Fensterkontakt offen
 * @param {boolean} [e.stufePasst]  verlangte Temperaturstufe gilt
 * @param {boolean} [e.heizt]  Anlage an und in Heizen/Automatik
 * @param {boolean} [e.kuehlt]  Anlage an und in Kuehlen/Automatik
 * @param {number} jetzt  Zeit in ms
 * @returns {{zustand: string, kalt: boolean, warm: boolean, ereignisse: Array<{art: 'cold'|'heat', neu: boolean, eingreifen: boolean}>}}
 *   Zustand (ok, pending, venting, cold, heat, noSensor) und was zu tun ist
 */
function schritt(z, k, e, jetzt) {
    const ereignisse = [];
    if (!istZahl(e.temp)) {
        // ohne Messwert wird nicht gezaehlt; ein laufender Alarm bleibt stehen, bis wieder gemessen wird
        z.kalt.seit = null;
        z.warm.seit = null;
        z.proben = [];
        return { zustand: 'noSensor', kalt: z.kalt.ausgeloest, warm: z.warm.ausgeloest, ereignisse };
    }
    // Lueften am Temperatursturz erkennen (nur wenn eine Wartezeit eingestellt ist)
    z.proben = [...z.proben.filter(p => jetzt - p[0] <= STURZ_MS && jetzt >= p[0]), [jetzt, e.temp]];
    const hoechste = Math.max(...z.proben.map(p => p[1]));
    const sturz = k.ventMs > 0 && hoechste - e.temp >= STURZ_K;
    if (e.fenster || sturz) {
        z.lueftenBis = Math.max(z.lueftenBis, jetzt + k.ventMs);
    }
    const fensterHaelt = !!e.fenster || (e.fenster !== undefined && jetzt < z.lueftenBis);
    const lueften = !!e.fenster || jetzt < z.lueftenBis;
    const stufePasst = e.stufePasst !== false;
    const kalt = seite(
        z.kalt,
        {
            an: k.coldOn,
            jenseits: e.temp < k.coldLimit,
            entwarnt: e.temp >= k.coldLimit + ABSTAND_K,
            stufePasst,
            angehalten: lueften,
            wirkt: !!e.heizt,
            dauerMs: k.coldMs,
        },
        jetzt,
    );
    if (kalt) {
        ereignisse.push({ art: 'cold', ...kalt });
    }
    const warm = seite(
        z.warm,
        {
            an: k.heatOn,
            jenseits: e.temp > k.heatLimit,
            entwarnt: e.temp <= k.heatLimit - ABSTAND_K,
            stufePasst,
            // ein Temperatursturz hat mit Hitze nichts zu tun: hier haelt nur das offene Fenster an
            angehalten: fensterHaelt,
            wirkt: !!e.kuehlt,
            dauerMs: k.heatMs,
        },
        jetzt,
    );
    if (warm) {
        ereignisse.push({ art: 'heat', ...warm });
    }
    let zustand = 'ok';
    if (z.kalt.ausgeloest) {
        zustand = 'cold';
    } else if (z.warm.ausgeloest) {
        zustand = 'heat';
    } else if (lueften && ((k.coldOn && e.temp < k.coldLimit) || (k.heatOn && fensterHaelt && e.temp > k.heatLimit))) {
        zustand = 'venting';
    } else if (z.kalt.seit !== null || z.warm.seit !== null) {
        zustand = 'pending';
    }
    return { zustand, kalt: z.kalt.ausgeloest, warm: z.warm.ausgeloest, ereignisse };
}

/** Namen des Kanals und der Datenpunkte in allen elf Sprachen. */
const NAMEN = {
    kanal: {
        en: 'Cold and heat guard',
        de: 'Kälte- und Hitzewächter',
        ru: 'Контроль холода и жары',
        pt: 'Vigilância de frio e calor',
        nl: 'Koude- en hittebewaking',
        fr: 'Surveillance du froid et de la chaleur',
        it: 'Sorveglianza freddo e caldo',
        es: 'Vigilancia de frío y calor',
        pl: 'Nadzór zimna i gorąca',
        uk: 'Контроль холоду та спеки',
        'zh-cn': '低温与高温监控',
    },
    cold: {
        en: 'Room too cold',
        de: 'Raum zu kalt',
        ru: 'В помещении слишком холодно',
        pt: 'Divisão demasiado fria',
        nl: 'Ruimte te koud',
        fr: 'Pièce trop froide',
        it: 'Stanza troppo fredda',
        es: 'Habitación demasiado fría',
        pl: 'W pomieszczeniu za zimno',
        uk: 'У приміщенні надто холодно',
        'zh-cn': '房间过冷',
    },
    heat: {
        en: 'Room too warm',
        de: 'Raum zu warm',
        ru: 'В помещении слишком жарко',
        pt: 'Divisão demasiado quente',
        nl: 'Ruimte te warm',
        fr: 'Pièce trop chaude',
        it: 'Stanza troppo calda',
        es: 'Habitación demasiado caliente',
        pl: 'W pomieszczeniu za ciepło',
        uk: 'У приміщенні надто спекотно',
        'zh-cn': '房间过热',
    },
    state: {
        en: 'Guard state',
        de: 'Zustand des Wächters',
        ru: 'Состояние контроля',
        pt: 'Estado da vigilância',
        nl: 'Toestand van de bewaking',
        fr: 'État de la surveillance',
        it: 'Stato della sorveglianza',
        es: 'Estado de la vigilancia',
        pl: 'Stan nadzoru',
        uk: 'Стан контролю',
        'zh-cn': '监控状态',
    },
    message: {
        en: 'Last guard message',
        de: 'Letzte Meldung des Wächters',
        ru: 'Последнее сообщение контроля',
        pt: 'Última mensagem da vigilância',
        nl: 'Laatste melding van de bewaking',
        fr: 'Dernier message de la surveillance',
        it: 'Ultimo messaggio della sorveglianza',
        es: 'Último mensaje de la vigilancia',
        pl: 'Ostatni komunikat nadzoru',
        uk: 'Останнє повідомлення контролю',
        'zh-cn': '监控的最近一条消息',
    },
    lastTrigger: {
        en: 'Guard last triggered',
        de: 'Wächter zuletzt ausgelöst',
        ru: 'Последнее срабатывание контроля',
        pt: 'Último disparo da vigilância',
        nl: 'Bewaking laatst geactiveerd',
        fr: 'Dernier déclenchement de la surveillance',
        it: 'Ultimo intervento della sorveglianza',
        es: 'Última activación de la vigilancia',
        pl: 'Ostatnie zadziałanie nadzoru',
        uk: 'Останнє спрацювання контролю',
        'zh-cn': '监控上次触发时间',
    },
    temperature: {
        en: 'Temperature watched by the guard',
        de: 'Vom Wächter überwachte Temperatur',
        ru: 'Контролируемая температура',
        pt: 'Temperatura vigiada',
        nl: 'Bewaakte temperatuur',
        fr: 'Température surveillée',
        it: 'Temperatura sorvegliata',
        es: 'Temperatura vigilada',
        pl: 'Nadzorowana temperatura',
        uk: 'Контрольована температура',
        'zh-cn': '受监控的温度',
    },
};

/** Texte der Meldung (Datenpunkt message und Benachrichtigung) - Platzhalter in geschweiften Klammern. */
const MELDUNG = {
    cold: {
        en: '{name}: room {temp} °C, below {limit} °C for {min} min.',
        de: '{name}: Raum {temp} °C, seit {min} min unter {limit} °C.',
        ru: '{name}: в помещении {temp} °C, ниже {limit} °C уже {min} мин.',
        pt: '{name}: divisão a {temp} °C, abaixo de {limit} °C há {min} min.',
        nl: '{name}: ruimte {temp} °C, al {min} min onder {limit} °C.',
        fr: '{name} : pièce à {temp} °C, sous {limit} °C depuis {min} min.',
        it: '{name}: stanza a {temp} °C, sotto {limit} °C da {min} min.',
        es: '{name}: habitación a {temp} °C, por debajo de {limit} °C desde hace {min} min.',
        pl: '{name}: w pomieszczeniu {temp} °C, poniżej {limit} °C od {min} min.',
        uk: '{name}: у приміщенні {temp} °C, нижче {limit} °C уже {min} хв.',
        'zh-cn': '{name}：室温 {temp} °C，低于 {limit} °C 已 {min} 分钟。',
    },
    heat: {
        en: '{name}: room {temp} °C, above {limit} °C for {min} min.',
        de: '{name}: Raum {temp} °C, seit {min} min über {limit} °C.',
        ru: '{name}: в помещении {temp} °C, выше {limit} °C уже {min} мин.',
        pt: '{name}: divisão a {temp} °C, acima de {limit} °C há {min} min.',
        nl: '{name}: ruimte {temp} °C, al {min} min boven {limit} °C.',
        fr: '{name} : pièce à {temp} °C, au-dessus de {limit} °C depuis {min} min.',
        it: '{name}: stanza a {temp} °C, sopra {limit} °C da {min} min.',
        es: '{name}: habitación a {temp} °C, por encima de {limit} °C desde hace {min} min.',
        pl: '{name}: w pomieszczeniu {temp} °C, powyżej {limit} °C od {min} min.',
        uk: '{name}: у приміщенні {temp} °C, вище {limit} °C уже {min} хв.',
        'zh-cn': '{name}：室温 {temp} °C，高于 {limit} °C 已 {min} 分钟。',
    },
    eingeschaltet: {
        en: 'Air conditioner switched on.',
        de: 'Anlage eingeschaltet.',
        ru: 'Кондиционер включён.',
        pt: 'Ar condicionado ligado.',
        nl: 'Airco ingeschakeld.',
        fr: 'Climatiseur allumé.',
        it: 'Climatizzatore acceso.',
        es: 'Aire acondicionado encendido.',
        pl: 'Klimatyzator włączony.',
        uk: 'Кондиціонер увімкнено.',
        'zh-cn': '空调已开启。',
    },
    laeuft: {
        en: 'Air conditioner is already running.',
        de: 'Anlage läuft schon.',
        ru: 'Кондиционер уже работает.',
        pt: 'O ar condicionado já está a funcionar.',
        nl: 'Airco draait al.',
        fr: 'Le climatiseur fonctionne déjà.',
        it: 'Il climatizzatore è già in funzione.',
        es: 'El aire acondicionado ya está en marcha.',
        pl: 'Klimatyzator już pracuje.',
        uk: 'Кондиціонер уже працює.',
        'zh-cn': '空调已在运行。',
    },
    nurMeldung: {
        en: 'Only reported, nothing was switched.',
        de: 'Nur gemeldet, nichts geschaltet.',
        ru: 'Только сообщение, ничего не переключено.',
        pt: 'Apenas comunicado, nada foi ligado.',
        nl: 'Alleen gemeld, niets geschakeld.',
        fr: 'Seulement signalé, rien n’a été commuté.',
        it: 'Solo segnalato, nulla è stato commutato.',
        es: 'Solo notificado, no se ha conmutado nada.',
        pl: 'Tylko zgłoszono, niczego nie przełączono.',
        uk: 'Лише повідомлено, нічого не перемкнуто.',
        'zh-cn': '仅通知，未进行任何切换。',
    },
};

/** Datenpunkte unter <Geraet>.guard. */
const FELDER = [
    { id: 'cold', type: 'boolean', role: 'indicator.alarm' },
    { id: 'heat', type: 'boolean', role: 'indicator.alarm' },
    {
        id: 'state',
        type: 'string',
        role: 'state',
        states: ['off', 'ok', 'pending', 'venting', 'cold', 'heat', 'noSensor'],
    },
    { id: 'message', type: 'string', role: 'text' },
    { id: 'lastTrigger', type: 'number', role: 'date' },
    { id: 'temperature', type: 'number', role: 'value.temperature', unit: '°C' },
];

/**
 * Meldungstext.
 *
 * @param {string} sprache  Sprache
 * @param {'cold'|'heat'} art  Seite
 * @param {object} w  Werte {name, temp, limit, min}
 * @param {'eingeschaltet'|'laeuft'|'nurMeldung'} folge  was geschehen ist
 * @returns {string} Text
 */
function meldung(sprache, art, w, folge) {
    const l = SPRACHEN.includes(sprache) ? sprache : 'en';
    const dez = ['en', 'zh-cn'].includes(l) ? '.' : ',';
    const z = x => String(x).replace('.', dez);
    const kopf = MELDUNG[art][l]
        .replace('{name}', w.name)
        .replace('{temp}', z(w.temp))
        .replace('{limit}', z(w.limit))
        .replace('{min}', String(w.min));
    return `${kopf} ${MELDUNG[folge][l]}`;
}

/** Zustand mit der hoechsten Dringlichkeit ueber mehrere Zeilen eines Geraets. */
const RANG = ['off', 'ok', 'noSensor', 'pending', 'venting', 'heat', 'cold'];

/** Laufzeit am Adapter. */
class Waechter {
    /**
     * @param {object} adapter  Adapter (config, geraete, namespace, log, getStateAsync, getForeignStateAsync,
     *   setState, extendObject, wertSchreiben, registerNotification)
     */
    constructor(adapter) {
        this.adapter = adapter;
        /** Zeilennummer -> Zustand */
        this.zustand = new Map();
        /** Geraete-ID -> Objekte angelegt */
        this.angelegt = new Set();
        this.letzterLauf = 0;
        this.sprache = 'en';
        this.gewarnt = new Set();
    }

    /**
     * Geraete-ID zu einem Eintrag (ID oder Name).
     *
     * @param {string} eintrag  Wert der Spalte device
     * @returns {string|null} ID oder null
     */
    geraetId(eintrag) {
        const g = this.adapter.geraete || new Map();
        if (g.has(eintrag)) {
            return eintrag;
        }
        for (const [id, x] of g) {
            if (x && x.name === eintrag) {
                return id;
            }
        }
        return null;
    }

    /** Systemsprache fuer die Meldungstexte (einmal beim Start; Logzeilen bleiben englisch). */
    async spracheLesen() {
        try {
            const sys = await this.adapter.getForeignObjectAsync('system.config');
            const l = sys && sys.common && sys.common.language;
            this.sprache = SPRACHEN.includes(l) ? l : 'en';
        } catch {
            this.sprache = 'en';
        }
    }

    /**
     * Kanal und Datenpunkte eines Geraets anlegen (einmal je Lauf).
     *
     * @param {string} id  Geraete-ID
     */
    async anlegen(id) {
        if (this.angelegt.has(id)) {
            return;
        }
        const a = this.adapter;
        await a.extendObject(`${id}.${KANAL}`, {
            type: 'channel',
            common: { name: namen.vollerName(NAMEN.kanal) },
            native: {},
        });
        for (const f of FELDER) {
            const common = { name: NAMEN[f.id], type: f.type, role: f.role, read: true, write: false };
            if (f.unit) {
                common.unit = f.unit;
            }
            if (f.states) {
                common.states = Object.fromEntries(f.states.map(s => [s, s]));
            }
            await a.extendObject(`${id}.${KANAL}.${f.id}`, { type: 'state', common, native: {} });
        }
        this.angelegt.add(id);
    }

    /**
     * Ein Objekt wurde geloescht: liegt es im Zweig eines Waechters, beim naechsten Lauf neu anlegen.
     *
     * @param {string} id  Objekt-ID ohne Namensraum
     */
    geloescht(id) {
        for (const g of [...this.angelegt]) {
            const kanal = `${g}.${KANAL}`;
            if (id === g || id === kanal || id.startsWith(`${kanal}.`)) {
                this.angelegt.delete(g);
            }
        }
    }

    /**
     * Zahl aus einem (fremden) Datenpunkt, mit Alter.
     *
     * @param {string} id  volle Objekt-ID
     * @param {number} jetzt  Zeit in ms
     * @returns {Promise<number|null>} Wert oder null (fehlt, keine Zahl, zu alt)
     */
    async temperatur(id, jetzt) {
        try {
            const s = await this.adapter.getForeignStateAsync(id);
            if (!s || s.val === null || s.val === undefined || s.val === '' || typeof s.val === 'boolean') {
                return null;
            }
            const v = typeof s.val === 'string' ? Number(s.val.replace(',', '.')) : s.val;
            const zeit = Math.max(s.ts || 0, s.lc || 0);
            return istZahl(v) && jetzt - zeit <= ALT_MS ? v : null;
        } catch {
            return null;
        }
    }

    /**
     * Zeittakt des Adapters (alle 30 s); geprueft wird einmal je Minute.
     *
     * @param {number} [jetzt]  Zeit in ms
     */
    async takt(jetzt = Date.now()) {
        if (jetzt - this.letzterLauf < TAKT_MS && jetzt >= this.letzterLauf) {
            return;
        }
        this.letzterLauf = jetzt;
        const a = this.adapter;
        const k = konfig(a.config);
        if (!k.aktiv) {
            // Ausgeschaltet: nichts lesen, nichts schreiben. Nur ein frueher angelegter Zweig zeigt "off".
            if (!this.ausGemeldet) {
                this.ausGemeldet = true;
                await this.ausMelden();
            }
            return;
        }
        this.ausGemeldet = false;
        /** Geraete-ID -> Sammelergebnis ueber seine Zeilen */
        const jeGeraet = new Map();
        for (const zeile of k.zeilen) {
            if (!zeile.coldOn && !zeile.heatOn) {
                continue;
            }
            const id = this.geraetId(zeile.device);
            if (!id) {
                if (!this.gewarnt.has(zeile.device)) {
                    this.gewarnt.add(zeile.device);
                    a.log.info(`Guard: device "${zeile.device}" is not known (yet) - this row is skipped.`);
                }
                continue;
            }
            const ns = a.namespace;
            // ohne eigenen Sensor: die Raumtemperatur, die die Anlage meldet (status.temp, sonst status.achome)
            let temp = await this.temperatur(zeile.sensor || `${ns}.${id}.status.temp`, jetzt);
            if (temp === null && !zeile.sensor) {
                temp = await this.temperatur(`${ns}.${id}.status.achome`, jetzt);
            }
            let fenster;
            if (zeile.window) {
                try {
                    const f = await a.getForeignStateAsync(zeile.window);
                    fenster = f ? fensterOffen(f.val) : false;
                } catch {
                    fenster = false;
                }
            }
            const lies = async rel => {
                try {
                    const s = await a.getStateAsync(`${id}.${rel}`);
                    return s ? s.val : null;
                } catch {
                    return null;
                }
            };
            const power = (await lies('control.power')) === true;
            // Eine ausgeschaltete Anlage meldet als Betriebsart "off": dann zaehlt die zuletzt gewaehlte
            // (control.selectedMode) - passt sie schon, wird nur eingeschaltet und nichts umgestellt.
            let mode = text(await lies('control.mode'));
            if (!mode || mode === 'off') {
                mode = text(await lies('control.selectedMode')) || mode;
            }
            let stufePasst = true;
            if (zeile.level) {
                const stufe = text(await lies('regulation.schedule.level')).toLowerCase();
                stufePasst = stufe === zeile.level.toLowerCase();
            }
            let z = this.zustand.get(zeile.nr);
            if (!z) {
                z = neuerZustand();
                this.zustand.set(zeile.nr, z);
                // Neustart mitten in einer Kaelte- bzw. Hitzephase: der Alarm stand schon im Datenpunkt - nicht
                // noch einmal melden. Entwarnung und erneutes Einschalten (nach einer Stunde) laufen normal weiter.
                if (zeile.coldOn && (await lies(`${KANAL}.cold`)) === true) {
                    z.kalt.ausgeloest = true;
                    z.kalt.eingriff = jetzt;
                }
                if (zeile.heatOn && (await lies(`${KANAL}.heat`)) === true) {
                    z.warm.ausgeloest = true;
                    z.warm.eingriff = jetzt;
                }
            }
            const r = schritt(
                z,
                zeile,
                {
                    temp,
                    fenster,
                    stufePasst,
                    heizt: power && ['heat', 'heat_cool'].includes(mode),
                    kuehlt: power && ['cool', 'heat_cool'].includes(mode),
                },
                jetzt,
            );
            const sammel = jeGeraet.get(id) || { zustand: 'ok', kalt: false, warm: false, temp: null, meldungen: [] };
            sammel.kalt = sammel.kalt || r.kalt;
            sammel.warm = sammel.warm || r.warm;
            if (RANG.indexOf(r.zustand) > RANG.indexOf(sammel.zustand)) {
                sammel.zustand = r.zustand;
            }
            sammel.temp = sammel.temp ?? temp;
            for (const ereignis of r.ereignisse) {
                const folge = await this.eingreifen(id, zeile, ereignis, power, mode);
                if (ereignis.neu) {
                    const g = a.geraete.get(id) || {};
                    const kalt = ereignis.art === 'cold';
                    sammel.meldungen.push({
                        art: ereignis.art,
                        werte: {
                            name: g.name || id,
                            temp: Math.round(temp * 10) / 10,
                            limit: kalt ? zeile.coldLimit : zeile.heatLimit,
                            min: Math.round((kalt ? zeile.coldMs : zeile.heatMs) / 60000),
                        },
                        folge,
                    });
                }
            }
            jeGeraet.set(id, sammel);
        }
        for (const [id, s] of jeGeraet) {
            await this.schreiben(id, s, jetzt);
        }
    }

    /**
     * Eingriff: die Anlage einschalten (nur mit action 'switch') - wie ein Nutzer ueber control.power/control.mode.
     * Nie eine Einstellung der Instanz, nie der Probelauf, kein Sollwert, keine Leistungsgrenze.
     *
     * @param {string} id  Geraete-ID
     * @param {object} zeile  Zeile
     * @param {{art: string, eingreifen: boolean}} ereignis  Ereignis
     * @param {boolean} power  Anlage ist an
     * @param {string} mode  eingestellte Betriebsart
     * @returns {Promise<'eingeschaltet'|'laeuft'|'nurMeldung'>} was geschehen ist
     */
    async eingreifen(id, zeile, ereignis, power, mode) {
        if (!ereignis.eingreifen) {
            return 'laeuft';
        }
        if (zeile.action !== 'switch') {
            return 'nurMeldung';
        }
        const a = this.adapter;
        const modus = ereignis.art === 'cold' ? 'heat' : 'cool';
        try {
            // Betriebsart nur, wenn sie nicht passt (Automatik passt fuer beide) - und zuerst: das Modul
            // schaltet damit zugleich ein
            if (![modus, 'heat_cool'].includes(mode)) {
                await a.setState(`${id}.control.mode`, { val: modus, ack: false });
            }
            if (!power) {
                await a.setState(`${id}.control.power`, { val: true, ack: false });
            }
            a.log.info(
                `Guard: ${id} switched on in mode "${modus}" (${ereignis.art === 'cold' ? 'too cold' : 'too warm'}).`,
            );
            return 'eingeschaltet';
        } catch (e) {
            a.log.warn(`Guard: switching on ${id} failed: ${e.message}`);
            return 'nurMeldung';
        }
    }

    /**
     * Datenpunkte eines Geraets schreiben, neue Meldungen ausgeben.
     *
     * @param {string} id  Geraete-ID
     * @param {object} s  Sammelergebnis
     * @param {number} jetzt  Zeit in ms
     */
    async schreiben(id, s, jetzt) {
        const a = this.adapter;
        await this.anlegen(id);
        const p = `${id}.${KANAL}`;
        await a.wertSchreiben(`${p}.cold`, s.kalt);
        await a.wertSchreiben(`${p}.heat`, s.warm);
        await a.wertSchreiben(`${p}.state`, s.zustand);
        await a.wertSchreiben(`${p}.temperature`, s.temp);
        for (const m of s.meldungen) {
            await a.wertSchreiben(`${p}.message`, meldung(this.sprache, m.art, m.werte, m.folge));
            await a.wertSchreiben(`${p}.lastTrigger`, jetzt);
            // Log immer englisch; die Benachrichtigung (Admin, notification-manager) in der Systemsprache
            a.log.warn(`Guard: ${meldung('en', m.art, m.werte, m.folge)}`);
            if (typeof a.registerNotification === 'function') {
                try {
                    await a.registerNotification(
                        'faikout',
                        m.art === 'cold' ? 'guardCold' : 'guardHeat',
                        meldung(this.sprache, m.art, m.werte, m.folge),
                    );
                } catch (e) {
                    a.log.debug(`Guard: notification not registered: ${e.message}`);
                }
            }
        }
    }

    /** Waechter ausgeschaltet: vorhandene Zweige auf "off" (nichts neu anlegen). */
    async ausMelden() {
        const a = this.adapter;
        this.zustand.clear();
        for (const id of (a.geraete || new Map()).keys()) {
            try {
                if (await a.getObjectAsync(`${id}.${KANAL}.state`)) {
                    await a.wertSchreiben(`${id}.${KANAL}.state`, 'off');
                    await a.wertSchreiben(`${id}.${KANAL}.cold`, false);
                    await a.wertSchreiben(`${id}.${KANAL}.heat`, false);
                }
            } catch (e) {
                a.log.debug(`Guard: ${id}: ${e.message}`);
            }
        }
    }

    /**
     * Nimmt ein Geraet aus dem Speicher (geloescht oder umbenannt).
     *
     * @param {string} id  Geraete-ID
     */
    vergessen(id) {
        this.angelegt.delete(id);
    }
}

module.exports = {
    ABSTAND_K,
    STURZ_K,
    STURZ_MS,
    ALT_MS,
    WIEDERHOLEN_MS,
    TAKT_MS,
    KANAL,
    VORGABEN,
    NAMEN,
    MELDUNG,
    FELDER,
    konfig,
    neuerZustand,
    fensterOffen,
    schritt,
    meldung,
    Waechter,
};
