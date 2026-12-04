'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { expect } = require('chai');
const { zeitgeber, warten } = require('../lib/zeitgeber');
const au = require('../lib/aufzeichnung');
const { testen, ExternerBroker } = require('../lib/brokerextern');

/**
 * Adapter-Ersatz mit dem Zeitgeber-Verhalten des js-controllers: merkt sich die Timer und verweigert
 * (Rueckgabe undefined), sobald er "beendet" wird.
 *
 * @returns {object} Ersatz
 */
function adapterZeit() {
    const a = {
        beendet: false,
        gestellt: [],
        geloescht: [],
        setTimeout(fn, ms) {
            if (a.beendet) {
                return undefined;
            }
            const h = setTimeout(fn, ms);
            a.gestellt.push({ h, ms });
            return h;
        },
        clearTimeout(h) {
            a.geloescht.push(h);
            clearTimeout(h);
        },
    };
    return a;
}

describe('Zeitgeber des Adapters in lib/ (Repository-Checker S5005, Issue #21)', () => {
    it('zeitgeber(): nimmt den des Adapters, sonst die von Node', async () => {
        const a = adapterZeit();
        const z = zeitgeber(a);
        let gelaufen = false;
        const h = z.setTimeout(() => (gelaufen = true), 1);
        expect(a.gestellt).to.have.length(1);
        await new Promise(r => setTimeout(r, 10));
        expect(gelaufen).to.equal(true);
        z.clearTimeout(h);
        expect(a.geloescht).to.deep.equal([h]);

        const n = zeitgeber(undefined);
        const h2 = n.setTimeout(() => {}, 1000);
        expect(h2).to.not.equal(undefined);
        n.clearTimeout(h2);
        // Ein Objekt ohne clearTimeout zaehlt nicht als Zeitgeber: dann die von Node
        const h3 = zeitgeber({ setTimeout: () => 1 }).setTimeout(() => {}, 1000);
        expect(h3).to.not.equal(1);
        clearTimeout(h3);
    });

    it('warten(): erfuellt nach der Zeit, beim Beenden des Adapters lehnt es sofort ab', async () => {
        const a = adapterZeit();
        const t0 = Date.now();
        await warten(a, 20);
        expect(Date.now() - t0).to.be.at.least(15);
        expect(a.gestellt.map(g => g.ms)).to.deep.equal([20]);
        a.beendet = true;
        const t1 = Date.now();
        let fehler = null;
        await warten(a, 60000).catch(e => (fehler = e));
        expect(fehler).to.be.an('error');
        expect(Date.now() - t1).to.be.below(1000);
    });

    it('einrichtungStand: beim Beenden des Adapters bricht das Warten ab statt ohne Pause zu kreisen', async () => {
        const o = require('../lib/oberflaeche');
        const a = Object.assign(adapterZeit(), {
            namespace: 'faikout.0',
            config: {},
            geraete: new Map(),
            startZeit: Date.now(),
            getForeignObjectAsync: async () => null,
            getObjectAsync: async () => null,
        });
        a.beendet = true;
        let versuche = 0;
        const zaehlend = Object.assign(Object.create(a), {
            setTimeout: (fn, ms) => {
                versuche++;
                return a.setTimeout(fn, ms);
            },
            clearTimeout: h => a.clearTimeout(h),
        });
        const t0 = Date.now();
        let fehler = null;
        await o.einrichtungStandHtml(zaehlend).catch(e => (fehler = e));
        expect(Date.now() - t0).to.be.below(1000);
        expect(versuche).to.equal(1);
        expect(fehler).to.be.an('error').with.property('message', 'adapter is stopping');
    });

    it('seiteHolen: ohne Zeitgeber (Adapter beendet sich) keine Anfrage ohne Zeitlimit', async () => {
        const d = require('../lib/discovery');
        const a = adapterZeit();
        a.beendet = true;
        let angefragt = 0;
        const r = await d.seiteHolen('192.0.2.1', {
            timer: a,
            request: () => {
                angefragt++;
                return { on() {}, setTimeout() {}, end() {}, destroy() {} };
            },
        });
        expect(r).to.deep.equal({ ok: false, fehler: 'timeout' });
        expect(angefragt).to.equal(0);
    });

    it('wertLesen: wartet ueber den Zeitgeber des Adapters und raeumt ihn ab', async () => {
        const a = Object.assign(adapterZeit(), {
            namespace: 'faikout.0',
            getForeignObjectAsync: async () => ({ common: { custom: { 'sql.0': { enabled: true } } } }),
            sendToAsync: async () => ({ result: [{ ts: 1000, val: 5 }] }),
        });
        expect(await au.wertLesen(a, 'sql.0', 'Truhe.status.comp', 2000)).to.equal(5);
        expect(a.gestellt.map(g => g.ms)).to.deep.equal([5000]);
        expect(a.geloescht).to.have.length(1);

        // Adapter beendet sich: keine Wartezeit, sofort null (statt ewig zu haengen)
        a.beendet = true;
        a.sendToAsync = () => new Promise(() => {});
        expect(await au.wertLesen(a, 'sql.0', 'Truhe.status.comp', 2000)).to.equal(null);
    });

    it('brokerextern.testen: Zeitlimit ueber den Zeitgeber des Adapters', async () => {
        const a = adapterZeit();
        // mqtt-Ersatz, der nie antwortet: das Zeitlimit entscheidet
        const still = { connect: () => ({ once() {}, end() {} }) };
        const r = await testen({ host: 'h' }, { mqtt: still, zeitlimitMs: 10, timer: a });
        expect(r.art).to.equal('zeit');
        expect(a.gestellt.map(g => g.ms)).to.deep.equal([510]);
        expect(a.geloescht).to.have.length(1);
        a.beendet = true;
        expect((await testen({ host: 'h' }, { mqtt: still, zeitlimitMs: 60000, timer: a })).art).to.equal('zeit');
    });

    it('ExternerBroker: verweigert der Adapter den Wiederholungs-Zeitgeber, gibt es keinen neuen Versuch und keinen Absturz', () => {
        const a = adapterZeit();
        a.beendet = true;
        const b = new ExternerBroker({
            host: 'h',
            log: { warn() {}, info() {}, debug() {} },
            onMessage() {},
            timer: a,
        });
        let verbunden = 0;
        b.verbinden = () => verbunden++;
        b.spaeterNeuVerbinden({ removeAllListeners() {}, end() {} });
        expect(b.neuTimer).to.equal(undefined);
        expect(verbunden).to.equal(0);
    });

    it('ExternerBroker: der Wiederholungs-Zeitgeber kommt vom Adapter und wird bei stop() abgeraeumt', async () => {
        const a = adapterZeit();
        const b = new ExternerBroker({
            host: 'h',
            log: { warn() {}, info() {}, debug() {} },
            onMessage() {},
            timer: a,
        });
        expect(b.zeit.setTimeout).to.be.a('function');
        const h = b.zeit.setTimeout(() => {}, 60000);
        b.neuTimer = h;
        await b.stop();
        expect(a.geloescht).to.deep.equal([h]);
        expect(b.neuTimer).to.equal(null);
    });

    it('kein einfaches setTimeout/setInterval mehr in main.js und lib/ (Pruefung wie der Repository-Checker)', () => {
        const wurzel = path.join(__dirname, '..');
        const dateien = ['main.js'];
        const sammeln = rel => {
            for (const e of fs.readdirSync(path.join(wurzel, rel), { withFileTypes: true })) {
                const r = `${rel}/${e.name}`;
                if (e.isDirectory()) {
                    sammeln(r);
                } else if (/\.(js|mjs|cjs)$/.test(e.name)) {
                    dateien.push(r);
                }
            }
        };
        sammeln('lib');
        const treffer = [];
        for (const d of dateien) {
            // Kommentare grob entfernen (wie stripComments des Checkers)
            const text = fs
                .readFileSync(path.join(wurzel, d), 'utf8')
                .replace(/\/\*[\s\S]*?\*\//g, '')
                .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
            if (/(?<![.\w])(setTimeout|setInterval)\s*\(/.test(text)) {
                treffer.push(d);
            }
        }
        expect(treffer).to.deep.equal([]);
    });
});
