'use strict';

/*
 * Die Datenpunktliste der Doku (docs/en/datapoints.md, docs/de/datenpunkte.md) wird aus den Objektdefinitionen
 * erzeugt. Dieser Test haelt sie aktuell: Aendert sich ein Datenpunkt, schlaegt er fehl, bis
 * `node werkzeuge/datenpunkte.js` gelaufen ist.
 */

const fs = require('node:fs');
const path = require('node:path');
const { expect } = require('chai');
const liste = require('../werkzeuge/datenpunkte');
const felder = require('../lib/fields');
const regel = require('../lib/regel');
const abtauen = require('../lib/abtauen');
const waechter = require('../lib/waechter');

const WURZEL = path.join(__dirname, '..');
const lies = datei => fs.readFileSync(path.join(WURZEL, datei), 'utf8').replace(/\r\n/g, '\n');

describe('Doku: Datenpunktliste', () => {
    for (const [l, datei] of Object.entries(liste.DATEIEN)) {
        it(`${datei} entspricht den Objektdefinitionen (sonst: node werkzeuge/datenpunkte.js)`, () => {
            expect(lies(datei)).to.equal(liste.erzeugen(l));
        });
    }

    it('vollständig: jedes Feld der Feldkunde, jeder Datenpunkt der Regelung, des Abtau-Logs und der Wächter steht drin', () => {
        const text = lies(liste.DATEIEN.en);
        for (const [feld, d] of Object.entries(felder.FELDER)) {
            expect(text, feld).to.contain(`\`<device>.${d.kanal}.${felder.objektId(feld)}\``);
        }
        for (const feld of Object.keys(regel.DATENPUNKTE)) {
            expect(text, feld).to.contain(`\`<device>.regulation.demand.${feld}\``);
        }
        for (const feld of Object.keys(regel.DATENPUNKTE_REGEL)) {
            expect(text, feld).to.contain(`\`<device>.regulation.${feld}\``);
        }
        for (const f of abtauen.FELDER) {
            expect(text).to.contain(`\`<device>.defrost.${f.id}\``).and.to.contain(`\`outdoorUnits.<unit>.defrost.${f.id}\``);
        }
        for (const f of waechter.FELDER) {
            expect(text).to.contain(`\`<device>.guard.${f.id}\``);
        }
    });

    it('jede Zeile hat Bedeutung, Typ und Zugriff; schreibbar ist genau, was die Definition schreibbar nennt', () => {
        for (const l of ['en', 'de']) {
            const alle = Object.values(liste.zeilen(l)).flat();
            expect(alle.length).to.be.greaterThan(200);
            for (const z of alle) {
                expect(z.name, `${l} ${z.id}`).to.be.a('string').and.not.empty;
                expect(['boolean', 'number', 'string'], z.id).to.include(z.type);
            }
            expect(new Set(alle.map(z => z.id)).size, 'keine doppelten IDs').to.equal(alle.length);
        }
        const en = Object.values(liste.zeilen('en')).flat();
        const rw = id => en.find(z => z.id === id).schreibbar;
        expect(rw('<device>.control.power')).to.equal(true);
        expect(rw('<device>.status.temp')).to.equal(false);
        expect(rw('<device>.regulation.schedule.weekJson')).to.equal(true);
        expect(rw('<device>.guard.cold')).to.equal(false);
    });

    it('README und beide Anleitungen verlinken die Liste', () => {
        expect(lies('README.md')).to.contain('docs/en/datapoints.md').and.to.contain('docs/de/datenpunkte.md');
        expect(lies('docs/en/README.md')).to.contain('datapoints.md');
        expect(lies('docs/de/README.md')).to.contain('datenpunkte.md');
    });
});
