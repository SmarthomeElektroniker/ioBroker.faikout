'use strict';

/*
 * Verdichterdrehzahl als `compfreq` statt `comp` (Issue #26, Faikout-S3-MINI-N8, 1ca26d19, S21).
 *
 * Faikout.c (revk_state_extra): jo_int(j, "compfreq", (hacomprpm ? 60 : 1) * daikin.comp) - ab Werk also Hz,
 * mit ha.comprpm 1/min. Werte aus dem Issue: 720, 1320, 1560, 1920, 2220 (1/min), 0 = steht; `comp` blieb 0.
 */

const { expect } = require('chai');
const proxyquire = require('proxyquire').noCallThru();
const felder = require('../lib/fields');
const verbund = require('../lib/verbund');
const eff = require('../lib/effizienz');

const ISSUE = [
    [720, 12, 8.2, 130],
    [1320, 22, 12.3, 240],
    [1560, 26, 11.2, 290],
    [1920, 32, 12.3, 360],
    [2220, 37, 10, 590],
];

describe('compfreq: Umrechnung', () => {
    it('Werte aus dem Issue: 1/min -> Hz und zurück, die Einheit beweist der Wert', () => {
        for (const [rpm, hz] of ISSUE) {
            expect(felder.einheitAusWert('compfreq', rpm)).to.equal('rpm');
            expect(felder.drehzahlUmrechnen(rpm, 'rpm', 'Hz'), String(rpm)).to.equal(hz);
            expect(felder.drehzahlUmrechnen(hz, 'Hz', 'rpm')).to.equal(rpm);
            expect(felder.drehzahlUmrechnen(rpm, 'rpm', 'rpm')).to.equal(rpm);
        }
        expect(felder.drehzahlUmrechnen(0, 'rpm', 'Hz')).to.equal(0);
    });

    it('keine Zahl beweist nichts', () => {
        for (const w of [undefined, null, '720', '-', '', NaN, Infinity, -60, 0, true, {}]) {
            expect(felder.einheitAusWert('compfreq', w), String(w)).to.equal(null);
        }
    });
});

class Attrappe {
    constructor() {
        this.namespace = 'faikout.0';
        this.objekte = new Map();
        this.werte = new Map();
        this.warnungen = [];
        this.log = { debug() {}, info() {}, warn: t => this.warnungen.push(t), error: t => this.warnungen.push(t) };
    }
    on() {}
    async getObjectAsync(id) {
        return this.objekte.get(id) || null;
    }
    async extendObject(id, obj) {
        const alt = this.objekte.get(id) || {};
        const native = { ...(alt.native || {}), ...(obj.native || {}) };
        if (alt.native && alt.native.einheiten && obj.native && obj.native.einheiten) {
            native.einheiten = { ...alt.native.einheiten, ...obj.native.einheiten };
        }
        this.objekte.set(id, { ...alt, ...obj, common: { ...(alt.common || {}), ...(obj.common || {}) }, native });
    }
    async setState(id, s) {
        this.werte.set(id, s.val);
    }
}

describe('compfreq: Adapter', () => {
    let a;
    let anVerbund;
    let anEffizienz;
    const neu = objekte => {
        a = proxyquire('../main', { '@iobroker/adapter-core': { Adapter: Attrappe } })({});
        for (const [id, o] of Object.entries(objekte || {})) {
            a.objekte.set(id, o);
        }
        anVerbund = [];
        anEffizienz = [];
        a.verbund = { melden: (id, d) => anVerbund.push(d) };
        a.effizienz = { status: async (id, g, d) => void anEffizienz.push(d) };
    };
    const melde = d => a.werteUebernehmen('Buero', { up: true, power: true, target: 21, ...d });
    const einheit = f => a.objekte.get(`Buero.status.${f}`).common.unit;
    beforeEach(() => neu());

    it('Issue #26: comp steht auf 0, compfreq zaehlt - Datenpunkt, Effizienz und Verbund', async () => {
        for (const [rpm, hz, fanfreq, consumption] of ISSUE) {
            await melde({ comp: 0, compfreq: rpm, fanfreq, consumption });
            expect(a.werte.get('Buero.status.comp')).to.equal(hz);
            expect(a.werte.get('Buero.status.compfreq')).to.equal(rpm);
            expect(anEffizienz.at(-1).comp).to.equal(hz);
            expect(anVerbund.at(-1).comp).to.equal(hz);
        }
        expect(einheit('comp')).to.equal('Hz');
        expect(einheit('compfreq')).to.equal('rpm');
        await melde({ comp: 0, compfreq: 0 });
        expect(a.werte.get('Buero.status.comp')).to.equal(0);
        expect(anEffizienz.at(-1).comp).to.equal(0);
        expect(a.warnungen).to.eql([]);
    });

    it('compfreq ohne comp und beide mit verschiedenen Werten: compfreq hat Vorrang', async () => {
        await melde({ compfreq: 1920 });
        expect(a.werte.get('Buero.status.comp')).to.equal(32);
        await melde({ comp: 50, compfreq: 1320 });
        expect(a.werte.get('Buero.status.comp')).to.equal(22);
        await melde({ comp: 50, compfreq: 0 }); // 0 heisst "steht" und gilt
        expect(a.werte.get('Buero.status.comp')).to.equal(0);
    });

    it('Werksstand Hz: compfreq 32 bleibt 32 Hz', async () => {
        await melde({ compfreq: 32 });
        expect(a.werte.get('Buero.status.comp')).to.equal(32);
        expect(einheit('compfreq')).to.equal('Hz');
    });

    it('compfreq verschwindet oder ist keine Zahl: comp gilt wieder', async () => {
        await melde({ comp: 0, compfreq: 720 });
        await melde({ comp: 31 });
        expect(a.werte.get('Buero.status.comp')).to.equal(31);
        await melde({ comp: 33, compfreq: '-' });
        expect(a.werte.get('Buero.status.comp')).to.equal(33);
        await melde({ compfreq: null });
        expect(a.werte.get('Buero.status.comp')).to.equal(33); // Teilmeldung aendert nichts
    });

    it('nach dem Firmware-Update laeuft status.comp in seiner bisherigen Einheit 1/min weiter', async () => {
        neu({
            Buero: { native: { einheiten: { comp: 'rpm' } } },
            'Buero.status.comp': { common: { unit: 'rpm' }, native: {} },
        });
        await melde({ compfreq: 2220 });
        expect(a.werte.get('Buero.status.comp')).to.equal(2220);
        expect(einheit('comp')).to.equal('rpm');
        expect(anVerbund.at(-1).comp).to.equal(37);
    });

    it('nur comp auf U/min, ohne Discovery: neuer Datenpunkt steht auf rpm, kein compfreq-Datenpunkt', async () => {
        await a.werteUebernehmen('Buero', { up: true, power: true, target: 21, comp: 2640 });
        expect(a.werte.get('Buero.status.comp')).to.equal(2640);
        expect(einheit('comp')).to.equal('rpm');
        expect(a.objekte.has('Buero.status.compfreq')).to.equal(false);
        expect(anVerbund[0].comp).to.equal(44);
        expect(anEffizienz[0].comp).to.equal(2640);
    });

    it('mit den Werten aus dem Issue lernt die Effizienz die Drehzahl fuer "Leise", mit comp 0 nicht', async () => {
        const lernen = async nimm => {
            const z = eff.neuerZustand();
            const k = eff.aufloesen({}, {});
            for (let i = 0; i < 20; i++) {
                await melde({
                    mode: 'heat',
                    fan: 'night',
                    fanfreq: 8.2,
                    comp: 0,
                    compfreq: 720,
                    achome: 21,
                    liquid: 33,
                    outside: 5,
                    consumption: 130,
                });
                const d = nimm(anEffizienz.at(-1));
                eff.schritt(z, d, k, 1.7e12 + i * 60000, { einheitFan: 'Hz' });
            }
            return z.drehzahlen.heizen || {};
        };
        expect(Object.keys(await lernen(d => d))).to.have.length(1);
        expect(Object.keys(await lernen(d => ({ ...d, comp: 0 })))).to.have.length(0);
    });
});

describe('compfreq: Verbund', () => {
    it('gleicher Verdichter, die Module melden in verschiedenen Einheiten und Feldern: erkannt', async () => {
        const { Adapter } = { Adapter: Attrappe };
        const a = proxyquire('../main', { '@iobroker/adapter-core': { Adapter } })({});
        const vl = new Map();
        let m = 0;
        a.verbund = { melden: (id, d) => verbund.merken(vl, id, d, m * 60000) };
        for (; m < 90; m++) {
            const hz = 20 + (m % 6) * 5;
            await a.werteUebernehmen('neuRpm', { up: true, power: true, outside: 5, compfreq: hz * 60 });
            await a.werteUebernehmen('altHz', { up: true, power: true, outside: 5, comp: hz });
            await a.werteUebernehmen('altRpm', { up: true, power: true, outside: 5, comp: hz * 60 });
        }
        expect(verbund.gleichlauf(vl.get('neuRpm'), vl.get('altHz')).sicher).to.equal(true);
        expect(verbund.gleichlauf(vl.get('altHz'), vl.get('altRpm')).sicher).to.equal(true);
    });
});
