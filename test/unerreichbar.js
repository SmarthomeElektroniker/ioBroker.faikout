'use strict';

/*
 * Erreichbarkeit fuer den Type-Detector (Issue #23, ioBroker-Bot).
 *
 * `info.up` (Modul am Broker) und `info.online` (Klimaanlage am Modul) haben die veraltete Rolle
 * `indicator.reachable`. Dazu kommen `info.unreachable` und `info.acUnreachable` mit der Rolle
 * `indicator.maintenance.unreach`, deren Wert IMMER die Umkehrung ist - bei jeder Meldung, beim
 * letzten Willen des Moduls, bei Trennung vom externen Broker, beim Start (auch nach dem Update,
 * bevor sich ein Modul meldet) und beim Beenden. Die alten Datenpunkte bleiben unveraendert.
 * Alles gegen Attrappen - nie gegen echte Module.
 */

const { expect } = require('chai');
const proxyquire = require('proxyquire').noCallThru();
const felder = require('../lib/fields');
const namen = require('../lib/namen');

/** Ersatz fuer die Adapterklasse des js-controllers (Objekte und Werte im Speicher). */
class Attrappe {
    constructor() {
        this.namespace = 'faikout.0';
        this.config = {};
        this.objekte = new Map();
        this.werte = new Map();
        this.infos = [];
        const leer = () => {};
        this.log = { debug: leer, info: t => this.infos.push(t), warn: leer, error: leer };
    }
    on() {}
    kurz(id) {
        return id.startsWith(`${this.namespace}.`) ? id.slice(this.namespace.length + 1) : id;
    }
    async getObjectAsync(id) {
        const o = this.objekte.get(this.kurz(id));
        return o ? JSON.parse(JSON.stringify(o)) : null;
    }
    async extendObject(id, obj) {
        const alt = this.objekte.get(id) || {};
        const neu = { ...alt, ...obj };
        for (const k of ['common', 'native']) {
            if (obj[k]) {
                neu[k] = { ...(alt[k] || {}), ...obj[k] };
            }
        }
        this.objekte.set(id, JSON.parse(JSON.stringify(neu)));
    }
    async setState(id, wert) {
        this.werte.set(this.kurz(id), wert);
    }
    async getStateAsync(id) {
        return this.werte.get(this.kurz(id)) || null;
    }
    async getObjectViewAsync() {
        const rows = [...this.objekte.entries()]
            .filter(([, o]) => o.type === 'state')
            .map(([id, o]) => ({ id: `${this.namespace}.${id}`, value: { ...o, _id: `${this.namespace}.${id}` } }));
        return { rows };
    }
    wert(id) {
        const w = this.werte.get(id);
        return w ? w.val : undefined;
    }
}

const neuerAdapter = () => proxyquire('../main', { '@iobroker/adapter-core': { Adapter: Attrappe } })({});
const warte = async () => {
    for (let i = 0; i < 40; i++) {
        await new Promise(r => setImmediate(r));
    }
};
const meldung = extra =>
    Buffer.from(JSON.stringify({ up: true, online: true, power: true, mode: 'heat', target: 21, temp: 20, ...extra }));

/** Ein Datenpunkt, wie ihn eine aeltere Version (ohne Issue #23) angelegt hat. */
const altesObjekt = (a, id, feld) =>
    a.objekte.set(id, {
        type: 'state',
        common: { name: namen.vollerName(felder.FELDER[feld].name), type: 'boolean', role: 'indicator.reachable' },
        native: { feld },
    });

describe('Erreichbarkeit fuer den Type-Detector (Issue #23)', () => {
    describe('Feldkunde', () => {
        it('unreachable und acUnreachable: boolean, nur lesbar, Rolle indicator.maintenance.unreach', () => {
            for (const [feld, quelle] of [
                ['unreachable', 'up'],
                ['acUnreachable', 'online'],
            ]) {
                const d = felder.FELDER[feld];
                expect(d.type, feld).to.equal('boolean');
                expect(d.role, feld).to.equal('indicator.maintenance.unreach');
                expect(d.kanal, feld).to.equal('info');
                expect(d.w, feld).to.equal(undefined);
                expect(d.umkehrVon, feld).to.equal(quelle);
                expect(felder.objektId(feld), feld).to.equal(feld);
                expect(Object.keys(namen.vollerName(d.name)), feld).to.have.length(11);
            }
        });

        it('die alten Datenpunkte bleiben unveraendert indicator.reachable', () => {
            expect(felder.FELDER.up.role).to.equal('indicator.reachable');
            expect(felder.FELDER.online.role).to.equal('indicator.reachable');
            expect(felder.UNERREICHBAR).to.eql({ online: 'acUnreachable', up: 'unreachable' });
        });

        it('jede Rolle indicator.reachable hat genau einen Begleiter', () => {
            const reachable = Object.entries(felder.FELDER)
                .filter(([, d]) => d.role === 'indicator.reachable')
                .map(([f]) => f)
                .sort();
            expect(Object.keys(felder.UNERREICHBAR).sort()).to.eql(reachable);
            for (const [quelle, ziel] of Object.entries(felder.UNERREICHBAR)) {
                expect(felder.FELDER[ziel].umkehrVon).to.equal(quelle);
                expect(felder.FELDER[ziel].kanal).to.equal(felder.FELDER[quelle].kanal);
            }
        });
    });

    describe('Adapter', () => {
        it('Meldung legt die Begleiter an und schreibt die Umkehrung; letzter Wille setzt unreachable', async () => {
            const a = neuerAdapter();
            a.onMqtt('state/Daikin 1OG', meldung());
            await warte();
            for (const [feld, rolle] of [
                ['up', 'indicator.reachable'],
                ['unreachable', 'indicator.maintenance.unreach'],
                ['online', 'indicator.reachable'],
                ['acUnreachable', 'indicator.maintenance.unreach'],
            ]) {
                const o = a.objekte.get(`Daikin_1OG.info.${feld}`);
                expect(o, feld).to.be.an('object');
                expect(o.common.role, feld).to.equal(rolle);
                expect(o.common.type, feld).to.equal('boolean');
                expect(o.common.write, feld).to.equal(false);
                expect(o.common.read, feld).to.equal(true);
                expect(Object.keys(o.common.name), feld).to.have.length(11);
            }
            expect(a.wert('Daikin_1OG.info.up')).to.equal(true);
            expect(a.wert('Daikin_1OG.info.unreachable')).to.equal(false);
            expect(a.wert('Daikin_1OG.info.online')).to.equal(true);
            expect(a.wert('Daikin_1OG.info.acUnreachable')).to.equal(false);
            expect(a.werte.get('Daikin_1OG.info.unreachable').ack).to.equal(true);

            // Anlage am Modul weg (S21), Modul noch da
            a.onMqtt('state/Daikin 1OG', meldung({ online: false }));
            await warte();
            expect(a.wert('Daikin_1OG.info.acUnreachable')).to.equal(true);
            expect(a.wert('Daikin_1OG.info.unreachable')).to.equal(false);

            // letzter Wille des Moduls
            a.onMqtt('state/Daikin 1OG', Buffer.from('{"up":false,"reason":"LWT"}'));
            await warte();
            expect(a.wert('Daikin_1OG.info.up')).to.equal(false);
            expect(a.wert('Daikin_1OG.info.unreachable')).to.equal(true);

            // wieder da
            a.onMqtt('state/Daikin 1OG', meldung());
            await warte();
            expect(a.wert('Daikin_1OG.info.unreachable')).to.equal(false);
            expect(a.wert('Daikin_1OG.info.acUnreachable')).to.equal(false);
        });

        it('Trennung ueberholt eine laufende Meldung: up und unreachable bleiben stimmig (Pruefbefund F1)', async () => {
            const a = neuerAdapter();
            a.onMqtt('state/Sim', meldung());
            await warte();
            expect(a.wert('Sim.info.unreachable')).to.equal(false);

            // Variante 1: die Trennung kommt genau zwischen up und seiner Umkehrung dazwischen
            const b = neuerAdapter();
            const lesen = b.getObjectAsync.bind(b);
            let einmal = true;
            b.getObjectAsync = async id => {
                const o = await lesen(id);
                if (einmal && id === 'Sim.info.unreachable') {
                    einmal = false;
                    await b.moduleGetrenntMelden();
                }
                return o;
            };
            b.wlanStufeAktualisieren = async () => {};
            b.onMqtt('state/Sim', meldung());
            await warte();
            expect(einmal).to.equal(false);
            expect(b.wert('Sim.info.up')).to.equal(false);
            expect(b.wert('Sim.info.unreachable')).to.equal(true);

            // Variante 2: die Trennung kommt waehrend der restlichen Felder derselben Meldung
            const c = neuerAdapter();
            c.onMqtt('state/Sim', meldung());
            await warte();
            const setzen = c.setState.bind(c);
            let zweimal = true;
            c.setState = async (id, w) => {
                await setzen(id, w);
                if (zweimal && id === 'Sim.status.temp') {
                    zweimal = false;
                    await c.moduleGetrenntMelden();
                }
            };
            c.onMqtt('state/Sim', meldung({ up: true, temp: 23 }));
            await warte();
            expect(zweimal).to.equal(false);
            expect(c.wert('Sim.info.up')).to.equal(!c.wert('Sim.info.unreachable'));
        });

        it('ein gleichnamiges Feld einer kuenftigen Firmware ueberschreibt die Umkehrung nicht', async () => {
            const a = neuerAdapter();
            a.onMqtt('state/Sim', meldung({ unreachable: true, acUnreachable: true }));
            await warte();
            expect(a.wert('Sim.info.unreachable')).to.equal(false);
            expect(a.wert('Sim.info.acUnreachable')).to.equal(false);
        });

        it('ohne ha.enable (native Meldung): online zieht acUnreachable mit', async () => {
            const a = neuerAdapter();
            a.onMqtt('state/Sim', Buffer.from(JSON.stringify({ up: true, id: 'AABBCCDDEEFF' })));
            await warte();
            a.onMqtt('state/Sim/status', Buffer.from(JSON.stringify({ online: false, power: false, mode: 'H' })));
            await warte();
            expect(a.wert('Sim.info.online')).to.equal(false);
            expect(a.wert('Sim.info.acUnreachable')).to.equal(true);
            expect(a.wert('Sim.info.unreachable')).to.equal(false);
        });

        it('Start nach dem Update: Begleiter zum gespeicherten Wert anlegen bzw. angleichen', async () => {
            const a = neuerAdapter();
            // Stand einer aelteren Version: up/online da, Begleiter fehlen
            a.objekte.set('Alt', { type: 'device', common: { name: 'Alt' }, native: {} });
            altesObjekt(a, 'Alt.info.up', 'up');
            altesObjekt(a, 'Alt.info.online', 'online');
            a.werte.set('Alt.info.up', { val: true, ack: true });
            a.werte.set('Alt.info.online', { val: false, ack: true });
            // ein Begleiter mit falschem Wert
            a.objekte.set('B', { type: 'device', common: { name: 'B' }, native: {} });
            altesObjekt(a, 'B.info.up', 'up');
            a.werte.set('B.info.up', { val: false, ack: true });
            a.objekte.set('B.info.unreachable', {
                type: 'state',
                common: { name: 'x', type: 'boolean', role: 'indicator.maintenance.unreach' },
                native: { feld: 'unreachable' },
            });
            a.werte.set('B.info.unreachable', { val: false, ack: true });
            // nie gemeldet: kein Wert, kein Begleiter
            a.objekte.set('Nie', { type: 'device', common: { name: 'Nie' }, native: {} });
            altesObjekt(a, 'Nie.info.up', 'up');

            await a.objekteAbgleichen();
            expect(a.objekte.get('Alt.info.unreachable').common.role).to.equal('indicator.maintenance.unreach');
            expect(a.wert('Alt.info.unreachable')).to.equal(false);
            expect(a.wert('Alt.info.acUnreachable')).to.equal(true);
            expect(a.wert('B.info.unreachable')).to.equal(true);
            expect(a.objekte.has('Nie.info.unreachable')).to.equal(false);
            expect(a.infos.some(t => /2 state\(s\) with role "indicator\.maintenance\.unreach"/.test(t))).to.equal(
                true,
            );

            // zweiter Start: nichts mehr zu tun, nichts geschrieben
            const vorher = new Map(a.werte);
            a.infos.length = 0;
            await neuerAdapterMit(a.objekte, a.werte).objekteAbgleichen();
            expect([...a.werte.entries()]).to.eql([...vorher.entries()]);
        });

        it('Trennung vom externen Broker: unreachable true; geloeschtes Geraet wird nicht wiederbelebt', async () => {
            const a = neuerAdapter();
            a.onMqtt('state/Sim', meldung());
            await warte();
            expect(a.wert('Sim.info.unreachable')).to.equal(false);
            await a.moduleGetrenntMelden();
            expect(a.wert('Sim.info.up')).to.equal(false);
            expect(a.wert('Sim.info.unreachable')).to.equal(true);

            // Geraet aus frueherem Lauf, dessen Datenpunkte geloescht wurden: kein Rumpf
            const b = neuerAdapter();
            b.werte.set('Weg.info.up', { val: true, ack: true });
            b.geschrieben.set('Weg.info.up', { val: true, zeit: Date.now() });
            b.geraete.set('Weg', { name: 'Weg', angelegt: new Set() });
            b.wlanStufeAktualisieren = async () => {};
            await b.moduleGetrenntMelden();
            expect(b.objekte.has('Weg.info.unreachable')).to.equal(false);
            expect(b.objekte.has('Weg.info')).to.equal(false);
        });
    });
});

/**
 * Zweiter Adapterlauf auf denselben Objekten und Werten (Neustart).
 *
 * @param {Map<string, object>} objekte  Objekte des ersten Laufs
 * @param {Map<string, object>} werte    Werte des ersten Laufs
 * @returns {object} Adapter
 */
function neuerAdapterMit(objekte, werte) {
    const a = neuerAdapter();
    a.objekte = objekte;
    a.werte = werte;
    return a;
}
