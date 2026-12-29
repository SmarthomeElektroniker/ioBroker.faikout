'use strict';

/**
 * Erzeugt die Datenpunktliste der Doku (docs/en/datapoints.md, docs/de/datenpunkte.md) aus den Objektdefinitionen
 * des Adapters - damit sie nicht veraltet. Der Test test/datenpunktliste.js vergleicht die Dateien mit dem, was
 * dieses Werkzeug liefert; nach einer Aenderung an den Datenpunkten:  node werkzeuge/datenpunkte.js
 */

const fs = require('node:fs');
const path = require('node:path');
const felder = require('../lib/fields');
const regel = require('../lib/regel');
const effizienz = require('../lib/effizienz');
const effizienzTexte = require('../lib/effizienz/texte');
const verbund = require('../lib/verbundlauf');
const abtauen = require('../lib/abtauen');
const waechter = require('../lib/waechter');
const verbrauchFelder = require('../lib/verbrauchfelder');
const io = require('../io-package.json');

const WURZEL = path.join(__dirname, '..');
const DATEIEN = { en: 'docs/en/datapoints.md', de: 'docs/de/datenpunkte.md' };

const T = {
    titel: { en: 'Data points', de: 'Datenpunkte' },
    einleitung: {
        en:
            'All data points the adapter can create. `<device>` is the name of the module (as it reports to the broker), ' +
            '`<unit>` the identifier of an outdoor unit from the tab “Multi split”. Access: R = read only, RW = writable. ' +
            'A data point only exists once the condition in “Present when” is met; nothing is created for values a module ' +
            'never reports. This list is generated from the object definitions of the adapter ' +
            '(`node werkzeuge/datenpunkte.js`) and checked by a test.',
        de:
            'Alle Datenpunkte, die der Adapter anlegen kann. `<Gerät>` ist der Name des Moduls (so meldet es sich am ' +
            'Broker), `<Anlage>` die Kennung eines Außengeräts aus dem Reiter „Multisplit“. Zugriff: R = nur lesbar, ' +
            'RW = schreibbar. Einen Datenpunkt gibt es erst, wenn die Bedingung unter „Vorhanden, wenn“ erfüllt ist; ' +
            'für Werte, die ein Modul nie meldet, wird nichts angelegt. Die Liste wird aus den Objektdefinitionen des ' +
            'Adapters erzeugt (`node werkzeuge/datenpunkte.js`) und von einem Test abgeglichen.',
    },
    spalten: {
        en: ['Data point', 'Meaning', 'Type', 'Unit', 'Access'],
        de: ['Datenpunkt', 'Bedeutung', 'Typ', 'Einheit', 'Zugriff'],
    },
    wann: { en: 'Present when', de: 'Vorhanden, wenn' },
    geraet: { en: '<device>', de: '<Gerät>' },
    anlage: { en: '<unit>', de: '<Anlage>' },
};

/** Abschnitte: Titel und "vorhanden, wenn". */
const ABSCHNITTE = {
    instanz: {
        titel: { en: 'Instance', de: 'Instanz' },
        wann: { en: 'always', de: 'immer' },
    },
    control: {
        titel: { en: 'Operation (`control`)', de: 'Bedienung (`control`)' },
        wann: {
            en: 'the module reports this value at least once. Which ones a unit has depends on the model and on the module settings (“no…” switches). The number twins (`…Num`) exist together with their text data point.',
            de: 'das Modul den Wert mindestens einmal meldet. Welche eine Anlage hat, hängt vom Modell und von den Moduleinstellungen ab („no…“-Schalter). Die Zahl-Zwillinge (`…Num`) gibt es zusammen mit ihrem Text-Datenpunkt.',
        },
    },
    status: {
        titel: { en: 'Measured values (`status`)', de: 'Messwerte (`status`)' },
        wann: {
            en: 'the module reports this value at least once. `comp` and `fanfreq` are in Hz by default and in rpm with the module settings `ha.comprpm` / `ha.fanrpm`; the unit is set when the state is created and stays, values in the other unit are converted. Newer firmware reports `compfreq` instead of `comp`; the adapter then keeps `comp` up to date from it (in Hz on new devices).',
            de: 'das Modul den Wert mindestens einmal meldet. `comp` und `fanfreq` kommen ab Werk in Hz, mit den Moduleinstellungen `ha.comprpm` / `ha.fanrpm` in 1/min; die Einheit wird beim Anlegen festgelegt und bleibt, Werte in der anderen Einheit werden umgerechnet. Neuere Firmware meldet `compfreq` statt `comp`; der Adapter führt `comp` dann daraus weiter (bei neuen Geräten in Hz).',
        },
    },
    info: {
        titel: { en: 'Module (`info`)', de: 'Modul (`info`)' },
        wann: {
            en: 'the module reports this value at least once. `unreachable` and `acUnreachable` exist as soon as `up` or `online` exist.',
            de: 'das Modul den Wert mindestens einmal meldet. `unreachable` und `acUnreachable` gibt es, sobald es `up` bzw. `online` gibt.',
        },
    },
    consumption: {
        titel: { en: 'Consumption (`consumption`)', de: 'Verbrauch (`consumption`)' },
        wann: {
            en: 'the module reports the matching energy meter (`energy`, `energyheat`, `energycool`).',
            de: 'das Modul den zugehörigen Energiezähler meldet (`energy`, `energyheat`, `energycool`).',
        },
    },
    efficiency: {
        titel: { en: 'Efficiency (`efficiency`)', de: 'Effizienz (`efficiency`)' },
        wann: {
            en: 'the module reports the values needed for the estimate (`liquid`, room temperature, fan). If they are missing, only `quality` and `missing` exist. `heatPrice` needs an electricity price in the settings.',
            de: 'das Modul die für die Schätzung nötigen Werte meldet (`liquid`, Raumtemperatur, Lüfter). Fehlen sie, gibt es nur `quality` und `missing`. `heatPrice` braucht einen Strompreis in den Einstellungen.',
        },
    },
    defrost: {
        titel: { en: 'Defrost log (`defrost`)', de: 'Abtauphasen (`defrost`)' },
        wann: {
            en: 'the module reports measured values. For indoor units assigned to an outdoor unit (tab “Multi split”) the data points are under `outdoorUnits.<unit>.defrost` instead, once per outdoor unit.',
            de: 'das Modul Messwerte meldet. Bei Innengeräten, die einem Außengerät zugeordnet sind (Reiter „Multisplit“), stehen die Datenpunkte stattdessen unter `outdoorUnits.<Anlage>.defrost`, einmal je Außengerät.',
        },
    },
    guard: {
        titel: { en: 'Cold and heat guard (`guard`)', de: 'Kälte- und Hitzewächter (`guard`)' },
        wann: {
            en: 'the guards are enabled (tab “Guards”) and a row with cold or heat guard exists for this air conditioner.',
            de: 'die Wächter eingeschaltet sind (Reiter „Wächter“) und es für diese Klimaanlage eine Zeile mit Kälte- oder Hitzewächter gibt.',
        },
    },
    regulation: {
        titel: { en: 'Climate control (`regulation`)', de: 'Regelung (`regulation`)' },
        wann: {
            en: 'the module has reported once (created for every device; the control itself stays off until it is enabled).',
            de: 'das Modul sich einmal gemeldet hat (für jedes Gerät angelegt; die Regelung selbst bleibt aus, bis sie eingeschaltet wird).',
        },
    },
    outdoorUnits: {
        titel: { en: 'Outdoor units (`outdoorUnits`)', de: 'Außengeräte (`outdoorUnits`)' },
        wann: {
            en: 'an outdoor unit with its indoor units is confirmed in the tab “Multi split”.',
            de: 'im Reiter „Multisplit“ ein Außengerät mit seinen Innengeräten bestätigt ist.',
        },
    },
};

const name = (n, l) => (typeof n === 'string' ? n : (n && (n[l] || n.en)) || '');
const zelle = t => String(t).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/**
 * Zeilen aller Abschnitte.
 *
 * @param {'en'|'de'} l  Sprache
 * @returns {Record<string, Array<{id: string, name: string, type: string, unit: string, schreibbar: boolean}>>} Zeilen je Abschnitt
 */
function zeilen(l) {
    const g = T.geraet[l];
    const r = Object.fromEntries(Object.keys(ABSCHNITTE).map(k => [k, []]));
    const dazu = (abschnitt, id, n, type, unit, schreibbar) =>
        r[abschnitt].push({ id, name: name(n, l), type, unit: unit || '', schreibbar: !!schreibbar });

    for (const o of io.instanceObjects.filter(x => x.type === 'state')) {
        dazu('instanz', o._id, o.common.name, o.common.type, o.common.unit, o.common.write);
    }
    dazu(
        'instanz',
        'surplus.enabled',
        { en: 'Solar surplus: enabled for all devices', de: 'Solarüberschuss: für alle Geräte freigegeben' },
        'boolean',
        '',
        true,
    );
    dazu(
        'instanz',
        'info.outdoorUnitsObservation',
        {
            en: 'Observation for the multi split suggestion (JSON)',
            de: 'Beobachtung für den Multisplit-Vorschlag (JSON)',
        },
        'string',
        '',
        false,
    );

    for (const [feld, d] of Object.entries(felder.FELDER)) {
        dazu(d.kanal, `${g}.${d.kanal}.${felder.objektId(feld)}`, d.name, d.type, d.unit, d.w);
    }

    // legt die Regelung an (lib/regel/index.js objekteAnlegen)
    dazu(
        'info',
        `${g}.info.demandCapable`,
        { en: 'Demand control supported', de: 'Leistungsgrenze möglich' },
        'string',
        '',
        false,
    );

    const { ZAEHLER, VERBRAUCH_FELDER, VERBRAUCH_REIHEN } = verbrauchFelder;
    for (const z of ZAEHLER) {
        for (const f of VERBRAUCH_FELDER) {
            dazu(
                'consumption',
                `${g}.consumption.${z.zweig}.${f.id}`,
                { en: `${z.name.en}: ${f.name.en}`, de: `${z.name.de}: ${f.name.de}` },
                'number',
                'kWh',
                false,
            );
        }
        for (const f of VERBRAUCH_REIHEN) {
            dazu(
                'consumption',
                `${g}.consumption.${z.zweig}.${f.id}`,
                { en: `${z.name.en}: ${f.name.en}`, de: `${z.name.de}: ${f.name.de}` },
                'string',
                '',
                false,
            );
        }
    }

    const en = effizienzTexte.NAMEN;
    for (const f of effizienz.FELDER) {
        dazu('efficiency', `${g}.${effizienz.KANAL}.${f.id}`, en[f.id], f.type, f.unit, false);
    }
    for (const [zweig, kanal] of [
        ['heat', 'kanalWaerme'],
        ['cold', 'kanalKaelte'],
    ]) {
        for (const f of effizienz.MENGEN_FELDER) {
            dazu(
                'efficiency',
                `${g}.${effizienz.KANAL}.${zweig}.${f}`,
                { en: `${en[kanal].en}: ${en[f].en}`, de: `${en[kanal].de}: ${en[f].de}` },
                'number',
                'kWh',
                false,
            );
        }
    }
    dazu('efficiency', `${g}.${effizienz.KANAL}.heatPrice`, en.heatPrice, 'number', '€/kWh', false);

    for (const f of abtauen.FELDER) {
        dazu('defrost', `${g}.${abtauen.KANAL}.${f.id}`, abtauen.NAMEN[f.id], f.type, f.unit, false);
    }
    for (const f of waechter.FELDER) {
        dazu('guard', `${g}.${waechter.KANAL}.${f.id}`, waechter.NAMEN[f.id], f.type, f.unit, false);
    }

    for (const [feld, d] of Object.entries(regel.DATENPUNKTE)) {
        dazu('regulation', `${g}.${regel.ZWEIG}.${feld}`, d.name, d.type, d.unit, d.write);
    }
    for (const [feld, d] of Object.entries(regel.DATENPUNKTE_REGEL)) {
        dazu('regulation', `${g}.${regel.WURZEL}.${feld}`, d.name, d.type, d.unit, d.write);
    }
    r.regulation.sort((a, b) => a.id.localeCompare(b.id));

    const a = `${verbund.WURZEL}.${T.anlage[l]}`;
    for (const f of verbund.FELDER) {
        dazu('outdoorUnits', `${a}.${f.id}`, verbund.NAMEN[f.id], f.type, f.unit, false);
    }
    for (const [feld, d] of Object.entries(regel.GRUPPEN_DP)) {
        dazu('outdoorUnits', `${a}.${feld}`, d.name, d.type, d.unit, d.write);
    }
    for (const f of abtauen.FELDER) {
        dazu('outdoorUnits', `${a}.${abtauen.KANAL}.${f.id}`, abtauen.NAMEN[f.id], f.type, f.unit, false);
    }
    return r;
}

/**
 * Die ganze Seite als Markdown.
 *
 * @param {'en'|'de'} l  Sprache
 * @returns {string} Markdown
 */
function erzeugen(l) {
    const alle = zeilen(l);
    const aus = [`# ${T.titel[l]}`, '', T.einleitung[l], ''];
    for (const [k, a] of Object.entries(ABSCHNITTE)) {
        aus.push(`## ${a.titel[l]}`, '', `${T.wann[l]}: ${a.wann[l]}`, '');
        aus.push(`| ${T.spalten[l].join(' | ')} |`, '| --- | --- | --- | --- | --- |');
        for (const z of alle[k]) {
            aus.push(
                `| \`${zelle(z.id)}\` | ${zelle(z.name)} | ${z.type} | ${zelle(z.unit)} | ${z.schreibbar ? 'RW' : 'R'} |`,
            );
        }
        aus.push('');
    }
    return `${aus.join('\n').trimEnd()}\n`;
}

if (require.main === module) {
    for (const [l, datei] of Object.entries(DATEIEN)) {
        fs.writeFileSync(path.join(WURZEL, datei), erzeugen(l));
        console.log(`${datei} written`);
    }
}

module.exports = { DATEIEN, ABSCHNITTE, zeilen, erzeugen };
