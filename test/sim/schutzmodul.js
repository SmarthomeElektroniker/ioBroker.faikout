'use strict';

/*
 * Nachgebautes faikout-Modul mit beiden Passwoertern der Firmware, auf einem echten Port.
 *
 * Verhalten nach RevK/ESP32-RevK 17fad0a (revk.c: revk_web_auth, revk_ws_auth, revk_web_login,
 * revk_web_settings; settings_lib.c: revk_settings_store) und ESP32-Faikout (legacy_get_basic_info):
 *  - `cookie` gesetzt: ohne passenden Cookie kommt auf jeder Seite nur das Skript nach /login
 *  - `password` gesetzt: Einstellungen nur nach POST mit `password` als erstem Feld
 *  - `password` NICHT gesetzt: ein gesendetes `password` wird als neues Passwort GESPEICHERT
 *  - Cookie-Wert endet am Strichpunkt und wird byteweise verglichen
 */

const http = require('node:http');

const maske = s =>
    String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const GEHEIM = '•'.repeat(8);
const SEITEN = {
    '-1': ['hostname', 'mqtthost', 'mqttuser', 'mqttpass', 'cookie', 'password'],
    0: ['reporting', 'livestatus', 'thermostat'],
    '-2': ['nodemand'],
    '-3': ['ha1c', 'topicgroup1'],
};
const SCHALTER = ['livestatus', 'thermostat', 'nodemand', 'ha1c'];

class Schutzmodul {
    constructor(werte = {}) {
        this.werte = {
            hostname: 'Buero',
            id: 'A1B2C3D4E5F6',
            mqtthost: '',
            mqttuser: '',
            mqttpass: '',
            cookie: '',
            password: '',
            reporting: '60',
            livestatus: false,
            thermostat: true,
            nodemand: false,
            ha1c: true,
            topicgroup1: '',
            ...werte,
        };
        this.webcontrol = true;
        this.anfragen = []; // {methode, url, cookie, felder}
        this.neustarts = 0;
        this.umleitung = ''; // Location-Kopf: antwortet auf alles mit 302
        this.server = http.createServer((req, res) => {
            const teile = [];
            req.on('data', d => teile.push(d));
            req.on('end', () => this.antworten(req, res, Buffer.concat(teile).toString('utf8')));
        });
    }
    async starten() {
        await new Promise(r => this.server.listen(0, '127.0.0.1', r));
        this.adresse = `127.0.0.1:${this.server.address().port}`;
        return this;
    }
    stoppen() {
        return new Promise(r => this.server.close(r));
    }
    /** Hat irgendeine Anfrage diesen Text enthalten (Cookie als UTF-8 gelesen, Felder entschluesselt)? */
    bekam(text) {
        return this.anfragen.some(a => a.cookie.includes(text) || a.felder.some(([, v]) => v.includes(text)));
    }
    posts() {
        return this.anfragen.filter(a => a.methode === 'POST').map(a => a.felder);
    }
    antworten(req, res, koerper) {
        const cookie = Buffer.from(String(req.headers.cookie || ''), 'latin1').toString('utf8');
        const felder = req.method === 'POST' ? [...new URLSearchParams(koerper)] : [];
        this.anfragen.push({ methode: req.method, url: req.url, cookie, felder });
        const w = this.werte;
        if (this.umleitung) {
            res.writeHead(302, { Location: this.umleitung });
            return res.end();
        }
        const wert = /^Faikout=([^;]*)/.exec(cookie);
        if (w.cookie && (!wert || wert[1] !== w.cookie)) {
            return res.end(
                '<html><head><script>document.location="/login";</script></head><body><a href="/login">Login required</a></body></html>',
            );
        }
        const url = new URL(req.url, 'http://x');
        if (url.pathname === '/common/basic_info' && this.webcontrol) {
            return res.end(`ret=OK,type=aircon,reg=eu,name=${encodeURIComponent(w.hostname)},id=,pw=,mac=${w.id},adp_mode=run`);
        }
        if (url.pathname !== '/revk-settings') {
            res.statusCode = 404;
            return res.end('Nothing matches the given URI');
        }
        let fehler = '';
        let eingeloggt = !w.password;
        let seite = url.searchParams.get('_page') || '-1';
        if (req.method === 'POST') {
            seite = (felder.find(([k]) => k === '_page') || [])[1] || '-1';
            const rest = [...felder];
            if (w.password) {
                const [k, v] = rest.shift() || [];
                fehler = k !== 'password' ? 'Password required to change settings' : v !== w.password ? 'Wrong password' : '';
                eingeloggt = !fehler;
            }
            for (const [k, v] of fehler ? [] : rest) {
                if (k === '_reboot') {
                    this.neustarts++;
                } else if (!k.startsWith('_')) {
                    w[k] = SCHALTER.includes(k) ? /^[1to]/.test(v) : v;
                }
            }
        }
        res.end(this.seite(seite, eingeloggt, fehler));
    }
    seite(seite, eingeloggt, fehler) {
        const w = this.werte;
        let html = `<h1>${maske(w.hostname)} <b id=_msg class=status>MQTT connected</b></h1>`;
        html += fehler ? `<p class=error>${fehler}</p>` : '';
        html += "<form action='/revk-settings' name='settings' method='post'><table>";
        if (w.password && !eingeloggt) {
            html += '<tr><td>Password</td><td colspan=2 nowrap><input name=password size=40 type=password autofocus></td></tr>';
        } else {
            html += w.password ? `<input name=password type=hidden value="${maske(w.password)}">` : '';
            for (const f of SEITEN[seite] || []) {
                if (SCHALTER.includes(f)) {
                    html += `<input type=checkbox id="${f}" name="_${f}"${w[f] ? ' checked' : ''}><input type=hidden name="__${f}">`;
                } else {
                    const geheim = ['mqttpass', 'cookie', 'password'].includes(f) && w[f];
                    html += `<input id="${f}" name="_${f}" value="${geheim ? GEHEIM : maske(w[f])}" placeholder="${f === 'hostname' ? w.id : ''}">`;
                }
            }
        }
        return `<html><body>${html}</table></form><hr><address><a href=/>Home</a> Faikout<small>-S3-MINI-N4-R2</small>: 1a2b3c4 2026-12-20T10:00:00</address></body></html>`;
    }
}

module.exports = { Schutzmodul };
