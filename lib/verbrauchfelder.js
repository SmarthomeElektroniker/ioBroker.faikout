'use strict';

/**
 * Objektdefinitionen des Verbrauchszweigs (<Geraet>.consumption.*). Eigene Datei, damit auch Werkzeuge ohne
 * js-controller sie lesen koennen (werkzeuge/datenpunkte.js erzeugt daraus die Datenpunktliste der Doku).
 */

/** Zaehler des Moduls -> Zweig unter consumption. `alt` ist die ID bis 0.0.13. */
const ZAEHLER = [
    // energy = Zaehler des Aussengeraets (Faikout-Firmware), bei Multisplit in jedem Modul derselbe (Issue #8)
    {
        feld: 'energy',
        zweig: 'total',
        alt: 'gesamt',
        name: { en: 'Outdoor unit (module meter)', de: 'Außengerät (Zähler des Moduls)' },
    },
    { feld: 'energyheat', zweig: 'heating', alt: 'heizen', name: { en: 'Heating', de: 'Heizen' } },
    { feld: 'energycool', zweig: 'cooling', alt: 'kuehlen', name: { en: 'Cooling', de: 'Kühlen' } },
];

/** Datenpunkte je Zaehlerzweig. `alt` ist die ID bis 0.0.13. */
const VERBRAUCH_FELDER = [
    { id: 'currentHour', alt: 'stunde', name: { en: 'Current hour', de: 'Laufende Stunde' } },
    { id: 'lastHour', alt: 'letzteStunde', name: { en: 'Last full hour', de: 'Letzte volle Stunde' } },
    { id: 'today', alt: 'heute', name: { en: 'Today', de: 'Heute' } },
    { id: 'yesterday', alt: 'gestern', name: { en: 'Yesterday', de: 'Gestern' } },
    { id: 'thisMonth', alt: 'dieserMonat', name: { en: 'This month', de: 'Dieser Monat' } },
    { id: 'lastMonth', alt: 'letzterMonat', name: { en: 'Last month', de: 'Letzter Monat' } },
];

/**
 * Verlaufsreihen als JSON. Sie tragen die Diagramme im VIS-Baustein und werden hier gefuehrt,
 * damit der Adapter ohne Fremdskript auskommt - andernfalls blieben Monats- und Jahresansicht
 * bei jedem leer, der nichts weiter einrichtet.
 */
const VERBRAUCH_REIHEN = [
    {
        id: 'hoursJson',
        alt: 'stundenJson',
        quelle: 'hours',
        name: { en: 'Last 48 hours (JSON)', de: 'Letzte 48 Stunden (JSON)' },
    },
    {
        id: 'daysJson',
        alt: 'tageJson',
        quelle: 'days',
        name: { en: 'Last 62 days (JSON)', de: 'Letzte 62 Tage (JSON)' },
    },
    {
        id: 'monthsJson',
        alt: 'monateJson',
        quelle: 'months',
        name: { en: 'Last 24 months (JSON)', de: 'Letzte 24 Monate (JSON)' },
    },
];

module.exports = { ZAEHLER, VERBRAUCH_FELDER, VERBRAUCH_REIHEN };
