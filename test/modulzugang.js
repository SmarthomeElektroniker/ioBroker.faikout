'use strict';

/*
 * Passwortgeschuetzte Module (lib/modulzugang.js) gegen ein nachgebautes Modul mit beiden Passwoertern
 * der Firmware: Pruefen, Suchen, Anbinden, Einstellungen lesen/schreiben - und was dabei nie passieren
 * darf (Passwort an fremde Geraete, in Log, Antworten oder ueber MQTT).
 */

const { expect } = require('chai');
const proxyquire = require('proxyquire').noCallThru();
const zugang = require('../lib/modulzugang');
const oberflaeche = require('../lib/oberflaeche');
const { Schutzmodul } = require('./sim/schutzmodul');

const ARTEN = {
    web: { cookie: 'web-Geheim1' },
    einst: { password: 'einst-Geheim2' },
    beideGleich: { cookie: 'gleich-Geheim3', password: 'gleich-Geheim3' },
};
const passwortVon = w => w.cookie || w.password;

class Attrappe {
    constructor() {
        this.namespace = 'faikout.0';
        this.config = { port: 8089, moduleAddress: '192.0.2.10', user: '', pass: '', modulPasswoerter: '' };
        this.logs = [];
        const merk = t => this.logs.push(String(t));
        this.log = { silly: merk, debug: merk, info: merk, warn: merk, error: merk };
        this.zustaende = {};
        this.objekte = {};
    }
    on() {}
    sendTo() {}
    async getForeignObjectAsync() {
        return { common: { language: 'de' } };
    }
    async getStateAsync(id) {
        return id in this.zustaende ? { val: this.zustaende[id] } : null;
    }
    async getObjectAsync(id) {
        return this.objekte[id] || null;
    }
    async extendObject(id, o) {
        this.objekte[id] = { native: { ...(this.objekte[id] || {}).native, ...o.native } };
    }
    setTimeout(fn, ms) {
        return setTimeout(fn, ms);
    }
    clearTimeout(t) {
        clearTimeout(t);
    }
}

describe('Modulzugang', () => {
    let module;
    let adapter;
    let antworten;
    const modul = async werte => {
        const m = await new Schutzmodul(werte).starten();
        module.push(m);
        return m;
    };
    const neuerAdapter = (gespeichert = []) => {
        const a = proxyquire('../main', { '@iobroker/adapter-core': { Adapter: Attrappe } })({});
        a.config.modulPasswoerter = JSON.stringify(gespeichert);
        a.mqtt = [];
        a.broker = {
            publish: async (topic, nutzlast) => {
                a.mqtt.push({ topic, nutzlast });
                return true;
            },
        };
        return a;
    };
    const senden = (command, message) =>
        new Promise(resolve => {
            adapter.sendTo = (_f, _c, antwort) => {
                antworten.push(antwort);
                resolve(antwort);
            };
            adapter.onMessage({ command, message, from: 'system.adapter.admin.0', callback: { id: 1 } });
        });
    /** Alles, was den Adapter Richtung Admin, Log oder Broker verlaesst. */
    const spuren = () => JSON.stringify([antworten, adapter.logs, adapter.mqtt, adapter.objekte, [...adapter.anbindenPlaene], [...adapter.rueckwege]]);

    beforeEach(() => {
        module = [];
        antworten = [];
        adapter = neuerAdapter();
    });
    afterEach(() => Promise.all(module.map(m => m.stoppen())));

    describe('Passwort pruefen', () => {
        for (const [art, werte] of Object.entries(ARTEN)) {
            it(`${art}: fehlt, falsch, richtig - danach zeigt die Tabelle den wirklichen Status`, async () => {
                const m = await modul({ ...werte, mqtthost: '192.0.2.99:1883' });
                const suche = await senden('adressePruefen', { ziel: m.adresse });
                const schutz = werte.cookie ? 'web' : 'einst';
                expect(suche.native._found[0]).to.include({ schutz });
                expect(suche.native._found[0].status).to.match(/^Passwort nötig/);

                const falsch = await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'daneben-Geheim' });
                expect(falsch).to.include({ ok: false, schutz });
                expect(falsch.text).to.match(/^Passwort falsch/);

                const gut = await senden('modulPasswortPruefen', { ip: m.adresse, pass: passwortVon(werte) });
                expect(gut).to.include({ ok: true, id: 'A1B2C3D4E5F6', name: 'Buero' });
                expect(gut.felder).to.eql(['web', 'einst'].filter(f => werte[f === 'web' ? 'cookie' : 'password']));
                expect(gut.zeilen[0].status).to.equal('anderer MQTT-Broker');
                expect(gut.zeilen[0]).to.not.have.property('schutz');
                expect(m.werte).to.include(werte);
                expect(spuren()).to.not.match(/Geheim/);
            });
        }

        it('zwei verschiedene Passwoerter: das zweite wird eigens verlangt', async () => {
            const m = await modul({ cookie: 'web-Geheim', password: 'einst-Geheim' });
            const eins = await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'web-Geheim' });
            expect(eins).to.include({ ok: false, schutz: 'einst', webOk: true });
            expect(eins.text).to.match(/eigenes Passwort/);
            const falsch = await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'web-Geheim', einst: 'x-Geheim' });
            expect(falsch.text).to.match(/^Passwort falsch/);
            const zwei = await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'web-Geheim', einst: 'einst-Geheim' });
            expect(zwei).to.include({ ok: true });
            expect(zwei.felder).to.eql(['web', 'einst']);
        });

        it('Sonderzeichen, Umlaute, Leerzeichen am Rand und Platzhalter kommen unveraendert an', async () => {
            for (const pw of ['Übergrößen-Straße', ' vorn und hinten ', 'a&b=c+d%20"\'<>\\', '${data.x}', '§€ Пароль 密码']) {
                for (const feld of ['cookie', 'password']) {
                    const m = await modul({ [feld]: pw });
                    const r = await senden('modulPasswortPruefen', { ip: m.adresse, pass: pw });
                    expect(r.ok, `${feld}: ${pw}`).to.equal(true);
                    expect(m.werte[feld]).to.equal(pw);
                }
            }
        });

        it('Strichpunkt: als Web-Passwort unmoeglich und nicht gesendet, als Settings-Passwort in Ordnung', async () => {
            const w = await modul({ cookie: 'a;b' });
            const r = await senden('modulPasswortPruefen', { ip: w.adresse, pass: 'a;b' });
            expect(r.text).to.match(/Strichpunkt/);
            expect(w.anfragen.every(a => a.cookie === '')).to.equal(true);
            const e = await modul({ password: 'a;b' });
            expect((await senden('modulPasswortPruefen', { ip: e.adresse, pass: 'a;b' })).ok).to.equal(true);
        });

        it('Modul ohne Passwort: nichts gesendet, kein Passwort gesetzt', async () => {
            const m = await modul();
            const r = await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'Geheim' });
            expect(r).to.include({ ok: true });
            expect(r.felder).to.eql([]);
            expect(r.text).to.match(/hat kein Passwort/);
            expect(m.bekam('Geheim')).to.equal(false);
            expect(m.werte).to.include({ cookie: '', password: '' });
        });

        it('nicht erreichbar: eigene Meldung', async () => {
            const m = await modul();
            await m.stoppen();
            module.pop();
            const r = await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'Geheim' });
            expect(r.text).to.match(/ist nicht erreichbar/);
        });

        it('Weiterleitung: kein Passwort an die Adresse und keines an das Ziel', async () => {
            const ziel = await modul({ cookie: 'x' });
            const m = await modul();
            for (const nach of [`http://${ziel.adresse}/login`, `http://${ziel.adresse}/revk-settings`, '/login']) {
                m.umleitung = nach;
                const r = await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'Geheim' });
                expect(r.ok, nach).to.equal(false);
            }
            expect(m.bekam('Geheim')).to.equal(false);
            expect(ziel.anfragen).to.eql([]);
        });
    });

    describe('gespeichertes Passwort', () => {
        const eintrag = werte => [{ id: 'A1B2C3D4E5F6', name: 'Buero', web: werte.cookie || '', einst: werte.password || '' }];
        /** Broker-Verbindung des Moduls als Beleg der Adresse; der Port der Attrappe zaehlt hier nicht. */
        const amBroker = (m, id = 'A1B2C3D4E5F6') => {
            adapter.modulzugang.kennungAmBroker = async ip => (ip === m.adresse ? id : '');
        };

        for (const [art, werte] of Object.entries(ARTEN)) {
            it(`${art}: Suche, Pruefen, Anbinden und Zurueckstellen ohne erneute Eingabe`, async () => {
                const m = await modul({ ...werte, mqtthost: '192.0.2.99:1883' });
                adapter = neuerAdapter(eintrag(werte));
                amBroker(m);
                const s = await senden('adressePruefen', { ziel: m.adresse });
                expect(s.native._found[0].status).to.equal('anderer MQTT-Broker');
                const p = await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' });
                expect(p.native).to.include({ _bindPlan: m.adresse, _bindSchutz: '' });
                expect(p.native._bindPreview).to.include('192.0.2.99:1883 → 192.0.2.10:8089');
                setTimeout(() => {
                    adapter.mqttClients.add('Faikout:Buero');
                    adapter.gesehen.set('Buero', Date.now());
                }, 200);
                const r = await senden('anbinden', { ip: m.adresse, andererOk: true });
                expect(r.result).to.match(/ist mit diesem Adapter verbunden/);
                expect(m.werte).to.include({ ...werte, mqtthost: '192.0.2.10:8089' });
                const z = await senden('zurueckstellen', { ip: m.adresse });
                expect(z.result).to.match(/zurückgestellt/);
                expect(m.werte).to.include({ ...werte, mqtthost: '192.0.2.99:1883' });
                expect(m.neustarts).to.equal(2);
                expect(spuren()).to.not.match(/Geheim/);
            });

            it(`${art}: Einstellungen lesen und schreiben, das Passwort nie ueber MQTT`, async () => {
                const m = await modul(werte);
                adapter = neuerAdapter(eintrag(werte));
                amBroker(m);
                adapter.geraete.set('buero', { name: 'Buero', modulId: 'A1B2C3D4E5F6' });
                adapter.broker.publish = async (topic, nutzlast) => {
                    adapter.mqtt.push({ topic, nutzlast });
                    Object.assign(m.werte, JSON.parse(nutzlast));
                    return true;
                };
                const g = (await senden('modulEinstellungenLesen', { ip: m.adresse })).native;
                expect(g).to.include({ _modFehler: '', _modSchutz: '', _modReporting: 60, _modLivestatus: false, _modHa1c: true });
                const formular = { _modReporting: 90, _modLivestatus: true, _modHa1c: false, _modThermostat: true, _modNodemand: false, _modTopicgroup1: 'eg' };
                const basis = { ip: m.adresse, stand: g._modStand, formular };
                const p = (await senden('modulEinstellungenPruefen', basis)).native;
                const s = (await senden('modulEinstellungenSchreiben', { ...basis, plan: p._modPlan, zeitlimitMs: 3000, abstandMs: 20 })).native;
                expect(s._modVorschau).to.not.include('✗');
                expect(String(m.werte.reporting)).to.equal('90');
                expect(m.werte).to.include({ ...werte, livestatus: true, ha1c: false, topicgroup1: 'eg' });
                expect(adapter.mqtt.length).to.equal(werte.password ? 0 : 1);
                expect(spuren()).to.not.match(/Geheim/);
            });
        }

        it('falsch: genau ein Versuch, danach Ruhe bis zur neuen Eingabe oder nach zehn Minuten', async () => {
            for (const feld of ['cookie', 'password']) {
                const m = await modul({ [feld]: 'neu-Geheim' });
                adapter = neuerAdapter(eintrag({ [feld]: 'alt-Geheim' }));
                amBroker(m);
                let uhr = 1e12;
                adapter.modulzugang.jetzt = () => uhr;
                const versuche = () => m.anfragen.filter(a => a.cookie || a.methode === 'POST').length;
                for (let i = 0; i < 3; i++) {
                    const r = await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' });
                    expect(r.error, feld).to.match(/^Passwort falsch/);
                    expect(JSON.parse(r.native._bindSchutz)).to.include({ ip: m.adresse, schutz: feld === 'cookie' ? 'web' : 'einst' });
                }
                const s = await senden('adressePruefen', { ziel: m.adresse });
                expect(s.native._found[0].status).to.match(/^Passwort falsch/);
                expect(versuche()).to.equal(1);
                uhr += zugang.SPERRE_MS + 1;
                await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' });
                expect(versuche()).to.equal(2);
                expect((await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'neu-Geheim' })).ok).to.equal(true);
                expect((await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' })).native._bindPlan).to.equal(m.adresse);
                expect(spuren()).to.not.match(/Geheim/);
            }
        });

        it('anderes Modul unter der Adresse (IP-Wechsel): das gespeicherte Passwort geht nicht hinaus', async () => {
            // Settings-Passwort: die offene Daikin-Schnittstelle nennt die Kennung
            const e = await modul({ password: 'fremd', id: 'FFFFFFFFFFFF', hostname: 'Buero' });
            // Web-Passwort: ohne Beleg vom Broker ist nicht erkennbar, wer antwortet
            const w = await modul({ cookie: 'fremd', id: 'FFFFFFFFFFFF' });
            adapter = neuerAdapter(eintrag({ cookie: 'mein-Geheim', password: 'mein-Geheim' }));
            const r1 = await senden('anbindenPruefen', { ip: e.adresse, adresse: '192.0.2.10' });
            expect(r1.error).to.match(/^Passwort nötig/);
            const r2 = await senden('anbindenPruefen', { ip: w.adresse, adresse: '192.0.2.10' });
            expect(r2.error).to.match(/nicht sicher erkennen/);
            amBroker(w, 'FFFFFFFFFFFF');
            const r3 = await senden('anbindenPruefen', { ip: w.adresse, adresse: '192.0.2.10' });
            expect(r3.error).to.match(/^Passwort nötig: Dieses Modul/);
            expect(e.bekam('Geheim') || w.bekam('Geheim')).to.equal(false);
        });

        it('Settings-Passwort ohne Daikin-Schnittstelle: der Name auf der gesperrten Seite entscheidet', async () => {
            const m = await modul({ password: 'Geheim' });
            m.webcontrol = false;
            adapter = neuerAdapter(eintrag({ password: 'Geheim' }));
            expect((await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' })).native._bindPlan).to.equal(m.adresse);
            m.werte.hostname = 'Anders';
            m.anfragen = [];
            expect((await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' })).error).to.match(/nicht sicher erkennen/);
            expect(m.bekam('Geheim')).to.equal(false);
        });

        it('nach der Eingabe eines Web-Passworts gilt die Adresse 15 Minuten, danach wird neu gefragt', async () => {
            const m = await modul({ cookie: 'Geheim' });
            let uhr = 1e12;
            adapter.modulzugang.jetzt = () => uhr;
            await senden('modulPasswortPruefen', { ip: m.adresse, pass: 'Geheim' });
            expect((await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' })).native._bindPlan).to.equal(m.adresse);
            uhr += zugang.VERTRAUEN_MS + 1;
            m.anfragen = [];
            expect((await senden('anbindenPruefen', { ip: m.adresse, adresse: '192.0.2.10' })).error).to.match(/nicht sicher erkennen/);
            expect(m.bekam('Geheim')).to.equal(false);
        });

        it('Passwort nachtraeglich gesetzt oder entfernt', async () => {
            const m = await modul();
            adapter = neuerAdapter(eintrag({ password: 'Geheim' }));
            adapter.geraete.set('buero', { name: 'Buero', modulId: 'A1B2C3D4E5F6' });
            amBroker(m);
            // ohne Schutz: das gespeicherte Passwort bleibt daheim und wird am Modul nicht gesetzt
            const g = (await senden('modulEinstellungenLesen', { ip: m.adresse })).native;
            expect(m.bekam('Geheim')).to.equal(false);
            expect(m.werte.password).to.equal('');
            // zwischen Lesen und Schreiben setzt jemand ein anderes: Meldung statt langem Warten
            m.werte.password = 'anders';
            const basis = { ip: m.adresse, stand: g._modStand, formular: { _modReporting: 90 } };
            const p = (await senden('modulEinstellungenPruefen', basis)).native;
            const s = (await senden('modulEinstellungenSchreiben', { ...basis, plan: p._modPlan, zeitlimitMs: 5000, abstandMs: 20 })).native;
            expect(s._modFehler).to.match(/^Passwort falsch/);
            expect(JSON.parse(s._modSchutz)).to.include({ schutz: 'einst', name: 'Buero' });
            expect(m.werte.reporting).to.equal('60');
            // wieder entfernt
            m.werte.password = '';
            expect((await senden('modulEinstellungenLesen', { ip: m.adresse })).native._modFehler).to.equal('');
            expect(m.werte.password).to.equal('');
        });

        it('Einstellungen eines gesperrten Moduls ohne Passwort: Meldung und Feld', async () => {
            const m = await modul({ cookie: 'x' });
            const r = (await senden('modulEinstellungenLesen', { ip: m.adresse })).native;
            expect(r._modFehler).to.match(/^Passwort nötig/);
            expect(JSON.parse(r._modSchutz)).to.eql({ ip: m.adresse, name: '', schutz: 'web', webOk: false });
        });
    });

    describe('Bausteine', () => {
        it('Kennung am Broker: Absender, gemeldete Adresse beim externen Broker, nie mehrdeutig', async () => {
            const z = adapter.modulzugang;
            adapter.geraete.set('a', { name: 'A', modulId: 'AAAAAAAAAAAA' });
            adapter.geraete.set('b', { name: 'B', modulId: 'BBBBBBBBBBBB' });
            expect(await z.kennungAmBroker('192.0.2.5')).to.equal('');
            adapter.mqttClients.add('Faikout:A');
            adapter.clientAdressen.set('Faikout:A', '::ffff:192.0.2.5');
            expect(await z.kennungAmBroker('192.0.2.5')).to.equal('AAAAAAAAAAAA');
            expect(await z.kennungAmBroker('192.0.2.5:8080')).to.equal('');
            expect(await z.kennungAmBroker('192.0.2.6')).to.equal('');
            // Docker-NAT: beide kommen von derselben Adresse
            adapter.mqttClients.add('Faikout:B');
            adapter.clientAdressen.set('Faikout:B', '192.0.2.5');
            expect(await z.kennungAmBroker('192.0.2.5')).to.equal('');
            // getrennt: die alte Adresse belegt nichts mehr
            adapter.mqttClients.clear();
            expect(await z.kennungAmBroker('192.0.2.5')).to.equal('');
            adapter.config.brokerModus = 'extern';
            adapter.gesehen.set('B', Date.now());
            adapter.zustaende['b.info.ipv4'] = '192.0.2.7';
            expect(await z.kennungAmBroker('192.0.2.7')).to.equal('BBBBBBBBBBBB');
        });

        it('gespeicherte Liste: Unbrauchbares wird still verworfen', () => {
            for (const t of ['', undefined, null, 'kaputt-Geheim', '{}', '[null,{"id":"x","web":"y"},{"id":"A1B2C3D4E5F6"}]']) {
                expect(zugang.listeLesen(t)).to.eql([]);
            }
            expect(zugang.listeLesen('[{"id":"a1b2c3d4e5f6","web":" y "}]')).to.eql([{ id: 'A1B2C3D4E5F6', name: '', web: ' y ', einst: '' }]);
        });

        it('Fehlertext der Firmware zitiert gesendete Daten - sie kommen nicht in die Meldung', () => {
            const { fehlerLesen } = require('../lib/discovery');
            expect(fehlerLesen('<p class=error>Not found at <tt>"x":"1","mqttpass":"Geheim"</tt>…</p>')).to.equal('Not found');
        });

        it('modulLesen ohne Zugang meldet den Schutz, statt ein Passwort zu brauchen', async () => {
            const m = await modul({ password: 'x' });
            expect(await oberflaeche.modulLesen(m.adresse)).to.include({ ok: false, art: 'passwortNoetig', schutz: 'einst' });
        });

        it('Konfiguration: verschluesselt, fuer andere Adapter gesperrt, Vorgabe leer', () => {
            const io = require('../io-package.json');
            expect(io.native.modulPasswoerter).to.equal('');
            expect(io.encryptedNative).to.include('modulPasswoerter');
            expect(io.protectedNative).to.include('modulPasswoerter');
        });
    });
});
