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
    it('Werte aus dem Issue: 1/min -> Hz, auch ohne bekannte Einheit', () => {
        for (const [rpm, hz] of ISSUE) {
            expect(felder.verdichterHz(rpm, undefined), String(rpm)).to.equal(hz);
            expect(felder.verdichterHz(rpm, 'rpm'), String(rpm)).to.equal(hz);
        }
        expect(felder.verdichterHz(0, undefined)).to.equal(0);
        expect(felder.verdichterHz(0, 'rpm')).to.equal(0);
    });

    it('Werksstand der Firmware ist Hz - der Wert bleibt', () => {
        expect(felder.verdichterHz(32, 'Hz')).to.equal(32);
        expect(felder.verdichterHz(32, undefined)).to.equal(32);
        expect(felder.verdichterHz(120, undefined)).to.equal(120);
    });

    it('Anlauf mit bekannter Einheit 1/min; eine veraltete Angabe Hz unterliegt dem Wert', () => {
        expect(felder.verdichterHz(120, 'rpm')).to.equal(2);
        expect(felder.verdichterHz(720, 'Hz')).to.equal(12);
    });

    it('keine Zahl zaehlt nicht', () => {
        for (const w of [undefined, null, '720', '-', '', NaN, Infinity, -60, true, {}]) {
            expect(felder.verdichterHz(w, 'rpm'), String(w)).to.equal(null);
        }
    });

    it('Einheit aus der Discovery und aus dem Wert', () => {
        const text = JSON.stringify({
            stat_t: 'state/Buero',
            unit_of_meas: 'rpm',
            val_tpl: '{{value_json.compfreq}}',
        });
        expect(felder.haSensorAuswerten('homeassistant/sensor/ABCcompfreq/config', text)).to.eql({
            geraet: 'Buero',
            feld: 'compfreq',
            einheit: 'rpm',
        });
        expect(felder.einheitAusWert('compfreq', 720)).to.equal('rpm');
        expect(felder.einheitAusWert('compfreq', 32)).to.equal(null);
        expect(felder.einheitAusWert('comp', 2640)).to.equal(null); // comp wie bisher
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
            expect(anVerbund.at(-1)).to.include({ comp: hz, compHz: hz });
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
        expect(anVerbund.at(-1)).to.not.have.property('compHz');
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
        expect(anVerbund.at(-1).compHz).to.equal(37);
    });

    it('nur comp: dieselben Daten wie bisher, kein compfreq-Datenpunkt', async () => {
        const d = { up: true, power: true, target: 21, comp: 2640 };
        await a.werteUebernehmen('Buero', d);
        expect(a.werte.get('Buero.status.comp')).to.equal(2640);
        expect(einheit('comp')).to.equal('Hz');
        expect(a.objekte.has('Buero.status.compfreq')).to.equal(false);
        expect(anVerbund[0]).to.equal(d); // dasselbe Objekt, unveraendert
        expect(anEffizienz[0]).to.equal(d);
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
    const gang = m => 20 + (m % 6) * 5;
    const reihe = (id, f) => {
        const vl = new Map();
        for (let m = 0; m < 90; m++) {
            verbund.merken(vl, id, { outside: 5, ...f(gang(m)) }, m * 60000);
        }
        return vl.get(id);
    };
    const neuesModul = hz => ({ comp: hz, compHz: hz });

    it('gleicher Verdichter: neu/neu, neu/alt in Hz und neu/alt in 1/min', () => {
        const neuHz = reihe('a', neuesModul);
        for (const andere of [neuesModul, hz => ({ comp: hz * 60, compHz: hz }), hz => ({ comp: hz }), hz => ({ comp: hz * 60 })]) {
            expect(verbund.gleichlauf(neuHz, reihe('b', andere)).sicher).to.equal(true);
        }
    });

    it('zwei Module nur mit comp: Vergleich wie bisher ohne Umrechnung', () => {
        const r = verbund.gleichlauf(reihe('a', hz => ({ comp: hz })), reihe('b', hz => ({ comp: hz * 60 })));
        expect(r.gleich).to.equal(0);
    });

    it('eine Teilmeldung ohne Drehzahl behaelt den Hz-Wert, eine Meldung nur mit comp nicht', () => {
        const vl = new Map();
        verbund.merken(vl, 'a', { comp: 12, compHz: 12 }, 0);
        verbund.merken(vl, 'a', { outside: 5 }, 60000);
        verbund.merken(vl, 'a', { comp: 30 }, 120000);
        expect(vl.get('a')).to.eql([
            { t: 0, comp: 12, outside: null, compHz: 12 },
            { t: 1, comp: 12, outside: 5, compHz: 12 },
            { t: 2, comp: 30, outside: 5 },
        ]);
    });
});

describe('ha.enable aus: Drehzahlen aus der nativen Meldung sind immer Hz', () => {
    let a;
    const start = einheit => {
        a = proxyquire('../main', { '@iobroker/adapter-core': { Adapter: Attrappe } })({});
        a.objekte.set('Buero', { native: { einheiten: { comp: einheit, fanfreq: einheit } } });
        for (const f of ['comp', 'fanfreq']) {
            a.objekte.set(`Buero.status.${f}`, { common: { unit: einheit }, native: {} });
        }
    };
    const melde = async (unter, daten) => {
        a.onMqtt(`state/Buero${unter}`, Buffer.from(JSON.stringify(daten)));
        await new Promise(r => setTimeout(r, 20));
    };
    const wert = f => a.werte.get(`Buero.status.${f}`);
    const einheit = f => a.objekte.get(`Buero.status.${f}`).common.unit;

    it('Modul stand auf U/min: der Datenpunkt läuft in U/min weiter, statt 44 Hz als 44 rpm zu zeigen', async () => {
        start('rpm');
        await melde('', { up: true, uptime: 5 }); // ohne ha.enable: nur Diagnose
        await melde('/status', { power: true, mode: 'H', comp: 44, fanrpm: 750 });
        expect(wert('comp')).to.equal(2640);
        expect(wert('fanfreq')).to.equal(750);
        expect([einheit('comp'), einheit('fanfreq')]).to.eql(['rpm', 'rpm']);
    });

    it('Werksstand Hz bleibt Hz', async () => {
        start('Hz');
        await melde('', { up: true, uptime: 5 });
        await melde('/status', { power: true, mode: 'H', comp: 44, fanrpm: 750 });
        expect(wert('comp')).to.equal(44);
        expect(wert('fanfreq')).to.equal(12.5);
    });
});
