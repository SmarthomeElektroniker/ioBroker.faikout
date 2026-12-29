// Rauchtest der Admin-Komponenten (npm run test:admin):
// 1. die gebauten Dateien in admin/custom sind vollstaendig (Einstieg, Manifest, jeder verwiesene Teil)
// 2. die Texte der Komponenten gibt es in allen 11 Sprachen mit denselben Platzhaltern
// 3. jede in admin/jsonConfig.json genannte Komponente wird exportiert
// 4. alle Komponenten rendern in ihren Zustaenden ohne Fehler (braucht src-admin/node_modules)
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const custom = path.join(here, '..', 'admin', 'custom');
const LANGS = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];
let checks = 0;
const ok = msg => {
    checks++;
    console.log(`  ✔ ${msg}`);
};

// 1. Build
const entry = path.join(custom, 'customComponents.js');
assert.ok(fs.existsSync(entry), 'admin/custom/customComponents.js fehlt - "npm run build:admin" ausfuehren');
const manifest = JSON.parse(fs.readFileSync(path.join(custom, 'mf-manifest.json'), 'utf8'));
assert.strictEqual(manifest.name, 'ConfigCustomFaikoutSet');
assert.ok(
    manifest.shared.some(s => s.name === '@iobroker/gui-components'),
    'gui-components (GUI API 2) geteilt',
);
assert.ok(!manifest.shared.some(s => s.name === '@iobroker/adapter-react-v5'), 'keine alte Bibliothek');
const exposed = manifest.exposes.find(e => e.name === 'Components');
assert.ok(exposed, 'stellt ./Components bereit');
for (const f of exposed.assets.js.sync) {
    assert.ok(fs.existsSync(path.join(custom, f)), `fehlt: ${f}`);
}
const seen = new Set();
const queue = ['customComponents.js'];
while (queue.length) {
    const rel = queue.shift();
    if (seen.has(rel)) {
        continue;
    }
    seen.add(rel);
    assert.ok(fs.existsSync(path.join(custom, rel)), `fehlender Teil ${rel}`);
    const text = fs.readFileSync(path.join(custom, rel), 'utf8');
    for (const m of text.matchAll(/["'`](\.{1,2}\/[^"'`]+?\.js)["'`]/g)) {
        queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
    }
}
ok(`Build vollstaendig: ${seen.size} Skripte, geteilt: ${manifest.shared.map(s => s.name).join(', ')}`);

// 2. Texte: Quelle (src/i18n) und Auslieferung (admin/custom/i18n) gleich, alle Sprachen vollstaendig
const en = JSON.parse(fs.readFileSync(path.join(custom, 'i18n', 'en.json'), 'utf8'));
const count = s => (String(s).match(/%s/g) || []).length;
for (const l of LANGS) {
    const file = path.join(custom, 'i18n', `${l}.json`);
    assert.ok(fs.existsSync(file), `i18n ${l} fehlt`);
    const text = fs.readFileSync(file, 'utf8');
    assert.strictEqual(text, fs.readFileSync(path.join(here, 'src', 'i18n', `${l}.json`), 'utf8'), `${l}: admin/custom veraltet`);
    const t = JSON.parse(text);
    assert.deepStrictEqual(
        Object.keys(en).filter(k => !t[k]),
        [],
        `${l}: Texte fehlen`,
    );
    assert.deepStrictEqual(
        Object.keys(en).filter(k => count(en[k]) !== count(t[k])),
        [],
        `${l}: Platzhalter weichen ab`,
    );
}
ok(`Texte: ${Object.keys(en).length} in ${LANGS.length} Sprachen`);

// 3. Verweise der jsonConfig
const src = fs.readFileSync(path.join(here, 'src', 'Components.tsx'), 'utf8');
const names = (src.match(/export default \{([^}]+)\}/) || ['', ''])[1]
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
const jsonConfig = JSON.parse(fs.readFileSync(path.join(here, '..', 'admin', 'jsonConfig.json'), 'utf8'));
const used = [];
const walk = o => {
    if (Array.isArray(o)) {
        o.forEach(walk);
    } else if (o && typeof o === 'object') {
        if (o.type === 'custom') {
            used.push(o);
        }
        Object.values(o).forEach(walk);
    }
};
walk(jsonConfig);
const zahl = name => used.filter(u => u.name.endsWith(`/${name}`)).length;
assert.deepStrictEqual(
    Object.fromEntries(names.map(n => [n, zahl(n)])),
    {
        KennlinieHeizen: 2,
        KennlinieKuehlen: 2,
        Stufen: 1,
        Feuchte: 1,
        Erklaerung: 1,
        Zeitplaene: 1,
        Geraete: 1,
        Abschnitt: 7,
        Rechenweg: 2,
        Raumkorrektur: 1,
        Effizienz: 1,
        Aussengeraete: 1,
        Ueberschuss: 53,
        Modulpasswort: 3,
    },
    'Kennlinien je Geraet und in der Vorlage, Temperaturstufen der Vorlage (die je Geraet zeichnet der Reiter Zeitplaene), Feuchte, Erklaerung, Zeitplaene, die Geraeteliste, die sieben aufklappbaren Abschnitte, Rechenweg (Satz bei der Strategie, Zeile bei Vortag), die ziehbare Raumkorrektur, der Reiter Effizienz und die Zuordnung der Aussengeraete (Multisplit), Solarueberschuss (53 Teile: Kopf, Datenquellen, Gruppen, Bilder, Gerade jetzt, Regler, Tage), Passwoerter geschuetzter Module (Suche, Anbinden, Moduleinstellungen)',
);
for (const u of used) {
    const [set, file, comp] = u.name.split('/');
    assert.strictEqual(set, 'ConfigCustomFaikoutSet');
    assert.strictEqual(file, 'Components');
    assert.ok(names.includes(comp), `${comp} wird exportiert`);
    assert.strictEqual(u.url, 'custom/customComponents.js');
    assert.strictEqual(u.i18n, true);
}
ok(`jsonConfig: ${used.map(u => u.name.split('/')[2]).join(', ')}`);

// 4. Rendern auf dem Server - nur wenn die Entwicklungspakete von src-admin da sind
if (process.argv.includes('--render') || fs.existsSync(path.join(here, 'node_modules', 'vite'))) {
    const { createServer } = await import('vite');
    const server = await createServer({
        root: here,
        configFile: path.join(here, 'vite.smoke.config.ts'),
        server: { middlewareMode: true, hmr: false },
        appType: 'custom',
        logLevel: 'error',
        ssr: { noExternal: [/@iobroker\//, /@mui\//] },
    });
    // ein DOM fuer Bibliotheken, die beim Laden window/document anfassen (nach vite: es braucht die Timer von node)
    const { GlobalRegistrator } = await import('@happy-dom/global-registrator');
    GlobalRegistrator.register({ url: 'http://localhost/' });
    try {
        const mod = await server.ssrLoadModule('/src/smokeRender.tsx');
        // React trennt benachbarte Textstuecke mit leeren Kommentaren
        const html = Object.fromEntries(Object.entries(mod.renderAll()).map(([k, h]) => [k, h.replace(/<!-- -->/g, '')]));
        const griffe = h => (h.match(/role="slider"/g) || []).length;
        // Kennlinie: vier Stuetzpunkte und die beiden Grenzlinien sind ziehbar
        assert.strictEqual(griffe(html.eigene), 6, 'vier ziehbare Punkte und zwei Grenzlinien');
        assert.ok(/Jetzt: außen −4,9\u00a0°C → 95\u00a0%/.test(html.eigene), 'Jetzt-Marker beschriftet');
        // die Jetzt-Linie (−4,9 °C) liefe durch beide langen Schriften: die der Untergrenze rueckt rechts neben die Linie,
        // fuer die der Obergrenze ist links kein Platz - dort steht die kurze Fassung (ohne Jetzt-Linie: beide lang)
        assert.ok(/data-ausgewichen="1"[^>]*>Untergrenze 40\u00a0% –/.test(html.eigene) && />Obergrenze 95\u00a0%</.test(html.eigene), 'Grenzen beschriftet, der Jetzt-Linie ausgewichen');
        assert.ok(/>Obergrenze 95\u00a0% –/.test(html.grenzeEigen) && !/data-ausgewichen/.test(html.grenzeEigen), 'Grenzen beschriftet (ohne Jetzt-Linie: lange Fassung am Griff)');
        assert.ok(/Werte als Tabelle/.test(html.eigene), 'Tabelle nur eingeklappt');
        // die Grenzen haben keine Eingabefelder mehr: Schrift an der Linie, Zahleneingabe erst auf Doppelklick/Enter
        for (const [name, h] of Object.entries({ eigene: html.eigene, leer: html.leer })) {
            assert.ok(!/fk-grenzfeld|fk-grenzwert/.test(h), `${name}: keine Grenzfelder unter dem Bild`);
            assert.ok(!/<input/.test(h), `${name}: kein Eingabefeld, solange nichts geoeffnet ist`);
            assert.strictEqual((h.match(/class="fk-grenzwahl"/g) || []).length, 2, `${name}: beide Grenzwerte lassen sich per Doppelklick oeffnen`);
            assert.ok(/doppelt auf die Zahl klicken/.test(h), `${name}: Hinweis nennt Ziehen, Pfeiltasten und Doppelklick`);
        }
        assert.ok(/Kopieren/.test(html.eigene) && /Einfügen/.test(html.eigene) && /Auf die Vorlage zurücksetzen/.test(html.eigene), 'Werkzeugleiste');
        // "Zuruecksetzen" am Geraet: nur, wenn es etwas Eigenes gibt
        const zurueck = h => (h.match(/<button[^>]*fk-wz-zurueck[^>]*>/) || [''])[0];
        assert.ok(!/disabled/.test(zurueck(html.eigene)) && /disabled/.test(zurueck(html.leer)) && !/disabled/.test(zurueck(html.grenzeEigen)), 'Zuruecksetzen nur mit eigenen Werten');
        // eigene Grenze, Punkte der Vorlage: oben "globale Kennlinie, eigene Grenze" (nicht "eigene Kennlinie"),
        // im Bild nicht mehr "nicht angepasst"
        assert.ok(/Kennlinie \(globale Kennlinie, eigene Grenze\)/.test(html.grenzeEigen) && !/\(eigene Kennlinie\)/.test(html.grenzeEigen) && /Kurve aus der Vorlage \(eigene Grenze\)/.test(html.grenzeEigen) && !/nicht angepasst/.test(html.grenzeEigen), 'eigene Grenze: Etikett im Bild passt zur Klammer');
        // "So entsteht der Wert gerade": am Geraet immer da (fester Platz), an der Vorlage nie
        assert.ok(/class="[^"]*fk-weg[^"]*"[^>]*>.*So entsteht der Wert gerade:.*Kennlinie 87\u00a0% → Raum 1,0\u00a0K zu kalt: \+7 → 95\u00a0%/.test(html.eigene), 'Rechenweg unter dem Bild');
        assert.ok(/So entsteht der Wert gerade:.*Noch kein Wert/.test(html.leer), 'ohne Daten steht die Zeile trotzdem da');
        assert.ok(!/fk-weg/.test(html.werk), 'Vorlage: kein Rechenweg');
        assert.ok(!/fk-jetzt-text/.test(html.eigene + html.leer), 'der alte Satz zur Raumkorrektur ist ersetzt');
        // Geraet ohne eigene Punkte: die Punkte der Vorlage sind direkt ziehbar, kein Hinweisblock, kein Knopf -
        // die Ueberschrift sagt in der Klammer, was gilt
        assert.strictEqual(griffe(html.leer), 4, 'Geraet, leere Liste: Grenzlinien und die zwei Punkte der Vorlage sind ziehbar');
        assert.ok(/Kennlinie \(globale Kennlinie\)/.test(html.leer) && /Vorlage \(nicht angepasst\)/.test(html.leer), 'Geraet leer: Klammer "globale Kennlinie"');
        assert.ok(!/Eigene Kennlinie anlegen|fk-leer"|gilt die Kennlinie der Vorlage/.test(html.leer), 'Geraet leer: kein Hinweis, kein Knopf');
        assert.ok(/Kennlinie \(eigene Kennlinie\)/.test(html.eigene), 'Geraet mit eigenen Punkten: Klammer "eigene Kennlinie"');
        // die Vorlage selbst bleibt, wie sie war: Werksvorgabe blass, Hinweis und Knopf
        assert.strictEqual(griffe(html.werk), 2, 'Vorlage, leere Liste: nur die Grenzlinien sind ziehbar');
        assert.ok(/Es gilt die Werksvorgabe/.test(html.werk) && /Eigene Kennlinie anlegen/.test(html.werk) && !/\(globale Kennlinie\)/.test(html.werk), 'Vorlage leer: Werksvorgabe + Knopf, keine Klammer');
        assert.strictEqual(griffe(html.eingeklappt), 0, 'eingeklappt: nur die Titelzeile');
        assert.ok(/Die Heizkennlinie muss fallen/.test(html.falsch), 'Fehler im Klartext');
        // Jetzt-Linie: an keiner Stelle der Achse laeuft sie durch die Schrift einer Grenzlinie - die Schrift weicht aus
        // (Breite wie im Code geschaetzt: 6,1 px je Zeichen; echte Masse prueft der Pruefstand harnessK/jetzt.mjs)
        const jetztFaelle = Object.keys(html).filter(k => k.startsWith('jetzt_'));
        assert.strictEqual(jetztFaelle.length, 72, 'Jetzt-Linie: 36 Stellen je Richtung');
        let ausgewichen = 0;
        for (const fall of jetztFaelle) {
            const gruppe = (html[fall].match(/<g class="fk-jetzt"[\s\S]*?<\/g>/) || [''])[0];
            const linien = [...gruppe.matchAll(/<line[^>]*x1="([\d.]+)"/g)].map(m => Number(m[1]));
            assert.ok(linien.length >= 1, `${fall}: Jetzt-Linie gezeichnet`);
            for (const m of html[fall].matchAll(/<text class="fk-grenztext"([^>]*)>([^<]*)<\/text>/g)) {
                const x = Number(/ x="([\d.]+)"/.exec(m[1])[1]);
                const breite = [...m[2]].length * 6.1;
                const [von, bis] = /text-anchor="end"/.test(m[1]) ? [x - breite, x] : [x, x + breite];
                ausgewichen += /data-ausgewichen="1"/.test(m[1]) ? 1 : 0;
                assert.ok(linien.length > 1 || linien[0] <= von - 2 || linien[0] >= bis + 2, `${fall}: Jetzt-Linie ${linien[0]} laeuft durch „${m[2]}“ (${von.toFixed(0)}..${bis.toFixed(0)})`);
            }
        }
        assert.ok(ausgewichen >= 8, `Jetzt-Linie: die Schrift weicht aus (${ausgewichen} Faelle)`);
        ok('Rendern Kennlinie: eigene Punkte, leere Liste (Vorlage), eingeklappt und ungueltig; Jetzt-Linie laeuft durch keine Grenzbeschriftung');
        // Temperaturstufen
        assert.strictEqual(griffe(html.stufenEigen), 2, 'eine eingeschaltete Stufe: Ziel und Hoechstleistung ziehbar');
        assert.ok(/Werksvorgabe/.test(html.stufenEigen) && /Temperaturstufe hinzufügen/.test(html.stufenEigen), 'Stufen der Vorlage');
        assert.ok(griffe(html.stufenWerk) >= 6, 'leere Liste: die Werksstufen');
        // Geraet ohne eigene Stufen: die Stufen der Vorlage sind direkt anfassbar - kein Knopf, eine Zeile sagt, was gilt
        const sichtbar = h => (h.match(/visibility:visible"[^>]*>([^<]*)</) || ['', ''])[1];
        assert.ok(/^Diese Anlage benutzt die Stufen der Vorlage/.test(sichtbar(html.stufenGeraet)) && !/Eigene Temperaturstufen anlegen|fk-st-eigene/.test(html.stufenGeraet), `Geraet ohne eigene Stufen: Hinweis statt Knopf (${sichtbar(html.stufenGeraet)})`);
        assert.ok(/data-quelle="vorlage"/.test(html.stufenGeraet) && /value="Wach"/.test(html.stufenGeraet) && !/<input[^>]*disabled/.test(html.stufenGeraet), 'Stufen der Vorlage sind bearbeitbar');
        assert.strictEqual(griffe(html.stufenGeraet), 2, 'Vorlage-Stufe am Geraet: Ziel und Hoechstleistung ziehbar');
        assert.ok(/<button[^>]*fk-wz-zurueck[^>]*disabled/.test(html.stufenGeraet), 'nichts Eigenes: Zuruecksetzen gesperrt');
        assert.ok(/data-quelle="eigen"/.test(html.stufenGeraetEigen) && /^Eigene Stufen dieser Anlage/.test(sichtbar(html.stufenGeraetEigen)) && /Auf die Vorlage zurücksetzen/.test(html.stufenGeraetEigen), 'Geraet mit eigenen Stufen');
        assert.ok(!/<button[^>]*fk-wz-zurueck[^>]*disabled/.test(html.stufenGeraetEigen), 'eigene Stufen: Zuruecksetzen frei');
        ok('Rendern Stufen je Geraet: Vorlage direkt anfassbar, eigen/Vorlage als Text');
        // Zuruecksetzen, waehrend der Plan eigene Stufen benutzt: Rueckfrage im Formular, je Stufe eine Ersatzwahl
        // mit der naechstliegenden Stufe der Vorlage als Vorgabe (Tag 22\u00a0°C -> Komfort, Nacht 18\u00a0°C -> Absenken)
        const frage = (html.stufenRueckfrage.match(/<div class="fk-st-rueckfrage[\s\S]*?fk-st-rueckfrage-nein[\s\S]*?<\/button>/) || [''])[0];
        assert.ok(/role="alertdialog"/.test(frage) && /Der Wochenplan von Test benutzt Stufen, die es in der Vorlage nicht gibt:/.test(frage), 'Rueckfrage nennt die Anlage');
        const wahl = [...frage.matchAll(/data-stufe="([^"]*)"[\s\S]*?<span>([^<]*)<\/span>[\s\S]*?<option value="([^"]*)" selected="">([^<]*)</g)].map(m => m.slice(1));
        assert.deepStrictEqual(wahl, [['nacht', '„Nacht“ ersetzen durch:', 'absenken', 'Absenken'], ['tag', '„Tag“ ersetzen durch:', 'komfort', 'Komfort']], `Ersatzwahl je betroffener Stufe (${JSON.stringify(wahl)})`);
        assert.ok(/fk-st-rueckfrage-ja[^>]*>Zurücksetzen</.test(frage) && /fk-st-rueckfrage-nein[^>]*>Abbrechen</.test(frage) && /erst, wenn du die Einstellungen speicherst/.test(frage), 'Knoepfe Zuruecksetzen/Abbrechen, Hinweis auf das Speichern');
        assert.ok(!/fk-st-rueckfrage/.test(html.stufenOhneRueckfrage) && !/fk-st-rueckfrage/.test(html.stufenGeraetEigen), 'Plan nur mit Stufen der Vorlage: keine Rueckfrage');
        // die Ersatzwahl reist im Formularauszug zum Adapter (zeitplaeneListe) - sonst meldet die Vorschau "Stufe gibt es nicht"
        assert.ok(/stufenErsatz: z\.stufenErsatz/.test(fs.readFileSync(path.join(here, 'src', 'Zeitplaene.tsx'), 'utf8')), 'Zeitplaene schickt stufenErsatz mit');
        ok('Rendern Rueckfrage beim Zuruecksetzen der Stufen: Ersatzwahl je Stufe, Vorgabe naechste Temperatur');
        // Rechenweg: jeder Fall als Satz
        const WEG = {
            warm: 'Kennlinie 52\u00a0% → Raum 1,0\u00a0K zu warm: −7 → 45\u00a0%',
            kalt: 'Kennlinie 52\u00a0% → Raum 1,7\u00a0K zu kalt: +14 → 65\u00a0%',
            imZiel: 'Kennlinie 52\u00a0% → Raum am Ziel (innerhalb ±0,3\u00a0K): ±0 → 50\u00a0%',
            ohneRaum: 'Kennlinie 52\u00a0% → kein Raumwert: keine Korrektur → 50\u00a0%',
            gerundet: 'Kennlinie 72\u00a0% → Raum am Ziel (innerhalb ±0,3\u00a0K): ±0 → gerundet auf 5-%-Schritte: 70\u00a0%',
            aufgerundet: 'Vortag 48\u00a0% + 10 → Raum 1,0\u00a0K zu warm: −7 → aufgerundet auf 5-%-Schritte: 55\u00a0%',
            unten: 'Kennlinie 42\u00a0% → Raum 0,9\u00a0K zu warm: −6 → 40\u00a0% (Untergrenze)',
            oben: 'Kennlinie 100\u00a0% → Raum 1,0\u00a0K zu kalt: +7 → 95\u00a0% (Obergrenze)',
            voll: 'Kennlinie 52\u00a0% → Raum 2,3\u00a0K zu kalt: volle Leistung (ab 2\u00a0K) → 100\u00a0%',
            ueber: 'Kennlinie 52\u00a0% → Raum 1,6\u00a0K zu warm: Überheizschutz (ab 1,5\u00a0K) → 30\u00a0%',
            deckel: 'Kennlinie 86\u00a0% → Raum 1,7\u00a0K zu kalt: +14 → 100\u00a0% → Stufe „Tag“ höchstens 90\u00a0%',
            vortag: 'Vortag 48\u00a0% + 10 → Raum 1,0\u00a0K zu warm: −7 → 55\u00a0%',
            kuehlenWarm: 'Kennlinie 65\u00a0% → Raum 1,0\u00a0K zu warm: +7 → 70\u00a0%',
            andereRichtung: 'Die Anlage heizt gerade nicht – diese Kennlinie ist nicht im Einsatz.',
            probelauf: 'Kennlinie 52\u00a0% → Raum 1,0\u00a0K zu warm: −7 → 45\u00a0% (Probelauf – es wird nichts gesendet)',
            aus: 'Bedarfsregelung ist aus – sie würde so rechnen: Kennlinie 52\u00a0% → Raum 1,0\u00a0K zu warm: −7 → 45\u00a0%',
            rueckfall: 'Kein Außenwert – zur Sicherheit volle Leistung: 100\u00a0%',
            rueckfallVortag: 'Keine Daten von gestern – zur Sicherheit volle Leistung: 100\u00a0%',
            abtauen: 'Abtauen – der Wert bleibt bei 75\u00a0%',
            stufeOhne: 'Stufe „Tag“ läuft ohne Leistungsregelung: 100\u00a0%',
            ruhtAuto: 'Das Faikout-Modul regelt selbst – der Adapter setzt keine Leistungsgrenze.',
            nichtFaehig: 'Diese Anlage übernimmt keine Leistungsgrenze – der Adapter setzt keine.',
            neutral: 'Die Anlage heizt oder kühlt gerade nicht – kein Wert.',
            neutralHeizen: 'Die Anlage heizt gerade nicht – diese Kennlinie ist nicht im Einsatz.',
            wartet: 'Noch kein Wert – die Regelung hat für diese Anlage noch nicht gerechnet.',
            nochNicht: 'Noch kein Wert – die Regelung hat für diese Anlage noch nicht gerechnet.',
            gruppeLaeuft: 'Gruppe „Garten“: 65\u00a0% = Maximum aus Wohnzimmer 65, Büro 45; Gast aus – folgt der Gruppe · eigene Anforderung: Kennlinie 52\u00a0% → Raum 1,0\u00a0K zu warm: −7 → 45\u00a0%',
            gruppeAus: 'Gruppe „Garten“: 65\u00a0% = Maximum aus Wohnzimmer 65, Büro 45; Gast aus – folgt der Gruppe (Probelauf – es wird nichts gesendet)',
            gruppeNichtAktiv: 'Gruppe „Garten“: Bedarfsregelung an Gast aus – die Gruppe regelt erst, wenn sie an allen Innengeräten eingeschaltet ist',
        };
        assert.deepStrictEqual(Object.fromEntries(Object.keys(WEG).map(k => [k, html[`weg_${k}`]])), WEG, 'Rechenweg als Satz');
        assert.strictEqual(Object.keys(html).filter(k => k.startsWith('weg_')).length, Object.keys(WEG).length, 'jeder Fall geprueft');
        assert.ok(/data-art="normal"/.test(html.wegZeile) && /data-art=""/.test(html.wegZeileLeer), 'Art der Zeile am Element');
        // Satz bei der Strategie: Zahlen aus den Einstellungen
        assert.strictEqual(html.satz, 'Die Raumtemperatur korrigiert den Wert: ±10\u00a0% je Kelvin Abweichung vom Ziel (ab 0,3\u00a0K).');
        assert.strictEqual(html.satzEigen, 'Die Raumtemperatur korrigiert den Wert: ±15\u00a0% je Kelvin Abweichung vom Ziel (ab 0,5\u00a0K).');
        assert.strictEqual(html.satzEn, 'The room temperature corrects the value: ±10\u00a0% per kelvin of deviation from the target (from 0.3\u00a0K).');
        assert.strictEqual(html.satzNull, 'Die Raumtemperatur korrigiert den Wert nicht (Korrekturstärke 0).');
        // Raumkorrektur zum Ziehen: zwei Griffe, Zahlen an der Linie, kein Eingabefeld, solange nichts geoeffnet ist
        assert.strictEqual(griffe(html.raumkorrektur), 2, 'Staerke und Totband ziehbar');
        assert.ok(/Stärke 10\u00a0% je K/.test(html.raumkorrektur) && /Totband ±0,3\u00a0K/.test(html.raumkorrektur) && !/<input/.test(html.raumkorrektur), 'Werte als Schrift, Eingabe erst auf Doppelklick');
        assert.ok(/Beispiel: Raum 1\u00a0K zu kalt → \+7 Punkte, 1\u00a0K zu warm → −7 Punkte\./.test(html.raumkorrektur), 'Beispiel mit den Zahlen');
        assert.ok(/<button[^>]*fk-rk-werk[^>]*disabled/.test(html.raumkorrektur) && !/<button[^>]*fk-rk-werk[^>]*disabled/.test(html.raumkorrekturEigen), 'Werksvorgabe nur, wenn etwas abweicht');
        assert.ok(/Stärke 25\u00a0% je K/.test(html.raumkorrekturEigen) && /Totband ±0,5\u00a0K/.test(html.raumkorrekturEigen) && /→ \+13 Punkte/.test(html.raumkorrekturEigen), 'eigene Werte');
        ok('Rendern Rechenweg (alle Faelle), Satz zur Raumkorrektur und ziehbare Raumkorrektur');
        // Feuchte, Erklaerung, Zeitplaene
        assert.strictEqual(griffe(html.feuchte), 4, 'vier ziehbare Feuchte-Grenzen');
        assert.ok(/Wohnzimmer/.test(html.feuchte) && /Abstand 9,4\u00a0K/.test(html.feuchte), 'Live-Werte');
        // je Betriebsart steht da, was geschieht - abhaengig von der gewaehlten Massnahme (wie lib/regel/feuchte.js)
        const art = (h, name) => (h.match(new RegExp(`data-art="${name}"[^>]*>.*?</li>`)) || [''])[0].replace(/<[^>]+>/g, '');
        assert.ok(/Heizen: bewusst kein Eingriff, nur eine Meldung/.test(art(html.feuchte, 'heizen')), 'Heizen: bewusst nichts');
        assert.ok(/Kühlen: schaltet auf Entfeuchten und danach wieder zurück/.test(art(html.feuchte, 'kuehlen')), 'Kuehlen: Entfeuchten');
        assert.ok(/Entfeuchten: läuft schon/.test(art(html.feuchte, 'entfeuchten')), 'Entfeuchten laeuft schon');
        assert.ok(/Anlage aus: nur eine Meldung – der Adapter schaltet die Anlage dafür nicht ein/.test(art(html.feuchte, 'aus')), 'Anlage aus');
        assert.ok(/Kühlen: senkt die Zieltemperatur um 1\u00a0K und stellt sie danach wieder zurück/.test(art(html.feuchteZiel, 'kuehlen')), 'Ziel senken');
        assert.ok(/Entfeuchten: kein Eingriff/.test(art(html.feuchteZiel, 'entfeuchten')) && /bewusst kein Eingriff/.test(art(html.feuchteZiel, 'heizen')), 'Ziel senken wirkt nur beim Kuehlen');
        for (const name of ['heizen', 'kuehlen', 'entfeuchten']) {
            assert.ok(/nur eine Meldung, kein Eingriff/.test(art(html.feuchteMelden, name)), `nur melden: ${name}`);
        }
        assert.ok(/„Faikout-Modul regelt selbst“ gewählt ist/.test(html.feuchte) && /Frostschutz/.test(html.feuchte) && /Feuchteregelung darf eingreifen/.test(html.feuchte), 'Ausnahmen genannt');
        assert.ok(/Reiter „Zeitpläne“/.test(html.erklaerung) && /Reiter „Regelung“/.test(html.erklaerung), 'Erklaerung nennt die Reiter');
        assert.ok(/Werksplan \(nicht angepasst\)/.test(html.zeitplaeneAus) && /Vorlage bearbeiten/.test(html.zeitplaeneAus), 'Vorlage als eigene Zeile');
        assert.ok(/Die Instanz läuft nicht/.test(html.zeitplaeneAus), 'gestoppte Instanz wird erklaert');
        ok('Rendern Stufen, Feuchte, Erklaerung und Zeitplaene');
        // Reiter Effizienz: Stand aus der echten Laufzeit (lib/effizienz) ueber einer Attrappe
        const eff = await mod.renderEffizienz();
        const text = h => h.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const karte = (h, id) => (h.split(`data-geraet="${id}"`)[1] || '').split('data-geraet="')[0];
        const truhe = text(karte(eff.effizienz, 'Truhe'));
        assert.ok(/Wärme = Luftstrom × Erwärmung der Luft/.test(eff.effizienz) && /COP = Wärme ÷ Strom/.test(eff.effizienz), 'Erklaerbild mit beiden Formeln');
        assert.ok(/COP 3,\d · 1,\d\d kW · geschätzt ±\d\d %/.test(truhe), `Kopfzeile: COP, Leistung, Guete mit Unsicherheit (${truhe.slice(0, 120)})`);
        assert.ok(/Wärmeleistung 1,\d\d kW/.test(truhe) && /COP heute 3,\d/.test(truhe) && /Wärme heute \d,\d kWh/.test(truhe), 'Live-Kacheln');
        assert.ok(/Luftstrom 510 m³\/h \(Stufe Mittel-hoch\) · Austritt etwa 3\d,\d °C/.test(truhe), 'Zeile Luftstrom/Austritt');
        assert.ok(/Daikin Perfera FVXM-A FVXM35A/.test(truhe) && /Truhengerät · Kühlen 3,4 kW · Heizen 4,5 kW · SEER 8,11 · SCOP 4,63/.test(truhe), 'Modell mit Kennwerten');
        assert.ok(/Herstellertabelle/.test(truhe) && /Leistungstabelle/.test(truhe) && /im Original geprüft/.test(truhe), 'Quelle und Pruefstand');
        assert.ok(/daikin-ce\.com\/en_us\/products\/product\.table\.html\/FVXM-A\.html/.test(karte(eff.effizienz, 'Truhe')), 'Verweis auf die Herstellertabelle');
        assert.strictEqual((karte(eff.effizienz, 'Truhe').match(/role="slider"/g) || []).length, 6, 'sechs ziehbare Stufen');
        assert.ok(/\(aus dem Datenblatt\)/.test(truhe) && /Balken ziehen, Pfeiltasten nutzen oder doppelt auf die Zahl klicken/.test(truhe), 'Kennlinie: Herkunft und Bedienhinweis');
        assert.ok(/<button[^>]*data-aktion="luftZurueck"[^>]*disabled/.test(karte(eff.effizienz, 'Truhe')), 'nichts Eigenes: Zuruecksetzen gesperrt');
        assert.ok(/Es gilt: Schätzung aus dem Datenblatt, ε ±25 %/.test(truhe), 'ε: was gilt');
        assert.ok(/Kalibrieren \(genauer mit Austrittssensor\)/.test(truhe) && /1 · Sensor wählen/.test(truhe) && /wirkt sofort – ohne „Speichern“/.test(truhe), 'Assistent Schritt 1');
        assert.ok(!/Wärme kostet heute/.test(eff.effizienz) && /Wärme kostet heute 0,\d\d\d € je kWh/.test(text(eff.effizienzPreis)), 'Kosten nur mit Preis');
        // ohne Modell: generisch, deutlich gekennzeichnet
        const wand = text(karte(eff.effizienz, 'Wand'));
        assert.ok(/Modell wählen/.test(wand) && /wartet auf die ersten Werte/.test(wand) && /generischen Werten und größerer Unsicherheit/.test(wand) && /\(generische Werte\)/.test(wand), 'ohne Modell');
        // IR-Geraet
        const ir = text(karte(eff.effizienz, 'IR'));
        assert.ok(/nicht verfügbar/.test(ir) && /Diese Anlage meldet achome, liquid nicht/.test(ir) && !/Kalibrieren/.test(ir) && !/role="slider"/.test(karte(eff.effizienz, 'IR')), 'IR: nicht verfuegbar, keine Einstellungen');
        // laufende Messung
        const mess = text(karte(eff.effizienzMessung, 'Truhe'));
        assert.ok(/Messung läuft: \d\d Punkte/.test(mess) && /Stufe Mittel-hoch: \d\d Messpunkte, ok/.test(mess) && /Stufe Hoch: 0 Messpunkte, zu wenig/.test(mess), `Abdeckung je Stufe (${mess.slice(mess.indexOf('Messpunkte je'), mess.indexOf('Messpunkte je') + 200)})`);
        assert.ok(/Als Nächstes: Stufe „(Mittel|Hoch|Niedrig)“ etwa 40 Minuten laufen lassen/.test(mess) && /Messung beenden/.test(mess) && /Sensor meldet 35,2 °C/.test(mess), 'Empfehlung, Sensorwert, Beenden');
        assert.ok(/Heizen: ε je Stufe, Restfehler ±\d+ %/.test(mess), 'vorlaeufiges Ergebnis');
        assert.ok(/Werte werden geladen/.test(eff.effizienzLaedt) && /Der Adapter läuft nicht/.test(eff.effizienzAus), 'Laden und gestoppte Instanz');
        assert.ok(/Heat output/.test(eff.effizienzEn) && /estimated ±\d\d %/.test(text(eff.effizienzEn)) && !/Wärme/.test(text(eff.effizienzEn)), 'Englisch ohne deutsche Reste');
        const z = JSON.parse(eff.zeilen);
        assert.deepStrictEqual(z.eigen, [{ geraet: 'Truhe', modell: 'FVXM35A', luftstromHeizen: { H: 10.5 } }]);
        assert.deepStrictEqual(z.neu, [{ geraet: 'Truhe', modell: 'FVXM35A' }, { geraet: 'Wand', modell: 'FTXM35R' }]);
        assert.deepStrictEqual(z.leer, [], 'eine Zeile ohne Inhalt verschwindet aus den Einstellungen');
        ok('Rendern Effizienz: Erklaerbild, Karten (geschaetzt, ohne Modell, nicht verfuegbar), Kennlinie, Assistent, Messung');
        // Solarueberschuss: Marken je Bild, Schalter, Kacheln, Tage, gedimmt bei aus
        assert.ok(
            /Solarüberschuss/.test(html.ueKopf) && /Solarstrom, den der volle Akku/.test(html.ueKopf),
            'Kopf mit Schalter und Satz',
        );
        assert.ok(
            /role="img"/.test(html.ueKopf) &&
                /Start, wenn ① \+ ② erfüllt und der Zeitplan es erlaubt → ③/.test(html.ueKopf) &&
                /Raum &amp; Zeitplan/.test(html.ueKopf),
            'Schema mit Satz',
        );
        assert.ok(/class="off"/.test(html.ueKopfAus) && !/class="off"/.test(html.ueKopf), 'aus: Schema gedimmt');
        assert.strictEqual(griffe(html.uePv), 4, 'PV: Ein ab, Aus unter und zwei Haltezeiten');
        assert.ok(/Ein ab 300\u00a0W/.test(html.uePv) && /für 10\u00a0min/.test(html.uePv), 'PV beschriftet');
        assert.strictEqual(griffe(html.ueSoc), 4, 'Ladestand: vier Marken');
        assert.strictEqual(griffe(html.ueRaum), 6, 'Raum: sechs Marken');
        assert.strictEqual(griffe(html.ueRaumAussen), 8, 'Raum außerhalb des Zeitplans: zwei Marken mehr');
        assert.strictEqual((html.ueRaum.match(/role="radio"/g) || []).length, 3, 'drei Kacheln');
        assert.ok(/aria-checked="true"[^>]*data-tile="zusatz"/.test(html.ueRaum), 'Vorgabe: Sollwert verschieben');
        assert.ok(
            !/data-sw="BeiPlanAus"/.test(html.ueRaum) && /data-sw="BeiPlanAus"/.test(html.ueRaumAussen),
            '„Auch außerhalb" nur, wo es wirkt (nicht bei Sollwert verschieben)',
        );
        assert.ok(
            /Ladestand/.test(html.ueQuelleKopf) && /Pflicht/.test(html.ueQuelleKopf),
            'Datenquelle: Name und Pflicht',
        );
        assert.ok(
            /Gibt den Start frei \(≥ 95\u00a0%\)/.test(html.ueQuelleInfo) &&
                /älter als 600\u00a0s/.test(html.ueQuelleInfo),
            'Datenquelle: Zweck mit den Schwellen',
        );
        assert.ok(
            !/opacity:0\.35/.test(html.ueQuelleInfo.replace(/\s/g, '')) &&
                !/pointer-events:none/.test(html.ueQuelleInfo),
            'Datenquellen bei ausgeschaltetem Modus bedienbar',
        );
        assert.ok(/nicht belegt/.test(html.ueQuelleLeer), 'leere Datenquelle sagt es');
        assert.ok(
            /data-sw="AusgangSteuern"/.test(html.ueQuellgruppe) && !/pointer-events:none/.test(html.ueQuellgruppe),
            'Ausgang-Schalter auch bei aus bedienbar',
        );
        assert.ok(/Raumtemperatur/.test(html.ueGeraete) && /Instanz läuft/.test(html.ueGeraete), 'Geräte ohne Instanz');
        assert.ok(/Gerade jetzt/.test(html.ueJetzt), 'Gerade jetzt');
        assert.ok(/>aus</.test(html.ueRegler), 'Ohne PV-Schwelle: 0 = aus');
        assert.strictEqual((html.ueTage.match(/aria-pressed="true"/g) || []).length, 2, 'Tage Mo und Mi gewählt');
        assert.ok(/Nicht gleichzeitig mit einem anderen Regler/.test(html.ueWarnung), 'Warnung beim Ausgang');
        assert.ok(/Solar surplus/.test(html.ueEnglisch) && /Starts when/.test(html.ueEnglisch), 'englisch');
        ok('Rendern Solarueberschuss: Schema, Bilder mit Marken, Kacheln, Tage, Warnung, gedimmt, englisch');
        const felder = h => (h.match(/type="password"/g) || []).length;
        assert.strictEqual(html.pwLeer, '', 'ohne geschuetzte Module und ohne Passwoerter: nichts');
        assert.ok(felder(html.pwEins) === 1 && /Büro/.test(html.pwEins) && /unverschlüsselt/.test(html.pwEins), 'ein Feld');
        assert.strictEqual(felder(html.pwZwei), 4, 'gemeinsames Feld, je Modul eines, das zweite Passwort eigens');
        assert.ok(/Name noch nicht lesbar/.test(html.pwZwei) && /Wird geprüft/.test(html.pwZwei), 'laufende Pruefung');
        assert.ok(/✓ Das Passwort stimmt. Jetzt oben/.test(html.pwFertig), 'naechster Schritt nach dem Erfolg');
        assert.ok(/Hinterlegte/.test(html.pwListe) && /Entfernen/.test(html.pwListe), 'Liste mit Entfernen');
        assert.ok(!/Geheim/.test(html.pwListe), 'das Passwort steht nie im Bild');
        const { eintragen, geschuetzte, listeLesen } = mod.modulpasswort;
        const b = { id: 'A1B2C3D4E5F6', name: 'Büro' };
        const eins = eintragen([], { ...b, felder: ['web', 'einst'] }, { pass: 'x', einst: '' });
        assert.deepStrictEqual(eins, [{ ...b, web: 'x', einst: 'x' }], 'ein Passwort fuer beides');
        const zwei = eintragen(eins, { ...b, felder: ['web', 'einst'] }, { pass: '', einst: 'y' });
        assert.deepStrictEqual(zwei, [{ ...b, web: 'x', einst: 'y' }], 'nur das zweite neu');
        assert.strictEqual(eintragen(zwei, { ...b, felder: ['einst'] }, { pass: 'z', einst: '' })[0].web, '', 'entfallenes weg');
        assert.deepStrictEqual(listeLesen('kaputt'), [], 'unlesbarer Wert');
        assert.strictEqual(geschuetzte([{ ip: 'a', schutz: 'web' }, { ip: 'b' }]).length, 1, 'nur geschuetzte Zeilen');
        assert.strictEqual(geschuetzte('{"ip":"a","schutz":"einst"}').length, 1, 'JSON-Text');
        assert.strictEqual(geschuetzte('').length, 0, 'leer');
        ok('Rendern Modulpasswort: Felder, zweites Passwort, Ergebnis, Liste ohne Passwort, Eintragen');
    } finally {
        await GlobalRegistrator.unregister();
        await server.close();
    }
}
console.log(`${checks} Pruefungen bestanden`);
