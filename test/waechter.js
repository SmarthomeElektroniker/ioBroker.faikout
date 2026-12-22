'use strict';

/*
 * Kälte- und Hitzewächter (lib/waechter.js). Vorbild ist das Skript Faikout_Kaeltewache; dessen Regeln stehen hier
 * als Tests - vor allem: Der Probelauf der Regelung wird NIE angefasst, und ohne Aktivierung geschieht nichts.
 */

const { expect } = require('chai');
const fs = require('node:fs');
const path = require('node:path');
const w = require('../lib/waechter');

const SPRACHEN = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];
const MIN = 60000;
const T0 = new Date(2026, 11, 22, 10, 0, 0).getTime();
const zeile = (extra = {}) =>
    w.konfig({ guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldLimit: 18, coldMinutes: 20, ventMinutes: 0, ...extra }] }).zeilen[0];

describe('Wächter: Konfiguration', () => {
    it('Vorgabe ist aus: Schalter der Instanz und beide Seiten je Zeile', () => {
        const io = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'io-package.json'), 'utf8'));
        expect(io.native.guardEnabled).to.equal(false);
        expect(io.native.guards).to.deep.equal([]);
        expect(w.konfig(io.native)).to.deep.equal({ aktiv: false, zeilen: [] });
        expect(w.konfig(undefined).aktiv).to.equal(false);
        const k = w.konfig({ guardEnabled: 'true', guards: [{ device: 'A' }] });
        expect(k.aktiv).to.equal(false); // nur ein echtes true schaltet ein
        expect(k.zeilen[0]).to.include({ coldOn: false, heatOn: false, action: 'notify' });
    });

    it('Werte: Komma, Grenzen, Vorgaben; Zeilen ohne Gerät entfallen', () => {
        const k = w.konfig({
            guardEnabled: true,
            guards: [
                { device: ' Wohnen ', coldOn: true, coldLimit: '19,5', coldMinutes: '', heatLimit: 'x', ventMinutes: 9999, action: 'switch' },
                { device: '' },
                null,
            ],
        });
        expect(k.zeilen).to.have.length(1);
        expect(k.zeilen[0]).to.include({
            device: 'Wohnen',
            coldLimit: 19.5,
            coldMs: 20 * MIN,
            heatLimit: 28,
            heatMs: 30 * MIN,
            ventMs: 240 * MIN,
            action: 'switch',
        });
    });

    it('Fensterkontakt: true, Zahl > 0, "open" sind offen', () => {
        for (const v of [true, 1, 2, 'open', 'TILTED', 'true']) {
            expect(w.fensterOffen(v), String(v)).to.equal(true);
        }
        for (const v of [false, 0, 'closed', '', null, undefined, '0']) {
            expect(w.fensterOffen(v), String(v)).to.equal(false);
        }
    });
});

describe('Wächter: Kern (Kälte)', () => {
    it('unter der Grenze erst nach der Dauer; einmal je Kältephase; scharf wieder ab Grenze + 0,5', () => {
        const k = zeile();
        const z = w.neuerZustand();
        expect(w.schritt(z, k, { temp: 18.5 }, T0).zustand).to.equal('ok');
        expect(w.schritt(z, k, { temp: 17.8 }, T0 + MIN)).to.deep.include({ zustand: 'pending', kalt: false });
        expect(w.schritt(z, k, { temp: 17.7 }, T0 + 20 * MIN).ereignisse).to.deep.equal([]);
        const r = w.schritt(z, k, { temp: 17.6 }, T0 + 21 * MIN);
        expect(r.ereignisse).to.deep.equal([{ art: 'cold', neu: true, eingreifen: true }]);
        expect(r).to.deep.include({ zustand: 'cold', kalt: true });
        // weiter kalt: keine zweite Meldung
        expect(w.schritt(z, k, { temp: 17.5 }, T0 + 30 * MIN).ereignisse).to.deep.equal([]);
        // 18,2: über der Grenze, aber noch nicht 0,5 darüber - der Alarm bleibt
        expect(w.schritt(z, k, { temp: 18.2, heizt: true }, T0 + 40 * MIN).kalt).to.equal(true);
        expect(w.schritt(z, k, { temp: 18.5, heizt: true }, T0 + 50 * MIN)).to.deep.include({ zustand: 'ok', kalt: false });
        // neue Kältephase: wieder mit Dauer
        w.schritt(z, k, { temp: 17.9 }, T0 + 60 * MIN);
        expect(w.schritt(z, k, { temp: 17.9 }, T0 + 80 * MIN).ereignisse).to.have.length(1);
    });

    it('kurz über der Grenze setzt die Dauer zurück; Dauer 0 löst sofort aus', () => {
        const k = zeile();
        const z = w.neuerZustand();
        w.schritt(z, k, { temp: 17.9 }, T0);
        w.schritt(z, k, { temp: 18.1 }, T0 + 15 * MIN);
        w.schritt(z, k, { temp: 17.9 }, T0 + 16 * MIN);
        expect(w.schritt(z, k, { temp: 17.9 }, T0 + 25 * MIN).ereignisse).to.deep.equal([]);
        expect(w.schritt(z, k, { temp: 17.9 }, T0 + 36 * MIN).ereignisse).to.have.length(1);
        const sofort = w.schritt(w.neuerZustand(), zeile({ coldMinutes: 0 }), { temp: 17.9 }, T0);
        expect(sofort.ereignisse).to.have.length(1);
    });

    it('Anlage heizt schon: Meldung ja, Eingriff nein', () => {
        const r = w.schritt(w.neuerZustand(), zeile({ coldMinutes: 0 }), { temp: 17, heizt: true }, T0);
        expect(r.ereignisse).to.deep.equal([{ art: 'cold', neu: true, eingreifen: false }]);
    });

    it('Anlage eine Stunde nach dem Eingriff wieder aus und noch kalt: erneut einschalten, ohne neue Meldung', () => {
        const k = zeile({ coldMinutes: 0 });
        const z = w.neuerZustand();
        w.schritt(z, k, { temp: 17 }, T0);
        expect(w.schritt(z, k, { temp: 17, heizt: true }, T0 + 30 * MIN).ereignisse).to.deep.equal([]);
        expect(w.schritt(z, k, { temp: 17, heizt: false }, T0 + 59 * MIN).ereignisse).to.deep.equal([]);
        expect(w.schritt(z, k, { temp: 17, heizt: false }, T0 + 60 * MIN).ereignisse).to.deep.equal([
            { art: 'cold', neu: false, eingreifen: true },
        ]);
        expect(w.schritt(z, k, { temp: 17, heizt: false }, T0 + 61 * MIN).ereignisse).to.deep.equal([]);
    });

    it('nur während einer Temperaturstufe: außerhalb zählt und meldet die Zeile nicht', () => {
        const k = zeile({ coldLimit: 19.5, level: 'Komfort' });
        const z = w.neuerZustand();
        w.schritt(z, k, { temp: 19, stufePasst: true }, T0);
        const aus = w.schritt(z, k, { temp: 19, stufePasst: false }, T0 + 25 * MIN);
        expect(aus).to.deep.include({ zustand: 'ok', kalt: false });
        expect(aus.ereignisse).to.deep.equal([]);
        w.schritt(z, k, { temp: 19, stufePasst: true }, T0 + 26 * MIN);
        expect(w.schritt(z, k, { temp: 19, stufePasst: true }, T0 + 40 * MIN).ereignisse).to.deep.equal([]);
        expect(w.schritt(z, k, { temp: 19, stufePasst: true }, T0 + 46 * MIN).ereignisse).to.have.length(1);
        // Stufe endet: der Alarm dieser Zeile auch
        expect(w.schritt(z, k, { temp: 19, stufePasst: false }, T0 + 50 * MIN).kalt).to.equal(false);
    });

    it('ohne Messwert: kein Auslösen, Zustand noSensor; ein laufender Alarm bleibt stehen', () => {
        const k = zeile({ coldMinutes: 0 });
        const z = w.neuerZustand();
        expect(w.schritt(z, k, { temp: null }, T0)).to.deep.include({ zustand: 'noSensor', kalt: false });
        w.schritt(z, k, { temp: 17 }, T0 + MIN);
        expect(w.schritt(z, k, { temp: null }, T0 + 2 * MIN)).to.deep.include({ zustand: 'noSensor', kalt: true });
    });
});

describe('Wächter: Lüften', () => {
    it('Vorfall 17.12.: Stoßlüften (schneller Sturz) löst nicht aus - der Wächter wartet die eingestellte Zeit', () => {
        const k = zeile({ coldMinutes: 0, ventMinutes: 30 });
        const z = w.neuerZustand();
        w.schritt(z, k, { temp: 20.5 }, T0);
        const r = w.schritt(z, k, { temp: 17.8 }, T0 + 5 * MIN);
        expect(r).to.deep.include({ zustand: 'venting', kalt: false });
        expect(r.ereignisse).to.deep.equal([]);
        expect(w.schritt(z, k, { temp: 17.9 }, T0 + 20 * MIN).ereignisse).to.deep.equal([]);
        // Fenster zu, Raum erholt sich: nie ein Eingriff
        expect(w.schritt(z, k, { temp: 19.4 }, T0 + 40 * MIN)).to.deep.include({ zustand: 'ok', kalt: false });
    });

    it('bleibt es nach der Wartezeit kalt, löst er doch aus', () => {
        const k = zeile({ coldMinutes: 0, ventMinutes: 30 });
        const z = w.neuerZustand();
        w.schritt(z, k, { temp: 20.5 }, T0);
        w.schritt(z, k, { temp: 17.8 }, T0 + 5 * MIN);
        expect(w.schritt(z, k, { temp: 17.5 }, T0 + 34 * MIN).ereignisse).to.deep.equal([]);
        expect(w.schritt(z, k, { temp: 17.5 }, T0 + 36 * MIN).ereignisse).to.have.length(1);
    });

    it('langsames Auskühlen ist kein Lüften', () => {
        const k = zeile({ coldMinutes: 0, ventMinutes: 30 });
        const z = w.neuerZustand();
        let r;
        for (let i = 0; i <= 12; i++) {
            r = w.schritt(z, k, { temp: 18.5 - i * 0.05 }, T0 + i * 5 * MIN);
        }
        expect(r.kalt).to.equal(true);
    });

    it('Fensterkontakt: solange offen und die Wartezeit danach hält der Wächter an - auch der Hitzewächter', () => {
        const k = zeile({ coldMinutes: 0, ventMinutes: 10, heatOn: true, heatLimit: 28, heatMinutes: 0 });
        const z = w.neuerZustand();
        expect(w.schritt(z, k, { temp: 17, fenster: true }, T0)).to.deep.include({ zustand: 'venting', kalt: false });
        expect(w.schritt(z, k, { temp: 17, fenster: false }, T0 + 5 * MIN).ereignisse).to.deep.equal([]);
        expect(w.schritt(z, k, { temp: 17, fenster: false }, T0 + 11 * MIN).ereignisse).to.have.length(1);
        const h = w.neuerZustand();
        expect(w.schritt(h, k, { temp: 30, fenster: true }, T0).ereignisse).to.deep.equal([]);
        expect(w.schritt(h, k, { temp: 30, fenster: false }, T0 + 11 * MIN).ereignisse).to.deep.equal([
            { art: 'heat', neu: true, eingreifen: true },
        ]);
    });
});

describe('Wächter: Kern (Hitze)', () => {
    it('über der Grenze nach der Dauer; kühlt die Anlage schon, nur Meldung; scharf wieder ab Grenze − 0,5', () => {
        const k = zeile({ coldOn: false, heatOn: true, heatLimit: 28, heatMinutes: 30 });
        const z = w.neuerZustand();
        w.schritt(z, k, { temp: 28.4 }, T0);
        expect(w.schritt(z, k, { temp: 28.6 }, T0 + 29 * MIN).ereignisse).to.deep.equal([]);
        const r = w.schritt(z, k, { temp: 28.6, kuehlt: true }, T0 + 30 * MIN);
        expect(r.ereignisse).to.deep.equal([{ art: 'heat', neu: true, eingreifen: false }]);
        expect(r).to.deep.include({ zustand: 'heat', warm: true, kalt: false });
        expect(w.schritt(z, k, { temp: 27.8 }, T0 + 40 * MIN).warm).to.equal(true);
        expect(w.schritt(z, k, { temp: 27.5 }, T0 + 50 * MIN).warm).to.equal(false);
    });

    it('ein Temperatursturz hält den Hitzewächter nicht an', () => {
        const k = zeile({ coldOn: false, heatOn: true, heatLimit: 28, heatMinutes: 0, ventMinutes: 30 });
        const z = w.neuerZustand();
        w.schritt(z, k, { temp: 31 }, T0);
        expect(w.schritt(z, k, { temp: 29.5 }, T0 + 5 * MIN).warm).to.equal(true);
    });
});

describe('Wächter: Texte und Datenpunkte', () => {
    it('Namen und Meldungen in allen elf Sprachen, Platzhalter überall gleich', () => {
        for (const [k, n] of Object.entries({ ...w.NAMEN, ...w.MELDUNG })) {
            for (const l of SPRACHEN) {
                expect(n[l], `${k} ${l}`).to.be.a('string').and.not.empty;
                expect((n[l].match(/\{\w+\}/g) || []).sort(), `${k} ${l}`).to.deep.equal((n.en.match(/\{\w+\}/g) || []).sort());
            }
        }
        expect(w.meldung('de', 'cold', { name: 'Wohnen', temp: 17.6, limit: 18, min: 20 }, 'eingeschaltet')).to.equal(
            'Wohnen: Raum 17,6 °C, seit 20 min unter 18 °C. Anlage eingeschaltet.',
        );
        expect(w.meldung('xx', 'heat', { name: 'A', temp: 29.5, limit: 28, min: 30 }, 'nurMeldung')).to.equal(
            'A: room 29.5 °C, above 28 °C for 30 min. Only reported, nothing was switched.',
        );
    });

    it('Benachrichtigungen sind in io-package.json erklärt (Bereich faikout, guardCold und guardHeat, 11 Sprachen)', () => {
        const io = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'io-package.json'), 'utf8'));
        const bereich = (io.notifications || []).find(n => n.scope === 'faikout');
        expect(bereich, 'Bereich faikout').to.be.an('object');
        for (const kat of ['guardCold', 'guardHeat']) {
            const k = bereich.categories.find(c => c.category === kat);
            expect(k, kat).to.be.an('object');
            expect(k.severity).to.equal('alert');
            for (const l of SPRACHEN) {
                expect(k.name[l], `${kat} name ${l}`).to.be.a('string').and.not.empty;
                expect(k.description[l], `${kat} description ${l}`).to.be.a('string').and.not.empty;
            }
        }
    });
});

describe('Wächter: am Adapter', () => {
    const attrappe = (config, werte = {}) => {
        const a = {
            namespace: 'faikout.0',
            config,
            geraete: new Map([['Wohnen', { name: 'Daikin Wohnen' }]]),
            objekte: new Map(),
            geschrieben: new Map(),
            befehle: [],
            fremdGeschrieben: [],
            gelesen: [],
            meldungen: [],
            logs: [],
            werte,
            log: {
                debug: () => {},
                info: m => a.logs.push(['info', m]),
                warn: m => a.logs.push(['warn', m]),
            },
            getObjectAsync: async id => a.objekte.get(id) || null,
            getForeignObjectAsync: async () => ({ common: { language: 'de' } }),
            extendObject: async (id, teil) => a.objekte.set(id, teil),
            extendForeignObjectAsync: async (id, teil) => a.fremdGeschrieben.push([id, teil]),
            setForeignStateAsync: async (id, v) => a.fremdGeschrieben.push([id, v]),
            wertSchreiben: async (id, val) => a.geschrieben.set(id, val),
            getStateAsync: async id => {
                a.gelesen.push(id);
                return id in a.werte ? { val: a.werte[id], ts: T0, lc: T0 } : null;
            },
            getForeignStateAsync: async id => {
                a.gelesen.push(id);
                return id in a.werte ? { val: a.werte[id], ts: T0, lc: T0 } : null;
            },
            setState: async (id, s) => a.befehle.push([id, s]),
            registerNotification: async (...x) => a.meldungen.push(x),
        };
        return a;
    };
    const kalt = { 'hm.0.flur': 17.2, 'Wohnen.control.power': false, 'Wohnen.control.mode': 'heat' };

    it('ausgeschaltet (Vorgabe): nichts lesen, nichts anlegen, nichts schreiben', async () => {
        for (const config of [
            {},
            { guardEnabled: false, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, sensor: 'hm.0.flur', action: 'switch' }] },
            { guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: false, heatOn: false, sensor: 'hm.0.flur', action: 'switch' }] },
            { guardEnabled: true, guards: [] },
        ]) {
            const a = attrappe(config, kalt);
            const x = new w.Waechter(a);
            await x.takt(T0);
            await x.takt(T0 + 5 * MIN);
            expect(a.gelesen, JSON.stringify(config)).to.deep.equal([]);
            expect(a.objekte.size).to.equal(0);
            expect(a.geschrieben.size).to.equal(0);
            expect(a.befehle).to.deep.equal([]);
            expect(a.meldungen).to.deep.equal([]);
        }
    });

    it('nur melden: Datenpunkt, Meldung in der Systemsprache, Log englisch, Benachrichtigung - kein Befehl', async () => {
        const a = attrappe(
            { guardEnabled: true, guards: [{ device: 'Daikin Wohnen', coldOn: true, coldLimit: 18, coldMinutes: 0, sensor: 'hm.0.flur', ventMinutes: 0 }] },
            kalt,
        );
        const x = new w.Waechter(a);
        await x.spracheLesen();
        await x.takt(T0);
        expect(a.objekte.get('Wohnen.guard').type).to.equal('channel');
        expect(a.objekte.get('Wohnen.guard.cold').common).to.include({ role: 'indicator.alarm', write: false });
        expect(a.geschrieben.get('Wohnen.guard.cold')).to.equal(true);
        expect(a.geschrieben.get('Wohnen.guard.heat')).to.equal(false);
        expect(a.geschrieben.get('Wohnen.guard.state')).to.equal('cold');
        expect(a.geschrieben.get('Wohnen.guard.temperature')).to.equal(17.2);
        expect(a.geschrieben.get('Wohnen.guard.lastTrigger')).to.equal(T0);
        expect(a.geschrieben.get('Wohnen.guard.message')).to.equal(
            'Daikin Wohnen: Raum 17,2 °C, seit 0 min unter 18 °C. Nur gemeldet, nichts geschaltet.',
        );
        expect(a.logs.filter(l => l[0] === 'warn').map(l => l[1])).to.deep.equal([
            'Guard: Daikin Wohnen: room 17.2 °C, below 18 °C for 0 min. Only reported, nothing was switched.',
        ]);
        expect(a.meldungen).to.have.length(1);
        expect(a.meldungen[0].slice(0, 2)).to.deep.equal(['faikout', 'guardCold']);
        expect(a.befehle).to.deep.equal([]);
        // weiter kalt: keine zweite Meldung, kein zweites Log
        await x.takt(T0 + 5 * MIN);
        expect(a.meldungen).to.have.length(1);
    });

    it('einschalten: nur control.power der betroffenen Anlage (ack false) - der Probelauf und die Instanz bleiben unberührt', async () => {
        const a = attrappe(
            { guardEnabled: true, regelProbelauf: true, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, sensor: 'hm.0.flur', action: 'switch', ventMinutes: 0 }] },
            { ...kalt, 'Wohnen.regulation.demand.dryRun': true },
        );
        const x = new w.Waechter(a);
        await x.spracheLesen();
        await x.takt(T0);
        expect(a.befehle).to.deep.equal([['Wohnen.control.power', { val: true, ack: false }]]);
        expect(a.fremdGeschrieben).to.deep.equal([]);
        expect(a.config.regelProbelauf).to.equal(true);
        expect(a.geschrieben.get('Wohnen.guard.message')).to.match(/Anlage eingeschaltet\.$/);
        expect([...a.geschrieben.keys()].every(k => k.startsWith('Wohnen.guard.'))).to.equal(true);
    });

    it('der Quelltext kennt weder den Probelauf noch Schreibzugriffe auf fremde Objekte oder die Instanz', () => {
        const quelle = fs
            .readFileSync(path.join(__dirname, '..', 'lib', 'waechter.js'), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/.*$/gm, '');
        expect(quelle).to.not.match(/probelauf|dryRun/i);
        expect(quelle).to.not.match(/extendForeignObject|setForeignObject|setForeignState|updateConfig|system\.adapter/);
        // einzige Befehle: control.mode und control.power
        expect(quelle.match(/\.setState\(`\$\{id\}\.control\.(\w+)`/g)).to.deep.equal([
            '.setState(`${id}.control.mode`',
            '.setState(`${id}.control.power`',
        ]);
    });

    it('falsche Betriebsart: erst auf Heizen bzw. Kühlen stellen; läuft sie passend, nur melden', async () => {
        const cfg = { guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, heatOn: true, heatLimit: 28, heatMinutes: 0, sensor: 'hm.0.flur', action: 'switch', ventMinutes: 0 }] };
        const a = attrappe(cfg, { 'hm.0.flur': 17, 'Wohnen.control.power': true, 'Wohnen.control.mode': 'cool' });
        await new w.Waechter(a).takt(T0);
        expect(a.befehle).to.deep.equal([['Wohnen.control.mode', { val: 'heat', ack: false }]]);
        const b = attrappe(cfg, { 'hm.0.flur': 30, 'Wohnen.control.power': false, 'Wohnen.control.mode': 'heat' });
        await new w.Waechter(b).takt(T0);
        expect(b.befehle).to.deep.equal([
            ['Wohnen.control.mode', { val: 'cool', ack: false }],
            ['Wohnen.control.power', { val: true, ack: false }],
        ]);
        expect(b.meldungen[0][1]).to.equal('guardHeat');
        const c = attrappe(cfg, { 'hm.0.flur': 17, 'Wohnen.control.power': true, 'Wohnen.control.mode': 'heat_cool' });
        const xc = new w.Waechter(c);
        await xc.spracheLesen();
        await xc.takt(T0);
        expect(c.befehle).to.deep.equal([]);
        expect(c.geschrieben.get('Wohnen.guard.message')).to.match(/Anlage läuft schon\.$/);
    });

    it('ausgeschaltete Anlage meldet „off“: es zählt die zuletzt gewählte Betriebsart - passt sie, wird nur eingeschaltet', async () => {
        const cfg = { guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, sensor: 'hm.0.flur', action: 'switch', ventMinutes: 0 }] };
        const a = attrappe(cfg, { 'hm.0.flur': 17, 'Wohnen.control.power': false, 'Wohnen.control.mode': 'off', 'Wohnen.control.selectedMode': 'heat_cool' });
        await new w.Waechter(a).takt(T0);
        expect(a.befehle).to.deep.equal([['Wohnen.control.power', { val: true, ack: false }]]);
        const b = attrappe(cfg, { 'hm.0.flur': 17, 'Wohnen.control.power': false, 'Wohnen.control.mode': 'off', 'Wohnen.control.selectedMode': 'cool' });
        await new w.Waechter(b).takt(T0);
        expect(b.befehle.map(x => x[0])).to.deep.equal(['Wohnen.control.mode', 'Wohnen.control.power']);
        // ohne selectedMode (ältere Anlage): auf Heizen stellen
        const c = attrappe(cfg, { 'hm.0.flur': 17, 'Wohnen.control.power': false, 'Wohnen.control.mode': 'off' });
        await new w.Waechter(c).takt(T0);
        expect(c.befehle[0]).to.deep.equal(['Wohnen.control.mode', { val: 'heat', ack: false }]);
    });

    it('ohne eigenen Sensor gilt die Raumtemperatur der Anlage; Stufe und Fenster werden gelesen', async () => {
        const a = attrappe(
            { guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldLimit: 19.5, coldMinutes: 0, level: 'komfort', window: 'hm.0.fenster', ventMinutes: 0 }] },
            { 'faikout.0.Wohnen.status.achome': 19, 'Wohnen.regulation.schedule.level': 'Komfort', 'hm.0.fenster': 0, 'Wohnen.control.power': true, 'Wohnen.control.mode': 'heat' },
        );
        const x = new w.Waechter(a);
        await x.takt(T0);
        expect(a.geschrieben.get('Wohnen.guard.cold')).to.equal(true);
        a.werte['hm.0.fenster'] = 2;
        a.werte['Wohnen.regulation.schedule.level'] = 'Absenken';
        await x.takt(T0 + 2 * MIN);
        expect(a.geschrieben.get('Wohnen.guard.cold')).to.equal(false);
    });

    it('zwei Zeilen je Anlage (wie das Skript: harte Grenze sofort, Komfortgrenze nach 20 min) ergeben einen Zustand', async () => {
        const a = attrappe(
            {
                guardEnabled: true,
                guards: [
                    { device: 'Wohnen', coldOn: true, coldLimit: 18, coldMinutes: 0, sensor: 'hm.0.flur', ventMinutes: 0 },
                    { device: 'Wohnen', coldOn: true, coldLimit: 19.5, coldMinutes: 20, level: 'Komfort', sensor: 'hm.0.flur', ventMinutes: 0 },
                ],
            },
            { 'hm.0.flur': 19, 'Wohnen.regulation.schedule.level': 'Komfort', 'Wohnen.control.power': true, 'Wohnen.control.mode': 'heat' },
        );
        const x = new w.Waechter(a);
        await x.takt(T0);
        expect(a.geschrieben.get('Wohnen.guard.state')).to.equal('pending');
        await x.takt(T0 + 21 * MIN);
        expect(a.geschrieben.get('Wohnen.guard.state')).to.equal('cold');
        expect(a.meldungen).to.have.length(1);
        a.werte['hm.0.flur'] = 17.5;
        await x.takt(T0 + 23 * MIN);
        expect(a.meldungen).to.have.length(2);
    });

    it('Sensor fehlt oder ist älter als ein Tag: noSensor, keine Meldung; unbekanntes Gerät einmal im Log', async () => {
        const a = attrappe(
            { guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, sensor: 'hm.0.weg' }, { device: 'Keller', coldOn: true }] },
            kalt,
        );
        const x = new w.Waechter(a);
        await x.takt(T0);
        await x.takt(T0 + 2 * MIN);
        expect(a.geschrieben.get('Wohnen.guard.state')).to.equal('noSensor');
        expect(a.meldungen).to.deep.equal([]);
        expect(a.logs.filter(l => /Keller/.test(l[1]))).to.have.length(1);
        const alt = attrappe({ guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, sensor: 'hm.0.flur' }] }, kalt);
        const y = new w.Waechter(alt);
        await y.takt(T0 + 23 * 60 * MIN);
        expect(alt.geschrieben.get('Wohnen.guard.state')).to.equal('cold');
        const z = new w.Waechter(alt);
        alt.geschrieben.clear();
        await z.takt(T0 + 25 * 60 * MIN);
        expect(alt.geschrieben.get('Wohnen.guard.state')).to.equal('noSensor');
    });

    it('Neustart mitten in der Kältephase: keine zweite Meldung, kein zweiter Befehl; nach der Entwarnung wieder scharf', async () => {
        const cfg = { guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, sensor: 'hm.0.flur', action: 'switch', ventMinutes: 0 }] };
        const a = attrappe(cfg, { ...kalt, 'Wohnen.guard.cold': true, 'Wohnen.guard.heat': false });
        const x = new w.Waechter(a);
        await x.takt(T0);
        expect(a.meldungen).to.deep.equal([]);
        expect(a.befehle).to.deep.equal([]);
        expect(a.geschrieben.get('Wohnen.guard.cold')).to.equal(true);
        a.werte['hm.0.flur'] = 18.6;
        await x.takt(T0 + 2 * MIN);
        expect(a.geschrieben.get('Wohnen.guard.cold')).to.equal(false);
        a.werte['hm.0.flur'] = 17;
        await x.takt(T0 + 4 * MIN);
        expect(a.meldungen).to.have.length(1);
    });

    it('wird der Wächter ausgeschaltet, zeigt ein vorhandener Zweig "off" - neu angelegt wird nichts', async () => {
        const a = attrappe({ guardEnabled: true, guards: [{ device: 'Wohnen', coldOn: true, coldMinutes: 0, sensor: 'hm.0.flur', ventMinutes: 0 }] }, kalt);
        const x = new w.Waechter(a);
        await x.takt(T0);
        a.config = { guardEnabled: false, guards: a.config.guards };
        await x.takt(T0 + 2 * MIN);
        expect(a.geschrieben.get('Wohnen.guard.state')).to.equal('off');
        expect(a.geschrieben.get('Wohnen.guard.cold')).to.equal(false);
    });
});
