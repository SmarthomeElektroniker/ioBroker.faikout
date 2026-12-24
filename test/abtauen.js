'use strict';

/*
 * Abtauphasen aufzeichnen (lib/abtauen.js): Kern ohne ioBroker und der Adapterteil an einer Attrappe.
 */

const { expect } = require('chai');
const ab = require('../lib/abtauen');
const namen = require('../lib/namen');

const SPRACHEN = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];
const MIN = 60000;
// Ortszeit 10:00 an einem Wintertag
const T0 = new Date(2026, 11, 22, 10, 0, 0).getTime();

describe('Abtauphasen: Kern', () => {
    const an = (w = 600, extra = {}) => ({ abtauen: true, quelle: 'estimated', aussen: 2.4, leistungW: w, ...extra });
    const aus = (w = 900) => ({ abtauen: false, aussen: 2.0, leistungW: w });

    it('eine Phase: Beginn, Dauer, Außentemperatur vom Beginn, Strom aus der gemeldeten Leistung', () => {
        const z = ab.neuerZustand();
        expect(ab.melden(z, aus(), T0).ereignis).to.equal(null);
        expect(ab.melden(z, an(600), T0 + 1 * MIN).ereignis).to.equal('beginn');
        ab.melden(z, an(1200, { aussen: 9 }), T0 + 3 * MIN); // 2 min mit 600 W
        ab.melden(z, an(1200), T0 + 5 * MIN); // 2 min mit 1200 W
        expect(ab.melden(z, aus(), T0 + 6 * MIN).ereignis).to.equal(null); // 1 min mit 1200 W, Ende-Kandidat
        const r = ab.melden(z, aus(), T0 + 6 * MIN + ab.ENDE_RUHE_MS);
        expect(r.ereignis).to.equal('ende');
        expect(r.phase).to.deep.include({
            start: T0 + 1 * MIN,
            end: T0 + 6 * MIN,
            durationMin: 5,
            outside: 2.4,
            intervalMin: null,
            source: 'estimated',
        });
        // 600 W * 2 min + 1200 W * 3 min = 20 Wh + 60 Wh
        expect(r.phase.kWh).to.equal(0.08);
        expect(z.heute).to.equal(1);
        expect(z.minHeute).to.equal(5);
        expect(z.liste).to.have.length(1);
        expect(z.laeuft).to.equal(null);
    });

    it('kurze Unterbrechung (Ventil schaltet um) teilt die Phase nicht; der Takt beendet sie ohne weitere Meldung', () => {
        const z = ab.neuerZustand();
        ab.melden(z, an(), T0);
        ab.melden(z, aus(), T0 + 2 * MIN);
        expect(ab.melden(z, an(), T0 + 2 * MIN + 30000).ereignis).to.equal(null);
        expect(z.laeuft.endeKandidat).to.equal(null);
        ab.melden(z, aus(), T0 + 4 * MIN);
        expect(ab.takt(z, T0 + 4 * MIN + 30000).ereignis).to.equal(null);
        const r = ab.takt(z, T0 + 4 * MIN + ab.ENDE_RUHE_MS);
        expect(r.ereignis).to.equal('ende');
        expect(r.phase.durationMin).to.equal(4);
        expect(z.heute).to.equal(1);
    });

    it('Abstand: Heizzeit vom Ende der vorigen bis zum Beginn dieser Phase', () => {
        const z = ab.neuerZustand();
        ab.melden(z, an(), T0);
        ab.melden(z, aus(), T0 + 5 * MIN);
        ab.takt(z, T0 + 7 * MIN);
        ab.melden(z, an(), T0 + 50 * MIN);
        ab.melden(z, aus(), T0 + 56 * MIN);
        const r = ab.takt(z, T0 + 58 * MIN);
        expect(r.phase.intervalMin).to.equal(45);
        expect(z.heute).to.equal(2);
        expect(z.minHeute).to.equal(11);
    });

    it('Schätzung: kürzer als 60 s wird verworfen, eine Firmware-Meldung zählt immer', () => {
        const z = ab.neuerZustand();
        ab.melden(z, an(), T0);
        ab.melden(z, aus(), T0 + 30000);
        expect(ab.takt(z, T0 + 30000 + ab.ENDE_RUHE_MS).ereignis).to.equal('verworfen');
        expect(z.heute).to.equal(0);
        expect(z.liste).to.have.length(0);
        ab.melden(z, an(500, { quelle: 'firmware' }), T0 + 10 * MIN);
        ab.melden(z, aus(), T0 + 10 * MIN + 30000);
        const r = ab.takt(z, T0 + 10 * MIN + 30000 + ab.ENDE_RUHE_MS);
        expect(r.ereignis).to.equal('ende');
        expect(r.phase.source).to.equal('firmware');
    });

    it('Schätzung: der Beginn gilt rückwirkend ab dem Unterschreiten von 0 °C (kalt), samt Strom und Außentemperatur', () => {
        const z = ab.neuerZustand();
        ab.melden(z, { ...aus(1200), kalt: true }, T0);
        ab.melden(z, { ...aus(1200), kalt: true }, T0 + 30000);
        expect(ab.melden(z, an(1200, { aussen: 7 }), T0 + MIN).ereignis).to.equal('beginn');
        ab.melden(z, aus(), T0 + 5 * MIN);
        const r = ab.takt(z, T0 + 7 * MIN);
        expect(r.phase).to.deep.include({ start: T0, durationMin: 5, outside: 2, kWh: 0.1 });
    });

    it('nur kurz unter 0 °C, ohne Abtauen: keine Phase, und der alte Beginn zählt später nicht mit', () => {
        const z = ab.neuerZustand();
        ab.melden(z, { ...aus(), kalt: true }, T0);
        expect(ab.melden(z, aus(), T0 + MIN).ereignis).to.equal(null);
        expect(z.kalt).to.equal(null);
        ab.melden(z, an(), T0 + 5 * MIN);
        expect(z.laeuft.start).to.equal(T0 + 5 * MIN);
        // liegt das Unterschreiten zu lange zurück, beginnt die Phase jetzt
        const y = ab.neuerZustand();
        ab.melden(y, { ...aus(), kalt: true }, T0);
        ab.melden(y, an(), T0 + ab.KALT_MAX_MS + 1);
        expect(y.laeuft.start).to.equal(T0 + ab.KALT_MAX_MS + 1);
    });

    it('Höchstdauer 30 min: abgeschlossen und gekennzeichnet; erst nach einer Entwarnung beginnt eine neue', () => {
        const z = ab.neuerZustand();
        ab.melden(z, an(), T0);
        let r;
        for (let m = 1; m <= 30; m++) {
            r = ab.melden(z, an(), T0 + m * MIN);
        }
        expect(r.ereignis).to.equal('ende');
        expect(r.phase.cut).to.equal(true);
        expect(r.phase.durationMin).to.equal(30);
        expect(ab.melden(z, an(), T0 + 31 * MIN).ereignis).to.equal(null);
        expect(z.laeuft).to.equal(null);
        ab.melden(z, aus(), T0 + 32 * MIN);
        expect(ab.melden(z, an(), T0 + 33 * MIN).ereignis).to.equal('beginn');
    });

    it('Modul schweigt mitten in der Phase: Ende mit der letzten Abtaumeldung', () => {
        const z = ab.neuerZustand();
        ab.melden(z, an(), T0);
        ab.melden(z, an(), T0 + 3 * MIN);
        expect(ab.takt(z, T0 + 10 * MIN).ereignis).to.equal(null);
        const r = ab.takt(z, T0 + 3 * MIN + ab.STILLE_MS);
        expect(r.ereignis).to.equal('ende');
        expect(r.phase.end).to.equal(T0 + 3 * MIN);
        // Strom nur bis dorthin, Lücken höchstens 5 min
        expect(r.phase.kWh).to.equal(0.03);
    });

    it('ohne gemeldete Leistung bleibt der Strom leer (null), nicht 0', () => {
        const z = ab.neuerZustand();
        ab.melden(z, an(null), T0);
        ab.melden(z, aus(null), T0 + 4 * MIN);
        expect(ab.takt(z, T0 + 6 * MIN).phase.kWh).to.equal(null);
    });

    it('Tageswechsel: heute wird gestern; nach einer Lücke von mehr als einem Tag ist gestern 0', () => {
        const z = ab.neuerZustand();
        ab.melden(z, an(), T0);
        ab.melden(z, aus(), T0 + 5 * MIN);
        ab.takt(z, T0 + 7 * MIN);
        const morgen = new Date(2026, 11, 23, 0, 0, 30).getTime();
        const r = ab.takt(z, morgen);
        expect(r.tag).to.equal(true);
        expect([z.heute, z.gestern, z.minHeute, z.minGestern]).to.deep.equal([0, 1, 0, 5]);
        ab.takt(z, new Date(2026, 11, 26, 8, 0, 0).getTime());
        expect([z.heute, z.gestern]).to.deep.equal([0, 0]);
    });

    it('die Liste behält die letzten 50 Phasen', () => {
        const z = ab.neuerZustand();
        for (let i = 0; i < 60; i++) {
            const t = T0 + i * 20 * MIN;
            ab.melden(z, an(), t);
            ab.melden(z, aus(), t + 3 * MIN);
            ab.takt(z, t + 5 * MIN);
        }
        expect(z.liste).to.have.length(ab.LISTE);
        expect(z.liste[z.liste.length - 1].start).to.equal(T0 + 59 * 20 * MIN);
    });
});

describe('Abtauphasen: Datenpunkte', () => {
    it('Namen in allen elf Sprachen, gültige Rollen, nur lesbar, keine Warnung', () => {
        for (const f of [{ id: 'kanal' }, ...ab.FELDER]) {
            const n = f.id === 'kanal' ? namen.vollerName(ab.NAMEN.kanal) : ab.NAMEN[f.id];
            for (const l of SPRACHEN) {
                expect(n[l], `${f.id} ${l}`).to.be.a('string').and.not.empty;
            }
        }
        const rollen = ['indicator', 'date', 'value', 'value.temperature', 'value.energy', 'text', 'json'];
        for (const f of ab.FELDER) {
            expect(rollen, f.id).to.include(f.role);
        }
        // Vorgabe des Nutzers: in dieser Version keine Warnung zu häufigem Abtauen
        expect(ab.FELDER.map(f => f.id).join(' ')).to.not.match(/warn|alarm/i);
    });
});

describe('Abtauphasen: am Adapter', () => {
    const attrappe = (gruppen = {}) => {
        const a = {
            objekte: new Map(),
            werte: new Map(),
            geraete: new Map([
                ['Wohnen', { name: 'Wohnen' }],
                ['Schlafen', { name: 'Schlafen' }],
                ['Buero', { name: 'Buero' }],
            ]),
            verbund: { aussengeraetVon: id => gruppen[id] || null },
            log: { debug: () => {}, info: () => {}, warn: () => {} },
            getObjectAsync: async id => a.objekte.get(id) || null,
            extendObject: async (id, teil) => {
                const alt = a.objekte.get(id) || { common: {}, native: {} };
                a.objekte.set(id, {
                    ...alt,
                    ...teil,
                    common: { ...alt.common, ...(teil.common || {}) },
                    native: { ...alt.native, ...(teil.native || {}) },
                });
            },
            wertSchreiben: async (id, val) => a.werte.set(id, val),
        };
        return a;
    };
    const schaetzung = (geschaetzt, extra = {}) => ({ geschaetzt, aussen: 1.5, leistungW: 600, ...extra });

    it('Single-Split: Kanal <Gerät>.defrost entsteht mit der ersten Meldung, Zähler stehen auf 0', async () => {
        const a = attrappe();
        const x = new ab.Abtauen(a);
        await x.status('Wohnen', a.geraete.get('Wohnen'), { liquid: 30 }, schaetzung(false), T0);
        expect(a.objekte.get('Wohnen.defrost').type).to.equal('channel');
        for (const f of ab.FELDER) {
            const o = a.objekte.get(`Wohnen.defrost.${f.id}`);
            expect(o.common, f.id).to.include({ type: f.type, role: f.role, read: true, write: false });
        }
        expect(a.werte.get('Wohnen.defrost.active')).to.equal(false);
        expect(a.werte.get('Wohnen.defrost.countToday')).to.equal(0);
    });

    it('Firmware-Meldung (action defrosting bzw. antifreeze) geht vor; Phase wird geschrieben und gesichert', async () => {
        const a = attrappe();
        const x = new ab.Abtauen(a);
        const g = a.geraete.get('Wohnen');
        await x.status('Wohnen', g, { action: 'defrosting' }, schaetzung(false), T0);
        expect(a.werte.get('Wohnen.defrost.active')).to.equal(true);
        await x.status('Wohnen', g, { liquid: 5 }, schaetzung(true), T0 + 2 * MIN); // action unverändert: gilt weiter
        await x.status('Wohnen', g, { action: 'heating' }, schaetzung(false), T0 + 4 * MIN);
        await x.status('Wohnen', g, { liquid: 35 }, schaetzung(false), T0 + 6 * MIN);
        expect(a.werte.get('Wohnen.defrost.active')).to.equal(false);
        expect(a.werte.get('Wohnen.defrost.lastStart')).to.equal(T0);
        expect(a.werte.get('Wohnen.defrost.lastDuration')).to.equal(4);
        expect(a.werte.get('Wohnen.defrost.lastOutsideTemperature')).to.equal(1.5);
        expect(a.werte.get('Wohnen.defrost.lastEnergy')).to.equal(0.04);
        expect(a.werte.get('Wohnen.defrost.source')).to.equal('firmware');
        expect(a.werte.get('Wohnen.defrost.countToday')).to.equal(1);
        expect(JSON.parse(a.werte.get('Wohnen.defrost.listJson'))).to.have.length(1);
        // gesichert im Kanalobjekt, ein neuer Lauf zählt weiter
        expect(a.objekte.get('Wohnen.defrost').native.abtauen.heute).to.equal(1);
        const y = new ab.Abtauen(a);
        await y.status('Wohnen', g, { antifreeze: true }, schaetzung(false), T0 + 60 * MIN);
        await y.status('Wohnen', g, { antifreeze: false }, schaetzung(false), T0 + 63 * MIN);
        await y.status('Wohnen', g, { liquid: 35 }, schaetzung(false), T0 + 65 * MIN);
        expect(a.werte.get('Wohnen.defrost.countToday')).to.equal(2);
        expect(a.werte.get('Wohnen.defrost.lastInterval')).to.equal(56);
    });

    it('ausgeschaltete Anlage: eine stehen gebliebene Firmware-Aussage gilt nicht weiter', async () => {
        const a = attrappe();
        const x = new ab.Abtauen(a);
        const g = a.geraete.get('Wohnen');
        await x.status('Wohnen', g, { action: 'defrosting' }, schaetzung(false), T0);
        await x.status('Wohnen', g, { power: false }, schaetzung(false), T0 + 3 * MIN);
        await x.status('Wohnen', g, { liquid: 20 }, schaetzung(false), T0 + 5 * MIN);
        expect(a.werte.get('Wohnen.defrost.active')).to.equal(false);
        expect(a.werte.get('Wohnen.defrost.countToday')).to.equal(1);
    });

    it('Multisplit: gezählt wird je Außengerät, einmal - nicht je Innengerät; Leistung = Summe', async () => {
        const a = attrappe({ Wohnen: 'garten', Schlafen: 'garten' });
        const x = new ab.Abtauen(a);
        // der Kanal des Außengeräts fehlt noch (entsteht im Takt des Verbunds): nichts anlegen
        await x.status('Wohnen', a.geraete.get('Wohnen'), { liquid: 30 }, schaetzung(false), T0 - MIN);
        expect([...a.objekte.keys()]).to.deep.equal([]);
        a.objekte.set('outdoorUnits.garten', { type: 'channel', common: {}, native: {} });
        await x.status('Wohnen', a.geraete.get('Wohnen'), { liquid: 5 }, schaetzung(true, { leistungW: 400 }), T0);
        await x.status('Schlafen', a.geraete.get('Schlafen'), { liquid: 6 }, schaetzung(true, { leistungW: 200 }), T0 + 10000);
        await x.status('Wohnen', a.geraete.get('Wohnen'), { liquid: 5 }, schaetzung(true, { leistungW: 400 }), T0 + 2 * MIN);
        await x.status('Schlafen', a.geraete.get('Schlafen'), { liquid: 30 }, schaetzung(false, { leistungW: 200 }), T0 + 3 * MIN);
        // Wohnen taut noch ab: die Phase läuft weiter
        expect(a.werte.get('outdoorUnits.garten.defrost.active')).to.equal(true);
        await x.status('Wohnen', a.geraete.get('Wohnen'), { liquid: 30 }, schaetzung(false, { leistungW: 400 }), T0 + 4 * MIN);
        await x.status('Wohnen', a.geraete.get('Wohnen'), { liquid: 31 }, schaetzung(false, { leistungW: 400 }), T0 + 6 * MIN);
        expect(a.werte.get('outdoorUnits.garten.defrost.countToday')).to.equal(1);
        expect(a.werte.get('outdoorUnits.garten.defrost.lastDuration')).to.equal(4);
        // 10 s mit 400 W, danach 600 W bis 4 min
        expect(a.werte.get('outdoorUnits.garten.defrost.lastEnergy')).to.be.closeTo(0.039, 0.002);
        expect(a.objekte.has('Wohnen.defrost')).to.equal(false);
        expect(a.objekte.has('Schlafen.defrost')).to.equal(false);
        // Gerät ohne Zuordnung zählt für sich
        await x.status('Buero', a.geraete.get('Buero'), { liquid: 30 }, schaetzung(false), T0);
        expect(a.objekte.has('Buero.defrost')).to.equal(true);
    });

    it('gelöschtes Gerät: der Takt belebt nichts wieder', async () => {
        const a = attrappe();
        const x = new ab.Abtauen(a);
        await x.status('Wohnen', a.geraete.get('Wohnen'), { action: 'defrosting' }, schaetzung(false), Date.now() - 10 * MIN);
        a.geraete.delete('Wohnen');
        a.werte.clear();
        await x.takt();
        expect(a.werte.size).to.equal(0);
        expect(x.stand.has('Wohnen')).to.equal(false);
        x.vergessen('Schlafen');
    });

    it('gelöschter Datenpunkt: wird vor dem nächsten Schreiben neu angelegt', async () => {
        const a = attrappe();
        const x = new ab.Abtauen(a);
        const g = a.geraete.get('Wohnen');
        await x.status('Wohnen', g, { liquid: 30 }, schaetzung(false), T0);
        a.objekte.delete('Wohnen.defrost.countToday');
        x.geloescht('Wohnen.defrost.countToday');
        await x.status('Wohnen', g, { action: 'defrosting' }, schaetzung(false), T0 + MIN);
        expect(a.objekte.has('Wohnen.defrost.countToday')).to.equal(true);
    });
});
