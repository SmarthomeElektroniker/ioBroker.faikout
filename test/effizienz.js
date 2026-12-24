'use strict';

const { expect } = require('chai');
const luft = require('../lib/effizienz/luft');
const luftstrom = require('../lib/effizienz/luftstrom');
const wirksamkeit = require('../lib/effizienz/wirksamkeit');
const rechnen = require('../lib/effizienz/rechnen');
const zaehler = require('../lib/effizienz/zaehler');
const kalibrierung = require('../lib/effizienz/kalibrierung');
const tabelle = require('./fixtures/fvxm35a_leistung.json');

/** FVXM35A laut Daikin-Produkttabelle (m³/min). */
const FVXM35A = {
    modell: 'FVXM35A',
    luftstromHeizen: { SL: 4.1, L: 5.6, M: 7.2, H: 9.8 },
    luftstromKuehlen: { SL: 4.1, L: 4.9, M: 7.0, H: 9.2 },
    bypassfaktor: 0.11,
    bypassLuftstrom: 9.2,
};

/** Konfiguration, wie sie die Laufzeit aus Modell und Vorgaben bildet. */
function konfig(modell = FVXM35A, mehr = {}) {
    const heizen = luftstrom.kennlinie(modell && modell.luftstromHeizen, null, 'heizen');
    const kuehlen = luftstrom.kennlinie(modell && modell.luftstromKuehlen, null, 'kuehlen');
    const eps = art => ({ ...wirksamkeit.vorgabe(modell, (art === 'heizen' ? heizen : kuehlen).werte), guete: 'estimated' });
    return { heizen, kuehlen, eps: { heizen: eps('heizen'), kuehlen: eps('kuehlen') }, drehzahlen: {}, ...mehr };
}

describe('Effizienz: Luft', () => {
    it('Dichte trockener Luft bei 20 °C etwa 1,204 kg/m³, kalte Luft ist dichter', () => {
        expect(luft.dichte(20)).to.be.closeTo(1.204, 0.002);
        expect(luft.dichte(0)).to.be.greaterThan(luft.dichte(30));
    });

    it('fühlbarer Wärmestrom: 0,1 m³/s um 10 K erwärmt sind rund 1,2 kW', () => {
        expect(luft.fuehlbar(0.1, 20, 30)).to.be.closeTo(1211, 5);
        expect(luft.fuehlbar(0.1, 26, 14)).to.be.lessThan(0);
    });

    it('latent: nur wenn am Austritt weniger Wasser in der Luft ist', () => {
        // 26 °C / 60 % -> 14 °C / 90 %: 12,7 g/kg -> 9,0 g/kg
        const w = luft.latent(0.15, 26, 60, 14, 90);
        expect(w).to.be.within(1300, 2000);
        expect(luft.latent(0.15, 26, 30, 14, 90), 'trockene Luft: nichts faellt aus').to.equal(0);
    });
});

describe('Effizienz: Luftstrom', () => {
    it('ordnet die Werte von control.fan den Stufen zu, Auto hat keine', () => {
        expect(luftstrom.stufeVon('night')).to.equal('SL');
        expect(luftstrom.stufeVon('mediumHigh')).to.equal('MH');
        expect(luftstrom.stufeVon('auto')).to.equal(null);
    });

    it('Kennlinie: Datenblattstufen bleiben, Zwischenstufen werden interpoliert und gekennzeichnet', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        expect(k.werte).to.deep.include({ SL: 4.1, L: 5.6, M: 7.2, H: 9.8 });
        expect(k.werte.MH).to.equal(8.5);
        expect(k.werte.ML).to.equal(6.4);
        expect(k.herkunft).to.deep.include({ H: 'datenblatt', MH: 'interpoliert', ML: 'interpoliert' });
        expect(k.generisch).to.equal(false);
    });

    it('Kennlinie ohne Modell ist generisch, eigene Werte gehen vor', () => {
        const k = luftstrom.kennlinie(null, { H: 11 }, 'heizen');
        expect(k.generisch).to.equal(true);
        expect(k.herkunft.M).to.equal('generisch');
        expect(k.werte.H).to.equal(11);
        expect(k.herkunft.H).to.equal('eigen');
    });

    it('Kennlinie nur mit Hoch und Niedrig (Kanalgerät): Mitte und Leise gekennzeichnet ergänzt', () => {
        const k = luftstrom.kennlinie({ L: 6, H: 10 }, null, 'heizen');
        expect(k.werte.M).to.equal(8);
        expect(k.herkunft.M).to.equal('interpoliert');
        expect(k.werte.SL).to.equal(6);
        expect(k.herkunft.SL).to.equal('interpoliert');
    });

    it('feste Stufe ohne gelernte Drehzahl: Wert der Kennlinie', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        const r = luftstrom.bestimmen({ fan: 'mediumHigh', rpm: 750, werte: k.werte });
        expect(r).to.deep.include({ m3min: 8.5, stufe: 'MH', quelle: 'stufe' });
    });

    it('lernt die Drehzahl je Stufe (Median) und rechnet danach über die Drehzahl - auch bei Auto', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        let d = {};
        for (let i = 0; i < 6; i++) {
            d = luftstrom.lernen(d, 'MH', 750 + (i % 2) * 10);
            d = luftstrom.lernen(d, 'L', 500);
        }
        d = luftstrom.lernen(d, 'MH', 300); // ein Ausreisser (Anlauf) verschiebt den Median nicht
        expect(luftstrom.gelernt(d).MH).to.be.within(750, 760);
        const auto = luftstrom.bestimmen({ fan: 'auto', rpm: 500, werte: k.werte, drehzahlen: d });
        expect(auto.quelle).to.equal('drehzahl');
        expect(auto.m3min).to.be.closeTo(5.6, 0.01);
        expect(auto.stufe).to.equal('L');
        // zwischen zwei gelernten Punkten linear, unter dem niedrigsten durch den Ursprung
        expect(luftstrom.bestimmen({ fan: 'auto', rpm: 250, werte: k.werte, drehzahlen: d }).m3min).to.be.closeTo(2.8, 0.01);
        expect(luftstrom.bestimmen({ fan: 'auto', rpm: 625, werte: k.werte, drehzahlen: d }).m3min).to.be.within(6.9, 7.2);
        // ueber dem hoechsten proportional
        expect(luftstrom.bestimmen({ fan: 'high', rpm: 900, werte: k.werte, drehzahlen: d }).m3min).to.be.within(10, 10.3);
    });

    it('feste Stufe mit gelernter Drehzahl: Luftstrom folgt der echten Drehzahl (V ~ n), nicht der Stufe', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        let d = {};
        for (let i = 0; i < 20; i++) {
            d = luftstrom.lernen(d, 'MH', 750);
        }
        const bei = rpm => luftstrom.bestimmen({ fan: 'mediumHigh', rpm, werte: k.werte, drehzahlen: d });
        expect(bei(750)).to.deep.include({ stufe: 'MH', quelle: 'drehzahl' });
        expect(bei(750).m3min).to.be.closeTo(8.5, 1e-9);
        // gemessene Stufen der Anlage bei fester Stufe 4: 650 / 950 1/min
        expect(bei(650).m3min).to.be.closeTo((8.5 * 650) / 750, 1e-9);
        expect(bei(950).m3min).to.be.closeTo((8.5 * 950) / 750, 1e-9);
        // ohne Drehzahl bleibt die Stufe der Rueckfall
        expect(luftstrom.bestimmen({ fan: 'mediumHigh', rpm: null, werte: k.werte, drehzahlen: d })).to.deep.include({
            m3min: 8.5,
            quelle: 'stufe',
        });
    });

    it('feste Stufe: die Unsicherheit des Luftstroms wächst mit der Streuung der Drehzahl dieser Stufe (10 … 30 %)', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        let ruhig = {};
        let weit = {};
        for (let i = 0; i < 60; i++) {
            ruhig = luftstrom.lernen(ruhig, 'MH', 750);
            weit = luftstrom.lernen(weit, 'MH', [650, 750, 950][i % 3]);
        }
        expect(luftstrom.streuung(ruhig.MH)).to.equal(0);
        expect(luftstrom.streuung(weit.MH)).to.be.closeTo(0.2, 1e-9);
        expect(luftstrom.streuung(undefined)).to.equal(0);
        const u = d => luftstrom.bestimmen({ fan: 'mediumHigh', rpm: 750, werte: k.werte, drehzahlen: d }).unsicherheit;
        expect(u(ruhig)).to.equal(0.1);
        expect(u(weit)).to.be.closeTo(0.2, 1e-9);
        let extrem = {};
        for (let i = 0; i < 60; i++) {
            extrem = luftstrom.lernen(extrem, 'MH', [200, 750, 1400][i % 3]);
        }
        expect(u(extrem)).to.equal(0.3);
    });

    it('der Bezug einer Stufe ist die typische Drehzahl über lange Zeit, nicht die zuletzt gefahrene', () => {
        let d = {};
        for (let i = 0; i < 600; i++) {
            d = luftstrom.lernen(d, 'MH', 750);
        }
        // 2 h am Stück auf einer anderen Drehzahl (Verdichter unter Last): vorher folgten die letzten 30 Proben
        // dieser Drehzahl, und der Luftstrom blieb beim Stufenwert
        for (let i = 0; i < 120; i++) {
            d = luftstrom.lernen(d, 'MH', 950);
        }
        expect(luftstrom.gelernt(d).MH).to.equal(750);
        expect(d.MH).to.deep.equal({ 750: 600, 950: 120 });
    });

    it('Drehzahltabelle: 10er-Raster, liest das alte Listenformat, vergisst Altes durch Halbieren', () => {
        expect(luftstrom.tabelle([660, 660, 650, 654, 0, null])).to.deep.equal({ 650: 2, 660: 2 });
        expect(luftstrom.gelernt({ MH: [660, 660, 660, 650, 650] }).MH).to.equal(660);
        let d = { MH: [660, 660, 660, 660, 660] };
        d = luftstrom.lernen(d, 'MH', 753);
        expect(d.MH).to.deep.equal({ 660: 5, 750: 1 });
        d = { MH: { 750: luftstrom.PROBEN - 1, 950: 1 } };
        d = luftstrom.lernen(d, 'MH', 950);
        // Summe ueber PROBEN: alle Zaehler halbiert, Einzelne fallen weg
        expect(d.MH).to.deep.equal({ 750: Math.floor((luftstrom.PROBEN - 1) / 2), 950: 1 });
        expect(Object.values(d.MH).reduce((a, b) => a + b, 0)).to.be.at.most(luftstrom.PROBEN);
    });

    it('Drehzahlen aus dem Datenbuch gehen vor: "hoch" mit 612 1/min gibt die Luft der Stufe niedrig, auch wenn 612 als hoch gelernt ist', () => {
        const m = require('../lib/effizienz/modelle').finde('ATXM25A');
        const werte = luftstrom.kennlinie(m.luftstromHeizen, null, 'heizen').werte;
        const falsch = { H: { 610: 500 } };
        const auf = (fan, rpm) => luftstrom.bestimmen({ fan, rpm, werte, drehzahlen: falsch, feste: m.drehzahlHeizen });
        // gelernt waere: volle Luftmenge
        expect(luftstrom.bestimmen({ fan: 'high', rpm: 612, werte, drehzahlen: falsch }).m3min).to.be.closeTo(11.4, 0.1);
        expect(auf('high', 612)).to.deep.include({ stufe: 'L', quelle: 'drehzahl' });
        expect(auf('high', 612).m3min).to.be.closeTo(6.77, 0.01);
        // Auto rechnet genauso, ohne Lernen; die Punkte des Datenbuchs treffen genau
        expect(auf('auto', 612).m3min).to.equal(auf('high', 612).m3min);
        for (const s of ['SL', 'L', 'M', 'H']) {
            expect(auf('auto', m.drehzahlHeizen[s]).m3min).to.be.closeTo(m.luftstromHeizen[s], 1e-9);
        }
        // meldet die Anlage keine Drehzahl, bleibt es bei der Stufe
        expect(auf('high', null)).to.deep.include({ m3min: 11.4, quelle: 'stufe' });
    });

    it('Lüfter steht: Luftstrom 0', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        expect(luftstrom.bestimmen({ fan: 'mediumHigh', rpm: 0, werte: k.werte })).to.deep.include({ m3min: 0, quelle: 'steht' });
    });

    it('Auto ohne gelernte Drehzahl: Mitte der Kennlinie mit großer Unsicherheit', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        const r = luftstrom.bestimmen({ fan: 'auto', rpm: 640, werte: k.werte });
        expect(r.quelle).to.equal('mitte');
        expect(r.m3min).to.equal(7.2);
        expect(r.unsicherheit).to.be.at.least(0.2);
    });
});

describe('Effizienz: Wirksamkeit (Vorabschätzung)', () => {
    it('FVXM35A: aus dem Bypassfaktor 0,11 bei 9,2 m³/min folgt ε 0,89 bei Hoch und rund 0,95 bei Leise', () => {
        const k = luftstrom.kennlinie(FVXM35A.luftstromKuehlen, null, 'kuehlen');
        const v = wirksamkeit.vorgabe(FVXM35A, k.werte);
        expect(v.stufen.H.eps).to.be.closeTo(0.89, 0.001);
        expect(v.stufen.SL.eps).to.be.within(0.94, 0.96);
        expect(v.stufen.H.herkunft).to.equal('datenblatt');
        expect(v.unsicherheit).to.equal(0.25);
        // ueber alle Stufen nur wenige Prozent Unterschied - deshalb darf zusammengefasst werden
        const werte = Object.values(v.stufen).map(s => s.eps);
        expect((Math.max(...werte) - Math.min(...werte)) / Math.min(...werte)).to.be.lessThan(0.08);
    });

    it('ohne Modell: generischer Bypassfaktor, als generisch gekennzeichnet, größere Unsicherheit', () => {
        const k = luftstrom.kennlinie(null, null, 'heizen');
        const v = wirksamkeit.vorgabe(null, k.werte);
        expect(v.generisch).to.equal(true);
        expect(v.stufen.M.herkunft).to.equal('generisch');
        expect(v.unsicherheit).to.equal(0.3);
    });

    it('Gegenprobe mit der Leistungstabelle: Nennpunkt Heizen (20/7 °C, 4,50 kW bei 9,8 m³/min) verlangt eine plausible Registertemperatur', () => {
        const zeile = tabelle.heizenNenn.zeilen.find(z => z.edb === 20);
        const tc = zeile.tc[tabelle.heizenNenn.aussenWB.indexOf(7)];
        expect(tc).to.equal(4.5);
        const dT = (tc * 1000) / (luft.dichte(20) * luft.CP_LUFT * (tabelle.luftstromHeizen / 60));
        expect(dT, 'Lufterwaermung am Nennpunkt').to.be.within(21, 24);
        const k = luftstrom.kennlinie(FVXM35A.luftstromHeizen, null, 'heizen');
        const eps = wirksamkeit.vorgabe(FVXM35A, k.werte).stufen.H.eps;
        // T_ref, bei dem die Schaetzung die Tabellenleistung trifft - muss im Bereich ueblicher Kondensation liegen
        expect(20 + dT / eps).to.be.within(40, 50);
    });

    it('Gegenprobe Kühlen: fühlbare Leistung 2,45 kW bei 27/19 °C innen, 35 °C außen ergibt eine Registertemperatur um 12 °C', () => {
        const zeile = tabelle.kuehlen.zeilen.find(z => z.edb === 27);
        const shc = zeile.shc[tabelle.kuehlen.aussen.indexOf(35)];
        const dT = (shc * 1000) / (luft.dichte(27) * luft.CP_LUFT * (tabelle.luftstromKuehlen / 60));
        expect(27 - dT / (1 - tabelle.bypassfaktor)).to.be.within(10, 14);
    });

    it('ε zwischen den Stufen über den Luftstrom interpoliert', () => {
        const stufen = { L: { eps: 1.0 }, H: { eps: 0.8 } };
        const werte = { L: 5, H: 10 };
        expect(wirksamkeit.fuer(stufen, werte, null, 7.5)).to.be.closeTo(0.9, 1e-9);
        expect(wirksamkeit.fuer(stufen, werte, 'H', 7.5)).to.equal(0.8);
        expect(wirksamkeit.fuer(stufen, werte, 'H', 7.5, true)).to.be.closeTo(0.9, 1e-9);
        expect(wirksamkeit.fuer(stufen, werte, null, 3)).to.equal(1.0);
        expect(wirksamkeit.fuer({}, werte, null, 3)).to.equal(null);
    });
});

describe('Effizienz: Abtauen verfolgen (liquid am Innengerät)', () => {
    /** Folge von [Sekunde, liquid] durch die Erkennung schicken; liefert je Schritt laeuft und kaltSeit. */
    const folge = (werte, e = {}, start = null) => {
        let z = start;
        return werte.map(([s, tRef]) => {
            z = rechnen.abtauVerfolgen(z, { power: true, mode: 'heat', comp: 60, tEin: 21, tRef, ...e }, s * 1000);
            return z && { laeuft: z.laeuft, kaltSeit: z.kaltSeit, z };
        });
    };
    const laeuft = (...a) => folge(...a).map(x => !!x && x.laeuft);

    it('Wiederanlauf nach einer Pause (18,5 bis 22,5 °C) und kurzes Streifen auf -3 °C: nie', () => {
        expect(laeuft([[0, 35], [600, 22.5], [630, 18.5], [660, 19], [690, 30]])).to.eql([false, false, false, false, false]);
        expect(laeuft([[0, 35], [600, 5], [630, -3], [660, -1], [690, 4]])).to.eql([false, false, false, false, false]);
    });

    it('erst ab -10 °C, Beginn rückwirkend ab 0 °C, Ende erst über 0 °C', () => {
        const r = folge([[0, 35], [600, 4], [620, -2], [640, -9.9], [660, -10], [700, -21], [900, -9], [960, -0.5], [970, 0], [980, 0.5]]);
        expect(r.map(x => x.laeuft)).to.eql([false, false, false, false, true, true, true, true, true, false]);
        expect(r[4].kaltSeit).to.equal(620000);
        expect(r[9].kaltSeit).to.equal(null);
    });

    it('Lücke in den Messwerten: Sprung von +35 direkt auf -18 °C wird erkannt', () => {
        const r = folge([[0, 35], [600, -18]]);
        expect(r[1]).to.deep.include({ laeuft: true, kaltSeit: 600000 });
    });

    it('Verdichter steht beim Umschalten kurz: die Phase läuft weiter', () => {
        const vor = folge([[0, 35], [600, -18]])[1].z;
        expect(laeuft([[630, -15]], { comp: 0 }, vor)).to.eql([true]);
        expect(laeuft([[660, -20]], {}, folge([[630, -15]], { comp: 0 }, vor)[0].z)).to.eql([true]);
    });

    it('Kühlen, Entfeuchten, Automatik, Lüfter und Aus: nie, auch nicht bei -10 °C und darunter', () => {
        for (const mode of ['cool', 'dry', 'heat_cool', 'fan_only']) {
            expect(laeuft([[0, 12], [600, -10], [900, -22]], { mode }), mode).to.eql([false, false, false]);
            const r = rechnen.schaetzen({ power: true, mode, fan: 'high', comp: 60, tEin: 24, tRef: -12, pEl: 500 }, konfig());
            expect(r.abtauen, mode).to.equal(false);
        }
        expect(laeuft([[0, 35], [600, -18]], { power: false })).to.eql([false, false]);
    });

    it('kalter Rest aus dem Kühlen löst beim Umschalten auf Heizen nichts aus; das nächste echte Abtauen zählt', () => {
        const kuehl = rechnen.abtauVerfolgen(null, { power: true, mode: 'cool', comp: 60, tEin: 24, tRef: -12 }, 0);
        expect(kuehl).to.equal(null);
        const r = folge([[10, -12], [40, -11], [70, -4], [100, 15], [130, 30], [2000, -5], [2030, -18]], {}, kuehl);
        expect(r.map(x => x.laeuft)).to.eql([false, false, false, false, false, false, true]);
        expect(r[6].kaltSeit).to.equal(2000000);
    });

    it('Adapterstart mitten im Abtauen: nach 5 min Heizbetrieb gilt auch ein nie warm gesehenes Register', () => {
        expect(laeuft([[0, -20], [120, -20], [299, -20], [300, -20]])).to.eql([false, false, false, true]);
    });
});

describe('Effizienz: Schätzung', () => {
    const k = konfig();
    const basis = { power: true, mode: 'heat', fan: 'mediumHigh', rpm: 220, comp: 2400, tEin: 23, tRef: 31, pEl: 500 };

    it('Heizen im Dauerbetrieb: Leistung, Austrittstemperatur, COP und Güte "geschätzt"', () => {
        const r = rechnen.schaetzen(basis, k);
        expect(r.art).to.equal('heizen');
        // 8,5 m³/min, ε 0,90, 8 K -> etwa 1,2 kW
        expect(r.leistungW).to.be.within(1150, 1300);
        expect(r.tAus).to.be.within(30, 30.5);
        expect(r.cop).to.be.within(2.2, 2.7);
        expect(r.luftstromM3h).to.equal(510);
        expect(r.stufe).to.equal('MH');
        expect(r.guete).to.equal('estimated');
        expect(r.unsicherheit, 'ohne Kalibrierung grob 25-30 %').to.be.within(24, 32);
        expect(r.unsicher).to.eql([]);
    });

    it('Register kälter als der Raum, aber nicht eiskalt: Vorwärmen - kein Abtauen, Leistung 0, kein COP', () => {
        for (const tRef of [18.5, 21.9, 6.5, 0, -3, -9.9]) {
            const r = rechnen.schaetzen({ ...basis, comp: 3960, tRef }, k);
            expect(r, `liquid ${tRef}`).to.deep.include({ art: 'vorwaermen', abtauen: false, leistungW: 0, cop: null });
        }
    });

    it('Abtauen: liquid bei -10 °C oder darunter - Leistung 0, Kennzeichen gesetzt', () => {
        const r = rechnen.schaetzen({ ...basis, rpm: 0, comp: 3960, tRef: -10 }, k);
        expect(r.art).to.equal('abtauen');
        expect(r.abtauen).to.equal(true);
        expect(r.leistungW).to.equal(0);
        expect(r.cop).to.equal(null);
    });

    it('gemeldetes Abtauen (status.action) zählt auch ohne kaltes Register', () => {
        expect(rechnen.schaetzen({ ...basis, action: 'defrosting' }, k).art).to.equal('abtauen');
    });

    it('Verdichter steht: Stillstand mit Leistung 0; Anlage aus: aus', () => {
        expect(rechnen.schaetzen({ ...basis, comp: 0 }, k)).to.deep.include({ art: 'stillstand', leistungW: 0 });
        expect(rechnen.schaetzen({ ...basis, power: false }, k)).to.deep.include({ art: 'aus', leistungW: 0 });
        expect(rechnen.schaetzen({ ...basis, mode: 'fan_only' }, k)).to.deep.include({ art: 'aus', leistungW: 0 });
    });

    it('Anlauf nach dem Abtauen (Lüfter steht, Register schon warm): kein Luftstrom, keine Leistung', () => {
        const r = rechnen.schaetzen({ ...basis, rpm: 0, tRef: 35 }, k);
        expect(r.art).to.equal('heizen');
        expect(r.leistungW).to.equal(0);
    });

    it('kleine Last und Takten werden als unsicher gekennzeichnet, die Unsicherheit wächst', () => {
        const klein = rechnen.schaetzen({ ...basis, tRef: 25 }, k);
        expect(klein.unsicher).to.include('kleineLast');
        expect(klein.unsicherheit).to.be.greaterThan(35);
        const anlauf = rechnen.schaetzen({ ...basis, seitStart: 60 }, k);
        expect(anlauf.unsicher).to.include('anlauf');
        expect(anlauf.unsicherheit).to.be.greaterThan(rechnen.schaetzen(basis, k).unsicherheit);
    });

    it('fehlende Datenpunkte: nicht verfügbar, mit Liste - nichts wird geraten', () => {
        const r = rechnen.schaetzen({ power: true, mode: 'heat', pEl: 300 }, k);
        expect(r.art).to.equal('nichtVerfuegbar');
        expect(r.leistungW).to.equal(null);
        expect(r.guete).to.equal('unavailable');
        expect(r.fehlt).to.eql(['achome', 'liquid', 'fanfreq']);
    });

    it('ε wird nicht begrenzt: ein kalibrierter Wert über 1 gilt', () => {
        const kal = { ...k, eps: { ...k.eps, heizen: { stufen: { MH: { eps: 1.2 } }, unsicherheit: 0.06, guete: 'calibrated' } } };
        const r = rechnen.schaetzen(basis, kal);
        expect(r.tAus).to.be.closeTo(32.6, 0.05);
        expect(r.guete).to.equal('calibrated');
        expect(r.unsicherheit, 'kalibriert grob 10-15 %').to.be.within(10, 16);
    });

    it('Kühlen ohne Feuchtesensor: nur fühlbare Kälte, so gekennzeichnet; mit Feuchte am Ein- und Austritt kommt die latente dazu', () => {
        const kalt = { power: true, mode: 'cool', fan: 'high', rpm: 300, comp: 2000, tEin: 27, tRef: 12, pEl: 800 };
        const ohne = rechnen.schaetzen(kalt, k);
        expect(ohne.art).to.equal('kuehlen');
        expect(ohne.nurFuehlbar).to.equal(true);
        expect(ohne.latentW).to.equal(null);
        // Tabelle: 2,45 kW fuehlbar bei 27/19 innen, 35 aussen (Nennfrequenz)
        expect(ohne.leistungW).to.be.within(2100, 2800);
        const mit = rechnen.schaetzen({ ...kalt, rfEin: 60, rfAus: 92 }, k);
        expect(mit.nurFuehlbar).to.equal(false);
        expect(mit.latentW).to.be.greaterThan(300);
        expect(mit.leistungW).to.equal(ohne.leistungW + mit.latentW);
    });

    it('Kühlen mit warmem Register: die Anlage kühlt gerade nicht', () => {
        expect(rechnen.schaetzen({ power: true, mode: 'cool', fan: 'high', comp: 900, tEin: 24, tRef: 26, pEl: 100 }, k).art).to.equal('stillstand');
    });

    it('Automatik: die Richtung folgt dem Register', () => {
        expect(rechnen.richtung({ power: true, mode: 'heat_cool', tEin: 22, tRef: 35 })).to.equal('heizen');
        expect(rechnen.richtung({ power: true, mode: 'heat_cool', tEin: 26, tRef: 12 })).to.equal('kuehlen');
    });

    it('gemessene Austrittstemperatur geht vor: Güte "gemessen", ε spielt keine Rolle', () => {
        const r = rechnen.schaetzen({ ...basis, tAus: 33 }, k);
        expect(r.guete).to.equal('measured');
        expect(r.tAus).to.equal(33);
        expect(r.eps).to.equal(null);
        expect(r.unsicherheit).to.be.lessThan(15);
    });

    it('kein COP bei verschwindender elektrischer Leistung', () => {
        expect(rechnen.schaetzen({ ...basis, pEl: 20 }, k).cop).to.equal(null);
        expect(rechnen.schaetzen({ ...basis, pEl: null }, k).cop).to.equal(null);
    });

    it('ohne Modell: generische Kennlinie, größere Unsicherheit als mit Modell', () => {
        const g = rechnen.schaetzen(basis, konfig(null));
        expect(g.leistungW).to.be.greaterThan(800);
        expect(g.unsicherheit).to.be.greaterThan(rechnen.schaetzen(basis, k).unsicherheit);
    });

    it('Glättung: nähert sich mit der Zeitkonstante, springt nach einer langen Lücke', () => {
        expect(rechnen.glaetten(null, 5, 60)).to.equal(5);
        expect(rechnen.glaetten(0, 10, 300, 300)).to.be.closeTo(6.32, 0.01);
        expect(rechnen.glaetten(0, 10, 5000, 300)).to.equal(10);
    });
});

describe('Effizienz: Plausibilität der Leistung bei Multisplit (1.2.1)', () => {
    const t0 = Date.UTC(2026, 10, 22, 10, 0, 0);
    const min = n => t0 + n * 60000;
    // Innenzaehler: 600 W = +100 Wh alle 10 min
    const lauf = (pEl, minuten, s = null, start = 0, aktiv = true) => {
        for (let i = start; i <= start + minuten; i++) {
            s = zaehler.leistungPruefen(s, { zeit: min(i), pEl, energie: 2000000 + Math.floor(i / 10) * 100, aktiv });
        }
        return s;
    };

    it('Leistung des Innengeräts passt zum eigenen Zähler: "innen"', () => {
        const s = lauf(600, 110);
        expect(s.bezug).to.equal('innen');
        expect(s.faktor).to.be.within(0.9, 1.1);
    });

    it('Leistung doppelt so groß wie der Zuwachs (gemeinsames Außengerät): "aussen"', () => {
        const s = lauf(1200, 110);
        expect(s.bezug).to.equal('aussen');
        expect(s.faktor).to.be.within(1.8, 2.2);
    });

    it('vor 1 kWh Zuwachs kein Urteil; Lücke und Rücksprung beginnen das Fenster neu, das Urteil bleibt', () => {
        expect(lauf(1200, 90).bezug).to.equal(null);
        let s = lauf(600, 110);
        // Luecke 10 min: das Fenster beginnt neu, danach kein neues Urteil vor weiteren 1000 Wh
        s = zaehler.leistungPruefen(s, { zeit: min(200), pEl: 1200, energie: 2002000, aktiv: true });
        expect(s.wh).to.equal(0);
        expect(s.bezug).to.equal('innen');
        s = zaehler.leistungPruefen(s, { zeit: min(201), pEl: 1200, energie: 100, aktiv: true });
        expect(s.e0).to.equal(100);
        expect(s.bezug).to.equal('innen');
    });

    it('gezählt wird nur im Heiz-/Kühlbetrieb (Bereitschaft verfälscht das Verhältnis nicht)', () => {
        let s = lauf(600, 60);
        // 10 h aus: 15 W Bereitschaft, Zaehler steht
        for (let i = 61; i <= 661; i += 4) {
            s = zaehler.leistungPruefen(s, { zeit: min(i), pEl: 15, energie: 2000600, aktiv: false });
        }
        for (let i = 662; i <= 720; i++) {
            s = zaehler.leistungPruefen(s, {
                zeit: min(i),
                pEl: 600,
                energie: 2000600 + Math.floor((i - 662) / 10) * 100,
                aktiv: true,
            });
        }
        expect(s.bezug).to.equal('innen');
    });
});

describe('Effizienz: Mengenzähler', () => {
    const t0 = Date.UTC(2026, 10, 22, 10, 0, 0);
    const min = n => t0 + n * 60000;

    it('summiert Wärme und Strom über denselben Zeitraum; COP = Wärme / Strom', () => {
        let s = null;
        for (let i = 0; i <= 60; i++) {
            s = zaehler.probe(s, { zeit: min(i), richtung: 'heizen', leistung: 1500, pEl: 500 }).stand;
        }
        expect(s.waerme).to.be.closeTo(1500, 0.01);
        expect(s.stromHeizen).to.be.closeTo(500, 0.01);
        expect(zaehler.arbeitszahl(s.waerme / 1000, s.stromHeizen / 1000)).to.equal(3);
        expect(s.kaelte).to.equal(0);
    });

    it('Strom aus der gemeldeten Leistung - der Energiezähler (100-Wh-Schritte) wäre für eine Stunde zu grob', () => {
        let s = null;
        for (let i = 0; i <= 50; i++) {
            // 250 W: der Zaehler springt erst nach 24 min auf 100 Wh
            s = zaehler.probe(s, { zeit: min(i), richtung: 'heizen', leistung: 800, pEl: 250, energie: 5000000 + Math.floor((i * 250) / 60 / 100) * 100 }).stand;
        }
        expect(s.stromHeizen).to.be.closeTo(208.3, 0.5);
        expect(zaehler.arbeitszahl(s.waerme / 1000, s.stromHeizen / 1000)).to.equal(3.2);
    });

    it('ohne gemeldete Leistung zählt der Energiezähler der Anlage; ein Rücksprung wird nicht als Verbrauch gebucht', () => {
        let s = null;
        for (let i = 0; i <= 120; i++) {
            s = zaehler.probe(s, { zeit: min(i), richtung: 'heizen', leistung: 2000, energie: 5000000 + Math.floor(i / 10) * 100 }).stand;
        }
        expect(s.stromHeizen).to.equal(1200);
        expect(s.waerme).to.be.closeTo(4000, 0.01);
        s = zaehler.probe(s, { zeit: min(121), richtung: 'heizen', leistung: 1000, energie: 12 }).stand;
        s = zaehler.probe(s, { zeit: min(122), richtung: 'heizen', leistung: 1000, energie: 112 }).stand;
        expect(s.stromHeizen).to.equal(1300);
    });

    it('eine Lücke (Adapter weg) zählt auf beiden Seiten nicht', () => {
        let s = zaehler.probe(null, { zeit: min(0), richtung: 'heizen', leistung: 1000, pEl: 600 }).stand;
        s = zaehler.probe(s, { zeit: min(4), richtung: 'heizen', leistung: 1000, pEl: 600 }).stand;
        const r = zaehler.probe(s, { zeit: min(184), richtung: 'heizen', leistung: 1000, pEl: 600 });
        expect(r.luecke).to.equal(true);
        expect(r.stand.stromHeizen).to.be.closeTo(40, 0.01);
        expect(r.stand.waerme).to.be.closeTo(1000 / 15, 0.01);
        expect(r.stand.luecken).to.equal(1);
    });

    it('Abtauen und Stillstand im Heizbetrieb: keine Wärme, der Strom zählt zum Heizen', () => {
        let s = zaehler.probe(null, { zeit: min(0), richtung: 'heizen', leistung: 0, pEl: 600 }).stand;
        s = zaehler.probe(s, { zeit: min(5), richtung: 'heizen', leistung: 0, pEl: 600 }).stand;
        expect(s.waerme).to.equal(0);
        expect(s.stromHeizen).to.be.closeTo(50, 0.01);
    });

    it('Kühlen zählt getrennt; ausgeschaltet zählt nichts', () => {
        let s = zaehler.probe(null, { zeit: min(0), richtung: 'kuehlen', leistung: 2000, pEl: 500 }).stand;
        s = zaehler.probe(s, { zeit: min(3), richtung: null, leistung: 0, pEl: 3 }).stand;
        s = zaehler.probe(s, { zeit: min(6), richtung: null, leistung: 0, pEl: 3 }).stand;
        // der erste Abschnitt gehoert dem Kuehlen (Anfang), mit dem Mittel aus 2000 und 0
        expect(s.kaelte).to.be.closeTo(50, 0.01);
        expect(s.waerme).to.equal(0);
        expect(s.stromKuehlen).to.be.closeTo(12.575, 0.01);
    });

    it('Arbeitszahl nur bei nennenswerter Strommenge', () => {
        expect(zaehler.arbeitszahl(0.1, 0.01)).to.equal(null);
        expect(zaehler.arbeitszahl(3.8, 1)).to.equal(3.8);
        expect(zaehler.arbeitszahl(null, 1)).to.equal(null);
    });
});

describe('Effizienz: Kalibrierung', () => {
    const k = konfig();
    const vorgaben = k.eps;
    const werte = { heizen: k.heizen.werte, kuehlen: k.kuehlen.werte };

    /** Punkte mit wahrem ε und etwas Streuung (fest, kein Zufall). */
    function punkte(stufe, eps, n, opt = {}) {
        const liste = [];
        for (let i = 0; i < n; i++) {
            const tEin = 21 + (i % 5) * 0.5;
            const tRef = tEin + 8 + (i % 7);
            const streu = 1 + ((i % 5) - 2) * (opt.streuung ?? 0.01);
            liste.push({ art: opt.art || 'heizen', stufe, tEin, tRef, tAus: tEin + eps * streu * (tRef - tEin), aussen: opt.aussen ?? (i % 3) * 4 - 2, comp: 2000, rpm: 500 });
        }
        return liste;
    }

    it('verwirft Abtauen, Stillstand, kleinen Abstand und falsches Vorzeichen', () => {
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: -18, tAus: 29.9, comp: 3960 }).grund).to.equal('abtauen');
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: 6.5, tAus: 29.9, comp: 3960 }).grund).to.equal('vorzeichen');
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: 31, tAus: 30, comp: 0 }).grund).to.equal('steht');
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: 31, tAus: 30, rpm: 0 }).grund).to.equal('steht');
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: 25, tAus: 24.5 }).grund).to.equal('kleinerAbstand');
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: 31, tAus: 22 }).grund).to.equal('vorzeichen');
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: 31 }).grund).to.equal('unvollstaendig');
        expect(kalibrierung.pruefen({ art: 'heizen', tEin: 23, tRef: 31, tAus: 32 }).ok).to.equal(true);
        expect(kalibrierung.pruefen({ art: 'kuehlen', tEin: 26, tRef: 12, tAus: 15 }).ok).to.equal(true);
    });

    it('die Handmessung vom 21.11.2026 wird verworfen (Lüfter stand) und ergibt keine Kalibrierung', () => {
        const hand = [{ art: 'heizen', stufe: 'MH', tEin: 23, tRef: 6.5, tAus: 29.9, comp: 3960, rpm: 0 }];
        const r = kalibrierung.auswerten(hand, vorgaben, werte);
        expect(r.heizen).to.equal(null);
        expect(r.verworfen).to.eql({ steht: 1 });
    });

    it('je Stufe getrennt, wenn die Stufen sich unterscheiden; fehlende Stufen interpoliert bzw. übertragen und gekennzeichnet', () => {
        const p = [...punkte('L', 1.2, 25), ...punkte('H', 1.0, 25)];
        const r = kalibrierung.auswerten(p, vorgaben, werte).heizen;
        expect(r.zusammengefasst).to.equal(false);
        expect(r.stufen.L).to.deep.include({ herkunft: 'gemessen', n: 25 });
        expect(r.stufen.L.eps).to.be.closeTo(1.2, 0.01);
        expect(r.stufen.H.eps).to.be.closeTo(1.0, 0.01);
        // M liegt zwischen L (5,6) und H (9,8) bei 7,2 m³/min
        expect(r.stufen.M.herkunft).to.equal('interpoliert');
        expect(r.stufen.M.eps).to.be.closeTo(1.2 - (0.2 * (7.2 - 5.6)) / (9.8 - 5.6), 0.01);
        // SL liegt ausserhalb: Wert von L mit dem Verlauf der Datenblatt-Schaetzung
        expect(r.stufen.SL.herkunft).to.equal('uebertragen');
        expect(r.stufen.SL.eps).to.be.closeTo((1.2 * vorgaben.heizen.stufen.SL.eps) / vorgaben.heizen.stufen.L.eps, 0.01);
        expect(r.restfehler).to.be.lessThan(0.03);
        expect(r.unsicherheit, 'Streuung plus Zuschlag fuer nicht gemessene Stufen').to.be.within(0.08, 0.1);
        expect(r.guete).to.equal('calibrated');
    });

    it('fasst zu einem Wert zusammen, wenn ε über die Stufen praktisch gleich ist, und nennt den Unterschied', () => {
        const p = [...punkte('L', 1.1, 25), ...punkte('M', 1.12, 25), ...punkte('H', 1.08, 25)];
        const r = kalibrierung.auswerten(p, vorgaben, werte).heizen;
        expect(r.zusammengefasst).to.equal(true);
        expect(r.unterschied).to.be.lessThan(0.05);
        expect(r.stufen.SL.eps).to.equal(r.stufen.H.eps);
        expect(r.stufen.SL.herkunft).to.equal('zusammengefasst');
        expect(r.stufen.M.herkunft).to.equal('gemessen');
        expect(r.stufen.M.eps).to.be.closeTo(1.1, 0.015);
    });

    it('der Restfehler folgt der Streuung der Messpunkte', () => {
        const ruhig = kalibrierung.auswerten(punkte('M', 1.1, 40, { streuung: 0.01 }), vorgaben, werte).heizen;
        const unruhig = kalibrierung.auswerten(punkte('M', 1.1, 40, { streuung: 0.06 }), vorgaben, werte).heizen;
        expect(unruhig.restfehler).to.be.greaterThan(ruhig.restfehler * 3);
        expect(unruhig.unsicherheit).to.be.greaterThan(ruhig.unsicherheit);
    });

    it('einzelne Handmessungen: Wert wird übernommen, die Unsicherheit bleibt mangels Streuung pauschal', () => {
        const hand = [{ art: 'heizen', stufe: 'MH', tEin: 22, tRef: 34, tAus: 35.2, comp: 2400, rpm: 220 }];
        const r = kalibrierung.auswerten(hand, vorgaben, werte).heizen;
        expect(r.n).to.equal(1);
        expect(r.restfehler).to.equal(null);
        expect(r.stufen.MH.eps).to.be.closeTo(1.1, 0.001);
        expect(r.unsicherheit).to.be.at.least(kalibrierung.UNSICHER_WENIG);
    });

    it('Heizen und Kühlen getrennt', () => {
        const p = [...punkte('M', 1.1, 25), ...punkte('M', 0.8, 25, { art: 'kuehlen' }).map(x => ({ ...x, tRef: x.tEin - 12, tAus: x.tEin - 0.8 * 12 }))];
        const r = kalibrierung.auswerten(p, vorgaben, werte);
        expect(r.heizen.stufen.M.eps).to.be.closeTo(1.1, 0.02);
        expect(r.kuehlen.stufen.M.eps).to.be.closeTo(0.8, 0.001);
    });

    it('Abdeckung: Punkte je Stufe mit Stand, Außentemperaturbereiche und die Stufe, die als nächste gefahren werden sollte', () => {
        const p = [...punkte('M', 1.1, 42), ...punkte('H', 1.1, 8), ...punkte('L', 1.1, 2), { art: 'heizen', stufe: 'M', tEin: 23, tRef: 6, tAus: 20 }];
        const a = kalibrierung.abdeckung(p, 'heizen');
        expect(a.gesamt).to.equal(52);
        expect(a.stufen.M).to.eql({ n: 42, stand: 'ok' });
        expect(a.stufen.H).to.eql({ n: 8, stand: 'knapp' });
        expect(a.stufen.L).to.eql({ n: 2, stand: 'wenig' });
        expect(a.naechste, 'die angefangene Stufe zuerst fertig machen').to.equal('H');
        expect(a.aussen.reduce((s, b) => s + b.n, 0)).to.equal(52);
        expect(a.fertig).to.equal(false);
        expect(kalibrierung.abdeckung([], 'heizen').naechste).to.equal('M');
    });
});

describe('Effizienz: Modellliste', () => {
    const modelle = require('../lib/effizienz/modelle');

    it('enthält die Daikin-Reihen, jede Bezeichnung nur einmal', () => {
        expect(modelle.LISTE.length).to.be.at.least(96);
        const namen = modelle.LISTE.map(m => m.modell.toUpperCase());
        expect(new Set(namen).size).to.equal(namen.length);
        for (const reihe of ['FTXM35R', 'FVXM35A', 'FTXJ25A', 'FTXA35A', 'FTXP35M', 'FTXF35E', 'FTXS35K']) {
            expect(namen, reihe).to.include(reihe);
        }
    });

    it('jeder Eintrag: Schema, Einheit m³/min, Plausibilitätsgrenzen, Quelle (URL) und Prüfstand', () => {
        const fehler = [];
        for (const m of modelle.LISTE) {
            for (const f of modelle.pruefen(m)) {
                fehler.push(`${m.modell}: ${f}`);
            }
            if (!/^https:\/\/www\.daikin/.test(m.quelle)) {
                fehler.push(`${m.modell}: Quelle ist keine Herstellerseite`);
            }
            if (['nennKuehlenKW', 'nennHeizenKW', 'seer', 'scop'].some(k => m[k] !== null) && !m.quelleLeistung) {
                fehler.push(`${m.modell}: Leistungswerte ohne Quelle`);
            }
        }
        expect(fehler).to.eql([]);
    });

    it('Lücken sind als Lücken geführt (null und in "luecken"), nichts ist aufgefüllt', () => {
        for (const m of modelle.LISTE) {
            expect(m.luecken.slice().sort(), m.modell).to.eql(modelle.luecken(m).sort());
            if (m.luecken.length) {
                expect(m.hinweis, `${m.modell}: Lücke ohne Erklärung`).to.not.equal('');
            }
        }
        // die in der Herstellertabelle nicht eindeutig zuordenbaren Werte bleiben leer
        expect(modelle.finde('FTXP20M').seer).to.equal(null);
        expect(modelle.finde('FTXM20R').nennHeizenKW).to.equal(null);
        expect(modelle.finde('FTXZ25N').luftstromHeizen.M).to.equal(null);
    });

    it('FVXM35A (Daikin 1OG): Werte wie in Herstellertabelle und Leistungstabelle', () => {
        const m = modelle.finde('fvxm35a');
        expect(m.luftstromHeizen).to.eql({ SL: 4.1, L: 5.6, M: 7.2, H: 9.8 });
        expect(m.luftstromKuehlen).to.eql({ SL: 4.1, L: 4.9, M: 7, H: 9.2 });
        expect(m).to.deep.include({ nennKuehlenKW: 3.4, nennHeizenKW: 4.5, seer: 8.11, scop: 4.63, bauform: 'truhe', bypassfaktor: 0.11, geprueft: 'original' });
        expect(m.bypassfaktor).to.equal(tabelle.bypassfaktor);
        expect(m.luftstromHeizen.H).to.equal(tabelle.luftstromHeizen);
    });

    it('ATXM-A 20/25/35/50: Werte der Herstellertabelle, Drehzahlen aus dem Datenbuch des baugleichen FTXM-A', () => {
        for (const g of [20, 25, 35, 50]) {
            const m = modelle.finde(`ATXM${g}A`);
            const f = modelle.finde(`FTXM${g}A`);
            for (const k of ['luftstromHeizen', 'luftstromKuehlen', 'drehzahlHeizen', 'drehzahlKuehlen', 'quelleDrehzahl']) {
                expect(m[k], `${g} ${k}`).to.eql(f[k]);
            }
            expect(m.reihe).to.equal('Siesta ATXM-A');
        }
        expect(modelle.finde('ATXM25A')).to.deep.include({ nennKuehlenKW: 2.5, nennHeizenKW: 2.8, seer: 9.3, scop: 5.15 });
        expect(modelle.finde('ATXM20A').luecken).to.eql(['nennKuehlenKW', 'nennHeizenKW', 'seer', 'scop']);
        expect(modelle.finde('FTXM42A').drehzahlHeizen).to.eql({ SL: 540, L: 690, M: 860, H: 1100 });
        expect(modelle.finde('FTXM71A').drehzahlKuehlen).to.eql({ SL: 700, L: 820, M: 950, H: 1080 });
        // andere Reihen: keine Drehzahl belegt, dort wird weiter gelernt
        expect(modelle.finde('FTXM25R').drehzahlHeizen).to.equal(undefined);
    });

    it('Drehzahlen: vollständig, steigend und mit Quelle', () => {
        const gut = modelle.finde('ATXM25A');
        expect(modelle.pruefen({ ...gut, drehzahlHeizen: { SL: 500, L: 620, M: 750 } }).join()).to.contain('drehzahlHeizen.H missing');
        expect(modelle.pruefen({ ...gut, drehzahlHeizen: { SL: 500, L: 620, M: 620, H: 880 } }).join()).to.contain('not above');
        expect(modelle.pruefen({ ...gut, quelleDrehzahl: '' }).join()).to.contain('quelleDrehzahl');
    });

    it('prüft Grenzen und Reihenfolge der Stufen', () => {
        const gut = { hersteller: 'X', modell: 'AB35C', einheit: 'm3/min', luftstromHeizen: { L: 5, H: 9 }, luftstromKuehlen: {} };
        expect(modelle.pruefen(gut, { eigen: true })).to.eql([]);
        expect(modelle.pruefen({ ...gut, luftstromHeizen: { L: 9, H: 5 } }, { eigen: true }).join()).to.match(/below the lower stage/);
        expect(modelle.pruefen({ ...gut, luftstromHeizen: { H: 540 } }, { eigen: true }).join()).to.match(/outside/);
        expect(modelle.pruefen({ ...gut, einheit: 'm3/h' }, { eigen: true }).join()).to.match(/einheit/);
        expect(modelle.pruefen({ ...gut, scop: 14 }, { eigen: true }).join()).to.match(/scop/);
        expect(modelle.pruefen(gut).join(), 'mitgelieferte Eintraege brauchen Quelle und Pruefstand').to.match(/quelle.*geprueft/);
    });

    it('eigene Modelle kommen dazu und gehen bei gleichem Namen vor; Suche und Filter', () => {
        const eigene = [{ hersteller: 'Daikin', modell: 'FVXM35A', luftstromHeizen: { H: 10 }, luftstromKuehlen: {} }, { hersteller: 'Andere', modell: 'XY25Z' }];
        const alle = modelle.alle(eigene);
        expect(alle.length).to.equal(modelle.LISTE.length + 1);
        expect(modelle.finde('FVXM35A', eigene)).to.deep.include({ eigen: true, geprueft: 'eigen' });
        expect(modelle.filtern(alle, { text: 'perfera 35' }).map(m => m.modell)).to.include('FTXM35R');
        expect(modelle.filtern(alle, { bauform: 'truhe' }).every(m => m.bauform === 'truhe')).to.equal(true);
        expect(modelle.filtern(alle, { groesse: 35, hersteller: 'Daikin' }).every(m => modelle.baugroesse(m.modell) === 35)).to.equal(true);
        expect(modelle.baugroesse('FTXM35R')).to.equal(35);
        expect(modelle.baugroesse('Eigenbau')).to.equal(null);
    });
});
