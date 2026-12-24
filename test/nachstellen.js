'use strict';

/*
 * Nachstellen, wenn die Anlage dauerhaft neben ihrem eigenen Sollwert misst (Issue #29): der Rechenkern
 * lib/regel/nachstellen.js und der ganze Koordinator an der Raumphysik des Simulators (test/simwelt/physik.js) -
 * kein Schwingen, kein Weglaufen, Ofen, Fenster, Sensorausfall, Kuehlen spiegelbildlich.
 */

const { expect } = require('chai');
const nachstellen = require('../lib/regel/nachstellen');
const koordinator = require('../lib/regel/koordinator');
const regel = require('../lib/regel');
const texte = require('../lib/regel/texte');
const { Physik } = require('./simwelt/physik');

const T = new Date(2026, 0, 14, 18, 0).getTime();
const MIN = 60000;

/**
 * Ein Raum mit einer Anlage, die ihren Sollwert um `verfehlt` K verfehlt und dabei dauerhaft `daneben` K mehr
 * (Kuehlen: weniger) misst als eingestellt. Minutentakt.
 *
 * @param {object} o  Szenario
 * @returns {object} Verlauf
 */
function simulieren(o = {}) {
    const {
        stunden = 24,
        ziel = 21,
        mode = 'heat',
        abstandMin = 30,
        verfehlt = 1,
        daneben = 3,
        traegeMin = 0,
        ereignis = () => {},
        sensorDa = () => true,
        physik = {},
        verdichter = true,
        schritt = 0.5,
        kern = koordinator,
    } = o;
    const s = mode === 'heat' ? 1 : -1;
    const p = new Physik({
        startMs: T,
        raum: mode === 'heat' ? 19.5 : 26.5,
        aussenMittel: mode === 'heat' ? 3 : 30,
        seed: 5,
        ...(mode === 'cool' ? { quelle: 500 } : {}),
        ...physik,
    });
    const k = {
        ...regel.geraeteKonfig({}).konfig,
        korrAbstandMs: abstandMin * MIN,
    };
    let soll = ziel;
    let zustand = null;
    let fremd = p.luft;
    const v = { schritte: [], raum: [], stand: [], soll: [] };
    for (let i = 0; i < stunden * 60; i++) {
        ereignis(i, p);
        Object.assign(p.stell, { power: true, mode: s > 0 ? 'H' : 'C', temp: soll - s * verfehlt });
        p.schritt(60);
        fremd += traegeMin ? (p.luft - fremd) / traegeMin : p.luft - fremd;
        const jetzt = T + i * MIN;
        const m = wert => ({ messung: { wert, zeit: jetzt }, stand: 'ok', text: '' });
        const da = sensorDa(i);
        const intern = Math.round((p.luft + s * (verfehlt + daneben)) * 10) / 10;
        const r = kern.koordinieren(
            {
                status: { power: true, mode, target: soll, fan: 'auto', demand: 100, schritt },
                internRaum: intern,
                verdichter: verdichter ? p.comp > 0 : null,
                fuehler: {
                    aussen: { ...m(p.aussen()), quelle: 'intern' },
                    raum: da ? { ...m(Math.round(fremd * 10) / 10), quelle: 'dp' } : { ...m(intern), quelle: 'intern' },
                    feuchte: { ...m(45), quelle: 'intern' },
                },
                schalter: { plan: true, feuchte: false, bedarf: false },
                szene: { id: 'x', name: 'x', power: true, mode, soll: ziel, fan: 'auto', bedarf: true, feuchte: true, deckel: 100 },
                gesperrt: false,
                faehig: 'yes',
                vortag: null,
            },
            k,
            zustand,
            jetzt,
        );
        zustand = r.zustand;
        if (da && r.wunsch.target !== undefined && r.wunsch.target !== soll) {
            v.schritte.push([i, r.wunsch.target - soll]);
            soll = r.wunsch.target;
        }
        v.raum.push(p.luft);
        v.soll.push(soll);
        v.stand.push(r.korrStand && r.korrStand.art);
    }
    v.korr = zustand.koordinator.zielKorr;
    /** groesste Abweichung vom Ziel in den letzten n Stunden */
    v.spaet = n => Math.max(...v.raum.slice(-n * 60).map(x => Math.abs(x - ziel)));
    /** Richtungswechsel der Schritte */
    v.wenden = v.schritte.filter((x, i) => i && Math.sign(x[1]) !== Math.sign(v.schritte[i - 1][1])).length;
    return v;
}

describe('Nachstellen: Rechenkern', () => {
    const K = { totK: 0.3, maxK: 3, abweichungK: 0.5, dauerMs: 30 * MIN, abstandMs: 30 * MIN };
    const E = { heizt: true, neben: 3, laeuft: true, ruhig: true, basis: 21, korr: 0, schritt: 0.5, schrittZeit: T - 60 * MIN };
    /** Laeuft minutenweise; liefert die Stellen, an denen gestellt wurde */
    const lauf = (minuten, e, k = K) => {
        let z = null;
        let { korr, schrittZeit } = { ...E, ...e(0, 0) };
        const r = { schritte: [], staende: [] };
        for (let i = 0; i < minuten; i++) {
            const n = nachstellen.verfolgen(z, { ...E, ...e(i, korr), korr, schrittZeit }, k, T + i * MIN);
            z = n.zustand;
            r.staende.push(n.stand);
            if (n.gestellt) {
                korr = n.korr;
                schrittZeit = T + i * MIN;
                r.schritte.push([i, korr]);
            }
        }
        return r;
    };

    it('Fall aus dem Issue: 0,9 °C zu kalt, Anlage misst 3 °C zu viel -> nach 30 min ein Schritt, dann alle 30 min bis 3 °C', () => {
        const r = lauf(300, () => ({ fehler: 0.9 }));
        expect(r.schritte).to.eql([[30, 0.5], [60, 1], [90, 1.5], [120, 2], [150, 2.5], [180, 3]]);
        expect(r.staende[0]).to.deep.include({ art: 'warten', seit: T, um: T + 30 * MIN, korr: 0.5 });
        expect(r.staende[299].art).to.equal('grenze');
    });

    it('kommt der Raum von selbst näher, beginnt die Frist neu', () => {
        const r = lauf(120, i => ({ fehler: 1.6 - Math.floor(i / 20) * 0.2 }));
        expect(r.schritte).to.eql([]);
    });

    it('unter der eingestellten Abweichung geschieht nichts; Abweichung und Dauer wirken', () => {
        expect(lauf(200, () => ({ fehler: 0.4 })).schritte).to.eql([]);
        expect(lauf(200, () => ({ fehler: 0.9 }), { ...K, abweichungK: 1 }).schritte).to.eql([]);
        expect(lauf(100, () => ({ fehler: 0.9 }), { ...K, dauerMs: 60 * MIN }).schritte.map(x => x[0])).to.eql([60, 90]);
    });

    it('Abstand 1 min: der nächste Schritt wartet trotzdem 10 min auf eine Wirkung - kein Durchrennen', () => {
        expect(lauf(60, () => ({ fehler: 0.9 }), { ...K, abstandMs: MIN }).schritte.map(x => x[0])).to.eql([30, 40, 50]);
    });

    it('Anlage steht an ihrem Sollwert: hier stellt nur die Mittelung', () => {
        const r = lauf(300, () => ({ fehler: 0.9, neben: 0.4 }));
        expect(r.schritte).to.eql([]);
        expect(r.staende[299].art).to.equal('mittel');
    });

    it('Anlage hat ihren Sollwert noch nicht erreicht: doppelte Frist, nach zwei Schritten ohne Wirkung ist Schluss', () => {
        for (const laeuft of [true, null]) {
            const heizt = lauf(600, () => ({ fehler: 1.5, neben: -2, laeuft }));
            expect(heizt.schritte).to.eql([[60, 0.5], [120, 1]]);
            expect(heizt.staende[599].art).to.equal('selbst');
        }
        // wirken die Schritte, geht es weiter
        const wirkt = lauf(600, (i, korr) => ({ fehler: 2 - (korr || 0), neben: -2 }));
        expect(wirkt.schritte.at(-1)[1]).to.equal(2);
        // Aufheizen: der Raum kommt von selbst naeher
        expect(lauf(200, i => ({ fehler: 3 - i * 0.005, neben: -2 })).schritte).to.eql([]);
        // steht der Verdichter, haelt sich die Anlage fuer fertig: normale Frist
        expect(lauf(60, () => ({ fehler: 1.5, neben: -2, laeuft: false })).schritte[0][0]).to.equal(30);
    });

    it('unruhiger Raumsensor (Fenster offen): kein Schritt', () => {
        const r = lauf(100, () => ({ fehler: 1.5, ruhig: false }));
        expect(r.schritte).to.eql([]);
        expect(r.staende[99].art).to.equal('ruhe');
    });

    it('zu warm: nimmt nur die eigene Korrektur zurück, nie unter 0 - und ruht, wenn der Verdichter steht (Ofen, Sonne)', () => {
        const eigen = lauf(300, () => ({ fehler: -0.8, korr: 1 }));
        expect(eigen.schritte.map(x => x[1])).to.eql([0.5, 0]);
        expect(eigen.staende[299].art).to.equal('fremd');
        const ofen = lauf(300, () => ({ fehler: -0.8, korr: 1, laeuft: false }));
        expect(ofen.schritte).to.eql([]);
        expect(ofen.staende[299].art).to.equal('fremd');
    });

    it('zu warm, weil die Anlage sich selbst für zu kalt hält: senkt bis -3 °C', () => {
        const r = lauf(400, () => ({ fehler: -0.8, neben: -1.5 }));
        expect(r.schritte.at(-1)).to.eql([180, -3]);
    });

    it('Kühlen spiegelbildlich', () => {
        const warm = lauf(100, () => ({ heizt: false, fehler: -0.9, neben: -3 }));
        expect(warm.schritte).to.eql([[30, -0.5], [60, -1], [90, -1.5]]);
        expect(lauf(300, () => ({ heizt: false, fehler: -1.5, neben: 2 })).schritte).to.eql([[60, -0.5], [120, -1]]);
        expect(lauf(300, () => ({ heizt: false, fehler: 0.8, neben: -3 })).schritte).to.eql([]);
    });

    it('Lücke, neues Ziel und Seitenwechsel beginnen neu', () => {
        const z = nachstellen.verfolgen(null, { ...E, fehler: 0.9 }, K, T).zustand;
        for (const [e, t] of [[{ fehler: 0.9 }, 40 * MIN], [{ fehler: 0.9, basis: 22 }, MIN], [{ fehler: -0.9, korr: 1 }, MIN]]) {
            expect(nachstellen.verfolgen(z, { ...E, ...e }, K, T + t).zustand.seit).to.equal(T + t);
        }
    });

    it('Einstellungen: leer = Vorgabe, sonst in den Grenzen', () => {
        expect(nachstellen.einstellung('abstandMin', '')).to.equal(30);
        expect(nachstellen.einstellung('abstandMin', 1)).to.equal(1);
        expect(nachstellen.einstellung('abstandMin', 0)).to.equal(1);
        expect(nachstellen.einstellung('dauerMin', 'x')).to.equal(30);
        expect(nachstellen.einstellung('abweichungK', 9)).to.equal(2);
    });
});

describe('Nachstellen: im Raum (Simulator)', function () {
    this.timeout(180000);

    it('ohne die Regel blieb der Raum 1 °C zu kalt; jetzt erreicht er das Ziel und bleibt ruhig', () => {
        const v = simulieren();
        expect(v.schritte.length).to.be.within(1, 4);
        expect(v.korr).to.be.within(0.5, 1.5);
        expect(v.spaet(8)).to.be.lessThan(0.7);
        expect(v.wenden).to.equal(0);
    });

    for (const abstandMin of [1, 30]) {
        for (const traegeMin of [0, 45]) {
            it(`kein Schwingen: Abstand ${abstandMin} min, Sensor ${traegeMin ? 'träge (45 min)' : 'direkt'}`, () => {
                const v = simulieren({ abstandMin, traegeMin, stunden: 48 });
                expect(Math.max(...v.soll) - 21, 'Überziehen').to.be.at.most(2.5);
                expect(v.wenden).to.be.at.most(2);
                expect(v.schritte.filter(x => x[0] > 24 * 60).length, 'zweiter Tag ruhig').to.be.at.most(2);
                expect(v.spaet(12)).to.be.lessThan(0.9);
            });
        }
    }

    it('Kühlen spiegelbildlich: Raum 1 °C zu warm wird ausgeglichen', () => {
        const v = simulieren({ mode: 'cool', ziel: 24 });
        expect(v.korr).to.be.within(-1.5, -0.5);
        expect(v.wenden).to.be.at.most(1);
        expect(v.spaet(8)).to.be.lessThan(0.9);
    });

    it('Ofen heizt vier Stunden über das Ziel: Korrektur bleibt, danach stimmt der Raum sofort wieder', () => {
        const v = simulieren({
            stunden: 30,
            ereignis: (i, p) => {
                p.p.quelle = i >= 12 * 60 && i < 16 * 60 ? 2500 : 150;
            },
        });
        const vorher = v.soll[12 * 60 - 1];
        expect(Math.max(...v.raum.slice(13 * 60, 16 * 60))).to.be.greaterThan(22);
        expect(v.soll.slice(12 * 60, 16 * 60).every(x => Math.abs(x - vorher) <= 0.5)).to.equal(true);
        expect(v.stand.slice(13 * 60, 16 * 60)).to.include('fremd');
        expect(v.spaet(6)).to.be.lessThan(0.9);
    });

    it('Stoßlüften (15 min): kein Schritt durch das Fenster', () => {
        const v = simulieren({
            ereignis: (i, p) => {
                p.p.verlustLuft = i >= 720 && i < 735 ? 900 : 70;
            },
        });
        expect(v.schritte.filter(x => x[0] >= 720 && x[0] < 780)).to.eql([]);
    });

    it('Sensor fällt zwei Stunden aus: in der Zeit kein Schritt, danach geht es ruhig weiter', () => {
        const v = simulieren({ sensorDa: i => i < 600 || i >= 720 });
        expect(v.schritte.filter(x => x[0] >= 600 && x[0] < 730)).to.eql([]);
        expect(v.spaet(6)).to.be.lessThan(0.9);
    });

    it('zu schwache Anlage: läuft nicht weg, höchstens +3 °C', () => {
        const v = simulieren({ physik: { nennLeistung: 440 } });
        expect(Math.max(...v.soll)).to.be.at.most(24);
        // misst sie richtig und kommt nicht nach, bleibt es bei zwei Versuchen
        const ehrlich = simulieren({ verfehlt: 0, daneben: 0, physik: { nennLeistung: 440 } });
        expect(Math.max(...ehrlich.soll)).to.be.at.most(22);
        expect(ehrlich.stand).to.include('selbst');
    });

    it('Anlage misst dauerhaft weniger als ihren Sollwert: auch dann erreicht der Raum das Ziel', () => {
        const v = simulieren({ verfehlt: 1, daneben: -1 });
        expect(v.korr).to.be.within(0.5, 1.5);
        expect(v.wenden).to.be.at.most(1);
        // ohne die Regel: 1,65 °C daneben
        expect(v.spaet(8)).to.be.lessThan(1.2);
    });

    it('ohne gemeldete Verdichterdrehzahl und mit ganzen Grad ebenfalls ruhig', () => {
        const v = simulieren({ verdichter: false, schritt: 1, stunden: 48 });
        expect(v.wenden).to.be.at.most(2);
        expect(v.schritte.filter(x => x[0] > 24 * 60).length).to.be.at.most(2);
    });
});

describe('Nachstellen: Statuszeile in elf Sprachen', () => {
    const { korrText } = regel;
    const k = { quellen: { raum: { wahl: 'dp', dp: 'x.0.raum' } }, fuehlerWeg: 'sollwert', betrieb: 'adapter' };
    const raum = { quelle: 'dp' };
    const s = { art: 'warten', fehler: 0.9, ist: 20.1, ziel: 21, soll: 22, sollNeu: 22.5, max: 3, seit: T + 150 * MIN, um: T + 180 * MIN };
    afterEach(() => texte.setzeSprache('de'));

    it('sagt, was ist und was kommt', () => {
        texte.setzeSprache('de');
        expect(korrText(s, raum, k, true, false)).to.equal(
            'Raum 0,9 °C zu kalt seit 20:30 Uhr. Kommt er dem Ziel nicht von selbst näher, geht der Sollwert der Anlage um 21:00 Uhr auf 22,5 °C.',
        );
        expect(korrText({ ...s, fehler: -0.9 }, raum, k, true, true)).to.match(/^Raum 0,9 °C zu warm seit .* Probelauf: Es wird nichts gesendet\.$/);
        texte.setzeSprache('en');
        expect(korrText(s, raum, k, true, false)).to.contain('Room 0.9 °C too cold since 20:30.');
    });

    it('jeder Zustand in jeder Sprache, ohne offene Platzhalter', () => {
        for (const l of texte.SPRACHEN) {
            texte.setzeSprache(l);
            for (const art of ['passt', 'mittel', 'warten', 'ruhe', 'selbst', 'fremd', 'grenze', 'gestellt', 'aus', 'hand', 'modus']) {
                expect(korrText({ ...s, art }, raum, k, true, false), `${l} ${art}`).to.not.match(/[{}]|korr\.|undefined|NaN/);
            }
            expect(korrText(null, raum, k, false, false)).to.not.contain('korr.');
            expect(korrText(null, { quelle: 'intern' }, k, true, false)).to.not.contain('korr.');
        }
    });

    it('leer, wenn die Sensorkorrektur nicht im Spiel ist', () => {
        expect(korrText(null, { quelle: 'intern' }, { ...k, quellen: { raum: { wahl: 'auto', dp: '' } } }, true, false)).to.equal('');
        expect(korrText(s, raum, { ...k, fuehlerWeg: 'modul' }, true, false)).to.equal('');
        expect(korrText(s, raum, { ...k, betrieb: 'faikout' }, true, false)).to.equal('');
        expect(korrText(null, { quelle: 'ble' }, k, true, false)).to.equal('');
    });
});
