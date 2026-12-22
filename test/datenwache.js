'use strict';

/*
 * Hinweis, wenn nach dem Einrichten keine Daten ankommen (lib/datenwache.js).
 */

const { expect } = require('chai');
const fs = require('node:fs');
const path = require('node:path');
const dw = require('../lib/datenwache');

const MIN = 60000;
const SPRACHEN = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];

describe('Datenwache: Hinweis bilden', () => {
    const intern = (extra = {}) => ({ seitStartMs: 6 * MIN, extern: false, port: 1888, nachrichten: 0, clients: [], geraete: [], ...extra });

    it('in den ersten fünf Minuten nach dem Start: nichts', () => {
        expect(dw.pruefen(intern({ seitStartMs: 4 * MIN }))).to.equal(null);
        expect(dw.pruefen(intern({ seitStartMs: NaN }))).to.equal(null);
    });

    it('eigener Broker ohne ein einziges Modul: sagt Port und was einzutragen ist', () => {
        const h = dw.pruefen(intern());
        expect(h.code).to.equal('noModule');
        expect(h.text).to.match(/port 1888/).and.to.match(/MQTT host/).and.to.match(/Find modules/);
    });

    it('externer Broker verbunden, aber keine Meldung: Broker, Vorsatz, Leserecht', () => {
        const h = dw.pruefen({ seitStartMs: 6 * MIN, extern: true, brokerVerbunden: true, ziel: 'mqtt.lan:1883', nachrichten: 0 });
        expect(h.code).to.equal('externNoData');
        expect(h.text).to.match(/mqtt\.lan:1883/).and.to.match(/prefix/);
        // nicht verbunden: das melden schon die Verbindungsfehler
        expect(dw.pruefen({ seitStartMs: 6 * MIN, extern: true, brokerVerbunden: false, nachrichten: 0 })).to.equal(null);
        expect(dw.pruefen({ seitStartMs: 6 * MIN, extern: true, brokerVerbunden: true, nachrichten: 3, geraete: [{ name: 'A', gemeldet: true, werte: true, seitErsterMs: MIN }] })).to.equal(null);
    });

    it('Modul hängt am Broker, schickt aber nichts: erst nach drei Minuten, je Modul', () => {
        const kurz = intern({ clients: [{ name: 'Wohnen', seitMs: 2 * MIN }] });
        expect(dw.pruefen(kurz)).to.equal(null);
        const h = dw.pruefen(intern({ clients: [{ name: 'Wohnen', seitMs: 4 * MIN }] }));
        expect(h.code).to.equal('clientSilent:Wohnen');
        expect(h.text).to.match(/"Wohnen"/).and.to.match(/Reporting/);
        // Client-ID mit angehängter Kennung passt zum Gerätenamen
        const ok = intern({
            nachrichten: 5,
            clients: [{ name: 'Wohnen_1C6C', seitMs: 10 * MIN }],
            geraete: [{ name: 'Wohnen', gemeldet: true, werte: true, seitErsterMs: 9 * MIN }],
        });
        expect(dw.pruefen(ok)).to.equal(null);
    });

    it('kein falscher Hinweis: Client-ID und Gerätename unterscheiden sich nur in der Schreibweise oder ganz, die Zahl stimmt', () => {
        // in der Testinstanz gesehen: Client "Sim_Buero", Gerät "Sim Buero"
        const schreibweise = intern({
            nachrichten: 9,
            clients: [{ name: 'Sim_Buero', seitMs: 10 * MIN }, { name: 'sim_wohnen_AB12', seitMs: 10 * MIN }],
            geraete: [{ name: 'Sim Buero', gemeldet: true, werte: true, seitErsterMs: 9 * MIN }, { name: 'Sim Wohnen', gemeldet: true, werte: true, seitErsterMs: 9 * MIN }],
        });
        expect(dw.pruefen(schreibweise)).to.equal(null);
        // ganz anderer Name, aber ein Modul und ein meldendes Gerät: kein Befund
        const anders = intern({ nachrichten: 9, clients: [{ name: 'esp-1234', seitMs: 10 * MIN }], geraete: [{ name: 'Wohnen', gemeldet: true, werte: true, seitErsterMs: 9 * MIN }] });
        expect(dw.pruefen(anders)).to.equal(null);
        // zwei Module, nur eines meldet: das stumme wird genannt
        const eins = intern({ nachrichten: 9, clients: [{ name: 'Wohnen', seitMs: 10 * MIN }, { name: 'Buero', seitMs: 10 * MIN }], geraete: [{ name: 'Wohnen', gemeldet: true, werte: true, seitErsterMs: 9 * MIN }] });
        expect(dw.pruefen(eins).code).to.equal('clientSilent:Buero');
    });

    it('Modul meldet sich, aber ohne Werte der Anlage: Stecker, Strom, info.online', () => {
        const h = dw.pruefen(
            intern({
                nachrichten: 12,
                clients: [{ name: 'Wohnen', seitMs: 10 * MIN }],
                geraete: [{ name: 'Wohnen', gemeldet: true, werte: false, seitErsterMs: 4 * MIN }],
            }),
        );
        expect(h.code).to.equal('noValues:Wohnen');
        expect(h.text).to.match(/service connector/).and.to.match(/info\.online/);
        const frisch = intern({ nachrichten: 1, clients: [{ name: 'Wohnen', seitMs: MIN }], geraete: [{ name: 'Wohnen', gemeldet: true, werte: false, seitErsterMs: MIN }] });
        expect(dw.pruefen(frisch)).to.equal(null);
    });
});

describe('Datenwache: am Adapter', () => {
    const T0 = 1_800_000_000_000;
    const attrappe = (extra = {}) => {
        const a = {
            startZeit: T0,
            hint: undefined,
            logs: [],
            geschrieben: [],
            broker: {},
            brokerZiel: () => ({ extern: false, port: 1888 }),
            log: { warn: m => a.logs.push(['warn', m]), info: m => a.logs.push(['info', m]), debug: () => {} },
            getStateAsync: async () => (a.hint === undefined ? null : { val: a.hint }),
            setState: async (id, s) => {
                a.geschrieben.push([id, s]);
                a.hint = s.val;
            },
            ...extra,
        };
        return a;
    };

    it('eine Warnung, dann Ruhe - auch im nächsten Takt und nach einem Neustart', async () => {
        const a = attrappe();
        const x = new dw.Datenwache(a);
        await x.takt(T0 + 2 * MIN);
        expect(a.geschrieben).to.deep.equal([]);
        await x.takt(T0 + 5 * MIN);
        await x.takt(T0 + 6 * MIN);
        await x.takt(T0 + 60 * MIN);
        expect(a.logs.filter(l => l[0] === 'warn')).to.have.length(1);
        expect(a.geschrieben).to.have.length(1);
        expect(a.geschrieben[0][0]).to.equal('info.setupHint');
        expect(a.geschrieben[0][1]).to.include({ ack: true });
        // Neustart: derselbe Hinweis steht noch im Datenpunkt
        a.startZeit = T0 + 100 * MIN;
        const y = new dw.Datenwache(a);
        await y.takt(T0 + 106 * MIN);
        expect(a.logs.filter(l => l[0] === 'warn')).to.have.length(1);
        expect(a.geschrieben).to.have.length(1);
    });

    it('kommen Daten, wird der Hinweis geleert (eine Infozeile); alles in Ordnung von Anfang an: gar nichts', async () => {
        const a = attrappe();
        const x = new dw.Datenwache(a);
        await x.takt(T0 + 5 * MIN);
        x.client('Faikout:Wohnen', true, T0 + 6 * MIN);
        x.meldung('Wohnen', true, T0 + 6 * MIN);
        await x.takt(T0 + 7 * MIN);
        expect(a.hint).to.equal('');
        expect(a.logs.map(l => l[0])).to.deep.equal(['warn', 'info']);
        const b = attrappe();
        const y = new dw.Datenwache(b);
        y.client('Faikout:Wohnen', true, T0 + 1000);
        y.meldung('Wohnen', true, T0 + 2000);
        await y.takt(T0 + 6 * MIN);
        await y.takt(T0 + 7 * MIN);
        expect(b.logs).to.deep.equal([]);
        expect(b.geschrieben).to.deep.equal([]);
    });

    it('fremde MQTT-Programme am eigenen Broker (Client-ID ohne „App:Name“) sind kein Befund; Abmeldung zählt', async () => {
        const a = attrappe();
        const x = new dw.Datenwache(a);
        x.client('mqtt-explorer-1', true, T0);
        x.client('Faikout:Wohnen', true, T0);
        x.meldung('Wohnen', true, T0 + 1000);
        await x.takt(T0 + 6 * MIN);
        expect(a.logs).to.deep.equal([]);
        x.client('Faikout:Buero', true, T0 + 7 * MIN);
        await x.takt(T0 + 9 * MIN);
        expect(a.logs).to.deep.equal([]);
        await x.takt(T0 + 11 * MIN);
        expect(a.hint).to.match(/"Buero"/);
        x.client('Faikout:Buero', false);
        await x.takt(T0 + 12 * MIN);
        expect(a.hint).to.equal('');
    });

    it('Datenpunkt info.setupHint ist als Instanzobjekt erklärt (Text, nur lesbar, Name in 11 Sprachen)', () => {
        const io = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'io-package.json'), 'utf8'));
        const o = io.instanceObjects.find(x => x._id === 'info.setupHint');
        expect(o.common).to.include({ type: 'string', role: 'text', read: true, write: false, def: '' });
        for (const l of SPRACHEN) {
            expect(o.common.name[l], l).to.be.a('string').and.not.empty;
        }
    });
});
