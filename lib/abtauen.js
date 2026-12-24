'use strict';

/**
 * Abtauphasen aufzeichnen: Beginn, Dauer, Aussentemperatur, Abstand zur letzten Phase, Anzahl und Dauer je Tag
 * und - soweit das Modul eine Leistung meldet - der Strom der Phase.
 *
 * Quelle:
 *  1. Firmware: das Modul meldet `action: "defrosting"` bzw. `antifreeze: true`.
 *  2. Sonst Schaetzung aus den Messwerten (lib/effizienz/rechnen.js, abtauVerfolgen): Beim Heizen faellt die
 *     Kaeltemitteltemperatur am Innengeraet (`liquid`) auf -10 °C oder darunter. Der Beginn gilt rueckwirkend ab
 *     dem Unterschreiten von 0 °C, das Ende kommt erst ueber 0 °C. Wird -10 °C nie erreicht, zaehlt nichts. Eine
 *     geschaetzte Phase zaehlt nur, wenn sie mindestens 60 s dauerte.
 *
 * Eine Phase endet, wenn 90 s lang kein Abtauen mehr gemeldet wurde (kurze Unterbrechungen beim Umschalten des
 * Ventils teilen sie nicht), spaetestens nach 30 min, oder wenn das Modul 15 min schweigt.
 *
 * Multisplit: Ein Aussengeraet taut fuer alle Innengeraete gemeinsam ab. Ist ein Geraet einem Aussengeraet
 * zugeordnet (Reiter Multisplit), wird je AUSSENGERAET gezaehlt (`outdoorUnits.<Kennung>.defrost.*`), sonst je
 * Geraet (`<Geraet>.defrost.*`).
 *
 * Bewusst KEINE Warnung bei haeufigem Abtauen: Bei 0 bis 5 °C und feuchter Luft ist haeufiges Abtauen normal.
 *
 * Der Kern (neuerZustand, melden, takt) ist rein: die Uhr kommt herein, nichts wird gelesen oder geschrieben.
 */

const namen = require('./namen');

/** So lange ohne Abtaumeldung, bis eine Phase als beendet gilt (ms). */
const ENDE_RUHE_MS = 90 * 1000;
/** Eine geschaetzte Phase zaehlt erst ab dieser Dauer (ms). */
const MIN_SCHAETZUNG_MS = 60 * 1000;
/** Laenger dauert keine Phase (ms) - danach wird abgeschlossen und bis zur naechsten Entwarnung nicht neu begonnen. */
const MAX_MS = 30 * 60 * 1000;
/** Schweigt das Modul so lange mitten in einer Phase, endet sie mit der letzten Abtaumeldung (ms). */
const STILLE_MS = 15 * 60 * 1000;
/** Strom: zwischen zwei Meldungen wird hoechstens so lange mit der letzten Leistung gerechnet (ms). */
const LUECKE_MS = 5 * 60 * 1000;
/** Der rueckwirkende Beginn (Register unter 0 °C, noch nicht -10 °C) reicht hoechstens so weit zurueck (ms). */
const KALT_MAX_MS = 10 * 60 * 1000;
/** So viele Phasen stehen in listJson. */
const LISTE = 50;

const KANAL = 'defrost';
const istZahl = x => typeof x === 'number' && isFinite(x);
const runden = (x, n) => (istZahl(x) ? Math.round(x * 10 ** n) / 10 ** n : null);

/**
 * Kalendertag (Ortszeit) als Text.
 *
 * @param {number} ms  Zeit
 * @returns {string} JJJJ-MM-TT
 */
function tagVon(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** @returns {object} leerer Zustand */
function neuerZustand() {
    return {
        laeuft: null, // {start, aussen, quelle, wh, hatW, zeit, w, zuletzt, endeKandidat}
        kalt: null, // Vorstufe von laeuft: Register unter 0 °C, noch nicht als Abtauen erkannt
        gesperrt: false, // nach dem Abschluss wegen MAX_MS: erst nach einer Entwarnung wieder beginnen
        letztesEnde: null,
        tag: null,
        heute: 0,
        gestern: 0,
        minHeute: 0,
        minGestern: 0,
        liste: [],
    };
}

/**
 * Tageswechsel: heute -> gestern.
 *
 * @param {object} z  Zustand (wird veraendert)
 * @param {number} jetzt  Zeit in ms
 * @returns {boolean} true, wenn ein neuer Tag begonnen hat
 */
function tagwechsel(z, jetzt) {
    const tag = tagVon(jetzt);
    if (z.tag === tag) {
        return false;
    }
    const gesternTag = tagVon(new Date(jetzt).setHours(12, 0, 0, 0) - 24 * 3600 * 1000);
    const folgetag = z.tag === gesternTag;
    z.gestern = folgetag ? z.heute : 0;
    z.minGestern = folgetag ? z.minHeute : 0;
    z.heute = 0;
    z.minHeute = 0;
    const neu = z.tag !== null;
    z.tag = tag;
    return neu;
}

/**
 * Strom der laufenden Phase fortschreiben.
 *
 * @param {object} l  laufende Phase (wird veraendert)
 * @param {number} bis  Zeit in ms
 */
function stromBis(l, bis) {
    if (istZahl(l.w) && l.w >= 0 && bis > l.zeit) {
        l.wh += (l.w * Math.min(bis - l.zeit, LUECKE_MS)) / 3600000;
        l.hatW = true;
    }
    l.zeit = Math.max(l.zeit, bis);
}

/**
 * Schliesst die laufende Phase ab.
 *
 * @param {object} z  Zustand (wird veraendert)
 * @param {number} ende  Ende der Phase in ms
 * @param {boolean} [lang]  wegen der Hoechstdauer abgeschlossen
 * @returns {{ereignis: 'ende'|'verworfen', phase?: object}} Ergebnis
 */
function abschliessen(z, ende, lang = false) {
    const l = z.laeuft;
    z.laeuft = null;
    const dauerMs = Math.max(0, ende - l.start);
    if (l.quelle !== 'firmware' && dauerMs < MIN_SCHAETZUNG_MS) {
        return { ereignis: 'verworfen' };
    }
    const phase = {
        start: l.start,
        end: ende,
        durationMin: runden(dauerMs / 60000, 1),
        outside: istZahl(l.aussen) ? runden(l.aussen, 1) : null,
        // Heizzeit zwischen zwei Abtauphasen: Ende der letzten bis Beginn dieser
        intervalMin:
            istZahl(z.letztesEnde) && l.start > z.letztesEnde ? Math.round((l.start - z.letztesEnde) / 60000) : null,
        kWh: l.hatW ? runden(l.wh / 1000, 3) : null,
        source: l.quelle === 'firmware' ? 'firmware' : 'estimated',
    };
    if (lang) {
        phase.cut = true;
    }
    z.letztesEnde = ende;
    z.heute += 1;
    z.minHeute = runden(z.minHeute + dauerMs / 60000, 1);
    z.liste = [...(z.liste || []), phase].slice(-LISTE);
    return { ereignis: 'ende', phase };
}

/**
 * Eintrag einer Phase, die jetzt beginnt.
 *
 * @param {object} e  Eingang wie bei melden()
 * @param {number} jetzt  Zeit in ms
 * @returns {object} laufende Phase
 */
function beginnen(e, jetzt) {
    return {
        start: jetzt,
        aussen: istZahl(e.aussen) ? e.aussen : null,
        quelle: e.quelle === 'firmware' ? 'firmware' : 'estimated',
        wh: 0,
        hatW: false,
        zeit: jetzt,
        w: istZahl(e.leistungW) ? e.leistungW : null,
        zuletzt: jetzt,
        endeKandidat: null,
    };
}

/**
 * Eine Meldung verarbeiten.
 *
 * @param {object} z  Zustand (wird veraendert)
 * @param {object} e  Eingang
 * @param {boolean} e.abtauen  taut gerade ab
 * @param {boolean} [e.kalt]  das Register liegt beim Heizen unter 0 °C (Vorstufe: Beginn, falls es Abtauen wird)
 * @param {'firmware'|'estimated'} [e.quelle]  woher die Aussage stammt
 * @param {number|null} [e.aussen]  Aussentemperatur
 * @param {number|null} [e.leistungW]  elektrische Leistung
 * @param {number} jetzt  Zeit in ms
 * @returns {{ereignis: null|'beginn'|'ende'|'verworfen', phase?: object, tag: boolean}} was geschehen ist
 */
function melden(z, e, jetzt) {
    const tag = tagwechsel(z, jetzt);
    const l = z.laeuft;
    if (e.abtauen) {
        if (!l) {
            const kalt = z.kalt;
            z.kalt = null;
            if (z.gesperrt) {
                return { ereignis: null, tag };
            }
            z.laeuft = beginnen(e, jetzt);
            if (kalt && e.quelle !== 'firmware' && jetzt - kalt.start <= KALT_MAX_MS) {
                // rueckwirkend ab dem Unterschreiten von 0 °C, samt Strom und Aussentemperatur von dort
                stromBis(kalt, jetzt);
                z.laeuft = { ...kalt, w: z.laeuft.w ?? kalt.w, zuletzt: jetzt };
            }
            return { ereignis: 'beginn', tag };
        }
        stromBis(l, jetzt);
        l.w = istZahl(e.leistungW) ? e.leistungW : l.w;
        l.zuletzt = jetzt;
        l.endeKandidat = null;
        if (e.quelle === 'firmware') {
            l.quelle = 'firmware';
        }
        if (l.aussen === null && istZahl(e.aussen)) {
            l.aussen = e.aussen;
        }
        if (jetzt - l.start >= MAX_MS) {
            z.gesperrt = true;
            return { ...abschliessen(z, jetzt, true), tag };
        }
        return { ereignis: null, tag };
    }
    z.gesperrt = false;
    if (!l) {
        if (!e.kalt) {
            z.kalt = null;
        } else if (z.kalt) {
            stromBis(z.kalt, jetzt);
            z.kalt.w = istZahl(e.leistungW) ? e.leistungW : z.kalt.w;
        } else {
            z.kalt = beginnen(e, jetzt);
        }
        return { ereignis: null, tag };
    }
    if (l.endeKandidat === null) {
        stromBis(l, jetzt);
        l.endeKandidat = jetzt;
    }
    l.zeit = Math.max(l.zeit, jetzt);
    l.w = istZahl(e.leistungW) ? e.leistungW : l.w;
    if (jetzt - l.endeKandidat >= ENDE_RUHE_MS) {
        return { ...abschliessen(z, l.endeKandidat), tag };
    }
    return { ereignis: null, tag };
}

/**
 * Zeittakt ohne Meldung: Tageswechsel, Ende nach Ruhe oder Stille.
 *
 * @param {object} z  Zustand (wird veraendert)
 * @param {number} jetzt  Zeit in ms
 * @returns {{ereignis: null|'ende'|'verworfen', phase?: object, tag: boolean}} was geschehen ist
 */
function takt(z, jetzt) {
    const tag = tagwechsel(z, jetzt);
    const l = z.laeuft;
    if (l && l.endeKandidat !== null && jetzt - l.endeKandidat >= ENDE_RUHE_MS) {
        return { ...abschliessen(z, l.endeKandidat), tag };
    }
    if (l && l.endeKandidat === null && jetzt - l.zuletzt >= STILLE_MS) {
        return { ...abschliessen(z, l.zuletzt), tag };
    }
    return { ereignis: null, tag };
}

/** Namen des Kanals und der Datenpunkte in allen elf Sprachen. */
const NAMEN = {
    kanal: {
        en: 'Defrosting',
        de: 'Abtauen',
        ru: 'Оттаивание',
        pt: 'Descongelação',
        nl: 'Ontdooien',
        fr: 'Dégivrage',
        it: 'Sbrinamento',
        es: 'Descongelación',
        pl: 'Odszranianie',
        uk: 'Розморожування',
        'zh-cn': '除霜',
    },
    active: {
        en: 'Defrosting now',
        de: 'Taut gerade ab',
        ru: 'Идёт оттаивание',
        pt: 'A descongelar agora',
        nl: 'Ontdooit nu',
        fr: 'Dégivrage en cours',
        it: 'Sbrinamento in corso',
        es: 'Descongelando ahora',
        pl: 'Trwa odszranianie',
        uk: 'Триває розморожування',
        'zh-cn': '正在除霜',
    },
    lastStart: {
        en: 'Last defrost: start',
        de: 'Letztes Abtauen: Beginn',
        ru: 'Последнее оттаивание: начало',
        pt: 'Última descongelação: início',
        nl: 'Laatste ontdooiing: begin',
        fr: 'Dernier dégivrage : début',
        it: 'Ultimo sbrinamento: inizio',
        es: 'Última descongelación: inicio',
        pl: 'Ostatnie odszranianie: początek',
        uk: 'Останнє розморожування: початок',
        'zh-cn': '上次除霜：开始时间',
    },
    lastDuration: {
        en: 'Last defrost: duration',
        de: 'Letztes Abtauen: Dauer',
        ru: 'Последнее оттаивание: длительность',
        pt: 'Última descongelação: duração',
        nl: 'Laatste ontdooiing: duur',
        fr: 'Dernier dégivrage : durée',
        it: 'Ultimo sbrinamento: durata',
        es: 'Última descongelación: duración',
        pl: 'Ostatnie odszranianie: czas trwania',
        uk: 'Останнє розморожування: тривалість',
        'zh-cn': '上次除霜：持续时间',
    },
    lastOutsideTemperature: {
        en: 'Last defrost: outside temperature',
        de: 'Letztes Abtauen: Außentemperatur',
        ru: 'Последнее оттаивание: наружная температура',
        pt: 'Última descongelação: temperatura exterior',
        nl: 'Laatste ontdooiing: buitentemperatuur',
        fr: 'Dernier dégivrage : température extérieure',
        it: 'Ultimo sbrinamento: temperatura esterna',
        es: 'Última descongelación: temperatura exterior',
        pl: 'Ostatnie odszranianie: temperatura zewnętrzna',
        uk: 'Останнє розморожування: зовнішня температура',
        'zh-cn': '上次除霜：室外温度',
    },
    lastInterval: {
        en: 'Last defrost: heating time since the one before',
        de: 'Letztes Abtauen: Heizzeit seit dem vorigen',
        ru: 'Последнее оттаивание: время обогрева после предыдущего',
        pt: 'Última descongelação: tempo de aquecimento desde a anterior',
        nl: 'Laatste ontdooiing: verwarmingstijd sinds de vorige',
        fr: 'Dernier dégivrage : durée de chauffage depuis le précédent',
        it: 'Ultimo sbrinamento: tempo di riscaldamento dal precedente',
        es: 'Última descongelación: tiempo de calefacción desde la anterior',
        pl: 'Ostatnie odszranianie: czas grzania od poprzedniego',
        uk: 'Останнє розморожування: час обігріву після попереднього',
        'zh-cn': '上次除霜：距上一次的制热时间',
    },
    lastEnergy: {
        en: 'Last defrost: electricity',
        de: 'Letztes Abtauen: Strom',
        ru: 'Последнее оттаивание: электроэнергия',
        pt: 'Última descongelação: eletricidade',
        nl: 'Laatste ontdooiing: stroom',
        fr: 'Dernier dégivrage : électricité',
        it: 'Ultimo sbrinamento: elettricità',
        es: 'Última descongelación: electricidad',
        pl: 'Ostatnie odszranianie: energia elektryczna',
        uk: 'Останнє розморожування: електроенергія',
        'zh-cn': '上次除霜：耗电量',
    },
    countToday: {
        en: 'Defrost cycles today',
        de: 'Abtauphasen heute',
        ru: 'Циклов оттаивания сегодня',
        pt: 'Ciclos de descongelação hoje',
        nl: 'Ontdooicycli vandaag',
        fr: 'Cycles de dégivrage aujourd’hui',
        it: 'Cicli di sbrinamento oggi',
        es: 'Ciclos de descongelación hoy',
        pl: 'Cykle odszraniania dzisiaj',
        uk: 'Циклів розморожування сьогодні',
        'zh-cn': '今日除霜次数',
    },
    countYesterday: {
        en: 'Defrost cycles yesterday',
        de: 'Abtauphasen gestern',
        ru: 'Циклов оттаивания вчера',
        pt: 'Ciclos de descongelação ontem',
        nl: 'Ontdooicycli gisteren',
        fr: 'Cycles de dégivrage hier',
        it: 'Cicli di sbrinamento ieri',
        es: 'Ciclos de descongelación ayer',
        pl: 'Cykle odszraniania wczoraj',
        uk: 'Циклів розморожування вчора',
        'zh-cn': '昨日除霜次数',
    },
    durationToday: {
        en: 'Defrost time today',
        de: 'Abtauzeit heute',
        ru: 'Время оттаивания сегодня',
        pt: 'Tempo de descongelação hoje',
        nl: 'Ontdooitijd vandaag',
        fr: 'Durée de dégivrage aujourd’hui',
        it: 'Tempo di sbrinamento oggi',
        es: 'Tiempo de descongelación hoy',
        pl: 'Czas odszraniania dzisiaj',
        uk: 'Час розморожування сьогодні',
        'zh-cn': '今日除霜时长',
    },
    durationYesterday: {
        en: 'Defrost time yesterday',
        de: 'Abtauzeit gestern',
        ru: 'Время оттаивания вчера',
        pt: 'Tempo de descongelação ontem',
        nl: 'Ontdooitijd gisteren',
        fr: 'Durée de dégivrage hier',
        it: 'Tempo di sbrinamento ieri',
        es: 'Tiempo de descongelación ayer',
        pl: 'Czas odszraniania wczoraj',
        uk: 'Час розморожування вчора',
        'zh-cn': '昨日除霜时长',
    },
    source: {
        en: 'Defrost detection (firmware or estimated)',
        de: 'Abtau-Erkennung (Firmware oder geschätzt)',
        ru: 'Определение оттаивания (прошивка или оценка)',
        pt: 'Deteção da descongelação (firmware ou estimada)',
        nl: 'Ontdooidetectie (firmware of geschat)',
        fr: 'Détection du dégivrage (micrologiciel ou estimée)',
        it: 'Rilevamento sbrinamento (firmware o stimato)',
        es: 'Detección de descongelación (firmware o estimada)',
        pl: 'Wykrywanie odszraniania (oprogramowanie lub szacunek)',
        uk: 'Визначення розморожування (прошивка або оцінка)',
        'zh-cn': '除霜识别（固件或估算）',
    },
    listJson: {
        en: 'Last defrost cycles (JSON)',
        de: 'Letzte Abtauphasen (JSON)',
        ru: 'Последние циклы оттаивания (JSON)',
        pt: 'Últimos ciclos de descongelação (JSON)',
        nl: 'Laatste ontdooicycli (JSON)',
        fr: 'Derniers cycles de dégivrage (JSON)',
        it: 'Ultimi cicli di sbrinamento (JSON)',
        es: 'Últimos ciclos de descongelación (JSON)',
        pl: 'Ostatnie cykle odszraniania (JSON)',
        uk: 'Останні цикли розморожування (JSON)',
        'zh-cn': '最近的除霜记录（JSON）',
    },
};

/** Datenpunkte unter <Basis>.defrost. */
const FELDER = [
    { id: 'active', type: 'boolean', role: 'indicator' },
    { id: 'lastStart', type: 'number', role: 'date' },
    { id: 'lastDuration', type: 'number', role: 'value', unit: 'min' },
    { id: 'lastOutsideTemperature', type: 'number', role: 'value.temperature', unit: '°C' },
    { id: 'lastInterval', type: 'number', role: 'value', unit: 'min' },
    { id: 'lastEnergy', type: 'number', role: 'value.energy', unit: 'kWh' },
    { id: 'countToday', type: 'number', role: 'value' },
    { id: 'countYesterday', type: 'number', role: 'value' },
    { id: 'durationToday', type: 'number', role: 'value', unit: 'min' },
    { id: 'durationYesterday', type: 'number', role: 'value', unit: 'min' },
    { id: 'source', type: 'string', role: 'text' },
    { id: 'listJson', type: 'string', role: 'json' },
];

/** Laufzeit am Adapter. */
class Abtauen {
    /**
     * @param {object} adapter  Adapter (geraete, verbund, extendObject, getObjectAsync, wertSchreiben, log)
     */
    constructor(adapter) {
        this.adapter = adapter;
        /** Basis (Geraete-ID bzw. outdoorUnits.<Kennung>) -> {z, glieder: Map, angelegt, geaendert} */
        this.stand = new Map();
        /** Geraet -> Firmware-Aussage {action, antifreeze} */
        this.firmware = new Map();
    }

    /**
     * Wozu zaehlt ein Geraet: zum eigenen Zweig oder zu dem seines Aussengeraets.
     *
     * @param {string} id  Geraete-ID
     * @returns {string} Basis der Objekt-IDs
     */
    basisVon(id) {
        const v = this.adapter.verbund;
        const kennung = v && typeof v.aussengeraetVon === 'function' ? v.aussengeraetVon(id) : null;
        return kennung ? `outdoorUnits.${kennung}` : id;
    }

    /**
     * Zustand einer Basis, beim ersten Mal aus dem Kanalobjekt geladen.
     *
     * @param {string} basis  Basis
     * @returns {Promise<object>} Eintrag
     */
    async laden(basis) {
        let s = this.stand.get(basis);
        if (s) {
            if (s.bereit) {
                await s.bereit;
            }
            return s;
        }
        s = { z: neuerZustand(), glieder: new Map(), angelegt: false, geaendert: false, bereit: null };
        // sofort eintragen: eine zweite Meldung waehrend des Lesens beginnt keinen zweiten Zustand
        this.stand.set(basis, s);
        s.bereit = (async () => {
            try {
                const o = await this.adapter.getObjectAsync(`${basis}.${KANAL}`);
                const alt = o && o.native && o.native.abtauen;
                if (alt && typeof alt === 'object') {
                    Object.assign(s.z, {
                        letztesEnde: istZahl(alt.letztesEnde) ? alt.letztesEnde : null,
                        tag: typeof alt.tag === 'string' ? alt.tag : null,
                        heute: istZahl(alt.heute) ? alt.heute : 0,
                        gestern: istZahl(alt.gestern) ? alt.gestern : 0,
                        minHeute: istZahl(alt.minHeute) ? alt.minHeute : 0,
                        minGestern: istZahl(alt.minGestern) ? alt.minGestern : 0,
                        liste: Array.isArray(alt.liste) ? alt.liste.slice(-LISTE) : [],
                    });
                }
            } catch (e) {
                this.adapter.log.debug(`Defrost state of ${basis} not loaded: ${e.message}`);
            }
            s.bereit = null;
        })();
        await s.bereit;
        return s;
    }

    /**
     * Kanal und Datenpunkte anlegen (einmal je Lauf).
     *
     * @param {string} basis  Basis
     * @param {object} s  Eintrag
     * @returns {Promise<boolean>} true, wenn die Objekte da sind
     */
    async anlegen(basis, s) {
        if (s.angelegt) {
            return true;
        }
        const a = this.adapter;
        // Aussengeraet: sein Kanal entsteht im Takt des Verbunds - erst danach darunter anlegen
        if (basis.startsWith('outdoorUnits.') && !(await a.getObjectAsync(basis))) {
            return false;
        }
        await a.extendObject(`${basis}.${KANAL}`, {
            type: 'channel',
            common: { name: namen.vollerName(NAMEN.kanal) },
            native: {},
        });
        for (const f of FELDER) {
            const common = { name: NAMEN[f.id], type: f.type, role: f.role, read: true, write: false };
            if (f.unit) {
                common.unit = f.unit;
            }
            await a.extendObject(`${basis}.${KANAL}.${f.id}`, { type: 'state', common, native: {} });
        }
        s.angelegt = true;
        return true;
    }

    /**
     * Datenpunkte schreiben.
     *
     * @param {string} basis  Basis
     * @param {object} s  Eintrag
     * @param {object|null} phase  gerade abgeschlossene Phase (oder null)
     */
    async schreiben(basis, s, phase) {
        if (!(await this.anlegen(basis, s))) {
            return;
        }
        const a = this.adapter;
        const z = s.z;
        const p = `${basis}.${KANAL}`;
        await a.wertSchreiben(`${p}.active`, !!z.laeuft);
        await a.wertSchreiben(`${p}.countToday`, z.heute);
        await a.wertSchreiben(`${p}.countYesterday`, z.gestern);
        await a.wertSchreiben(`${p}.durationToday`, z.minHeute);
        await a.wertSchreiben(`${p}.durationYesterday`, z.minGestern);
        if (phase) {
            await a.wertSchreiben(`${p}.lastStart`, phase.start);
            await a.wertSchreiben(`${p}.lastDuration`, phase.durationMin);
            await a.wertSchreiben(`${p}.lastOutsideTemperature`, phase.outside);
            await a.wertSchreiben(`${p}.lastInterval`, phase.intervalMin);
            await a.wertSchreiben(`${p}.lastEnergy`, phase.kWh);
            await a.wertSchreiben(`${p}.source`, phase.source);
            await a.wertSchreiben(`${p}.listJson`, JSON.stringify(z.liste));
        }
    }

    /**
     * Zustand im Kanalobjekt sichern (uebersteht den Neustart).
     *
     * @param {string} basis  Basis
     * @param {object} s  Eintrag
     */
    async sichern(basis, s) {
        if (!s.angelegt) {
            return;
        }
        const z = s.z;
        s.geaendert = false;
        await this.adapter.extendObject(`${basis}.${KANAL}`, {
            native: {
                abtauen: {
                    letztesEnde: z.letztesEnde,
                    tag: z.tag,
                    heute: z.heute,
                    gestern: z.gestern,
                    minHeute: z.minHeute,
                    minGestern: z.minGestern,
                    liste: z.liste,
                },
            },
        });
    }

    /**
     * Ergebnis eines Schritts uebernehmen: schreiben, sichern, einmal ins Log (debug).
     *
     * @param {string} basis  Basis
     * @param {object} s  Eintrag
     * @param {object} r  Ergebnis von melden()/takt()
     * @param {string} name  Anzeigename fuers Log
     */
    async uebernehmen(basis, s, r, name) {
        if (r.ereignis === 'ende') {
            const p = r.phase;
            this.adapter.log.debug(
                `${name}: defrost cycle finished - ${p.durationMin} min, outside ${p.outside ?? '?'} °C, ` +
                    `${p.kWh ?? '?'} kWh, ${p.source}.`,
            );
        }
        if (r.ereignis || r.tag || !s.angelegt) {
            await this.schreiben(basis, s, r.ereignis === 'ende' ? r.phase : null);
        }
        if (r.ereignis === 'ende' || r.tag) {
            await this.sichern(basis, s);
        }
    }

    /**
     * Eine Statusmeldung eines Moduls (aus dem Effizienzlauf, mit dessen Schaetzung).
     *
     * @param {string} id  Geraete-ID
     * @param {object} g  Geraet im Adapter (name)
     * @param {object} daten  gemeldete Felder
     * @param {object} e  Schaetzung
     * @param {boolean} e.geschaetzt  die Messwerte sehen nach Abtauen aus
     * @param {boolean} [e.kalt]  das Register liegt beim Heizen unter 0 °C, ist aber noch nicht als Abtauen erkannt
     * @param {number|null} [e.aussen]  Aussentemperatur
     * @param {number|null} [e.leistungW]  elektrische Leistung
     * @param {number} [jetzt]  Zeit in ms
     */
    async status(id, g, daten, e, jetzt = Date.now()) {
        const fw = this.firmware.get(id) || {};
        if (daten && 'action' in daten) {
            fw.action = daten.action === 'defrosting';
        }
        if (daten && 'antifreeze' in daten) {
            fw.antifreeze = daten.antifreeze === true;
        }
        if (daten && daten.power === false) {
            // ausgeschaltet: eine stehen gebliebene Firmware-Aussage gilt nicht weiter
            fw.action = false;
            fw.antifreeze = false;
        }
        this.firmware.set(id, fw);
        const firmware = fw.action === true || fw.antifreeze === true;
        const basis = this.basisVon(id);
        const s = await this.laden(basis);
        s.glieder.set(id, {
            abtauen: firmware || !!e.geschaetzt,
            firmware,
            kalt: !!e.kalt,
            w: istZahl(e.leistungW) ? e.leistungW : null,
            zeit: jetzt,
        });
        // Aussengeraet: taut ab, sobald eines seiner Innengeraete es zeigt; Leistung = Summe der frischen Werte
        const frisch = [...s.glieder.values()].filter(x => jetzt - x.zeit <= LUECKE_MS);
        const mitW = frisch.filter(x => x.w !== null);
        const r = melden(
            s.z,
            {
                abtauen: frisch.some(x => x.abtauen),
                kalt: frisch.some(x => x.kalt),
                quelle: frisch.some(x => x.abtauen && x.firmware) ? 'firmware' : 'estimated',
                aussen: istZahl(e.aussen) ? e.aussen : null,
                leistungW: mitW.length ? mitW.reduce((a, x) => a + x.w, 0) : null,
            },
            jetzt,
        );
        await this.uebernehmen(basis, s, r, (g && g.name) || id);
    }

    /** Zeittakt (alle 30 s): Ende ohne weitere Meldung, Tageswechsel. */
    async takt() {
        const jetzt = Date.now();
        for (const [basis, s] of [...this.stand]) {
            if (!basis.startsWith('outdoorUnits.') && !this.adapter.geraete.has(basis)) {
                this.stand.delete(basis); // Geraet geloescht oder umbenannt: nichts wiederbeleben
                continue;
            }
            if (s.bereit) {
                continue;
            }
            const r = takt(s.z, jetzt);
            if (r.ereignis || r.tag) {
                await this.uebernehmen(basis, s, r, basis);
            }
        }
    }

    /**
     * Ein Objekt wurde geloescht: liegt es im Abtau-Zweig (oder darueber), beim naechsten Schreiben neu anlegen.
     *
     * @param {string} id  Objekt-ID ohne Namensraum
     */
    geloescht(id) {
        for (const [basis, s] of this.stand) {
            const kanal = `${basis}.${KANAL}`;
            if (id === kanal || id.startsWith(`${kanal}.`) || kanal.startsWith(`${id}.`)) {
                s.angelegt = false;
            }
        }
    }

    /**
     * Nimmt ein Geraet aus dem Speicher (geloescht oder umbenannt).
     *
     * @param {string} id  Geraete-ID
     */
    vergessen(id) {
        this.firmware.delete(id);
        this.stand.delete(id);
        for (const s of this.stand.values()) {
            s.glieder.delete(id);
        }
    }
}

module.exports = {
    ENDE_RUHE_MS,
    MIN_SCHAETZUNG_MS,
    MAX_MS,
    STILLE_MS,
    LUECKE_MS,
    KALT_MAX_MS,
    LISTE,
    KANAL,
    NAMEN,
    FELDER,
    tagVon,
    neuerZustand,
    melden,
    takt,
    Abtauen,
};
