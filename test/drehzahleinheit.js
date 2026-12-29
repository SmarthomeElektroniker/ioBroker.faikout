'use strict';

/*
 * Drehzahlen von Verdichter und Luefter: Der Datenpunkt behaelt seine Einheit, jeder Wert wird aus der Einheit der
 * Meldung umgerechnet (Issue #26). Je Weg, auf dem sich die Einheit der Meldung aendern kann, ein Test ueber
 * onMqtt(): Moduleinstellung, Firmware, ha.enable, Neustart, Modultausch, Reihenfolge der Nachrichten.
 */

const { expect } = require('chai');
const proxyquire = require('proxyquire').noCallThru();
const felder = require('../lib/fields');
const eff = require('../lib/effizienz');
const luftstrom = require('../lib/effizienz/luftstrom');

class Attrappe {
    constructor() {
        this.namespace = 'faikout.0';
        this.config = {};
        this.objekte = Attrappe.objekte;
        this.werte = new Map();
        this.zeilen = [];
        const log = art => t => this.zeilen.push(`${art}: ${t}`);
        this.log = { debug() {}, info: log('info'), warn: log('warn'), error: log('error') };
    }
    on() {}
    async getObjectAsync(id) {
        return this.objekte.get(id) || null;
    }
    async extendObject(id, obj) {
        const alt = this.objekte.get(id) || {};
        const native = { ...(alt.native || {}) };
        for (const [k, v] of Object.entries(obj.native || {})) {
            native[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...(native[k] || {}), ...v } : v;
        }
        this.objekte.set(id, { ...alt, ...obj, common: { ...(alt.common || {}), ...(obj.common || {}) }, native });
    }
    async setState(id, s) {
        this.werte.set(id, s.val);
    }
}

describe('Drehzahlen: der Datenpunkt behält seine Einheit', () => {
    let a;
    let anEffizienz;
    let anVerbund;
    /** Adapter (neu) starten; die Objekte bleiben ueber einen Neustart erhalten. */
    const start = objekte => {
        if (objekte) {
            Attrappe.objekte = new Map(Object.entries(objekte));
        }
        a = proxyquire('../main', { '@iobroker/adapter-core': { Adapter: Attrappe } })({});
        anEffizienz = [];
        anVerbund = [];
        a.verbund = { melden: (id, d) => anVerbund.push(d) };
        a.effizienz = { status: async (id, g, d) => void anEffizienz.push({ ...d, einheit: a.einheiten.get(id).fanfreq }) };
    };
    const ruhe = () => new Promise(r => setTimeout(r, 15));
    const sende = async (topic, daten) => {
        a.onMqtt(topic, Buffer.from(JSON.stringify(daten)));
        await ruhe();
    };
    const TPL = {
        alt: f => `{{value_json.${f}}}`,
        get: f => `{{value_json.get('${f}','')}}`, // Firmware 1ca26d19 (Issue #26)
        neu: f => `{{value_json.${f} | default('')}}`, // seit 17.12.2026
    };
    const discovery = (feld, einheit, tpl = 'alt') =>
        sende(`homeassistant/sensor/ABC${feld}/config`, {
            stat_t: 'state/Buero',
            unit_of_meas: einheit,
            val_tpl: TPL[tpl](feld),
        });
    const klar = d => sende('state/Buero', { up: true, power: true, target: 21, ...d });
    const ohneHa = async d => {
        await sende('state/Buero', { up: true, uptime: 5 });
        await sende('state/Buero/status', { power: true, mode: 'H', ...d });
    };
    const dp = f => {
        const o = a.objekte.get(`Buero.status.${f}`);
        return [a.werte.get(`Buero.status.${f}`), o && o.common.unit];
    };
    /** Bestand aus einer frueheren Version (gemerkte Einheit = Einheit des Objekts) */
    const bestand = einheit => ({
        Buero: { native: { einheiten: { comp: einheit, fanfreq: einheit } } },
        'Buero.status.comp': { common: { unit: einheit }, native: {} },
        'Buero.status.fanfreq': { common: { unit: einheit }, native: {} },
    });

    beforeEach(() => start({}));

    it('Discovery: Feldname in allen drei Schreibweisen der Firmware', () => {
        for (const tpl of Object.values(TPL)) {
            for (const f of ['comp', 'compfreq', 'fanfreq']) {
                const text = JSON.stringify({ stat_t: 'state/Buero', unit_of_meas: 'rpm', val_tpl: tpl(f) });
                expect(felder.haSensorAuswerten(`homeassistant/sensor/ABC${f}/config`, text), tpl(f)).to.eql({
                    geraet: 'Buero',
                    feld: f,
                    einheit: 'rpm',
                });
            }
        }
    });

    it('Firmware aus Issue #26 auf U/min: neuer Lüfter-Datenpunkt steht auf rpm, nicht auf 750 Hz', async () => {
        await discovery('compfreq', 'rpm', 'get');
        await discovery('fanfreq', 'rpm', 'get');
        await klar({ compfreq: 1920, fanfreq: 750 });
        expect(dp('fanfreq')).to.eql([750, 'rpm']);
        expect(dp('compfreq')).to.eql([1920, 'rpm']);
    });

    for (const [von, nach, vorher, nachher] of [
        ['Hz', 'rpm', { comp: 44, fanfreq: 12.5 }, { comp: 2640, fanfreq: 750 }],
        ['rpm', 'Hz', { comp: 2640, fanfreq: 750 }, { comp: 44, fanfreq: 12.5 }],
    ]) {
        it(`ha.comprpm/ha.fanrpm von ${von} auf ${nach} umgestellt: Einheit und Größe bleiben`, async () => {
            await discovery('comp', von);
            await discovery('fanfreq', von);
            await klar(vorher);
            await discovery('comp', nach);
            await discovery('fanfreq', nach);
            await klar(nachher);
            expect(dp('comp')).to.eql([vorher.comp, von]);
            expect(dp('fanfreq')).to.eql([vorher.fanfreq, von]);
            expect(anEffizienz.at(-1)).to.include({ fanfreq: vorher.fanfreq, einheit: von });
        });

        it(`dasselbe bei gestopptem Adapter (${von} auf ${nach}), die Statusmeldung kommt vor der Discovery`, async () => {
            start(bestand(von));
            await klar(nachher);
            expect(dp('comp')).to.eql([vorher.comp, von]);
            expect(dp('fanfreq')).to.eql([vorher.fanfreq, von]);
            await discovery('comp', nach);
            await discovery('fanfreq', nach);
            await klar(nachher);
            expect(dp('comp')).to.eql([vorher.comp, von]);
            expect(dp('fanfreq')).to.eql([vorher.fanfreq, von]);
        });
    }

    it('ha.enable aus, wieder an, Neustart dazwischen: Datenpunkte auf rpm laufen richtig weiter', async () => {
        await discovery('comp', 'rpm');
        await discovery('fanfreq', 'rpm');
        await klar({ comp: 2640, fanfreq: 750 });
        await ohneHa({ comp: 44, fanrpm: 600 });
        expect(dp('comp')).to.eql([2640, 'rpm']);
        expect(dp('fanfreq')).to.eql([600, 'rpm']); // 600/60 = 10 ist ganzzahlig - am Wert nicht zu erkennen
        start();
        await ohneHa({ comp: 60, fanrpm: 600 });
        expect(dp('comp')).to.eql([3600, 'rpm']);
        expect(dp('fanfreq')).to.eql([600, 'rpm']);
        await klar({ comp: 2640, fanfreq: 750 });
        expect(dp('comp')).to.eql([2640, 'rpm']);
        expect(dp('fanfreq')).to.eql([750, 'rpm']);
    });

    it('erst native Meldung (Hz), später Discovery mit U/min - und umgekehrt', async () => {
        await ohneHa({ comp: 44, fanrpm: 750 });
        expect(dp('comp')).to.eql([44, 'Hz']);
        await discovery('comp', 'rpm');
        await discovery('fanfreq', 'rpm');
        await klar({ comp: 2640, fanfreq: 750 });
        expect(dp('comp')).to.eql([44, 'Hz']);
        expect(dp('fanfreq')).to.eql([12.5, 'Hz']);

        start({});
        await discovery('comp', 'rpm');
        await discovery('fanfreq', 'rpm');
        await ohneHa({ comp: 44, fanrpm: 750 });
        expect(dp('comp')).to.eql([2640, 'rpm']);
        expect(dp('fanfreq')).to.eql([750, 'rpm']);
    });

    it('Firmware-Update comp -> compfreq mit Neustart: status.comp läuft in seiner Einheit weiter', async () => {
        await discovery('comp', 'rpm');
        await klar({ comp: 2640 });
        start();
        await klar({ compfreq: 2220 });
        expect(dp('comp')).to.eql([2220, 'rpm']);
        // zugleich ha.comprpm ausgeschaltet
        await discovery('compfreq', 'Hz', 'get');
        await klar({ compfreq: 37 });
        expect(dp('comp')).to.eql([2220, 'rpm']);
        expect(dp('compfreq')).to.eql([2220, 'rpm']);
    });

    it('comp und compfreq gemischt, jedes mit eigener Einheit: compfreq führt', async () => {
        await discovery('comp', 'Hz');
        await discovery('compfreq', 'rpm', 'neu');
        await klar({ comp: 31 });
        await klar({ comp: 0, compfreq: 1920 });
        expect(dp('comp')).to.eql([32, 'Hz']);
        expect(anVerbund.at(-1).comp).to.equal(32);
        await klar({ comp: 33 });
        expect(dp('comp')).to.eql([33, 'Hz']);
    });

    it('Modul getauscht (gleicher Name, andere Einstellung): kein Sprung im Datenpunkt', async () => {
        await discovery('comp', 'rpm');
        await klar({ id: 'AAA', comp: 2640 });
        await discovery('comp', 'Hz');
        await klar({ id: 'BBB', comp: 44 });
        expect(dp('comp')).to.eql([2640, 'rpm']);
    });

    it('was der Wert beweist, geht vor: 44 kann nicht U/min sein, 2640 und 750 nicht Hz', () => {
        const beweis = [
            ['comp', 44, 'Hz'], ['comp', 2640, 'rpm'], ['comp', 0, null], ['comp', 60, null], ['comp', 120, null],
            ['compfreq', 37, 'Hz'], ['compfreq', 720, 'rpm'],
            ['fanfreq', 12.5, 'Hz'], ['fanfreq', 750, 'rpm'], ['fanfreq', 10, null], ['fanfreq', 0, null],
            ['outside', 9.5, null],
        ]; // prettier-ignore
        for (const [f, w, e] of beweis) {
            expect(felder.einheitAusWert(f, w), `${f} ${w}`).to.equal(e);
        }
    });

    it('ohne jeden Beleg gilt Hz, und das steht einmal im Log', async () => {
        await klar({ comp: 0, fanfreq: 0 });
        expect(a.zeilen.filter(z => /assum/.test(z))).to.eql([]); // 0 ist in beiden Einheiten 0
        for (let i = 0; i < 3; i++) {
            await klar({ comp: 60, fanfreq: 10 });
        }
        expect(dp('comp')).to.eql([60, 'Hz']);
        expect(dp('fanfreq')).to.eql([10, 'Hz']);
        const z = a.zeilen.filter(t => /assum/.test(t));
        expect(z).to.have.length(2);
        expect(z[0]).to.match(/^info: Buero: .*"comp".*Hz/);
    });

    it('neues Gerät steht beim ersten Kontakt still: die Einheit legt erst die Discovery fest', async () => {
        await klar({ comp: 0, fanfreq: 0 });
        await discovery('comp', 'rpm');
        await discovery('fanfreq', 'rpm');
        await klar({ comp: 2640, fanfreq: 750 });
        expect(dp('comp')).to.eql([2640, 'rpm']);
        expect(dp('fanfreq')).to.eql([750, 'rpm']);
    });

    it('Einheit am Objekt von Hand geändert: nach dem Neustart gilt sie, die Werte werden umgerechnet', async () => {
        await discovery('fanfreq', 'Hz');
        await klar({ fanfreq: 12.5 });
        await a.extendObject('Buero.status.fanfreq', { common: { unit: 'rpm' } });
        start();
        await klar({ fanfreq: 12.5 });
        expect(dp('fanfreq')).to.eql([750, 'rpm']);
    });

    it('nur einmal umgestellt gemeldet, nicht bei jeder Meldung', async () => {
        start(bestand('rpm'));
        await discovery('comp', 'Hz');
        for (let i = 0; i < 3; i++) {
            await discovery('comp', 'Hz');
            await klar({ comp: 44 });
        }
        expect(a.zeilen.filter(t => /converted/.test(t))).to.have.length(1);
    });
});

describe('Drehzahlen: falsch Gelerntes aus dem alten Fehler', () => {
    it('unmögliche Lüfterdrehzahlen (10 statt 600, 45.000 statt 750) werden beim Laden verworfen, der Rest bleibt', () => {
        const alt = { L: { 10: 30, 600: 5 }, M: { 45000: 12 }, H: { 950: 8 } };
        const r = luftstrom.bereinigen(alt);
        expect(r.verworfen).to.equal(42);
        expect(r.drehzahlen).to.eql({ L: { 600: 5 }, H: { 950: 8 } });
        expect(luftstrom.bereinigen({ H: { 950: 8 } })).to.eql({ drehzahlen: { H: { 950: 8 } }, verworfen: 0 });
        expect(luftstrom.bereinigen(null)).to.eql({ drehzahlen: {}, verworfen: 0 });
    });

    it('Laden aus dem Geräteobjekt bereinigt und sagt es einmal im Log', async () => {
        const zeilen = [];
        const native = { effizienz: { drehzahlen: { heizen: { L: { 10: 20 }, H: { 950: 8 } }, kuehlen: {} } } };
        const e = new eff.Effizienz({
            config: {},
            log: { debug() {}, info: t => zeilen.push(t), warn: t => zeilen.push(t) },
            getObjectAsync: async () => ({ native }),
        });
        const z = await e.laden('Buero');
        expect(z.drehzahlen.heizen).to.eql({ H: { 950: 8 } });
        expect(zeilen.filter(t => /Buero.*learned fan speed/.test(t))).to.have.length(1);
    });
});
