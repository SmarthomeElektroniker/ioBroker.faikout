'use strict';

process.env.TZ = 'Europe/Berlin';

const { expect } = require('chai');
const wochenplan = require('../lib/regel/wochenplan');
const feuchte = require('../lib/regel/feuchte');
const handeingriff = require('../lib/regel/handeingriff');
const quellen = require('../lib/regel/quellen');
const sender = require('../lib/regel/sender');
const koordinator = require('../lib/regel/koordinator');
const bedarf = require('../lib/regel/bedarf');
const kennlinie = require('../lib/regel/kennlinie');
const zustand = require('../lib/regel/zustand');

const ort = (j, mo, t, h = 0, mi = 0) => new Date(j, mo - 1, t, h, mi).getTime();
const { szenen } = wochenplan.szenenLesen(null);
const plan = wochenplan.vorgabePlan(szenen);

describe('Regelung: Szenen und Wochenplan', () => {
    it('Vorgabe-Szenen; fehlerhafte Szenen werden mit Klartext abgelehnt', () => {
        expect([...szenen.keys()]).to.eql(['komfort', 'absenken', 'abwesend', 'aus']);
        expect(wochenplan.szenenLesen([{ name: 'A', soll: 45 }]).fehler).to.match(/außerhalb 10\.\.32/);
        expect(wochenplan.szenenLesen([{ name: 'A', soll: 20, deckel: 10 }]).fehler).to.match(/Höchstleistung 10 außerhalb 30\.\.100/);
        expect(
            wochenplan.szenenLesen([
                { name: 'A', soll: 20 },
                { name: 'a', soll: 21 },
            ]).fehler,
        ).to.match(/doppelt/);
        // die Einstellungsseite schreibt `id` in den Eintrag: sie gilt (Umbenennen bricht den Plan nicht,
        // "Comfort" wird nicht zu `comfort`); nur ohne `id` entsteht die ID aus dem Namen
        const mitId = wochenplan.szenenLesen([
            { id: 'komfort', name: 'Comfort', soll: 21 },
            { id: 'stufe_5', name: 'Gäste', soll: 22 },
            { name: 'Spät Abends', soll: 20 },
        ]).szenen;
        expect([...mitId.keys()]).to.eql(['komfort', 'stufe_5', 'sp_t_abends']);
        expect(mitId.get('komfort').name).to.equal('Comfort');
        expect(wochenplan.planLesen([[{ t: 0, s: 'stufe_5' }], [], [], [], [], [], []], mitId).fehler).to.equal(null);
        expect(wochenplan.szenenLesen([{ id: 'a', name: 'X', soll: 20 }, { id: 'a', name: 'Y', soll: 20 }]).fehler).to.match(/doppelt/);
        const eigen = wochenplan.szenenLesen([{ name: 'Nacht kühl', soll: 24, mode: 'cool', fan: 'quatsch' }]).szenen;
        expect(eigen.get('nacht_k_hl')).to.include({ mode: 'cool', fan: 'auto', deckel: 100, power: true });
    });

    it('Plan lesen: Sortierung, Dubletten, Fehlertexte', () => {
        const p = wochenplan.planLesen(
            JSON.stringify([
                [
                    { t: 600, s: 'komfort' },
                    { t: 0, s: 'absenken' },
                    { t: 600, s: 'aus' },
                ],
                [],
                [],
                [],
                [],
                [],
                [],
            ]),
            szenen,
        );
        expect(p.fehler).to.equal(null);
        expect(p.plan[0]).to.eql([
            { t: 0, s: 'absenken' },
            { t: 600, s: 'aus' },
        ]);
        expect(wochenplan.planLesen('{kaputt', szenen).fehler).to.match(/JSON/);
        expect(wochenplan.planLesen([[], [], []], szenen).fehler).to.match(/sieben/);
        expect(wochenplan.planLesen([[{ t: 0, s: 'gibtsnicht' }], [], [], [], [], [], []], szenen).fehler).to.match(
            /gibt es nicht/,
        );
        expect(wochenplan.planLesen([[{ t: 1500, s: 'aus' }], [], [], [], [], [], []], szenen).fehler).to.match(
            /ungültig/,
        );
        expect(wochenplan.planLesen([[], [], [], [], [], [], []], szenen).fehler).to.match(/leer/);
    });

    it('Szene und naechster Schaltpunkt an einem Werktag', () => {
        // Freitag 20.11.2026 18:48 -> Komfort seit 16:30, naechster 22:00 Absenken
        const s = wochenplan.stand(plan, ort(2026, 11, 20, 18, 48));
        expect(s.szene).to.equal('komfort');
        expect(s.naechster).to.eql({ zeit: ort(2026, 11, 20, 22, 0), szene: 'absenken' });
        // 23:00 -> Absenken; naechster Samstag 07:30 (der Eintrag 00:00 ist dieselbe Szene)
        const n = wochenplan.stand(plan, ort(2026, 11, 20, 23, 0));
        expect(n.szene).to.equal('absenken');
        expect(n.naechster.zeit).to.equal(ort(2026, 11, 21, 7, 30));
    });

    it('Tag ohne Eintrag um 00:00 uebernimmt die letzte Szene des Vortags', () => {
        const p = wochenplan.planLesen([[{ t: 480, s: 'komfort' }], [], [], [], [], [], []], szenen).plan;
        expect(wochenplan.stand(p, ort(2026, 11, 18, 12, 0)).szene).to.equal('komfort'); // Mittwoch
        expect(wochenplan.stand(p, ort(2026, 11, 23, 7, 0)).szene).to.equal('komfort'); // Montag vor 08:00
    });

    it('Zeitumstellung Maerz: 06:00 bleibt 06:00 Ortszeit, die Nacht ist eine Stunde kuerzer', () => {
        // Sonntag 28.03.2027, 02:00 -> 03:00
        const vor = ort(2027, 3, 28, 1, 30);
        const s = wochenplan.stand(plan, vor);
        expect(s.szene).to.equal('absenken');
        expect(new Date(s.naechster.zeit).getHours()).to.equal(7);
        expect(new Date(s.naechster.zeit).getMinutes()).to.equal(30);
        expect(s.naechster.zeit - vor).to.equal(5 * 3600000); // 1:30 -> 7:30 sind nur 5 h
        // Schaltpunkt in der Luecke (02:30 gibt es nicht) faellt auf 03:30 Ortszeit
        const luecke = wochenplan.planLesen(
            [
                [],
                [],
                [],
                [],
                [],
                [],
                [
                    { t: 0, s: 'absenken' },
                    { t: 150, s: 'komfort' },
                ],
            ],
            szenen,
        ).plan;
        const l = wochenplan.stand(luecke, vor);
        expect(l.naechster.zeit - vor).to.equal(3600000);
        expect(wochenplan.stand(luecke, vor + 3600000).szene).to.equal('komfort');
    });

    it('Zeitumstellung Oktober: doppelte Stunde schaltet einmal, 06:00 bleibt 06:00', () => {
        // Sonntag 25.10.2026, 03:00 -> 02:00
        const doppelt = wochenplan.planLesen(
            [
                [],
                [],
                [],
                [],
                [],
                [],
                [
                    { t: 0, s: 'absenken' },
                    { t: 150, s: 'komfort' },
                    { t: 360, s: 'aus' },
                ],
            ],
            szenen,
        ).plan;
        const start = ort(2026, 10, 25, 1, 0);
        let wechsel = 0;
        let letzte = null;
        for (let t = start; t < start + 8 * 3600000; t += 60000) {
            const s = wochenplan.stand(doppelt, t).szene;
            if (s !== letzte) {
                wechsel++;
                letzte = s;
            }
        }
        expect(wechsel).to.equal(3); // absenken -> komfort -> aus, kein Zurueckspringen
        const sechs = ort(2026, 10, 25, 6, 0);
        expect(wochenplan.stand(doppelt, sechs - 60000).szene).to.equal('komfort');
        expect(wochenplan.stand(doppelt, sechs).szene).to.equal('aus');
        expect(sechs - start).to.equal(6 * 3600000); // 01:00 -> 06:00 dauert 6 h
    });

    it('Feiertage: Ostern, bundesweite Tage, eigene Liste; Feiertag nutzt den Sonntagsplan', () => {
        expect(wochenplan.ostern(2026)).to.eql([4, 5]);
        expect(wochenplan.ostern(2027)).to.eql([3, 28]);
        const f = wochenplan.feiertageDE(2026);
        for (const tag of [
            '2026-01-01',
            '2026-04-03',
            '2026-04-06',
            '2026-05-01',
            '2026-05-14',
            '2026-05-25',
            '2026-10-03',
            '2026-12-25',
            '2026-12-26',
        ]) {
            expect(f.has(tag), tag).to.equal(true);
        }
        const eigene = wochenplan.feiertageLesen('24.12., 2026-11-18; 31.12.2026');
        expect(wochenplan.istFeiertag(new Date(2026, 11, 24), { eigene })).to.equal(true);
        expect(wochenplan.istFeiertag(new Date(2027, 11, 24), { eigene })).to.equal(true);
        expect(wochenplan.istFeiertag(new Date(2026, 10, 18), { eigene })).to.equal(true);
        expect(wochenplan.istFeiertag(new Date(2027, 11, 31), { eigene })).to.equal(false);
        // Freitag 25.12.2026 07:00: Werktagsplan = Komfort (seit 06:00), Sonntagsplan = Absenken (bis 07:30)
        const zeit = ort(2026, 12, 25, 7, 0);
        expect(wochenplan.stand(plan, zeit).szene).to.equal('komfort');
        const mit = wochenplan.stand(plan, zeit, { feiertagSonntag: true, deutschland: true });
        expect(mit.szene).to.equal('absenken');
        expect(mit.quelle).to.equal('feiertag');
    });

    it('Abwesenheit ueberlagert den Plan und endet in der dann gueltigen Szene', () => {
        const abw = wochenplan.abwesenheitLesen(
            { von: ort(2026, 11, 21, 10), bis: ort(2026, 11, 23, 17), szene: 'abwesend' },
            szenen,
        );
        const vorher = wochenplan.stand(plan, ort(2026, 11, 21, 9), { abwesenheit: abw });
        expect(vorher.szene).to.equal('komfort');
        expect(vorher.naechster).to.eql({ zeit: abw.von, szene: 'abwesend' });
        const drin = wochenplan.stand(plan, ort(2026, 11, 22, 12), { abwesenheit: abw });
        expect(drin).to.include({ szene: 'abwesend', quelle: 'abwesenheit' });
        expect(drin.naechster).to.eql({ zeit: abw.bis, szene: 'komfort' }); // Montag 17:00 = Komfort
        expect(wochenplan.abwesenheitLesen('{"von":5,"bis":3,"szene":"aus"}', szenen)).to.equal(null);
        expect(wochenplan.abwesenheitLesen('{"von":1,"bis":3,"szene":"x"}', szenen)).to.equal(null);
        expect(wochenplan.abwesenheitLesen('kaputt', szenen)).to.equal(null);
    });
});

describe('Regelung: Feuchte und Taupunkt', () => {
    const k = feuchte.konfigPruefen({}).konfig;
    const T = ort(2026, 7, 15, 14);
    const min = n => n * 60000;

    it('Taupunkt nach Magnus', () => {
        expect(feuchte.taupunkt(20, 50)).to.be.closeTo(9.3, 0.15);
        expect(feuchte.taupunkt(25, 70)).to.be.closeTo(19.1, 0.15);
        expect(feuchte.taupunkt(20, 100)).to.be.closeTo(20, 0.05);
        expect(feuchte.taupunkt(20, 0)).to.equal(null);
        expect(feuchte.taupunkt(NaN, 50)).to.equal(null);
    });

    it('Konfiguration: verdrehte Grenzen werden abgelehnt', () => {
        expect(feuchte.konfigPruefen({ dtpEin: 6, dtpAus: 4 }).fehler).to.match(/ΔTP/);
        expect(feuchte.konfigPruefen({ rhEin: 50, rhAus: 60 }).fehler).to.match(/Feuchte/);
        expect(feuchte.konfigPruefen({ massnahme: 'quatsch' }).fehler).to.match(/Maßnahme/);
        expect(feuchte.konfigPruefen({ dtpEin: 'abc' }).fehler).to.match(/keine Zahl/);
    });

    it('Eingriff, Mindestlaufzeit, Ende mit Pause, erneuter Eingriff erst nach der Pause', () => {
        const kuehl = { power: true, mode: 'cool', heizt: false, erlaubt: true };
        let r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 72 }, k, null, T);
        expect(r.ergebnis).to.include({ bedarf: true, massnahme: 'entfeuchten' });
        // nach 5 min schon trocken: Mindestlaufzeit haelt
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 50 }, k, r.zustand, T + min(5));
        expect(r.ergebnis.bedarf).to.equal(true);
        expect(r.ergebnis.grund).to.match(/Mindestlaufzeit/);
        // nach 20 min: Ende, Pause
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 50 }, k, r.zustand, T + min(20));
        expect(r.ergebnis.bedarf).to.equal(false);
        expect(r.zustand.pauseBis).to.equal(T + min(50));
        // wieder feucht waehrend der Pause: kein Eingriff
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 75 }, k, r.zustand, T + min(30));
        expect(r.ergebnis.bedarf).to.equal(false);
        expect(r.ergebnis.grund).to.match(/Pause/);
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 75 }, k, r.zustand, T + min(51));
        expect(r.ergebnis.bedarf).to.equal(true);
    });

    it('Lüfternachlauf: ab Werk aus; eingestellt folgt er nur einem wirklichen Entfeuchten und endet nach der Zeit', () => {
        const kuehl = { power: true, mode: 'cool', heizt: false, erlaubt: true };
        expect(feuchte.VORGABEN.nachlaufMin).to.equal(0);
        // ab Werk: kein Nachlauf
        let r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 72 }, k, null, T);
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 50 }, k, r.zustand, T + min(20));
        expect(r.ergebnis.nachlauf).to.equal(false);
        expect(r.zustand.nachlaufBis).to.equal(0);
        // 15 min eingestellt
        const kn = feuchte.konfigPruefen({ nachlaufMin: 15 }).konfig;
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 72 }, kn, null, T);
        expect(r.ergebnis.nachlauf).to.equal(false);
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 50 }, kn, r.zustand, T + min(20));
        expect(r.ergebnis).to.include({ bedarf: false, nachlauf: true });
        expect(r.ergebnis.grund).to.match(/Lüfter läuft noch 15 min nach/);
        // der Zustand besteht nur aus Zeitstempeln: ein Neustart setzt den Nachlauf fort
        expect(r.zustand.nachlaufBis).to.equal(T + min(35));
        const nachNeustart = JSON.parse(JSON.stringify(r.zustand));
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 50 }, kn, nachNeustart, T + min(30));
        expect(r.ergebnis.nachlauf).to.equal(true);
        expect(r.ergebnis.grund).to.match(/noch 5 min/);
        r = feuchte.bewerten({ ...kuehl, raum: 25, feuchte: 50 }, kn, r.zustand, T + min(35));
        expect(r.ergebnis.nachlauf).to.equal(false);
        expect(r.zustand.nachlaufBis).to.equal(0);
        // die Pause zählt weiter ab dem Ende des Entfeuchtens, nicht ab dem Ende des Nachlaufs
        expect(r.zustand.pauseBis).to.equal(T + min(50));
    });

    it('Lüfternachlauf: auch nach der Höchstlaufzeit; nicht nach „nur melden“ oder „Ziel senken“', () => {
        const kn = feuchte.konfigPruefen({ nachlaufMin: 10 }).konfig;
        const e = { power: true, mode: 'cool', heizt: false, erlaubt: true, raum: 25, feuchte: 80 };
        let r = feuchte.bewerten(e, kn, null, T);
        r = feuchte.bewerten(e, kn, r.zustand, T + min(121));
        expect(r.ergebnis).to.include({ bedarf: false, nachlauf: true });
        const senken = feuchte.konfigPruefen({ nachlaufMin: 10, massnahme: 'zielSenken' }).konfig;
        r = feuchte.bewerten(e, senken, null, T);
        r = feuchte.bewerten({ ...e, feuchte: 50 }, senken, r.zustand, T + min(20));
        expect(r.ergebnis.nachlauf).to.equal(false);
        // Anlage heizte: es wurde nur gemeldet, der Wärmetauscher war nie nass
        const heiz = { ...e, mode: 'heat', heizt: true };
        r = feuchte.bewerten(heiz, kn, null, T);
        r = feuchte.bewerten({ ...heiz, feuchte: 50 }, kn, r.zustand, T + min(20));
        expect(r.ergebnis.nachlauf).to.equal(false);
    });

    it('Lüfternachlauf endet sofort: Feuchteregelung aus, Anlage soll aus sein, es muss geheizt werden, neues Entfeuchten', () => {
        const kn = feuchte.konfigPruefen({ nachlaufMin: 30, pauseMin: 5 }).konfig;
        const kuehl = { power: true, mode: 'cool', heizt: false, erlaubt: true, raum: 25, feuchte: 50 };
        const start = () => {
            const r = feuchte.bewerten({ ...kuehl, feuchte: 72 }, kn, null, T);
            return feuchte.bewerten(kuehl, kn, r.zustand, T + min(20)).zustand;
        };
        for (const [name, lage] of [
            ['aus', { erlaubt: false }],
            ['Anlage aus', { power: false }],
            ['heizen', { mode: 'heat', heizt: true }],
        ]) {
            const r = feuchte.bewerten({ ...kuehl, ...lage }, kn, start(), T + min(22));
            expect(r.ergebnis.nachlauf, name).to.equal(false);
            expect(r.zustand.nachlaufBis, name).to.equal(0);
        }
        // nach der (kurzen) Pause wieder zu feucht: es wird entfeuchtet, nicht nachgelüftet
        const r = feuchte.bewerten({ ...kuehl, feuchte: 75 }, kn, start(), T + min(26));
        expect(r.ergebnis).to.include({ bedarf: true, massnahme: 'entfeuchten', nachlauf: false });
        expect(r.zustand.nachlaufBis).to.equal(0);
    });

    it('Lüfternachlauf: Einstellung 0 bis 60 min, Unsinn wird abgelehnt', () => {
        expect(feuchte.konfigPruefen({ nachlaufMin: 60 }).fehler).to.equal(null);
        expect(feuchte.konfigPruefen({ nachlaufMin: '' }).konfig.nachlaufMin).to.equal(0);
        expect(feuchte.konfigPruefen({ nachlaufMin: 61 }).fehler).to.match(/Lüfternachlauf/);
        expect(feuchte.konfigPruefen({ nachlaufMin: -1 }).fehler).to.match(/Lüfternachlauf/);
    });

    it('Hysterese: zwischen Ein- und Aus-Grenze bleibt der Zustand wie er ist', () => {
        const e = { power: true, mode: 'cool', heizt: false, erlaubt: true, raum: 25, feuchte: 62 };
        expect(feuchte.bewerten(e, k, null, T).ergebnis.bedarf).to.equal(false);
        const an = feuchte.bewerten({ ...e, feuchte: 70 }, k, null, T);
        expect(feuchte.bewerten(e, k, an.zustand, T + min(40)).ergebnis.bedarf).to.equal(true);
    });

    it('Hoechstlaufzeit beendet einen Eingriff, der sein Ziel nicht erreicht', () => {
        const e = { power: true, mode: 'cool', heizt: false, erlaubt: true, raum: 25, feuchte: 80 };
        const an = feuchte.bewerten(e, k, null, T);
        const r = feuchte.bewerten(e, k, an.zustand, T + min(121));
        expect(r.ergebnis.bedarf).to.equal(false);
        expect(r.ergebnis.grund).to.match(/Höchstlaufzeit/);
    });

    it('Heizbetrieb, Geraet aus, kaputter Fuehler: kein Eingriff in die Anlage', () => {
        const feucht = { raum: 20, feuchte: 80, erlaubt: true };
        expect(
            feuchte.bewerten({ ...feucht, power: true, mode: 'heat', heizt: true }, k, null, T).ergebnis.massnahme,
        ).to.equal('melden');
        expect(
            feuchte.bewerten({ ...feucht, power: false, mode: 'cool', heizt: false }, k, null, T).ergebnis.massnahme,
        ).to.equal('melden');
        const kaputt = feuchte.bewerten(
            { raum: 20, feuchte: null, erlaubt: true, power: true, mode: 'cool' },
            k,
            null,
            T,
        );
        expect(kaputt.ergebnis).to.include({ bedarf: false, zustand: 'fault' });
        const senken = feuchte.konfigPruefen({ massnahme: 'zielSenken' }).konfig;
        expect(
            feuchte.bewerten({ ...feucht, power: true, mode: 'cool', heizt: false }, senken, null, T).ergebnis
                .massnahme,
        ).to.equal('zielSenken');
        expect(
            feuchte.bewerten({ ...feucht, power: true, mode: 'dry', heizt: false }, senken, null, T).ergebnis.massnahme,
        ).to.equal('melden');
    });

    it('Neustart mitten im Entfeuchten: die Mindestlaufzeit laeuft weiter', () => {
        const e = { power: true, mode: 'cool', heizt: false, erlaubt: true, raum: 25, feuchte: 72 };
        const an = feuchte.bewerten(e, k, null, T);
        const z = zustand.leer();
        z.feuchte = an.zustand;
        const wieder = zustand.lesen(zustand.schreiben(z));
        const r = feuchte.bewerten({ ...e, feuchte: 50 }, k, wieder.feuchte, T + min(21));
        expect(r.ergebnis.bedarf).to.equal(false); // 21 min seit dem urspruenglichen Beginn
    });
});

describe('Regelung: Handeingriff', () => {
    const k = handeingriff.konfigPruefen({});
    const T = ort(2026, 11, 20, 18);
    const st = { power: true, mode: 'heat', target: 21, fan: 'auto' };

    it('erste Meldung lernt nur; Aenderung ohne eigenen Befehl sperrt bis zum Schaltpunkt', () => {
        let r = handeingriff.auswerten(st, null, k, T);
        expect(r).to.include({ gesperrt: false });
        r = handeingriff.auswerten({ ...st, target: 23 }, r.zustand, k, T + 60000, {
            naechsterSchaltpunkt: T + 2 * 3600000,
        });
        expect(r.neu).to.eql(['target']);
        expect(r.zustand.bis).to.equal(T + 2 * 3600000);
        expect(r.gesperrt).to.equal(true);
    });

    it('laengstens 4 Stunden, auch wenn der naechste Schaltpunkt spaeter liegt oder fehlt', () => {
        const a = handeingriff.auswerten(st, null, k, T);
        const r = handeingriff.auswerten({ ...st, fan: 'high' }, a.zustand, k, T + 1000, {
            naechsterSchaltpunkt: T + 9 * 3600000,
        });
        expect(r.zustand.bis).to.equal(T + 1000 + 4 * 3600000);
        const o = handeingriff.auswerten({ ...st, fan: 'high' }, a.zustand, k, T + 1000, {});
        expect(o.zustand.bis).to.equal(T + 1000 + 4 * 3600000);
    });

    it('eigener Befehl ist kein Handeingriff - auch nicht die Folge power bei mode', () => {
        let z = handeingriff.auswerten({ power: false }, null, k, T).zustand;
        z = handeingriff.befehlMerken(z, { mode: 'heat', target: 21 }, T + 1000);
        const r = handeingriff.auswerten(st, z, k, T + 5000);
        expect(r.neu).to.eql([]);
        // derselbe Wert nach Ablauf der Erklaerfrist zaehlt als Hand
        const z2 = handeingriff.befehlMerken(r.zustand, { target: 19 }, T + 6000);
        const spaet = handeingriff.auswerten({ ...st, target: 19 }, z2, k, T + 6000 + 10 * 60000);
        expect(spaet.neu).to.eql(['target']);
    });

    it('Modus dauer und nie; ignorierte Felder; Aufheben', () => {
        const a = handeingriff.auswerten(st, null, k, T);
        const dauer = handeingriff.konfigPruefen({ modus: 'dauer', stunden: 2 });
        expect(
            handeingriff.auswerten({ ...st, target: 25 }, a.zustand, dauer, T, { naechsterSchaltpunkt: T + 60000 })
                .zustand.bis,
        ).to.equal(T + 2 * 3600000);
        const nie = handeingriff.konfigPruefen({ modus: 'nie' });
        expect(handeingriff.auswerten({ ...st, target: 25 }, a.zustand, nie, T).gesperrt).to.equal(false);
        expect(handeingriff.auswerten({ ...st, target: 25 }, a.zustand, k, T, { ignoriere: ['target'] }).neu).to.eql(
            [],
        );
        const g = handeingriff.auswerten({ ...st, target: 25 }, a.zustand, k, T);
        expect(handeingriff.aufheben(g.zustand).bis).to.equal(0);
        expect(handeingriff.konfigPruefen({ stunden: 99 }).stunden).to.equal(handeingriff.STUNDEN_MAX);
    });

    it('erste Meldung nach Start/Neuverbinden: Stand wird uebernommen, kein Handeingriff; danach zaehlt er', () => {
        const vorher = handeingriff.auswerten(st, null, k, T).zustand; // Stand vom alten Broker
        const r = handeingriff.auswerten({ ...st, target: 24, fan: 'night' }, vorher, k, T + 60000, {
            ersteMeldung: true,
        });
        expect(r.neu).to.eql([]);
        expect(r.uebernommen).to.eql(['target', 'fan']);
        expect(r.gesperrt).to.equal(false);
        expect(r.zustand.bekannt).to.include({ target: 24, fan: 'night' });
        // ganz ohne Vorwissen (neues Geraet): nichts
        expect(handeingriff.auswerten({ ...st, target: 24 }, null, k, T, { ersteMeldung: true }).neu).to.eql([]);
        // eine bestehende Sperre bleibt
        const gesperrt = handeingriff.auswerten({ ...st, target: 25 }, vorher, k, T + 60000).zustand;
        const nach = handeingriff.auswerten(st, gesperrt, k, T + 120000, { ersteMeldung: true });
        expect(nach.gesperrt).to.equal(true);
        // laufender Betrieb danach: Aenderung von Hand wird erkannt
        expect(handeingriff.auswerten({ ...st, target: 22, fan: 'night' }, r.zustand, k, T + 120000).neu).to.eql(['target']);
    });
});

describe('Regelung: Fuehlerquellen', () => {
    const T = ort(2026, 11, 20, 18);
    const frisch = w => ({ wert: w, zeit: T - 60000 });

    it('auto: BLE vor Datenpunkt vor intern; aussen: Datenpunkt vor Aussengeraet', () => {
        expect(quellen.waehlen('raum', 'auto', { ble: frisch(21), dp: frisch(22), intern: frisch(23) }, T)).to.include({
            quelle: 'ble',
            stand: 'ok',
        });
        expect(quellen.waehlen('raum', 'auto', { dp: frisch(22), intern: frisch(23) }, T).quelle).to.equal('dp');
        expect(quellen.waehlen('raum', 'auto', { intern: frisch(23) }, T).quelle).to.equal('intern');
        expect(quellen.waehlen('aussen', 'auto', { dp: frisch(4), intern: frisch(5) }, T).messung.wert).to.equal(4);
    });

    it('Rueckfall bei veraltetem, nicht numerischem oder unplausiblem Wert - mit Klartext', () => {
        const alt = quellen.waehlen('raum', 'dp', { dp: { wert: 22, zeit: T - 47 * 60000 }, intern: frisch(23) }, T);
        expect(alt).to.include({ quelle: 'intern', stand: 'fallback' });
        expect(alt.text).to.match(/Datenpunkt veraltet \(47 min\)/);
        expect(quellen.waehlen('raum', 'dp', { dp: frisch('n/a'), intern: frisch(23) }, T).text).to.match(/keine Zahl/);
        expect(quellen.waehlen('feuchte', 'auto', { dp: frisch(140), intern: frisch(50) }, T).quelle).to.equal(
            'intern',
        );
        expect(quellen.waehlen('raum', 'dp', { dp: null, intern: frisch(23) }, T).text).to.match(/kein Wert/);
    });

    it('nichts brauchbar: Messung null, Zustand fehlt', () => {
        const r = quellen.waehlen('aussen', 'auto', { intern: { wert: 5, zeit: T - 2 * 3600000 } }, T);
        expect(r).to.include({ messung: null, stand: 'missing' });
        expect(quellen.waehlen('aussen', 'auto', {}, T).text).to.equal('kein Sensor vorhanden');
    });

    it('traeger Fremdfuehler: schnelle Aenderungen vom Anlagenfuehler, auf Dauer der Fremdwert', () => {
        const tau = 30 * 60000;
        let r = quellen.mischen(20, 20.5, null, T, tau);
        expect(r.wert).to.equal(20); // Start: nur der Fremdwert
        // Anlage heizt: intern steigt um 1 K, fremd merkt noch nichts
        r = quellen.mischen(20, 21.5, r.zustand, T + 60000, tau);
        expect(r.wert).to.be.closeTo(21, 0.1);
        // intern bleibt oben, der schnelle Anteil klingt ab
        let z = r.zustand;
        for (let i = 2; i <= 180; i++) {
            r = quellen.mischen(20, 21.5, z, T + i * 60000, tau);
            z = r.zustand;
        }
        expect(r.wert).to.equal(20);
        // Luecke (Neustart): neu aufsetzen; ohne Anlagenfuehler oder ausgeschaltet: unveraendert
        expect(quellen.mischen(20, 25, z, T + 10 * 3600000, tau).wert).to.equal(20);
        expect(quellen.mischen(20, null, z, T, tau).wert).to.equal(20);
        expect(quellen.mischen(20, 21.5, z, T, 0).wert).to.equal(20);
        // Sprung des Anlagenfuehlers ist auf 2 K begrenzt
        const a = quellen.mischen(20, 20, null, T, tau);
        expect(quellen.mischen(20, 30, a.zustand, T + 60000, tau).wert).to.equal(22);
    });

    it('feste Wahl "intern" nimmt den BLE-Wert nicht', () => {
        expect(quellen.waehlen('raum', 'intern', { ble: frisch(21), intern: frisch(23) }, T)).to.include({
            quelle: 'intern',
            stand: 'ok',
        });
    });
});

describe('Regelung: Sender der Szenenfelder', () => {
    const T = ort(2026, 11, 20, 18);
    const an = { power: true, mode: 'heat', target: 21, fan: 'auto' };

    it('Einschalten geht ueber mode; aus nur power; nichts bei Gleichstand', () => {
        expect(sender.abweichung(an, { power: false, mode: 'heat', target: 19, fan: 'auto' })).to.eql({
            mode: 'heat',
            target: 21,
        });
        expect(sender.abweichung({ power: false }, an)).to.eql({ power: false });
        expect(sender.abweichung({ power: false }, { power: false })).to.eql({});
        expect(sender.abweichung(an, an)).to.eql({});
        expect(sender.abweichung({ target: 22 }, { power: false, target: 21 })).to.eql({});
    });

    it('nur Felder, die das Geraet meldet', () => {
        expect(sender.abweichung(an, { power: true, mode: 'cool', target: 21 })).to.eql({ mode: 'heat' });
        expect(sender.abweichung(an, { power: false, target: 20 })).to.eql({ power: true, target: 21 });
    });

    it('wartet auf Bestaetigung, wiederholt hoechstens dreimal, gibt dann Ruhe', () => {
        const status = { ...an, target: 19 };
        let r = sender.planen({ wunsch: an, status, zustand: null, jetzt: T });
        expect(r.befehle).to.eql({ target: 21 });
        r = sender.planen({ wunsch: an, status, zustand: r.zustand, jetzt: T + 30000 });
        expect(r.befehle).to.eql({});
        expect(r.wartet).to.eql(['target']);
        let gesendet = 1;
        for (let t = T + 60000; t < T + 3600000; t += 60000) {
            r = sender.planen({ wunsch: an, status, zustand: r.zustand, jetzt: t });
            gesendet += Object.keys(r.befehle).length;
        }
        expect(gesendet).to.equal(3);
        expect(r.abgelehnt).to.eql(['target']);
        // neuer Wunsch: wieder frei
        r = sender.planen({ wunsch: { ...an, target: 22 }, status, zustand: r.zustand, jetzt: T + 3600000 });
        expect(r.befehle).to.eql({ target: 22 });
    });

    it('failed-set beendet die Wiederholung sofort', () => {
        const status = { ...an, fan: 'high' };
        let r = sender.planen({ wunsch: an, status, zustand: null, jetzt: T });
        const z = sender.ablehnen(r.zustand, ['fan'], T + 13000);
        r = sender.planen({ wunsch: an, status, zustand: z, jetzt: T + 60000 });
        expect(r.befehle).to.eql({});
        expect(r.abgelehnt).to.eql(['fan']);
    });

    it('Obergrenze je Stunde', () => {
        let z = null;
        let gesendet = 0;
        for (let i = 0; i < 200; i++) {
            const r = sender.planen({
                wunsch: { ...an, target: 18 + (i % 5) },
                status: { ...an, target: 30 },
                zustand: z,
                jetzt: T + i * 10000,
            });
            z = r.zustand;
            gesendet += Object.keys(r.befehle).length;
        }
        expect(gesendet).to.equal(sender.GRENZEN.proStunde);
    });
});

describe('Regelung: Koordinator (Vorrang)', () => {
    const T = ort(2026, 11, 20, 18);
    const k = {
        betrieb: 'adapter',
        bedarf: bedarf.konfigPruefen({}).konfig,
        feuchte: feuchte.konfigPruefen({}).konfig,
        frostAb: 0,
        frostZiel: 10,
        band: 0.5,
        fuehlerWeg: 'modul',
        korrAbstandMs: 20 * 60000,
        korrTotK: 0.3,
        korrMaxK: 3,
    };
    const m = (wert, quelle = 'intern') => ({
        messung: wert === null ? null : { wert, zeit: T - 30000 },
        quelle: wert === null ? null : quelle,
        stand: 'ok',
        text: 'x',
    });
    const eingang = (ueber = {}) => ({
        status: { power: true, mode: 'heat', target: 21, fan: 'auto', demand: 100 },
        fuehler: { aussen: m(5), raum: m(21), feuchte: m(50) },
        schalter: { plan: true, feuchte: true, bedarf: true },
        szene: szenen.get('komfort'),
        gesperrt: false,
        faehig: 'yes',
        vortag: null,
        ...ueber,
    });

    it('Plan liefert den Wunsch, Bedarf die Grenze, der Deckel der Szene begrenzt', () => {
        const r = koordinator.koordinieren(eingang(), k, null, T);
        expect(r.wunsch).to.eql({ power: true, mode: 'heat', target: 21, fan: 'auto' });
        expect(r.demand).to.equal(60); // Kennlinie bei 5 °C: ~61 % -> 60
        const ab = koordinator.koordinieren(
            eingang({
                szene: { ...szenen.get('absenken'), deckel: 40 },
                fuehler: { aussen: m(5), raum: m(20.2), feuchte: m(50) },
            }),
            k,
            null,
            T,
        );
        expect(ab.demand).to.equal(40);
        expect(ab.gruende.join(' ')).to.match(/Höchstleistung/);
    });

    it('Stufe "Aus" ohne Bedarfsregelung: keine Leistungsgrenze (eine ausgeschaltete Anlage lehnt demand ab)', () => {
        // Befund 15.12.2026: Plan schaltet aus, die Stufe hat bedarf:false -> bisher demand 100 an die ausgeschaltete Anlage
        const stufeAus = { ...szenen.get('komfort'), name: 'Aus', power: false, bedarf: false };
        const laeuftNoch = koordinator.koordinieren(eingang({ szene: stufeAus }), k, null, T);
        expect(laeuftNoch.wunsch.power).to.equal(false);
        expect(laeuftNoch.demand).to.equal(null);
        expect(laeuftNoch.weg).to.eql({ art: 'neutral' });
        const schonAus = koordinator.koordinieren(
            eingang({ szene: stufeAus, status: { power: false, mode: 'heat', target: 21, fan: 'auto', demand: 60 } }),
            k,
            null,
            T,
        );
        expect(schonAus.demand).to.equal(null);
        // Plan gesperrt (Handeingriff) und Anlage von Hand aus: ebenfalls nichts senden
        const hand = koordinator.koordinieren(
            eingang({
                szene: { ...szenen.get('komfort'), bedarf: false },
                gesperrt: true,
                status: { power: false, mode: 'heat', target: 21, fan: 'auto', demand: 60 },
            }),
            k,
            null,
            T,
        );
        expect(hand.demand).to.equal(null);
        // laufende Anlage, Stufe ohne Bedarfsregelung: weiterhin 100
        expect(koordinator.koordinieren(eingang({ szene: { ...szenen.get('komfort'), bedarf: false } }), k, null, T).demand).to.equal(100);
    });

    it('Rechenweg (`weg`): der Koordinator ergaenzt Hoechstleistung der Stufe, Stufe ohne Bedarfsregelung, "ruht" und "nicht faehig"', () => {
        const frei = koordinator.koordinieren(eingang(), k, null, T);
        expect(frei.weg).to.include({ art: 'normal', strategie: 'kennlinie', sollwert: 60 });
        expect(frei.weg.deckel).to.equal(undefined);
        const ab = koordinator.koordinieren(eingang({ szene: { ...szenen.get('absenken'), deckel: 40 }, fuehler: { aussen: m(5), raum: m(20.2), feuchte: m(50) } }), k, null, T);
        expect(ab.weg.deckel).to.eql({ stufe: szenen.get('absenken').name, wert: 40 });
        expect(ab.weg.sollwert).to.be.above(40); // der Wert der Regelung; gesendet wird der Deckel
        const ohne = koordinator.koordinieren(eingang({ szene: { ...szenen.get('komfort'), bedarf: false } }), k, null, T);
        expect(ohne.weg).to.eql({ art: 'stufeOhne', stufe: szenen.get('komfort').name, sollwert: 100 });
        expect(koordinator.koordinieren(eingang({ faehig: 'no' }), k, null, T).weg).to.eql({ art: 'nichtFaehig' });
        const auto = koordinator.koordinieren(eingang(), { ...k, betrieb: 'faikout' }, null, T);
        expect(auto.weg).to.eql({ art: 'ruhtAuto' });
        const aus = koordinator.koordinieren(eingang({ status: { power: false, mode: 'heat', target: 21, fan: 'auto', demand: 100 }, szene: null }), k, null, T);
        expect(aus.weg).to.eql({ art: 'neutral' });
    });

    describe('Powerful (Turbo) in der Temperaturstufe', () => {
        const turboStufe = { ...szenen.get('komfort'), powerful: true };
        const laeuft = { power: true, mode: 'heat', target: 21, fan: 'auto', demand: 100, powerful: false };

        it('Stufen ohne die Einstellung (alle bestehenden Pläne): nie ein Powerful-Befehl', () => {
            expect(szenen.get('komfort').powerful).to.equal(false);
            const r = koordinator.koordinieren(eingang({ status: laeuft }), k, null, T);
            expect(r.turbo).to.equal(false);
            expect(r.zustand.koordinator.turboStufe).to.equal(undefined);
            expect(wochenplan.szenenLesen([{ name: 'A', soll: 21, powerful: true }, { name: 'B', soll: 20, powerful: 'x' }, { name: 'C', soll: 20 }]).szenen.get('a').powerful).to.equal(true);
            expect(wochenplan.szenenLesen([{ name: 'B', soll: 20, powerful: 'x' }]).szenen.get('b').powerful).to.equal(false);
        });

        it('einmal beim Eintritt in die Stufe - erst wenn die Anlage in der Betriebsart der Stufe läuft; die Anlage beendet es selbst', () => {
            // Anlage noch aus: erst einschalten
            let r = koordinator.koordinieren(eingang({ szene: turboStufe, status: { ...laeuft, power: false } }), k, null, T);
            expect(r.turbo).to.equal(false);
            expect(r.wunsch.power).to.equal(true);
            // läuft: genau ein Befehl
            r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), k, r.zustand, T + 60000);
            expect(r.turbo).to.equal(true);
            expect(r.gruende.join(' ')).to.match(/Powerful/);
            // weitere Schritte, auch nachdem die Anlage Powerful nach 20 min selbst beendet hat: kein zweiter Befehl
            r = koordinator.koordinieren(eingang({ szene: turboStufe, status: { ...laeuft, powerful: true } }), k, r.zustand, T + 120000);
            expect(r.turbo).to.equal(false);
            r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), k, JSON.parse(JSON.stringify(r.zustand)), T + 30 * 60000);
            expect(r.turbo).to.equal(false);
            // andere Stufe, später wieder diese: neuer Eintritt
            r = koordinator.koordinieren(eingang({ status: laeuft }), k, r.zustand, T + 40 * 60000);
            expect(r.zustand.koordinator.turboStufe).to.equal(undefined);
            r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), k, r.zustand, T + 50 * 60000);
            expect(r.turbo).to.equal(true);
        });

        it('Anlage hat Powerful schon an: kein Befehl; Anlage ohne diese Funktion: nie', () => {
            const an = koordinator.koordinieren(eingang({ szene: turboStufe, status: { ...laeuft, powerful: true } }), k, null, T);
            expect(an.turbo).to.equal(false);
            expect(an.zustand.koordinator.turboStufe).to.equal('komfort');
            const ohne = { ...laeuft };
            delete ohne.powerful;
            const r = koordinator.koordinieren(eingang({ szene: turboStufe, status: ohne }), k, null, T);
            expect(r.turbo).to.equal(false);
            expect(r.demand).to.equal(60); // und die Leistungsgrenze regelt normal
        });

        it('Leistungsgrenze: 20 min lang 100 %, danach regelt die Bedarfsregelung wieder', () => {
            let r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), k, null, T);
            expect(r.demand).to.equal(100);
            expect(r.gruende.join(' ')).to.match(/100 %/);
            r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), k, r.zustand, T + 19 * 60000);
            expect(r.demand).to.equal(100);
            r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), k, r.zustand, T + 20 * 60000);
            expect(r.demand).to.equal(60);
        });

        it('Vorrang: Handeingriff, Frostschutz und „Modul regelt selbst“ lösen kein Powerful aus; nach der Sperre gilt der Eintritt noch', () => {
            let r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft, gesperrt: true }), k, null, T);
            expect(r.turbo).to.equal(false);
            r = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), k, r.zustand, T + 60000);
            expect(r.turbo).to.equal(true);
            const frost = koordinator.koordinieren(
                eingang({ szene: turboStufe, status: laeuft, fuehler: { aussen: m(-5), raum: m(4), feuchte: m(50) } }),
                { ...k, frostAb: 8, frostZiel: 10 },
                null,
                T,
            );
            expect(frost.turbo).to.equal(false);
            const selbst = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft }), { ...k, betrieb: 'faikout' }, null, T);
            expect(selbst.turbo).to.equal(false);
            // Wochenplan aus: nichts
            const aus = koordinator.koordinieren(eingang({ szene: turboStufe, status: laeuft, schalter: { plan: false, feuchte: true, bedarf: true } }), k, null, T);
            expect(aus.turbo).to.equal(false);
        });
    });

    it('Szene Aus: Geraet aus, keine Leistungsgrenze (bis 1.2.9: 100 - die ausgeschaltete Anlage lehnte das ab)', () => {
        const r = koordinator.koordinieren(eingang({ szene: szenen.get('aus') }), k, null, T);
        expect(r.wunsch).to.eql({ power: false });
        expect(r.demand).to.equal(null);
    });

    it('Handeingriff sperrt Plan und Szenen, die Leistungsgrenze laeuft weiter', () => {
        const r = koordinator.koordinieren(
            eingang({ gesperrt: true, status: { power: true, mode: 'heat', target: 24, fan: 'high', demand: 100 } }),
            k,
            null,
            T,
        );
        expect(r.wunsch).to.eql({});
        expect(r.zustandText).to.equal('manual');
        expect(r.demand).to.be.a('number');
        // 2 K unter dem von Hand gewaehlten Ziel (24) -> 100 %
        const kalt = koordinator.koordinieren(
            eingang({ gesperrt: true, status: { power: true, mode: 'heat', target: 24, fan: 'auto', demand: 60 } }),
            k,
            null,
            T,
        );
        expect(kalt.demand).to.equal(100);
    });

    it('2 K hinter dem Ziel: 100 % auch gegen den Deckel der Szene', () => {
        const r = koordinator.koordinieren(
            eingang({ fuehler: { aussen: m(5), raum: m(18.5), feuchte: m(50) }, szene: szenen.get('absenken') }),
            k,
            null,
            T,
        );
        expect(r.demand).to.equal(60); // Ziel der Szene ist 19 -> nur 0,5 K, Deckel 60 greift
        const weit = koordinator.koordinieren(
            eingang({ fuehler: { aussen: m(5), raum: m(16.5), feuchte: m(50) }, szene: szenen.get('absenken') }),
            k,
            null,
            T,
        );
        expect(weit.demand).to.equal(100);
        // 100 % aus der Kennlinie allein (Obergrenze 100, -10 °C, Raum am Ziel) ist KEINE volle Freigabe:
        // die Hoechstleistung der Temperaturstufe gilt weiter
        const kalt = koordinator.koordinieren(
            eingang({ fuehler: { aussen: m(-15), raum: m(19), feuchte: m(50) }, szene: szenen.get('absenken') }),
            k,
            null,
            T,
        );
        expect(kalt.demand).to.equal(60);
    });

    it('Ueberheizschutz: 1,5 K ueber dem Ziel -> Mindeststufe, aber nicht unter die Untergrenze der Anlage (40 %)', () => {
        const warm = koordinator.koordinieren(
            eingang({ fuehler: { aussen: m(5), raum: m(22.6), feuchte: m(50) } }),
            k,
            null,
            T,
        );
        expect(warm.demand).to.equal(40);
        expect(warm.gruende.join(' ')).to.match(/Überheizschutz/).and.to.match(/begrenzt auf die Untergrenze 40 %/);
        // mit Untergrenze 30 % gilt die Mindeststufe 30 %
        const tief = { ...k, bedarf: bedarf.konfigPruefen({ untergrenze: 30 }).konfig };
        expect(
            koordinator.koordinieren(eingang({ fuehler: { aussen: m(5), raum: m(22.6), feuchte: m(50) } }), tief, null, T)
                .demand,
        ).to.equal(30);
        const knapp = koordinator.koordinieren(
            eingang({ fuehler: { aussen: m(5), raum: m(22.3), feuchte: m(50) } }),
            k,
            null,
            T,
        );
        expect(knapp.demand).to.be.above(40);
        const aus = { ...k, bedarf: bedarf.konfigPruefen({ ueberAbK: 0 }).konfig };
        expect(
            koordinator.koordinieren(eingang({ fuehler: { aussen: m(5), raum: m(23), feuchte: m(50) } }), aus, null, T)
                .demand,
        ).to.equal(45);
    });

    it('Frostschutz steht ueber dem Plan und ueber dem Handeingriff', () => {
        const kf = { ...k, frostAb: 8 };
        const e = eingang({
            szene: szenen.get('aus'),
            status: { power: false },
            fuehler: { aussen: m(-5), raum: m(6), feuchte: m(50) },
        });
        const r = koordinator.koordinieren(e, kf, null, T);
        expect(r.wunsch).to.include({ power: true, mode: 'heat', target: 10 });
        // Handeingriff sperrt nur Plan und Szenen - der Frostschutz bleibt
        const hand = koordinator.koordinieren({ ...e, gesperrt: true }, kf, null, T);
        expect(hand.wunsch).to.include({ power: true, mode: 'heat', target: 10 });
        // Hysterese: bei 8,5 °C bleibt der Schutz, bei 9,5 °C endet er
        const bleibt = koordinator.koordinieren(
            { ...e, fuehler: { ...e.fuehler, raum: m(8.5) } },
            kf,
            r.zustand,
            T + 60000,
        );
        expect(bleibt.zustand.koordinator.frost).to.equal(true);
        const ende = koordinator.koordinieren(
            { ...e, fuehler: { ...e.fuehler, raum: m(9.5) } },
            kf,
            bleibt.zustand,
            T + 120000,
        );
        expect(ende.wunsch).to.eql({ power: false });
    });

    it('Feuchte: Kuehlszene wird zu Entfeuchten; im Heizbetrieb nur Meldung; Szene ohne Feuchte laesst es', () => {
        const kuehl = { ...szenen.get('komfort'), mode: 'cool', soll: 24 };
        const e = eingang({
            szene: kuehl,
            status: { power: true, mode: 'cool', target: 24, fan: 'auto', demand: 100 },
            fuehler: { aussen: m(30), raum: m(25), feuchte: m(75) },
        });
        const r = koordinator.koordinieren(e, k, null, T);
        expect(r.wunsch.mode).to.equal('dry');
        expect(r.demand).to.equal(null); // dry = neutral fuer den Bedarf
        const heiz = koordinator.koordinieren(
            eingang({ fuehler: { aussen: m(5), raum: m(21), feuchte: m(80) } }),
            k,
            null,
            T,
        );
        expect(heiz.wunsch.mode).to.equal('heat');
        expect(heiz.feuchte.massnahme).to.equal('melden');
        const ohne = koordinator.koordinieren({ ...e, szene: { ...kuehl, feuchte: false } }, k, null, T);
        expect(ohne.wunsch.mode).to.equal('cool');
    });

    it('Feuchte ohne Plan: Betriebsart wird gemerkt und nach dem Eingriff wiederhergestellt', () => {
        const e = eingang({
            schalter: { plan: false, feuchte: true, bedarf: false },
            szene: null,
            status: { power: true, mode: 'cool', target: 24, fan: 'auto' },
            fuehler: { aussen: m(30), raum: m(25), feuchte: m(75) },
        });
        let r = koordinator.koordinieren(e, k, null, T);
        expect(r.wunsch).to.eql({ power: true, mode: 'dry' });
        // Anlage entfeuchtet, nach 25 min trocken
        const trocken = {
            ...e,
            status: { ...e.status, mode: 'dry' },
            fuehler: { aussen: m(30), raum: m(25), feuchte: m(50) },
        };
        r = koordinator.koordinieren(trocken, k, r.zustand, T + 25 * 60000);
        expect(r.wunsch).to.eql({ mode: 'cool' });
        r = koordinator.koordinieren(
            { ...trocken, status: { ...e.status, mode: 'cool' } },
            k,
            r.zustand,
            T + 26 * 60000,
        );
        expect(r.wunsch).to.eql({});
        expect(r.zustand.koordinator.feuchteVorMode).to.equal(undefined);
    });

    describe('Lüfternachlauf nach dem Entfeuchten', () => {
        const kn = { ...k, feuchte: { ...k.feuchte, nachlaufMin: 10 } };
        const ohnePlan = eingang({
            schalter: { plan: false, feuchte: true, bedarf: false },
            szene: null,
            status: { power: true, mode: 'cool', target: 24, fan: 'auto' },
            fuehler: { aussen: m(30), raum: m(25), feuchte: m(75) },
        });
        const trocken = { aussen: m(30), raum: m(25), feuchte: m(50) };
        const bisNachlauf = (basis, extra = {}) => {
            const r = koordinator.koordinieren(basis, kn, null, T);
            return koordinator.koordinieren(
                { ...basis, status: { ...basis.status, mode: 'dry' }, fuehler: trocken, ...extra },
                kn,
                r.zustand,
                T + 25 * 60000,
            );
        };

        it('ohne Plan: erst Lüften, dann die Betriebsart von vorher - auch über einen Neustart hinweg', () => {
            let r = bisNachlauf(ohnePlan);
            expect(r.wunsch).to.eql({ power: true, mode: 'fan_only' });
            expect(r.gruende.join(' ')).to.match(/Lüfter läuft noch 10 min nach/);
            expect(r.demand).to.equal(null);
            const lueftet = { ...ohnePlan, status: { ...ohnePlan.status, mode: 'fan_only' }, fuehler: trocken };
            // Neustart: nur der gesicherte Zustand bleibt
            r = koordinator.koordinieren(lueftet, kn, JSON.parse(JSON.stringify(r.zustand)), T + 30 * 60000);
            expect(r.wunsch).to.eql({ power: true, mode: 'fan_only' });
            r = koordinator.koordinieren(lueftet, kn, r.zustand, T + 35 * 60000);
            expect(r.wunsch).to.eql({ mode: 'cool' });
            r = koordinator.koordinieren({ ...lueftet, status: { ...ohnePlan.status, mode: 'cool' } }, kn, r.zustand, T + 36 * 60000);
            expect(r.wunsch).to.eql({});
            expect(r.zustand.koordinator.feuchteVorMode).to.equal(undefined);
            expect(r.zustand.koordinator.feuchteNachlauf).to.equal(undefined);
        });

        it('mit Plan: danach gilt wieder die Temperaturstufe; ab Werk (0 min) ändert sich nichts', () => {
            const kuehl = { ...szenen.get('komfort'), mode: 'cool', soll: 24 };
            const e = eingang({ szene: kuehl, status: { power: true, mode: 'cool', target: 24, fan: 'auto', demand: 100 }, fuehler: { aussen: m(30), raum: m(25), feuchte: m(75) } });
            let r = bisNachlauf(e);
            expect(r.wunsch).to.include({ power: true, mode: 'fan_only' });
            r = koordinator.koordinieren({ ...e, status: { ...e.status, mode: 'fan_only' }, fuehler: trocken }, kn, r.zustand, T + 36 * 60000);
            expect(r.wunsch.mode).to.equal('cool');
            // Vorgabe 0: direkt zurück wie bisher
            const alt = koordinator.koordinieren(e, k, null, T);
            const danach = koordinator.koordinieren({ ...e, status: { ...e.status, mode: 'dry' }, fuehler: trocken }, k, alt.zustand, T + 25 * 60000);
            expect(danach.wunsch.mode).to.equal('cool');
        });

        it('Vorrang bleibt: Handeingriff, Plan „Aus“, Heizen laut Plan, Frostschutz und laufender Solarüberschuss gehen vor', () => {
            // Handeingriff: nichts anfassen
            let r = bisNachlauf(ohnePlan, { gesperrt: true });
            expect(r.wunsch.mode).to.not.equal('fan_only');
            // Plan schaltet aus
            const kuehl = { ...szenen.get('komfort'), mode: 'cool', soll: 24 };
            const e = eingang({ szene: kuehl, status: { power: true, mode: 'cool', target: 24, fan: 'auto', demand: 100 }, fuehler: { aussen: m(30), raum: m(25), feuchte: m(75) } });
            r = bisNachlauf(e, { szene: szenen.get('aus') });
            expect(r.wunsch).to.eql({ power: false });
            expect(r.zustand.feuchte.nachlaufBis).to.equal(0);
            // Plan will heizen
            r = bisNachlauf(e, { szene: szenen.get('komfort') });
            expect(r.wunsch.mode).to.equal('heat');
            // Frostschutz
            const kFrost = { ...kn, frostAb: 8, frostZiel: 10 };
            const erst = koordinator.koordinieren(ohnePlan, kFrost, null, T);
            r = koordinator.koordinieren(
                { ...ohnePlan, status: { ...ohnePlan.status, mode: 'dry' }, fuehler: { aussen: m(0), raum: m(5), feuchte: m(50) } },
                kFrost,
                erst.zustand,
                T + 25 * 60000,
            );
            expect(r.wunsch).to.include({ mode: 'heat', target: 10 });
        });

        it('Multisplit: heizt ein anderes Innengerät am selben Außengerät, wird nicht nachgelüftet', () => {
            const r = bisNachlauf(ohnePlan, { gruppeHeizt: true });
            expect(r.wunsch).to.eql({ mode: 'cool' });
            expect(r.gruende.join(' ')).to.match(/Außengerät heizt/);
        });

        it('„Faikout-Modul regelt selbst“: der Adapter stellt keine Betriebsart, also auch keinen Nachlauf', () => {
            const r = bisNachlauf(ohnePlan);
            const selbst = koordinator.koordinieren(
                { ...ohnePlan, status: { ...ohnePlan.status, mode: 'dry' }, fuehler: trocken },
                { ...kn, betrieb: 'faikout' },
                r.zustand,
                T + 26 * 60000,
            );
            expect(selbst.wunsch.mode).to.equal(undefined);
        });
    });

    it('Ziel senken beim Kuehlen und Zuruecknehmen', () => {
        const ks = { ...k, feuchte: feuchte.konfigPruefen({ massnahme: 'zielSenken' }).konfig };
        const kuehl = { ...szenen.get('komfort'), mode: 'cool', soll: 24 };
        const e = eingang({
            szene: kuehl,
            status: { power: true, mode: 'cool', target: 24, fan: 'auto', demand: 100 },
            fuehler: { aussen: m(30), raum: m(25), feuchte: m(75) },
        });
        expect(koordinator.koordinieren(e, ks, null, T).wunsch.target).to.equal(23);
    });

    it('Faikout-Auto: keine Betriebsart vom Adapter; ohne autoe "einrichten" (keine Stoerung)', () => {
        const kf = { ...k, betrieb: 'faikout' };
        const ok = koordinator.koordinieren(
            eingang({
                status: {
                    power: true,
                    mode: 'heat_cool',
                    heat: true,
                    target: 21,
                    fan: 'auto',
                    demand: 100,
                    autoe: true,
                    autor: 1,
                },
            }),
            kf,
            null,
            T,
        );
        expect(ok.wunsch).to.eql({ power: true, target: 21, fan: 'auto' });
        expect(ok.zustandText).to.equal('ok');
        // Leistungsgrenze bei Faikout-Auto nur im Modus "Auto" (Vortag + Zuschlag)
        expect(ok.demand).to.equal(null);
        expect(ok.bedarfRuht).to.equal(true);
        const vortagK = { ...kf, bedarf: bedarf.konfigPruefen({ strategie: 'vortag' }).konfig };
        const st = {
            power: true,
            mode: 'heat_cool',
            heat: true,
            target: 21,
            fan: 'auto',
            demand: 100,
            autoe: true,
            autor: 1,
        };
        const mitVortag = koordinator.koordinieren(
            eingang({ status: st, vortag: { spitzeW: 500, mittelW: 400, stunden: 5 } }),
            vortagK,
            null,
            T,
        );
        expect(mitVortag.demand).to.equal(60); // 500 W von 1000 W + 10 Punkte
        const ohne = koordinator.koordinieren(eingang(), kf, null, T);
        expect(ohne.zustandText).to.equal('setup');
    });

    it('control: nur bei fremdem Raumfuehler, immer vollstaendig; BLE ohne env; Faikout-Auto nur env', () => {
        expect(koordinator.koordinieren(eingang(), k, null, T).control).to.equal(null);
        const dp = eingang({ fuehler: { aussen: m(5), raum: m(20.4, 'dp'), feuchte: m(50) } });
        expect(koordinator.koordinieren(dp, k, null, T).control).to.eql({ env: 20.4, target: 21 });
        const ble = eingang({
            status: { power: true, mode: 'heat', target: 21, fan: 'auto', ble: true },
            fuehler: { aussen: m(5), raum: m(20.4, 'ble'), feuchte: m(50) },
        });
        expect(koordinator.koordinieren(ble, k, null, T).control).to.eql({ target: 21 });
        const auto = koordinator.koordinieren(
            { ...dp, status: { ...dp.status, autoe: true, autor: 1 } },
            { ...k, betrieb: 'faikout' },
            null,
            T,
        );
        expect(auto.control).to.eql({ env: 20.4 });
        expect(koordinator.koordinieren({ ...dp, szene: szenen.get('aus') }, k, null, T).control).to.equal(null);
        expect(koordinator.koordinieren({ ...dp, gesperrt: true }, k, null, T).control).to.equal(null);
        // nie eine control nur mit env ohne laufendes Faikout-Auto (Modul wuerde im Sekundentakt melden)
        expect(koordinator.koordinieren(dp, { ...k, betrieb: 'faikout' }, null, T).control).to.equal(null);
        const trocken = { ...dp, szene: { ...szenen.get('komfort'), mode: 'dry' } };
        expect(koordinator.koordinieren(trocken, k, null, T).control).to.equal(null);
    });

    it('Zielband ohne Plan: der vom Modul nachgefuehrte Anlagen-Sollwert schaukelt das Band nicht hoch', () => {
        const ohnePlan = ueber =>
            eingang({
                schalter: { plan: false, feuchte: false, bedarf: true },
                szene: null,
                fuehler: { aussen: m(5), raum: m(20.4, 'dp'), feuchte: m(50) },
                ...ueber,
            });
        let r = koordinator.koordinieren(ohnePlan(), k, null, T);
        expect(r.control.target).to.equal(21);
        // das Modul stellt die Anlage auf 27,5 - das Band bleibt bei 21
        for (let i = 1; i <= 30; i++) {
            const st = { power: true, mode: 'heat', target: i % 2 ? 27.5 : 16, fan: 'auto', demand: 100 };
            r = koordinator.koordinieren(ohnePlan({ status: st }), k, r.zustand, T + i * 60000);
            expect(r.control.target).to.equal(21);
        }
    });

    describe('Fuehlerkorrektur (fremder Raumfuehler, Anlage regelt selbst)', () => {
        const ks = { ...k, fuehlerWeg: 'sollwert', korrAbstandMs: 30 * 60000, korrMittelMs: 45 * 60000 };
        const mit = (fremd, st = {}, ueber = {}) =>
            eingang({
                status: { power: true, mode: 'heat', target: 21, fan: 'auto', demand: 100, ...st },
                internRaum: st.target ?? 21,
                fuehler: { aussen: m(5), raum: m(fremd, 'dp'), feuchte: m(50) },
                ...ueber,
            });
        /**
         * Laeuft minutenweise; die Anlage uebernimmt jeden Sollwert sofort, ihr eigener Fuehler folgt ihm.
         * `fremd(soll, minute)` liefert den Fremdfuehler.
         */
        const lauf = (minuten, fremd, start = {}, ueber = {}) => {
            let z = start.zustand || null;
            let soll = start.soll ?? 21;
            const sollwerte = [];
            let r;
            const t0 = start.t0 || 0;
            for (let i = 0; i < minuten; i++) {
                const jetzt = T + (t0 + i) * 60000;
                const ein = mit(fremd(soll, i), { target: soll, ...(ueber.st || {}) }, ueber.e || {});
                // Fuehlerwerte sind frisch (die Hilfsfunktion m() stempelt sie auf T)
                ein.fuehler.aussen.messung.zeit = jetzt;
                ein.fuehler.raum.messung.zeit = jetzt;
                r = koordinator.koordinieren(ein, ks, z, jetzt);
                z = r.zustand;
                if (r.wunsch.target !== undefined && r.wunsch.target !== soll) {
                    soll = r.wunsch.target;
                    sollwerte.push([t0 + i, soll]);
                }
            }
            return { r, zustand: z, soll, sollwerte, t0: t0 + minuten };
        };

        it('keine control-Nachricht; der Sollwert der Anlage wandert langsam, bis der Fremdfuehler das Ziel zeigt', () => {
            // Fremdfuehler (anderer Raum) zeigt dauerhaft 1,2 K weniger als die Anlage einstellt
            const a = lauf(8 * 60, soll => Math.round((soll - 1.2) * 10) / 10);
            expect(a.r.control).to.equal(null);
            expect(a.soll).to.be.within(22, 22.5); // 21 + ~1,2 K
            expect(a.sollwerte[0][0]).to.be.at.least(30); // erste Korrektur fruehestens nach einem Abstand
            for (let i = 1; i < a.sollwerte.length; i++) {
                expect(a.sollwerte[i][0] - a.sollwerte[i - 1][0]).to.be.at.least(30);
                expect(Math.abs(a.sollwerte[i][1] - a.sollwerte[i - 1][1])).to.equal(0.5);
            }
            expect(a.sollwerte.length).to.be.at.most(4); // kein Pendeln
            expect(a.r.gruende.join(' ')).to.match(/Sensorkorrektur: Ziel 21 °C, Anlage 22(\.5)? °C/);
            expect(a.r.bedarf.grund).to.match(/Ziel 21 °C/); // Leistungsgrenze rechnet mit dem Ziel im Raum
        });

        it('pendelnde Anlage und rauschender Fuehler loesen keine Schritte aus', () => {
            // +-0,5 K Schwingung mit 2 h Periode um das Ziel
            const a = lauf(
                12 * 60,
                (soll, i) => Math.round((21 + 0.5 * Math.sin((i / 120) * 2 * Math.PI) + (i % 2) * 0.1) * 10) / 10,
            );
            expect(a.sollwerte.length).to.be.at.most(2);
            expect(a.soll).to.be.within(20.5, 21.5);
        });

        it('korrigiert nicht waehrend des Aufheizens (Anlage hat ihren Sollwert noch nicht erreicht oder Fuehler steigt)', () => {
            const kalt = lauf(
                180,
                (soll, i) => Math.round((18 + i * 0.015) * 10) / 10,
                {},
                { e: { internRaum: 18.5 } },
            );
            expect(kalt.soll).to.equal(21);
            // ohne Anlagenfuehler (IR-Bruecke): der steigende Fremdfuehler haelt die Mittelung an
            const tcl = lauf(120, (soll, i) => Math.round((18 + i * 0.03) * 10) / 10, {}, { e: { internRaum: null } });
            expect(tcl.soll).to.equal(21);
        });

        it('begrenzt die Korrektur auf 3 K', () => {
            const a = lauf(24 * 60, () => 15);
            expect(a.soll).to.equal(24);
        });

        it('Anlage mit ganzen Grad: Schritte von 1 K, Totband passend', () => {
            const knapp = lauf(8 * 60, soll => soll - 0.5, {}, { st: { schritt: 1 } });
            expect(knapp.soll).to.equal(21); // 0,5 K liegt im Totband von 0,6 K
            const weit = lauf(8 * 60, soll => soll - 1.2, {}, { st: { schritt: 1 } });
            expect(weit.soll).to.equal(22);
        });

        it('ohne Plan: neuer Sollwert von aussen ist ein neues Ziel, der eigene Befehl nicht', () => {
            const ohne = { e: { schalter: { plan: false, feuchte: false, bedarf: true }, szene: null } };
            const a = lauf(6 * 60, soll => Math.round((soll - 1.2) * 10) / 10, {}, ohne);
            expect(a.zustand.koordinator.basisZiel).to.equal(21);
            expect(a.soll).to.be.above(21.5);
            // Fernbedienung: 24 -> neues Ziel 24, die Korrektur bleibt
            const korr = a.zustand.koordinator.zielKorr;
            const b = lauf(5, () => 21, { zustand: a.zustand, soll: 24, t0: a.t0 }, ohne);
            expect(b.zustand.koordinator.basisZiel).to.equal(24);
            expect(b.soll - 24).to.be.within(korr, korr + 0.5);
            // Anlage uebernimmt den korrigierten Wert nicht (meldet weiter 24): Ziel schaukelt nicht hoch
            let z = b.zustand;
            for (let i = 0; i < 30; i++) {
                z = koordinator.koordinieren(mit(21, { target: 24 }, ohne.e), ks, z, T + (b.t0 + i) * 60000).zustand;
            }
            expect(z.koordinator.basisZiel).to.equal(24);
        });

        it('Handeingriff, Geraet aus, Faikout-Auto: keine Korrektur', () => {
            expect(koordinator.koordinieren(mit(20, {}, { gesperrt: true }), ks, null, T).wunsch).to.eql({});
            expect(koordinator.koordinieren(mit(20, {}, { szene: szenen.get('aus') }), ks, null, T).wunsch).to.eql({
                power: false,
            });
            const auto = koordinator.koordinieren(
                mit(20, { autoe: true, autor: 1 }),
                { ...ks, betrieb: 'faikout' },
                null,
                T,
            );
            expect(auto.control).to.eql({ env: 20 });
        });
    });

    it('control-Takt: sofort, bei Aenderung fruehestens nach 2 min, spaetestens nach 5 min', () => {
        const c = { env: 20.4, target: 21 };
        const letzte = { text: JSON.stringify(c), zeit: T };
        expect(koordinator.controlFaellig(c, null, T)).to.equal(true);
        expect(koordinator.controlFaellig(c, letzte, T + 4 * 60000)).to.equal(false);
        expect(koordinator.controlFaellig(c, letzte, T + 5 * 60000)).to.equal(true);
        expect(koordinator.controlFaellig({ ...c, env: 20.6 }, letzte, T + 60000)).to.equal(false);
        expect(koordinator.controlFaellig({ ...c, env: 20.5 }, letzte, T + 2 * 60000)).to.equal(false); // Rauschen 0,1 K
        expect(koordinator.controlFaellig({ ...c, env: 20.6 }, letzte, T + 2 * 60000)).to.equal(true);
        expect(koordinator.controlFaellig(null, letzte, T + 3600000)).to.equal(false);
    });
});

describe('Regelung: Einstellungen je Geraet', () => {
    const { konfigAusInstanz } = require('../lib/regel');

    it('eigene Werte je Teil: Kennlinie, Grenzen und Temperaturstufen je Geraet; leer faellt auf Vorlage und Werksvorgabe zurueck', () => {
        const e = konfigAusInstanz({
            regelUntergrenze: 45,
            regelKennlinieHeizen: '-10:90, 15:45',
            regelGeraete: [
                {
                    geraet: 'A',
                    individuell: true,
                    kennlinieHeizen: '-5:80, 10:50',
                    obergrenze: 85,
                    stufen: [{ name: 'Tag', soll: 22 }],
                },
                { geraet: 'B', individuell: true, strategie: 'vortag', vortagZuschlag: 15 },
            ],
        });
        // was eigen ist, sagt die Konfiguration je Teil - ohne Haken
        expect(e.fuer('A', 'A').konfig.eigen).to.eql(['kennlinieHeizen', 'grenzen', 'stufen']);
        expect(e.fuer('B', 'B').konfig.eigen).to.eql(['strategie']);
        expect(e.fuer('C', 'C').konfig.eigen).to.eql([]);
        const a = e.fuer('A', 'A').konfig;
        expect(a.bedarf.heizen).to.eql([
            [-5, 80],
            [10, 50],
        ]);
        expect([a.bedarf.untergrenze, a.bedarf.obergrenze]).to.eql([45, 85]);
        expect([...a.szenen.keys()]).to.eql(['tag']);
        const b = e.fuer('B', 'B').konfig;
        expect(b.bedarf.heizen).to.eql([
            [-10, 90],
            [15, 45],
        ]);
        expect(b.bedarf.strategie).to.equal('vortag');
        expect(b.bedarf.vortag.zuschlag).to.equal(15);
        expect([...b.szenen.keys()]).to.eql(['komfort', 'absenken', 'abwesend', 'aus']);
        expect(e.fuer('C', 'C').konfig.bedarf.obergrenze).to.equal(100);
    });

    it('kein Haken mehr: je Teil gilt der eigene Wert der Zeile, sonst die Vorlage; ein altes Feld `individuell` zaehlt nicht', () => {
        const zeile = {
            geraet: 'A',
            betrieb: 'faikout',
            frostAb: 8,
            raumQuelle: 'dp',
            raumDp: 'x.0.raum',
            strategie: 'vortag',
            kennlinieHeizen: '-5:80, 10:50',
            kennlinieKuehlen: '20:50, 30:90',
            untergrenze: 50,
            obergrenze: 85,
            vortagBezug: 'mittel',
            vortagZuschlag: 25,
            vortagReferenzW: 700,
            stufen: [{ name: 'Tag', soll: 22 }],
            feuchteMassnahme: 'melden',
        };
        const c = {
            regelUntergrenze: 45,
            regelKennlinieHeizen: '-10:90, 15:45',
            regelStufen: [{ name: 'Wach', soll: 20 }],
            regelFeuchteMassnahme: 'entfeuchten',
        };
        // alle Teile eigen - gleich, was in einem uebrig gebliebenen `individuell` steht
        for (const individuell of [true, false, undefined, 'true', 1]) {
            const mit = konfigAusInstanz({ ...c, regelGeraete: [{ ...zeile, individuell }] }).fuer('A', 'A').konfig;
            expect(mit.eigen, String(individuell)).to.eql(['kennlinieHeizen', 'kennlinieKuehlen', 'grenzen', 'stufen', 'strategie', 'feuchte']);
            expect(mit.bedarf.strategie).to.equal('vortag');
            expect([mit.bedarf.untergrenze, mit.bedarf.obergrenze]).to.eql([50, 85]);
            expect(mit.bedarf.vortag).to.include({ bezug: 'mittel', zuschlag: 25, referenzW: 700 });
            expect([...mit.szenen.keys()]).to.eql(['tag']);
            expect(mit.feuchte.massnahme).to.equal('melden');
            expect('individuell' in mit).to.equal(false);
        }
        // Lüfternachlauf nach dem Entfeuchten: Einstellung der Instanz, ab Werk 0 (aus)
        expect(konfigAusInstanz(c).fuer('A', 'A').konfig.feuchte.nachlaufMin).to.equal(0);
        expect(konfigAusInstanz({ ...c, regelFeuchteNachlauf: 15 }).fuer('A', 'A').konfig.feuchte.nachlaufMin).to.equal(15);
        expect(JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'io-package.json'), 'utf8')).native.regelFeuchteNachlauf).to.equal(0);
        // nur geraetebezogene Felder: alles aus der Vorlage
        const nur = { geraet: 'A', betrieb: 'faikout', frostAb: 8, raumQuelle: 'dp', raumDp: 'x.0.raum' };
        for (const leer of [{}, { strategie: '', kennlinieHeizen: [], kennlinieKuehlen: [], untergrenze: '', obergrenze: null, vortagBezug: '', stufen: [], feuchteMassnahme: ' ' }]) {
            const k = konfigAusInstanz({ ...c, regelGeraete: [{ ...nur, ...leer }] }).fuer('A', 'A').konfig;
            expect(k.eigen).to.eql([]);
            expect(k.bedarf.strategie).to.equal('kennlinie');
            expect(k.bedarf.heizen).to.eql([
                [-10, 90],
                [15, 45],
            ]);
            expect(k.bedarf.kuehlen).to.eql(kennlinie.VORGABE_KUEHLEN);
            expect([k.bedarf.untergrenze, k.bedarf.obergrenze]).to.eql([45, 100]);
            expect(k.bedarf.vortag).to.include({ bezug: 'spitze', zuschlag: 10, referenzW: 1000 });
            expect([...k.szenen.keys()]).to.eql(['wach']);
            expect(k.feuchte.massnahme).to.equal('entfeuchten');
            // immer geraetebezogen: Betrieb, Fuehler, Frostschutz
            expect(k.betrieb).to.equal('faikout');
            expect(k.frostAb).to.equal(8);
            expect(k.quellen.raum).to.eql({ wahl: 'dp', dp: 'x.0.raum' });
        }
        // je Teil einzeln: genau dieser Teil ist eigen, alles andere kommt aus der Vorlage
        for (const [teil, felder, pruefe] of [
            ['kennlinieHeizen', { kennlinieHeizen: zeile.kennlinieHeizen }, k => expect(k.bedarf.heizen[0]).to.eql([-5, 80])],
            ['kennlinieKuehlen', { kennlinieKuehlen: zeile.kennlinieKuehlen }, k => expect(k.bedarf.kuehlen[0]).to.eql([20, 50])],
            ['grenzen', { untergrenze: 50 }, k => expect([k.bedarf.untergrenze, k.bedarf.obergrenze]).to.eql([50, 100])],
            ['grenzen', { obergrenze: 85 }, k => expect([k.bedarf.untergrenze, k.bedarf.obergrenze]).to.eql([45, 85])],
            ['stufen', { stufen: zeile.stufen }, k => expect([...k.szenen.keys()]).to.eql(['tag'])],
            ['strategie', { strategie: 'vortag' }, k => expect(k.bedarf.strategie).to.equal('vortag')],
            ['strategie', { vortagZuschlag: 25 }, k => expect(k.bedarf.vortag.zuschlag).to.equal(25)],
            ['feuchte', { feuchteMassnahme: 'melden' }, k => expect(k.feuchte.massnahme).to.equal('melden')],
        ]) {
            const k = konfigAusInstanz({ ...c, regelGeraete: [{ ...nur, ...felder }] }).fuer('A', 'A').konfig;
            expect(k.eigen, JSON.stringify(felder)).to.eql([teil]);
            pruefe(k);
            if (teil !== 'stufen') {
                expect([...k.szenen.keys()]).to.eql(['wach']);
            }
            if (teil !== 'kennlinieHeizen') {
                expect(k.bedarf.heizen[0]).to.eql([-10, 90]);
            }
        }
        // die Zeile selbst wird nie veraendert (nichts geloescht)
        expect(zeile.stufen).to.eql([{ name: 'Tag', soll: 22 }]);
        // alte Feldnamen (szenen, regelSzenen) liest die Regelung nicht mehr - der Umzug beim Start setzt sie um
        const alt = konfigAusInstanz({ regelSzenen: [{ name: 'Alt', soll: 20 }], regelGeraete: [{ geraet: 'A', szenen: [{ name: 'Alt2', soll: 20 }] }] });
        expect([...alt.fuer('A', 'A').konfig.szenen.keys()]).to.eql(['komfort', 'absenken', 'abwesend', 'aus']);
    });

    it('fehlerhafte Szene oder Kennlinie stoert nur das eine Geraet', () => {
        const e = konfigAusInstanz({
            regelGeraete: [
                { geraet: 'A', individuell: true, stufen: [{ name: 'X', soll: 99 }] },
                { geraet: 'B', individuell: true, kennlinieHeizen: '0:50, 10:90' },
            ],
        });
        expect(e.fuer('A', 'A').fehler).to.match(/Zieltemperatur/);
        expect(e.fuer('B', 'B').fehler).to.match(/nicht fallend/);
        expect(e.fuer('C', 'C').fehler).to.equal(null);
    });
});

describe('Regelung: Zusammenspiel im Adapter (main.js + Anlage)', () => {
    const { Anlage, aufbau, laufen, warte } = require('./sim/simulator');
    const planText = JSON.stringify(plan);
    const START = ort(2026, 11, 20, 21, 30); // Freitag, Komfort bis 22:00
    const scharf = async (a, id) => {
        await a.regelung.schalter(id, 'schedule.weekJson', planText);
        await a.regelung.schalter(id, 'schedule.active', true);
    };
    const themen = (anlage, feld) => anlage.befehle.filter(b => b.topic.endsWith(`/${feld}`)).map(b => b.nutzlast);

    it('Plan schaltet zur Schaltzeit um: ein Befehl je Feld, danach Ruhe', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan A', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_A');
        await laufen(a, uhr, anlage, 20);
        expect(anlage.befehle).to.eql([]); // Komfort passt schon
        expect(a.wert('Plan_A.regulation.schedule.level')).to.equal('Komfort');
        expect(a.wert('Plan_A.regulation.schedule.next')).to.equal(ort(2026, 11, 20, 22, 0));
        await laufen(a, uhr, anlage, 30); // ueber 22:00
        expect(themen(anlage, 'temp')).to.eql(['19']);
        expect(themen(anlage, 'fan')).to.eql(['night']);
        expect(themen(anlage, 'mode')).to.eql([]);
        expect(anlage.target).to.equal(19);
        expect(a.wert('Plan_A.regulation.schedule.level')).to.equal('Absenken');
        expect(a.wert('Plan_A.regulation.manual.locked')).to.equal(false);
        expect(a.wert('Plan_A.regulation.state')).to.equal('ok');
    });

    it('Probelauf: kein einziger Befehl, aber "würde senden" steht im Datenpunkt', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: true }, START);
        const anlage = new Anlage({ name: 'Plan B', target: 23, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_B');
        await laufen(a, uhr, anlage, 45);
        expect(anlage.befehle).to.eql([]);
        expect(a.gesendet).to.eql([]);
        expect(JSON.parse(a.wert('Plan_B.regulation.lastCommand')).action).to.equal('would');
        expect(a.zeilen.some(z => /dry run\) would send/.test(z.text))).to.equal(true);
    });

    it('Handeingriff an der Fernbedienung: Plan wartet bis zum Schaltpunkt, dann gilt er wieder', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan C', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_C');
        await laufen(a, uhr, anlage, 3);
        anlage.target = 24; // jemand dreht an der Fernbedienung
        await laufen(a, uhr, anlage, 10);
        expect(a.wert('Plan_C.regulation.manual.locked')).to.equal(true);
        expect(a.wert('Plan_C.regulation.manual.until')).to.equal(ort(2026, 11, 20, 22, 0));
        expect(a.wert('Plan_C.regulation.state')).to.equal('manual');
        expect(anlage.target).to.equal(24);
        expect(anlage.befehle).to.eql([]);
        await laufen(a, uhr, anlage, 30); // ueber 22:00: Absenken
        expect(a.wert('Plan_C.regulation.manual.locked')).to.equal(false);
        expect(anlage.target).to.equal(19);
    });

    it('Uebergabe nach „Faikout-Modul regelt selbst“: was das Modul in den ersten Minuten verstellt, ist kein Handeingriff - der Plan stellt durch', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan U', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_U');
        await laufen(a, uhr, anlage, 3);
        // im Modulbetrieb war schon eine Sperre entstanden (das Modul hatte das Ziel verstellt)
        anlage.target = 23;
        await laufen(a, uhr, anlage, 2);
        expect(a.wert('Plan_U.regulation.manual.locked')).to.equal(true);
        // bis vor zwei Minuten regelte das Modul selbst (Stand aus dem gespeicherten Zustand)
        const r = a.regelung.geraete.get('Plan_U');
        r.zustand.modulBetrieb = uhr.t - 2 * 60000;
        anlage.target = 16; // das Modul fuehrt die Anlage noch nach
        anlage.mode = 'cool';
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_U.regulation.manual.locked')).to.equal(false);
        expect(a.wert('Plan_U.regulation.state')).to.equal('ok');
        // der Adapter hat seine Sollwerte durchgestellt
        expect([anlage.target, anlage.mode]).to.eql([21, 'heat']);
        expect(a.zeilen.filter(z => /manual change detected/.test(z.text))).to.have.length(1); // nur die vom Anfang
        expect(a.zeilen.some(z => /handover from module control/.test(z.text))).to.equal(true);
        // nach der Frist (11 min) wird ein echter Handeingriff wieder erkannt
        await laufen(a, uhr, anlage, 10);
        anlage.target = 24;
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_U.regulation.manual.locked')).to.equal(true);
        expect(anlage.target).to.equal(24);
    });

    it('Modul-Automatik laeuft, obwohl der Adapter regeln soll: Hinweis und „nicht eingerichtet“ statt Handeingriff-Schleife', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan V', target: 21, mode: 'heat', autoe: true });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_V');
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_V.regulation.state')).to.equal('ok'); // autoe allein (ohne gemeldetes autor) sagt nichts
        a.regelung.nativ('Plan_V', { autoe: true, autor: 0.5 });
        anlage.target = 17;
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_V.regulation.manual.locked')).to.equal(false);
        expect(a.wert('Plan_V.regulation.state')).to.equal('setup');
        expect(a.wert('Plan_V.regulation.reason')).to.contain('Die Automatik des Moduls ist noch eingeschaltet');
        // im Modul ausgeschaltet: Hinweis weg, Handeingriff wird wieder erkannt
        a.regelung.nativ('Plan_V', { autoe: true, autor: 0 });
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_V.regulation.state')).to.equal('ok');
        expect(a.wert('Plan_V.regulation.reason')).not.to.contain('Automatik des Moduls');
        anlage.target = 25;
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_V.regulation.manual.locked')).to.equal(true);
    });

    it('„Faikout-Modul regelt selbst“ merkt sich die Zeit des Modulbetriebs; der Zustand uebersteht Speichern und Lesen', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false, regelGeraete: [{ geraet: 'Plan W', betrieb: 'faikout' }] }, START);
        const anlage = new Anlage({ name: 'Plan W', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 3);
        const r = a.regelung.geraete.get('Plan_W');
        expect(r.zustand.modulBetrieb).to.be.within(uhr.t - 2 * 60000, uhr.t);
        expect(zustand.lesen(zustand.schreiben(r.zustand)).modulBetrieb).to.equal(r.zustand.modulBetrieb);
        expect(zustand.lesen('{}').modulBetrieb).to.equal(0);
        // ohne vorherigen Modulbetrieb bleibt alles wie bisher
        expect(a.regelung.geraete.size).to.equal(1);
    });

    it('Handeingriff ohne wartenden Plan: kein Hinweis (kein Plan hinterlegt, Plan aus, nur Feuchte an)', async () => {
        const faelle = {
            // Feuchteregelung an, Wochenplan aus und keiner hinterlegt
            Hand_A: async (a, id) => {
                await a.regelung.schalter(id, 'humidity.active', true);
            },
            // Plan hinterlegt, aber ausgeschaltet
            Hand_B: async (a, id) => {
                await a.regelung.schalter(id, 'schedule.weekJson', planText);
                await a.regelung.schalter(id, 'humidity.active', true);
            },
            // Plan eingeschaltet, aber keiner hinterlegt
            Hand_C: async (a, id) => {
                await a.regelung.schalter(id, 'schedule.active', true);
            },
        };
        for (const [id, einrichten] of Object.entries(faelle)) {
            const { a, uhr } = aufbau({ regelProbelauf: false }, START);
            const anlage = new Anlage({ name: id.replace('_', ' '), target: 21, mode: 'heat' });
            await laufen(a, uhr, anlage, 2);
            await einrichten(a, id);
            await laufen(a, uhr, anlage, 3);
            anlage.target = 24; // jemand dreht an der Fernbedienung
            await laufen(a, uhr, anlage, 10);
            expect(a.wert(`${id}.regulation.manual.locked`), id).to.equal(false);
            expect(a.wert(`${id}.regulation.manual.until`), id).to.equal(null);
            expect(a.wert(`${id}.regulation.state`), id).to.not.equal('manual');
            expect(a.zeilen.some(z => /manual change detected/.test(z.text)), id).to.equal(false);
            expect(anlage.target, id).to.equal(24);
        }
    });

    it('Wochenplan eingeschaltet, aber keiner hinterlegt: "einrichten" und plan.fehlt - keine Stoerung', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan X', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await a.regelung.schalter('Plan_X', 'schedule.active', true);
        await laufen(a, uhr, anlage, 2);
        expect(a.wert('Plan_X.regulation.state')).to.equal('setup');
        expect(a.wert('Plan_X.regulation.schedule.missing')).to.equal(true);
        expect(a.wert('Plan_X.regulation.reason')).to.contain('kein Wochenplan hinterlegt');
        await a.regelung.schalter('Plan_X', 'schedule.weekJson', planText);
        await laufen(a, uhr, anlage, 2);
        expect(a.wert('Plan_X.regulation.state')).to.equal('ok');
        expect(a.wert('Plan_X.regulation.schedule.missing')).to.equal(false);
    });

    it('hinterlegter Plan mit unbekannter Temperaturstufe: Warnung beim Start, Grund mit Wochentag - auch nach einem Sprachwechsel', async () => {
        // typisch: das Geraet folgt jetzt der Vorlage, sein Plan nennt noch die frueheren eigenen Stufen
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const alt = JSON.stringify([[{ t: 480, s: 'tag' }], [], [], [], [], [], []]);
        a.werte.set('Plan_Z.regulation.schedule.weekJson', { val: alt, ack: true });
        a.werte.set('Plan_Z.regulation.schedule.active', { val: true, ack: true });
        const anlage = new Anlage({ name: 'Plan Z', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        const warnungen = a.zeilen.filter(z => z.stufe === 'warn' && /weekly schedule cannot be used/.test(z.text));
        expect(warnungen).to.have.length(1);
        // das Log ist einsprachig englisch - auch der Grund in der Klammer (die Karte bleibt in der Systemsprache)
        expect(warnungen[0].text)
            .to.contain('Plan Z')
            .and.to.contain('(Monday: temperature level “tag” does not exist)')
            .and.to.contain('"Schedules"');
        expect(warnungen[0].text).not.to.contain('gibt es nicht');
        expect(a.wert('Plan_Z.regulation.reason')).to.contain('Wochenplan: Montag: Temperaturstufe „tag“ gibt es nicht');
        // der Plan selbst bleibt stehen - nichts wird geloescht
        expect(a.wert('Plan_Z.regulation.schedule.weekJson')).to.equal(alt);
        // Sprachwechsel: der Grund bleibt (frueher wurde daraus "kein Wochenplan hinterlegt")
        a.getForeignObjectAsync = async id => (id === 'system.config' ? { common: { language: 'en' } } : null);
        try {
            expect(await a.regelung.sprachWechsel()).to.equal(true);
            expect(a.wert('Plan_Z.regulation.reason')).to.contain('Monday: temperature level “tag” does not exist');
        } finally {
            a.getForeignObjectAsync = async id => (id === 'system.config' ? { common: { language: 'de' } } : null);
            await a.regelung.sprachWechsel();
        }
        // ohne Plan und mit lesbarem Plan keine Warnung
        const { a: b, uhr: uhrB } = aufbau({ regelProbelauf: false }, START);
        b.werte.set('Plan_Q.regulation.schedule.weekJson', { val: planText, ack: true });
        b.werte.set('Plan_Q.regulation.schedule.active', { val: true, ack: true });
        await laufen(b, uhrB, new Anlage({ name: 'Plan Q', target: 21, mode: 'heat' }), 2);
        expect(b.zeilen.some(z => /weekly schedule cannot be used/.test(z.text))).to.equal(false);
    });

    it('entfernte Temperaturstufe mit Ersatzwahl: beim Start (nach "Speichern") ersetzt der Adapter sie in Plan und Abwesenheit - und nur dann', async () => {
        const alt = JSON.stringify([[{ t: 0, s: 'abwesend' }, { t: 480, s: 'komfort' }], [], [], [], [{ t: 600, s: 'abwesend' }], [], []]);
        const neu = JSON.stringify([[{ t: 0, s: 'absenken' }, { t: 480, s: 'komfort' }], [], [], [], [{ t: 600, s: 'absenken' }], [], []]);
        const abw = JSON.stringify({ from: ort(2030, 1, 1), to: ort(2030, 1, 8), level: 'abwesend' });
        // gespeichert: "Abwesend" entfernt; die Ersatzstufe "Absenken" nennt, wofuer sie einspringt
        const ohneAbwesend = [
            { id: 'komfort', name: 'Komfort', soll: 21 },
            { id: 'absenken', name: 'Absenken', soll: 19, fan: 'night', ersetzt: ['abwesend'] },
            { id: 'aus', name: 'Aus', power: false, soll: 17 },
        ];
        const { a, uhr } = aufbau({ regelProbelauf: false, regelStufen: ohneAbwesend }, START);
        a.werte.set('Plan_E.regulation.schedule.weekJson', { val: alt, ack: true });
        a.werte.set('Plan_E.regulation.schedule.absenceJson', { val: abw, ack: true });
        a.werte.set('Plan_E.regulation.schedule.active', { val: true, ack: true });
        await laufen(a, uhr, new Anlage({ name: 'Plan E', target: 21, mode: 'heat' }), 2);
        expect(a.wert('Plan_E.regulation.schedule.weekJson')).to.equal(neu);
        expect(JSON.parse(a.wert('Plan_E.regulation.schedule.absenceJson'))).to.eql({ from: ort(2030, 1, 1), to: ort(2030, 1, 8), level: 'absenken' });
        const meldungen = a.zeilen.filter(z => z.stufe === 'info' && /adapted to the temperature levels/.test(z.text));
        expect(meldungen.map(z => z.text)).to.eql([
            'Plan E: weekly schedule adapted to the temperature levels - removed level "abwesend" replaced by "Absenken"',
            'Plan E: absence adapted to the temperature levels - removed level "abwesend" replaced by "Absenken"',
        ]);
        // der Plan laeuft (keine Warnung "cannot be used")
        expect(a.zeilen.some(z => /weekly schedule cannot be used/.test(z.text))).to.equal(false);
        expect(a.wert('Plan_E.regulation.schedule.level')).to.equal('Absenken'); // Freitag 21:30: seit 10:00 der Ersatz

        // die Stufe gibt es (noch oder wieder): ein alter Ersatz-Eintrag aendert nichts
        const mitAbwesend = [...ohneAbwesend, { id: 'abwesend', name: 'Abwesend', soll: 17 }];
        const { a: b, uhr: uhrB } = aufbau({ regelProbelauf: false, regelStufen: mitAbwesend }, START);
        b.werte.set('Plan_F.regulation.schedule.weekJson', { val: alt, ack: true });
        await laufen(b, uhrB, new Anlage({ name: 'Plan F', target: 21, mode: 'heat' }), 2);
        expect(b.wert('Plan_F.regulation.schedule.weekJson')).to.equal(alt);
        expect(b.zeilen.some(z => /adapted to the temperature levels/.test(z.text))).to.equal(false);

        // individuelles Geraet: es zaehlt der Ersatz in SEINER Liste, nicht der der Vorlage
        const eigene = [
            { name: 'Tag', soll: 22, ersetzt: ['abend'] },
            { name: 'Nacht', soll: 18 },
        ];
        const planEigen = JSON.stringify([[{ t: 360, s: 'tag' }, { t: 1080, s: 'abend' }, { t: 1320, s: 'nacht' }], [], [], [], [], [], []]);
        const { a: c, uhr: uhrC } = aufbau(
            { regelProbelauf: false, regelStufen: ohneAbwesend, regelGeraete: [{ geraet: 'Plan G', individuell: true, stufen: eigene }] },
            START,
        );
        c.werte.set('Plan_G.regulation.schedule.weekJson', { val: planEigen, ack: true });
        await laufen(c, uhrC, new Anlage({ name: 'Plan G', target: 21, mode: 'heat' }), 2);
        expect(c.wert('Plan_G.regulation.schedule.weekJson')).to.equal(planEigen.replace('abend', 'tag'));

        // eigene Stufen auf die Vorlage zurueckgesetzt (Rueckfrage der Einstellungsseite): der Ersatz steht in der
        // Geraetezeile (stufenErsatz) und gilt nur fuer diese Anlage - eine zweite mit demselben Plan bleibt
        const planTagNacht = JSON.stringify([[{ t: 0, s: 'nacht' }, { t: 420, s: 'tag' }, { t: 1320, s: 'nacht' }], [], [], [], [], [], []]);
        const vorlageStufen = ohneAbwesend.map(s => ({ ...s, ersetzt: undefined }));
        const { a: d, uhr: uhrD } = aufbau(
            { regelProbelauf: false, regelStufen: vorlageStufen, regelGeraete: [{ geraet: 'Plan H', stufen: [], stufenErsatz: { tag: 'komfort', nacht: 'absenken', komfort: 'aus' } }] },
            START,
        );
        d.werte.set('Plan_H.regulation.schedule.weekJson', { val: planTagNacht, ack: true });
        d.werte.set('Plan_I.regulation.schedule.weekJson', { val: planTagNacht, ack: true });
        await laufen(d, uhrD, new Anlage({ name: 'Plan H', target: 21, mode: 'heat' }), 2);
        await laufen(d, uhrD, new Anlage({ name: 'Plan I', target: 21, mode: 'heat' }), 2);
        // vorhandene Stufen ("komfort") werden nie ersetzt - auch wenn die Zeile etwas anderes sagt
        expect(d.wert('Plan_H.regulation.schedule.weekJson')).to.equal(planTagNacht.replace(/nacht/g, 'absenken').replace('tag', 'komfort'));
        expect(d.wert('Plan_I.regulation.schedule.weekJson')).to.equal(planTagNacht);
        // hat die Anlage (wieder) eigene Stufen, ist der Ersatz der Zeile hinfaellig
        const { a: e, uhr: uhrE } = aufbau(
            { regelProbelauf: false, regelStufen: vorlageStufen, regelGeraete: [{ geraet: 'Plan J', stufen: [{ name: 'Wach', soll: 21 }], stufenErsatz: { tag: 'wach' } }] },
            START,
        );
        e.werte.set('Plan_J.regulation.schedule.weekJson', { val: planTagNacht, ack: true });
        await laufen(e, uhrE, new Anlage({ name: 'Plan J', target: 21, mode: 'heat' }), 2);
        expect(e.wert('Plan_J.regulation.schedule.weekJson')).to.equal(planTagNacht);
    });

    it('Ersatz entfernter Stufen: Kette, unbekannte ohne Ersatz bleiben, vorhandene Stufen werden nie ersetzt', () => {
        const liste = [
            { name: 'A', soll: 20, ersetzt: ['c', 'd'] }, // d wurde frueher durch c ersetzt, c jetzt durch a
            { name: 'B', soll: 18, ersetzt: ['b', 'A', 'x'] }, // sich selbst und Vorhandenes: wirkungslos
        ];
        const sz = wochenplan.szenenLesen(liste).szenen;
        const ersatz = wochenplan.ersatzLesen(liste);
        expect([...ersatz]).to.eql([['c', 'a'], ['d', 'a'], ['a', 'b'], ['x', 'b']]);
        expect(wochenplan.ersatzZiel('c', ersatz, sz)).to.equal('a');
        expect(wochenplan.ersatzZiel('gibtsnicht', ersatz, sz)).to.equal(null);
        // Kette ueber eine Stufe, die es selbst nicht mehr gibt
        expect(wochenplan.ersatzZiel('q', new Map([['q', 'r'], ['r', 'a']]), sz)).to.equal('a');
        expect(wochenplan.ersatzZiel('q', new Map([['q', 'r'], ['r', 'q']]), sz)).to.equal(null); // Kreis
        const roh = JSON.stringify([[{ t: 0, s: 'a' }, { t: 60, s: 'c' }], [{ t: 0, s: 'weg' }], [], [], [], [], [{ t: 5, s: 'd', x: 1 }]]);
        const r = wochenplan.planErsetzen(roh, ersatz, sz);
        expect(r.ersetzt).to.eql([{ von: 'c', nach: 'a' }, { von: 'd', nach: 'a' }]);
        // "a" bleibt "a", obwohl ein Eintrag a -> b existiert; "weg" hat keinen Ersatz und bleibt stehen
        expect(r.plan).to.eql([[{ t: 0, s: 'a' }, { t: 60, s: 'a' }], [{ t: 0, s: 'weg' }], [], [], [], [], [{ t: 5, s: 'a', x: 1 }]]);
        expect(wochenplan.planLesen(r.plan, sz).fehler).to.contain('weg');
        expect(wochenplan.planErsetzen('', ersatz, sz)).to.equal(null);
        expect(wochenplan.planErsetzen('{kaputt', ersatz, sz)).to.equal(null);
        expect(wochenplan.planErsetzen([[], []], ersatz, sz)).to.equal(null);
        expect(wochenplan.planStufen(roh)).to.eql(['a', 'c', 'weg', 'd']);
        expect(wochenplan.planStufen('')).to.eql([]);
        // ohne Ersatzangaben: leere Zuordnung, `ersetzt` stoert szenenLesen nicht
        expect(wochenplan.ersatzLesen([]).size).to.equal(0);
        expect(wochenplan.ersatzLesen(null).size).to.equal(0);
        // Ersatz aus der Geraetezeile (eigene Stufen zurueckgesetzt): ergaenzt, die Liste geht vor, Unsinn faellt weg
        expect([...wochenplan.ersatzLesen(liste, { Tag: 'a', c: 'b', a: 'a', leer: '', zahl: 5 })]).to.eql([['c', 'a'], ['d', 'a'], ['a', 'b'], ['x', 'b'], ['tag', 'a']]);
        expect([...wochenplan.ersatzLesen([], { tag: 'komfort' })]).to.eql([['tag', 'komfort']]);
        expect(wochenplan.ersatzLesen([], ['tag']).size).to.equal(0);
        expect([...sz.keys()]).to.eql(['a', 'b']);
    });

    it('Knoepfe +/- auf der Karte: ein Schritt der Anlage vom jetzigen Sollwert, in den Grenzen', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan Y', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        // Geschrieben wird control.target OHNE ack - den Befehl ans Modul schickt danach main.js
        // (onStateChange) wie bei jedem Schreiben im Objektbaum.
        const druecken = async feld => {
            expect(await a.regelung.schalter('Plan_Y', feld, true)).to.equal(true);
            return a.werte.get('Plan_Y.control.target');
        };
        expect(await druecken('target.up')).to.eql({ val: 21.5, ack: false });
        expect(await druecken('target.down')).to.eql({ val: 21, ack: false });
        expect(await druecken('target.down')).to.eql({ val: 20.5, ack: false });
        // an der Grenze der Anlage bleibt der Wert stehen
        a.geraete.get('Plan_Y').grenzen = { min: 18, max: 30, step: 1 };
        await a.setStateAsync('Plan_Y.control.target', { val: 18, ack: true });
        expect(await druecken('target.down')).to.eql({ val: 18, ack: true });
        expect(await druecken('target.up')).to.eql({ val: 19, ack: false });
    });

    it('Knopf "Automatik fortsetzen" hebt die Sperre sofort auf', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan D', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_D');
        await laufen(a, uhr, anlage, 2);
        anlage.power = false;
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_D.regulation.manual.locked')).to.equal(true);
        await a.regelung.schalter('Plan_D', 'manual.resume', true);
        await laufen(a, uhr, anlage, 2);
        expect(anlage.power).to.equal(true);
        expect(themen(anlage, 'mode')).to.eql(['heat']);
    });

    it('Geraet uebernimmt einen Wert nicht: drei Versuche, dann gestoert statt Befehlsflut', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan E', target: 23, mode: 'heat' });
        anlage.befehl = function (topic, n) {
            this.befehle.push({ topic, nutzlast: n }); // quittiert nichts
        };
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_E');
        await laufen(a, uhr, anlage, 25);
        expect(themen(anlage, 'temp').length).to.equal(3);
        expect(a.wert('Plan_E.regulation.state')).to.equal('fault');
        expect(a.wert('Plan_E.regulation.reason')).to.match(/nicht übernommen: target/);
    });

    it('Verbindungsabriss: offline, nichts wird gesendet; nach Wiederkehr gilt der Plan', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan F', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_F');
        anlage.verbunden = false;
        for (let i = 0; i < 40; i++) {
            uhr.t += 60000;
            await a.regelung.takt();
        }
        expect(a.wert('Plan_F.regulation.state')).to.equal('offline');
        expect(a.gesendet).to.eql([]);
        anlage.verbunden = true;
        await laufen(a, uhr, anlage, 3);
        expect(anlage.target).to.equal(19);
        expect(a.wert('Plan_F.regulation.state')).to.equal('ok');
    });

    it('fremder Raumfuehler: vollstaendige control-Nachricht, hoechstens alle 2 min, mindestens alle 5 min', async () => {
        const konfig = {
            regelProbelauf: false,
            regelGeraete: [{ geraet: 'Plan G', raumQuelle: 'dp', raumDp: 'alias.0.raum', fuehlerWeg: 'modul' }],
        };
        const { a, uhr } = aufbau(konfig, START);
        const anlage = new Anlage({ name: 'Plan G', target: 21, mode: 'heat' });
        a.fremd.set('alias.0.raum', { val: 20.2, ts: START });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_G');
        await laufen(a, uhr, anlage, 20, i => a.fremd.set('alias.0.raum', { val: 20.2 + (i % 2) * 0.1, ts: uhr.t }));
        const ctl = themen(anlage, 'control').map(n => JSON.parse(n));
        expect(ctl.length).to.be.within(4, 6);
        for (const c of ctl) {
            expect(c).to.have.all.keys('env', 'target');
            expect(c.target).to.equal(21);
        }
        expect(a.wert('Plan_G.regulation.sensors.roomSource')).to.equal('Datenpunkt');
        // Fuehler friert ein: Rueckfall auf den Fuehler der Anlage, control hoert auf
        const vorher = themen(anlage, 'control').length;
        await laufen(a, uhr, anlage, 30);
        expect(a.wert('Plan_G.regulation.sensors.roomSource')).to.match(/Rückfall: Datenpunkt veraltet/);
        expect(themen(anlage, 'control').length - vorher).to.be.at.most(4);
    });

    describe('Sensorkorrektur im Betrieb (Issue #29)', function () {
        this.timeout(60000);
        const zeile = (mehr = {}) => ({
            regelProbelauf: false,
            regelGeraete: [{ geraet: 'Plan N', raumQuelle: 'dp', raumDp: 'alias.0.raum', ...mehr }],
        });
        const DP = 'Plan_N.regulation.sensors.correctionInterval';
        const STATUS = 'Plan_N.regulation.sensors.correctionStatus';
        const start = async (konfig, alt = null) => {
            const { a, uhr } = aufbau(konfig, START);
            if (alt) {
                a.werte = alt.werte;
                a.objekte = alt.objekte;
            }
            const anlage = new Anlage({ name: 'Plan N', target: 21, mode: 'heat', temp: 24 });
            const status = anlage.status.bind(anlage);
            anlage.status = () => ({ ...status(), achome: anlage.temp }); // Fuehler der Anlage
            a.fremd.set('alias.0.raum', { val: 20.1, ts: START });
            await laufen(a, uhr, anlage, 2);
            return { a, uhr, anlage };
        };

        it('Abstand als Datenpunkt: Vorgabe 30, ab 1 Minute, sofort gültig; Unsinn wird abgelehnt', async () => {
            const { a } = await start(zeile());
            expect(a.wert(DP)).to.equal(30);
            expect(await a.regelung.schalter('Plan_N', 'sensors.correctionInterval', 1)).to.equal(true);
            expect(a.regelung.geraete.get('Plan_N').korrAbstandMin).to.equal(1);
            for (const x of [0, 181, -5, 'abc', '', null, true]) {
                expect(await a.regelung.schalter('Plan_N', 'sensors.correctionInterval', x), String(x)).to.equal(false);
                expect(a.wert(DP), String(x)).to.equal(1);
            }
        });

        it('es gilt, was zuletzt geändert wurde: Neustart lässt den Datenpunkt, eine geänderte Einstellung übernimmt', async () => {
            const eins = (await start(zeile({ korrAbstandMin: 45 }))).a;
            expect(eins.wert(DP)).to.equal(45);
            await eins.regelung.schalter('Plan_N', 'sensors.correctionInterval', 5);
            const zwei = (await start(zeile({ korrAbstandMin: 45 }), eins)).a;
            expect(zwei.wert(DP), 'Einstellung unverändert').to.equal(5);
            const drei = (await start(zeile({ korrAbstandMin: 60 }), zwei)).a;
            expect(drei.wert(DP), 'Einstellung geändert').to.equal(60);
            const vier = (await start(zeile({ korrAbstandMin: 60 }), drei)).a;
            expect(vier.wert(DP)).to.equal(60);
        });

        it('Fall aus dem Issue: Anlage misst 3 °C zu viel, Raum 0,9 °C zu kalt -> Statuszeile und nach 30 min ein Schritt', async () => {
            const { a, uhr, anlage } = await start(zeile());
            const messen = () => {
                anlage.temp = 24;
                a.fremd.set('alias.0.raum', { val: 20.1, ts: uhr.t });
            };
            await laufen(a, uhr, anlage, 3, messen);
            expect(a.wert(STATUS)).to.match(
                /^Raum 0,9 °C zu kalt seit 21:3\d Uhr\. Kommt er dem Ziel nicht von selbst näher, geht der Sollwert der Anlage um 22:0\d Uhr auf 21,5 °C\.$/,
            );
            await laufen(a, uhr, anlage, 35, messen);
            expect(themen(anlage, 'temp')).to.eql(['21.5']);
            expect(a.wert('Plan_N.regulation.sensors.correction')).to.equal(0.5);
        });

        it('Gültigkeit: Vorgabe 15 min, mit 75 min bleibt ein selten meldender Sensor führend', async () => {
            const kurz = await start(zeile());
            await laufen(kurz.a, kurz.uhr, kurz.anlage, 20);
            expect(kurz.a.wert('Plan_N.regulation.sensors.roomKind')).to.equal('internal');
            expect(kurz.a.wert(STATUS)).to.contain('fehlt ein frischer Wert');
            const lang = await start(zeile({ raumAlterMin: 75, feuchteQuelle: 'dp', feuchteDp: 'alias.0.rh', feuchteAlterMin: 75 }));
            lang.a.fremd.set('alias.0.rh', { val: 51, ts: START });
            await laufen(lang.a, lang.uhr, lang.anlage, 60);
            expect(lang.a.wert('Plan_N.regulation.sensors.roomKind')).to.equal('dp');
            expect(lang.a.wert('Plan_N.regulation.sensors.humidityKind')).to.equal('dp');
            expect(lang.a.wert('Plan_N.regulation.demand.reason')).to.not.contain('veraltet');
            await laufen(lang.a, lang.uhr, lang.anlage, 20);
            expect(lang.a.wert('Plan_N.regulation.sensors.roomKind')).to.equal('internal');
        });

        it('Grenzen der Einstellungen; ohne eigenen Raumsensor bleibt die Statuszeile leer', async () => {
            const werte = c => {
                const k = require('../lib/regel').konfigAusInstanz(c).fuer('A', 'A').konfig;
                return [k.raumAlterMs / 60000, k.feuchteAlterMs / 60000, k.korrAbstandMs / 60000, k.korrAbweichungK, k.korrDauerMs / 60000];
            };
            const krumm = { geraet: 'A', raumAlterMin: 1, feuchteAlterMin: 999, korrAbstandMin: 0, korrAbweichungK: 9, korrDauerMin: 1 };
            expect(werte({ regelGeraete: [krumm] })).to.eql([5, 240, 1, 2, 10]);
            expect(werte({})).to.eql([15, 30, 30, 0.5, 30]);
            const { a } = await start({ regelProbelauf: false });
            expect(a.wert(STATUS)).to.equal('');
        });
    });

    it('Neustart mitten im Entfeuchten: Eingriff laeuft weiter, kein Handeingriff, kein zweiter Befehl', async () => {
        const sommer = ort(2026, 7, 15, 14, 0);
        const kuehlSzenen = [{ name: 'Tag', mode: 'cool', soll: 24 }];
        const konfig = { regelProbelauf: false, regelStufen: kuehlSzenen };
        const woche = JSON.stringify([0, 1, 2, 3, 4, 5, 6].map(() => [{ t: 0, s: 'tag' }]));
        const { a, uhr } = aufbau(konfig, sommer);
        const anlage = new Anlage({ name: 'Plan H', target: 24, mode: 'cool', outside: 30, temp: 25, hum: 75 });
        await laufen(a, uhr, anlage, 2);
        await a.regelung.schalter('Plan_H', 'schedule.weekJson', woche);
        await a.regelung.schalter('Plan_H', 'schedule.active', true);
        await a.regelung.schalter('Plan_H', 'humidity.active', true);
        await laufen(a, uhr, anlage, 5);
        expect(anlage.mode).to.equal('dry');
        expect(a.wert('Plan_H.regulation.humidity.intervention')).to.equal(true);
        await a.regelung.sichernAlle();
        // neuer Adapter, gleiche Datenbank
        const neu = aufbau(konfig, uhr.t);
        neu.a.werte = a.werte;
        neu.a.objekte = a.objekte;
        const davor = anlage.befehle.length;
        await laufen(neu.a, neu.uhr, anlage, 5);
        expect(anlage.befehle.length).to.equal(davor);
        expect(neu.a.wert('Plan_H.regulation.manual.locked')).to.equal(false);
        expect(neu.a.wert('Plan_H.regulation.humidity.intervention')).to.equal(true);
        anlage.hum = 50; // trocken: nach Mindestlaufzeit (20 min ab urspruenglichem Beginn) zurueck auf Kuehlen
        await laufen(neu.a, neu.uhr, anlage, 15);
        expect(anlage.mode).to.equal('cool');
        expect(neu.a.wert('Plan_H.regulation.humidity.intervention')).to.equal(false);
    });

    // Befund 23.11.2026 (Testcontainer): nach einem Brokerwechsel meldeten zwei Geraete "manual change
    // detected (target)" - der erste Zustand am neuen Broker wurde mit dem letzten am alten verglichen.
    const handLog = a => a.zeilen.filter(z => /manual change detected/.test(z.text));

    it('Brokerwechsel/Neustart: anderer Sollwert in der ersten Meldung ist kein Handeingriff, der Plan stellt durch', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const alt = new Anlage({ name: 'Plan R', target: 21, mode: 'heat' });
        await laufen(a, uhr, alt, 2);
        await scharf(a, 'Plan_R');
        await laufen(a, uhr, alt, 3);
        await a.regelung.sichernAlle();
        // neuer Adapterlauf, gleiche Datenbank; am anderen Broker haengt eine Anlage mit anderem Sollwert
        const neu = aufbau({ regelProbelauf: false }, uhr.t + 60000);
        neu.a.werte = a.werte;
        neu.a.objekte = a.objekte;
        const andere = new Anlage({ name: 'Plan R', target: 23, mode: 'heat', fan: 'night' });
        await laufen(neu.a, neu.uhr, andere, 3);
        expect(handLog(neu.a)).to.eql([]);
        expect(neu.a.wert('Plan_R.regulation.manual.locked')).to.equal(false);
        expect(neu.a.wert('Plan_R.regulation.state')).to.equal('ok');
        expect([andere.target, andere.fan]).to.eql([21, 'auto']); // Sollwert neu gesendet
        // danach im laufenden Betrieb: echter Handeingriff wird erkannt
        andere.target = 25;
        await laufen(neu.a, neu.uhr, andere, 2);
        expect(neu.a.wert('Plan_R.regulation.manual.locked')).to.equal(true);
        expect(handLog(neu.a)).to.have.length(1);
        expect(andere.target).to.equal(25);
    });

    it('Neustart des Adapters ohne Aenderung: kein Handeingriff, kein Befehl', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan S', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_S');
        await laufen(a, uhr, anlage, 3);
        await a.regelung.sichernAlle();
        const neu = aufbau({ regelProbelauf: false }, uhr.t + 60000);
        neu.a.werte = a.werte;
        neu.a.objekte = a.objekte;
        const davor = anlage.befehle.length;
        await laufen(neu.a, neu.uhr, anlage, 3);
        expect(anlage.befehle.length).to.equal(davor);
        expect(handLog(neu.a)).to.eql([]);
        expect(neu.a.wert('Plan_S.regulation.manual.locked')).to.equal(false);
    });

    it('Sperre aus dem letzten Lauf uebersteht den Neustart (echter Handeingriff vor dem Neustart)', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan T', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_T');
        await laufen(a, uhr, anlage, 3);
        anlage.target = 24;
        await laufen(a, uhr, anlage, 2);
        expect(a.wert('Plan_T.regulation.manual.locked')).to.equal(true);
        await a.regelung.sichernAlle();
        const neu = aufbau({ regelProbelauf: false }, uhr.t + 60000);
        neu.a.werte = a.werte;
        neu.a.objekte = a.objekte;
        await laufen(neu.a, neu.uhr, anlage, 3);
        expect(neu.a.wert('Plan_T.regulation.manual.locked')).to.equal(true);
        expect(anlage.target).to.equal(24);
    });

    it('Modul meldet sich ab (LWT) und kommt mit anderem Stand wieder: kein Handeingriff', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan L', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_L');
        await laufen(a, uhr, anlage, 3);
        a.onMqtt('state/Plan L', Buffer.from('{"up":false,"reason":"LWT"}'));
        await warte();
        anlage.target = 18; // Neustart des Moduls / der Anlage
        await laufen(a, uhr, anlage, 3);
        expect(handLog(a)).to.eql([]);
        expect(a.wert('Plan_L.regulation.manual.locked')).to.equal(false);
        expect(anlage.target).to.equal(21);
        // echter Handeingriff danach wird weiter erkannt
        anlage.target = 24;
        await laufen(a, uhr, anlage, 2);
        expect(a.wert('Plan_L.regulation.manual.locked')).to.equal(true);
    });

    it('Modul war offline (keine Meldung > 5 min) und kommt mit anderem Stand wieder: kein Handeingriff', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan O', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_O');
        await laufen(a, uhr, anlage, 3);
        anlage.verbunden = false;
        await laufen(a, uhr, anlage, 7);
        anlage.verbunden = true;
        anlage.target = 18;
        await laufen(a, uhr, anlage, 3);
        expect(handLog(a)).to.eql([]);
        expect(a.wert('Plan_O.regulation.manual.locked')).to.equal(false);
        expect(anlage.target).to.equal(21);
        // kurze Luecke (unter 5 min) ohne Abmeldung ist laufender Betrieb: Handeingriff zaehlt
        anlage.verbunden = false;
        await laufen(a, uhr, anlage, 2);
        anlage.verbunden = true;
        anlage.target = 24;
        await laufen(a, uhr, anlage, 2);
        expect(a.wert('Plan_O.regulation.manual.locked')).to.equal(true);
    });

    it('Verbindung zum externen Broker abgerissen und wieder da: erste Meldung ist kein Handeingriff', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan E', target: 21, mode: 'heat' });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_E');
        await laufen(a, uhr, anlage, 3);
        a.regelung.verbindungVerloren();
        anlage.target = 23;
        await laufen(a, uhr, anlage, 3);
        expect(handLog(a)).to.eql([]);
        expect(a.wert('Plan_E.regulation.manual.locked')).to.equal(false);
        expect(anlage.target).to.equal(21);
        anlage.target = 24;
        await laufen(a, uhr, anlage, 2);
        expect(a.wert('Plan_E.regulation.manual.locked')).to.equal(true);
    });

    it('BLE an/aus: Quelle wechselt, Zielband ohne env solange BLE meldet', async () => {
        const { a, uhr } = aufbau({ regelProbelauf: false }, START);
        const anlage = new Anlage({ name: 'Plan I', target: 21, mode: 'heat', ble: { temp: 20.8, hum: 44 } });
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_I');
        await laufen(a, uhr, anlage, 6);
        expect(a.wert('Plan_I.regulation.sensors.roomSource')).to.equal('BLE-Sensor am Modul');
        expect(a.wert('Plan_I.regulation.sensors.room')).to.equal(20.8);
        expect(themen(anlage, 'control').map(n => JSON.parse(n))[0]).to.eql({ target: 21 });
        anlage.ble = null;
        await laufen(a, uhr, anlage, 3);
        expect(a.wert('Plan_I.regulation.sensors.roomSource')).to.equal('Sensor der Anlage');
    });

    it('Schreiblast: ein ruhiger Tag erzeugt wenige Schreibvorgaenge und kaum Befehle', async function () {
        this.timeout(60000);
        const { a, uhr } = aufbau({ regelProbelauf: false, regelAktiv: true }, ort(2026, 11, 20, 0, 0));
        const anlage = new Anlage({ name: 'Plan J', target: 19, mode: 'heat', fan: 'night', outside: 4 });
        let schreibvorgaenge = 0;
        const setState = a.setState.bind(a);
        const setStateAsync = a.setStateAsync.bind(a);
        a.setState = async (id, w) => {
            schreibvorgaenge += id.includes('.regulation.') ? 1 : 0;
            return setState(id, w);
        };
        a.setStateAsync = async (id, w) => {
            schreibvorgaenge += id.includes('.regulation.') ? 1 : 0;
            return setStateAsync(id, w);
        };
        await laufen(a, uhr, anlage, 2);
        await scharf(a, 'Plan_J');
        schreibvorgaenge = 0;
        await laufen(a, uhr, anlage, 24 * 60);
        // 4 Szenenwechsel (06:00, 08:30, 16:30, 22:00) mit je 2 Feldern + wenige demand-Befehle
        expect(themen(anlage, 'temp').length).to.equal(4);
        expect(themen(anlage, 'fan').length).to.equal(4);
        expect(themen(anlage, 'demand').length).to.be.at.most(12);
        expect(anlage.befehle.length).to.be.at.most(20);
        console.log(`        Schreibvorgaenge regulation.* in 24 h: ${schreibvorgaenge}, Befehle: ${anlage.befehle.length}`);
        expect(schreibvorgaenge).to.be.below(24 * 60); // deutlich unter einem Schreibvorgang je Minute
    });
});
