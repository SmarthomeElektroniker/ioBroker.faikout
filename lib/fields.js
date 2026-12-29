'use strict';

/** Die elf Sprachen, die ioBroker fuer Objektnamen erwartet. */
const SPRACHEN = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];

/*
 * Feldkunde der faikout-Module.
 *
 * Grundlage sind die Makrolisten des Originals (ESP/main/acfields.m, accontrols.m,
 * acextras.m) und die Funktion revk_state_extra() in Faikout.c. Wichtig: Ein Modul sendet
 * ein Feld nur, wenn es die angeschlossene Klimaanlage tatsaechlich kann
 * (`daikin.status_known & CONTROL_<name>`), zusaetzlich blenden die no*-Einstellungen aus.
 * Es gibt deshalb KEINE feste Feldliste je Geraet - der Adapter legt an, was ankommt, und
 * benutzt diese Tabelle nur, um bekannten Feldern Rolle, Einheit und Schreibbarkeit zu geben.
 * Unbekannte Felder landen ueber ableiten() trotzdem im Objektbaum.
 *
 * Als Grundlage dient das `state/<Name>`-Topic, nicht `Faikout/<Name>`: Ersteres liefert
 * Klartext (mode "cool", fan "medium") und passt damit zu den Kommandotopics; letzteres das
 * native Format mit Kuerzeln (mode "C", fan "3") und Energie als Whoutside/Whheating.
 */

/** Betriebsarten, wie sie state/ meldet und command/<Name>/mode entgegennimmt. */
const MODES = ['off', 'heat_cool', 'cool', 'heat', 'dry', 'fan_only'];

/** Taetigkeit der Anlage, Reihenfolge wie hvac_action[] in Faikout.c. */
const HVAC_ACTIONS = ['off', 'preheating', 'heating', 'cooling', 'drying', 'fan', 'idle', 'defrosting'];

/** Luefterstufen in der Reihenfolge der Originaloberflaeche. */
const FAN_MODES = ['auto', 'night', 'low', 'lowMedium', 'medium', 'mediumHigh', 'high'];

function liste(werte) {
    const s = {};
    for (const w of werte) {
        s[w] = w;
    }
    return s;
}

/**
 * Bekannte Felder. `w: true` heisst: es gibt ein Kommandotopic command/<Name>/<Feld>.
 * `kanal` sortiert den Datenpunkt in den Objektbaum ein.
 */
const FELDER = {
    // ---------------------------------------------------------------- Steuerung
    power: { kanal: 'control', type: 'boolean', role: 'switch.power', w: true, name: { en: 'Power', de: 'Ein/Aus' } },
    mode: {
        kanal: 'control',
        type: 'string',
        role: 'state',
        w: true,
        states: liste(MODES),
        name: { en: 'Operating mode', de: 'Betriebsart' },
    },
    // Betriebsart OHNE "off": bei laufender Anlage dieselbe wie `mode`, bei ausgeschalteter die
    // zuletzt eingestellte. state/<Name> meldet dann nur "off"; die eingestellte Betriebsart
    // steht im nativen state/<Name>/status (mode "H", "C" ...), sonst bleibt der letzte Wert.
    // Geschrieben wird auf command/<Name>/mode - das schaltet die Anlage zugleich ein.
    selectedMode: {
        kanal: 'control',
        type: 'string',
        role: 'state',
        w: true,
        cmd: 'mode',
        states: liste(MODES.filter(m => m !== 'off')),
        name: { en: 'Selected operating mode', de: 'Gewählte Betriebsart' },
    },
    // ACHTUNG, Asymmetrie: Gelesen wird der Sollwert als `target`, geschrieben aber auf
    // command/<Name>/temp. Belegt durch die HA-Discovery des Geraets selbst
    // (temp_stat_tpl = {{value_json.target}}, temp_cmd_t = ~/temp) und durch die Anlage im
    // Wohnzimmer: temp 23 bei target 18 - 23 war die Raumtemperatur, 18 der Sollwert.
    target: {
        kanal: 'control',
        type: 'number',
        role: 'level.temperature',
        unit: '°C',
        w: true,
        cmd: 'temp',
        min: 16,
        max: 29,
        name: { en: 'Target temperature', de: 'Solltemperatur' },
    },
    fan: {
        kanal: 'control',
        type: 'string',
        role: 'state',
        w: true,
        states: liste(FAN_MODES),
        name: { en: 'Fan speed', de: 'Lüfterstufe' },
    },
    // ACHTUNG: `swing` kennt sieben Werte, nicht nur off/on. Die HA-Discovery meldet zwar nur
    // off|on, das Geraet selbst sendet aber H, V, H+V (beide Achsen), C (Komfortbetrieb) und
    // H+C (waagerecht schwenken plus Komfort, ab der Firmware mit SWING_HCOMFORT) -
    // siehe SWING_* in Faikout.c. Komfort ist eine Betriebsart der senkrechten Lamellen;
    // aeltere Firmware meldet waehrend Komfort immer C, auch wenn waagerecht geschwenkt wird. Am Wohnzimmer-Geraet stand live "V"; mit einer Liste aus
    // nur off/on waere das im VIS ein unbekannter Zustand gewesen.
    swing: {
        kanal: 'control',
        type: 'string',
        role: 'state',
        w: true,
        states: {
            off: 'off',
            on: 'on',
            V: 'vertical',
            H: 'horizontal',
            'H+V': 'both',
            C: 'comfort',
            'H+C': 'horizontalComfort',
        },
        name: { en: 'Swing', de: 'Luftverteilung' },
    },
    swingv: {
        kanal: 'control',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: { en: 'Swing vertical', de: 'Lamellen senkrecht' },
    },
    swingh: {
        kanal: 'control',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: { en: 'Swing horizontal', de: 'Lamellen waagerecht' },
    },
    preset: {
        kanal: 'control',
        type: 'string',
        role: 'state',
        w: true,
        states: liste(['home', 'eco', 'boost']),
        name: { en: 'Preset', de: 'Voreinstellung' },
    },
    // Kein `states`: Das Geraet fuehrt demand als Schieber 30..100 in 5er-Schritten
    // (addslider(NULL, "Demand", "demand", 30, 100, "5") in Faikout.c). Eine Zustandsliste
    // machte daraus eine Auswahlliste - und weil ihre Texte "30 %" lauteten, haengte ioBroker
    // die Einheit ein zweites Mal an ("100 % %"). `step` sagt dasselbe ohne beide Nachteile.
    demand: {
        kanal: 'control',
        type: 'number',
        role: 'level',
        unit: '%',
        w: true,
        min: 30,
        max: 100,
        step: 5,
        name: { en: 'Demand control', de: 'Leistungsbegrenzung' },
    },
    econo: {
        kanal: 'control',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: { en: 'Econo mode', de: 'Sparbetrieb' },
    },
    powerful: { kanal: 'control', type: 'boolean', role: 'switch', w: true, name: { en: 'Powerful', de: 'Turbo' } },
    comfort: {
        kanal: 'control',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: { en: 'Comfort mode', de: 'Komfortbetrieb' },
    },
    streamer: {
        kanal: 'control',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: { en: 'Streamer', de: 'Luftreinigung' },
    },
    sensor: {
        kanal: 'control',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: { en: 'Sensor mode', de: 'Anwesenheitssensor' },
    },
    led: { kanal: 'control', type: 'boolean', role: 'switch', w: true, name: { en: 'LED', de: 'Anzeige-LED' } },
    quiet: {
        kanal: 'control',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: { en: 'Quiet outdoor', de: 'Leiser Außenbetrieb' },
    },
    humidify: {
        kanal: 'control',
        type: 'string',
        role: 'state',
        w: true,
        name: { en: 'Humidify', de: 'Befeuchtung' },
    },

    // ---------------------------------------------------------------- Messwerte
    // Zwei Raumtemperaturen, die man nicht verwechseln darf:
    //   `temp`   = der Wert, mit dem das Modul REGELT. Reihenfolge im Quellcode
    //              (revk_state_extra): env (externer Referenzsensor), sonst home (Sensor der
    //              Anlage), sonst inlet (Ansaugtemperatur). Ohne externen Sensor ist er
    //              deckungsgleich mit achome - sobald einer eingebunden ist, laufen sie
    //              auseinander.
    //   `achome` = IMMER der Sensor in der Klimaanlage selbst, ohne Ersatz.
    temp: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: {
            en: 'Room temperature (external sensor if present)',
            de: 'Raumtemperatur (externer Sensor falls vorhanden)',
        },
    },
    achome: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: {
            en: "Room temperature (unit's own sensor)",
            de: 'Raumtemperatur (Sensor in der Klimaanlage)',
        },
    },
    inlet: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: { en: 'Inlet temperature', de: 'Ansaugtemperatur' },
    },
    outside: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: { en: 'Outside temperature', de: 'Außentemperatur' },
    },
    liquid: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: { en: 'Refrigerant temperature', de: 'Kältemitteltemperatur' },
    },
    env: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: { en: 'External reference temperature', de: 'Externe Referenztemperatur' },
    },
    hum: {
        kanal: 'status',
        type: 'number',
        role: 'value.humidity',
        unit: '%',
        name: { en: 'Indoor humidity', de: 'Luftfeuchte innen' },
    },
    // Der Sollwert, wie ihn die Anlage selbst fuehrt. Deckt sich normalerweise mit `target`;
    // im Faikout-Automatikbetrieb weicht er ab, weil dann ein Regelziel vorgegeben wird.
    actarget: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: { en: 'Unit setpoint', de: 'Sollwert der Anlage' },
    },
    // EINHEIT JE MODUL VERSCHIEDEN: Ab Werk sendet das Modul `comp` in Hz und `fanfreq` in Hz
    // (fanrpm / 60, eine Nachkommastelle). Erst die Moduleinstellungen ha.comprpm bzw. ha.fanrpm
    // schalten auf rpm um (revk_state_extra in Faikout.c). `unit` ist deshalb nur der
    // Werksstand; die tatsaechliche Einheit liest der Adapter aus der HA-Discovery des Moduls
    // (homeassistant/sensor/<id>comp/config, Feld unit_of_meas) - siehe haSensorAuswerten().
    comp: {
        kanal: 'status',
        type: 'number',
        role: 'value',
        unit: 'Hz',
        einheiten: ['Hz', 'rpm'],
        name: { en: 'Compressor speed', de: 'Verdichterdrehzahl' },
    },
    // Neuer Name desselben Werts (Issue #26): neuere Modul-Firmware sendet in state/<Name> `compfreq`
    // statt `comp` - ab Werk ebenfalls in Hz, mit ha.comprpm in 1/min. `status.comp` fuehrt der Adapter
    // daraus weiter (drehzahlenUmrechnen(), main.js).
    compfreq: {
        kanal: 'status',
        type: 'number',
        role: 'value',
        unit: 'Hz',
        einheiten: ['Hz', 'rpm'],
        name: { en: 'Compressor speed (as reported)', de: 'Verdichterdrehzahl (wie gemeldet)' },
    },
    fanfreq: {
        kanal: 'status',
        type: 'number',
        role: 'value',
        unit: 'Hz',
        einheiten: ['Hz', 'rpm'],
        name: { en: 'Fan speed', de: 'Lüfterdrehzahl' },
    },
    fanrpm: {
        kanal: 'status',
        type: 'number',
        role: 'value',
        unit: 'rpm',
        name: { en: 'Fan speed', de: 'Lüfterdrehzahl' },
    },
    anglev: {
        kanal: 'status',
        type: 'number',
        role: 'value',
        unit: '°',
        name: { en: 'Louvre angle', de: 'Lamellenwinkel' },
    },
    consumption: {
        kanal: 'status',
        type: 'number',
        role: 'value.power',
        unit: 'W',
        name: { en: 'Power consumption', de: 'Momentanleistung' },
    },
    // Das Geraet zaehlt in Wh; der Adapter rechnet in kWh um (siehe umrechnen()).
    // energy ist laut Faikout-Firmware der Zaehler des AUSSENGERAETS (S21 "M"), energyheat/energycool
    // zaehlen je Innengeraet (S21 "U"). Bei Multisplit melden alle Module denselben energy-Wert.
    energy: {
        kanal: 'status',
        type: 'number',
        role: 'value.energy',
        unit: 'kWh',
        wh: true,
        name: {
            en: 'Lifetime energy outdoor unit (module meter)',
            de: 'Energie gesamt Außengerät (Zähler des Moduls)',
        },
    },
    energyheat: {
        kanal: 'status',
        type: 'number',
        role: 'value.energy',
        unit: 'kWh',
        wh: true,
        name: { en: 'Lifetime heating energy', de: 'Energie Heizen' },
    },
    energycool: {
        kanal: 'status',
        type: 'number',
        role: 'value.energy',
        unit: 'kWh',
        wh: true,
        name: { en: 'Lifetime cooling energy', de: 'Energie Kühlen' },
    },
    heat: { kanal: 'status', type: 'boolean', role: 'indicator', name: { en: 'Heating', de: 'Heizt' } },
    slave: {
        kanal: 'status',
        type: 'boolean',
        role: 'indicator',
        name: { en: 'Controlled by other unit', de: 'Von anderer Einheit gesteuert' },
    },
    antifreeze: {
        kanal: 'status',
        type: 'boolean',
        role: 'indicator',
        name: { en: 'Anti-freeze active', de: 'Frostschutz aktiv' },
    },
    flap: { kanal: 'status', type: 'boolean', role: 'indicator', name: { en: 'Flap', de: 'Klappe' } },
    control: {
        kanal: 'status',
        type: 'boolean',
        role: 'indicator',
        name: { en: 'Automatic control', de: 'Automatiksteuerung' },
    },
    model: { kanal: 'status', type: 'string', role: 'info.name', name: { en: 'Model', de: 'Modell' } },
    protocol: { kanal: 'status', type: 'string', role: 'text', name: { en: 'Protocol', de: 'Protokoll' } },
    // Was die Anlage gerade tut (hvac_action in Faikout.c). Nur mit no.hvacaction = aus, das ab
    // Werk an ist - deshalb fehlt der Punkt bei den meisten Modulen.
    action: {
        kanal: 'status',
        type: 'string',
        role: 'state',
        states: liste(HVAC_ACTIONS),
        name: { en: 'Current action', de: 'Aktuelle Tätigkeit' },
    },
    // Nur gesetzt, wenn das Modul im Prueflauf ohne Klimaanlage arbeitet (Rx/Tx gebrueckt).
    loopback: {
        kanal: 'status',
        type: 'boolean',
        role: 'indicator',
        name: { en: 'Loopback test mode', de: 'Prüfmodus ohne Anlage' },
    },
    // Externer BLE-Fuehler (Einstellung ble.enable und auto.b); kommt nur, solange er verbunden ist.
    bletemp: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: { en: 'BLE sensor temperature', de: 'Temperatur BLE-Sensor' },
    },
    blehum: {
        kanal: 'status',
        type: 'number',
        role: 'value.humidity',
        unit: '%',
        name: { en: 'BLE sensor humidity', de: 'Luftfeuchte BLE-Sensor' },
    },
    blebat: {
        kanal: 'status',
        type: 'number',
        role: 'value.battery',
        unit: '%',
        name: { en: 'BLE sensor battery', de: 'Batterie BLE-Sensor' },
    },

    // ---------------------------------------------------------------- Faikout-Automatik
    // Eine eigene Schaltautomatik IM MODUL, unabhaengig von der Klimaanlage. `autoe` ist der
    // Hauptschalter dafuer; er erlaubt zweierlei: Ein-/Ausschalten zu festen Uhrzeiten
    // (auto1/auto0) und Ein-/Ausschalten nach Temperatur (autop mit autot ± autor).
    //
    // ACHTUNG, Bedeutungswechsel: Sind `autoe` UND `autor` gesetzt (autor > 0), regelt das
    // Modul selbst. Dann meldet `target` nicht mehr den Sollwert der Anlage, sondern das
    // Regelziel des Moduls (autot) - und ein Schreibbefehl auf command/<Name>/temp setzt
    // ebenfalls autot statt des Anlagen-Sollwerts (siehe Faikout.c, Zeilen 1679 und 3197).
    // Solange autor = 0 ist, verhaelt sich alles wie gewohnt.
    autoe: {
        kanal: 'status',
        type: 'boolean',
        role: 'switch',
        w: true,
        name: {
            en: 'Faikout automation (timed and temperature switching)',
            de: 'Faikout-Automatik (Zeit- und Temperaturschaltung)',
        },
    },
    autop: {
        kanal: 'status',
        type: 'boolean',
        role: 'indicator',
        name: {
            en: 'Automation: switch by temperature',
            de: 'Automatik: Schalten nach Temperatur',
        },
    },
    autor: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: {
            en: 'Automation: tolerance around target (0 = module does not control)',
            de: 'Automatik: Toleranz um das Ziel (0 = Modul regelt nicht)',
        },
    },
    autot: {
        kanal: 'status',
        type: 'number',
        role: 'value.temperature',
        unit: '°C',
        name: { en: 'Automation: target temperature', de: 'Automatik: Zieltemperatur' },
    },
    auto0: {
        kanal: 'status',
        type: 'string',
        role: 'text',
        name: { en: 'Automation: switch-off time (HHMM)', de: 'Automatik: Ausschaltzeit (HHMM)' },
    },
    auto1: {
        kanal: 'status',
        type: 'string',
        role: 'text',
        name: { en: 'Automation: switch-on time (HHMM)', de: 'Automatik: Einschaltzeit (HHMM)' },
    },

    // ---------------------------------------------------------------- Geraetediagnose
    online: {
        kanal: 'info',
        type: 'boolean',
        role: 'indicator.reachable',
        unerreichbar: 'acUnreachable',
        name: { en: 'Air conditioner online', de: 'Klimaanlage erreichbar' },
    },
    // Begleiter von `online` fuer den Type-Detector (Issue #23): !(up && online), siehe UNERREICHBAR
    acUnreachable: {
        kanal: 'info',
        type: 'boolean',
        role: 'indicator.maintenance.unreach',
        umkehrVon: 'online',
        name: { en: 'Module or air conditioner not reachable', de: 'Modul oder Klimaanlage nicht erreichbar' },
    },
    ipv4: { kanal: 'info', type: 'string', role: 'info.ip', name: { en: 'IP address', de: 'IP-Adresse' } },
    rssi: {
        kanal: 'info',
        type: 'number',
        role: 'value.rssi',
        unit: 'dBm',
        name: { en: 'WiFi signal', de: 'WLAN-Signal' },
    },
    ssid: { kanal: 'info', type: 'string', role: 'info.name', name: { en: 'WiFi network', de: 'WLAN-Netz' } },
    bssid: { kanal: 'info', type: 'string', role: 'info.address', name: { en: 'WiFi BSSID', de: 'WLAN-BSSID' } },
    chan: { kanal: 'info', type: 'number', role: 'value', name: { en: 'WiFi channel', de: 'WLAN-Kanal' } },
    uptime: { kanal: 'info', type: 'number', role: 'value', unit: 's', name: { en: 'Uptime', de: 'Laufzeit' } },
    'mqtt-up': {
        kanal: 'info',
        type: 'number',
        role: 'value',
        unit: 's',
        id: 'mqttUp',
        name: { en: 'MQTT uptime', de: 'MQTT-Laufzeit' },
    },
    version: {
        kanal: 'info',
        type: 'string',
        role: 'info.firmware',
        name: { en: 'Firmware version', de: 'Firmware-Version' },
    },
    build: { kanal: 'info', type: 'string', role: 'text', name: { en: 'Firmware build', de: 'Firmware-Stand' } },
    'build-suffix': {
        kanal: 'info',
        type: 'string',
        role: 'text',
        id: 'buildSuffix',
        name: { en: 'Hardware variant', de: 'Hardware-Variante' },
    },
    app: { kanal: 'info', type: 'string', role: 'info.name', name: { en: 'Application', de: 'Anwendung' } },
    id: { kanal: 'info', type: 'string', role: 'info.mac', name: { en: 'Device ID', de: 'Geräte-ID' } },
    mem: {
        kanal: 'info',
        type: 'number',
        role: 'value',
        unit: 'B',
        name: { en: 'Free memory', de: 'Freier Speicher' },
    },
    spi: {
        kanal: 'info',
        type: 'number',
        role: 'value',
        unit: 'B',
        name: { en: 'Free SPI RAM', de: 'Freier SPI-Speicher' },
    },
    flash: { kanal: 'info', type: 'number', role: 'value', unit: 'B', name: { en: 'Flash size', de: 'Flash-Größe' } },
    rst: { kanal: 'info', type: 'number', role: 'value', name: { en: 'Reset reason', de: 'Neustartgrund' } },
    // Die folgenden kommen aus der Statusmeldung der RevK-Bibliothek (revk.c), nicht aus Faikout.c.
    dma: {
        kanal: 'info',
        type: 'number',
        role: 'value',
        unit: 'B',
        name: { en: 'Free DMA memory', de: 'Freier DMA-Speicher' },
    },
    // Nur waehrend eines angekuendigten Neustarts (z. B. nach einem Update): Sekunden bis dahin,
    // dazu kommt `reason` mit dem Grund.
    restart: {
        kanal: 'info',
        type: 'number',
        role: 'value',
        unit: 's',
        name: { en: 'Restart in', de: 'Neustart in' },
    },
    ipv6: { kanal: 'info', type: 'string', role: 'info.ip', name: { en: 'IPv6 address', de: 'IPv6-Adresse' } },
    secureboot: {
        kanal: 'info',
        type: 'boolean',
        role: 'indicator',
        name: { en: 'Secure boot', de: 'Sicherer Start' },
    },
    nvsecryption: {
        kanal: 'info',
        type: 'boolean',
        role: 'indicator',
        name: { en: 'Settings memory encrypted', de: 'Einstellungsspeicher verschlüsselt' },
    },
    // Kommt mit der "Last Will"-Nachricht, wenn die Verbindung des Moduls abreisst (Wert "LWT"),
    // und vor einem angekuendigten Neustart zusammen mit `restart` (dann der Neustartgrund).
    reason: {
        kanal: 'status',
        type: 'string',
        role: 'text',
        name: { en: 'Disconnect or restart reason', de: 'Grund der Trennung oder des Neustarts' },
    },
    up: {
        kanal: 'info',
        type: 'boolean',
        role: 'indicator.reachable',
        unerreichbar: 'unreachable',
        name: { en: 'Module online', de: 'Modul erreichbar' },
    },
    // Umkehrung von `up` fuer den Type-Detector (Issue #23, siehe UNERREICHBAR)
    unreachable: {
        kanal: 'info',
        type: 'boolean',
        role: 'indicator.maintenance.unreach',
        umkehrVon: 'up',
        name: { en: 'Module not reachable', de: 'Modul nicht erreichbar' },
    },
    ts: { kanal: 'info', type: 'string', role: 'date', name: { en: 'Last message', de: 'Letzte Meldung' } },
    // KEIN Feld der Statusmeldung: Der Adapter bildet diesen Datenpunkt selbst aus der Meldung
    // error/<Name>/failed-set (siehe abgelehntAuswerten()). Inhalt als JSON:
    // {"time":"<ISO-Zeit>","settings":{"demand":90}} - Feld, verlangter Wert und Zeitpunkt.
    'failed-set': {
        kanal: 'info',
        type: 'string',
        role: 'json',
        id: 'failedSet',
        name: {
            en: 'Last setting rejected by the air conditioner',
            de: 'Zuletzt von der Klimaanlage abgelehnte Einstellung',
        },
    },
};

/*
 * ZAHL-ZWILLINGE der Text-Steuerfelder (Forum 85668, FernetMenta 13.11.2026).
 *
 * Das Modul spricht Text: state/<Name> meldet mode "cool", command/<Name>/mode nimmt "cool".
 * Die Text-Datenpunkte bleiben deshalb die Hauptform - App, VIS-Bausteine, Geraetekarten und
 * Skripte der Nutzer haengen daran. Lovelace dagegen rechnet beim Schreiben die Schluessel aus
 * common.states mit parseInt() in Zahlen um (climateEntity.js, iobroker.lovelace 7.4.1) - bei
 * Text-Schluesseln wie "cool" kommt NaN heraus. Der Type-Detector erwartet fuer Luefter und
 * Schwenken ebenfalls Zahlen (level.mode.fan / level.mode.swing).
 *
 * Darum gibt es neben jedem Text-Feld einen Zahl-Datenpunkt `<feld>Num` mit
 * common.states {0: "off", 1: "heat_cool", ...}. Beide sind schreibbar und meinen dasselbe:
 * - Meldung des Moduls -> beide werden mit ack=true gesetzt (zahlZwillingeErgaenzen()).
 * - Befehl auf EINEN der beiden -> genau EIN MQTT-Befehl auf command/<Name>/<feld>, immer als
 *   Text. Der andere Datenpunkt wird NICHT angefasst; er zieht mit der Bestaetigung des Moduls
 *   nach. So entsteht keine Schleife und kein doppelter Befehl.
 *
 * DIE REIHENFOLGE DER LISTEN IST DIE ZAHL - sie darf sich nie aendern, nur hinten wachsen.
 * Neue Werte einer kuenftigen Firmware werden angehaengt.
 */
const ZAHL_ZWILLINGE = {
    mode: {
        werte: MODES,
        role: 'level.mode.airconditioner',
        name: { en: 'Operating mode (number)', de: 'Betriebsart (Zahl)' },
    },
    fan: {
        werte: FAN_MODES,
        role: 'level.mode.fan',
        name: { en: 'Fan speed (number)', de: 'Lüfterstufe (Zahl)' },
    },
    swing: {
        werte: ['off', 'on', 'V', 'H', 'H+V', 'C', 'H+C'],
        role: 'level.mode.swing',
        name: { en: 'Swing (number)', de: 'Luftverteilung (Zahl)' },
    },
    preset: {
        werte: ['home', 'eco', 'boost'],
        role: 'level.mode',
        name: { en: 'Preset (number)', de: 'Voreinstellung (Zahl)' },
    },
};

for (const [feld, z] of Object.entries(ZAHL_ZWILLINGE)) {
    const text = FELDER[feld];
    const states = {};
    z.werte.forEach((w, i) => {
        // Beschriftung wie beim Text-Datenpunkt (swing: "V" -> "vertical"), damit Lovelace
        // dieselben Namen anzeigt und beim Schreiben zurueckfindet.
        states[i] = (text.states && text.states[w]) || w;
    });
    FELDER[`${feld}Num`] = {
        kanal: text.kanal,
        type: 'number',
        role: z.role,
        w: true,
        cmd: feld,
        zahlZu: feld,
        states,
        min: 0,
        max: z.werte.length - 1,
        step: 1,
        name: z.name,
    };
}

/**
 * Ergaenzt eine Meldung um die Zahl-Zwillinge (mode "cool" -> modeNum 2). Unbekannte Texte
 * bekommen keinen Zwilling: der Text-Datenpunkt zeigt sie trotzdem, die Zahl bleibt stehen.
 *
 * @param {object} daten  gemeldete Felder (Klartext aus state/<Name>)
 * @returns {object} dieselben Felder plus <feld>Num, wo zuordenbar
 */
function zahlZwillingeErgaenzen(daten) {
    let ergebnis = daten;
    for (const [feld, z] of Object.entries(ZAHL_ZWILLINGE)) {
        if (typeof daten[feld] !== 'string') {
            continue;
        }
        const i = z.werte.indexOf(daten[feld]);
        if (i >= 0) {
            if (ergebnis === daten) {
                ergebnis = { ...daten };
            }
            ergebnis[`${feld}Num`] = i;
        }
    }
    return ergebnis;
}

/*
 * UMKEHRUNG DER ERREICHBARKEIT (Issue #23, ioBroker-Bot).
 *
 * `info.up` (Modul am Broker) und `info.online` (Klimaanlage am Modul) tragen die Rolle
 * `indicator.reachable`. Der Type-Detector (vis, iot, Lovelace) kennt sie nicht mehr; er sucht
 * `indicator.maintenance.unreach`. Darum gibt es zu jedem einen Begleiter: up -> unreachable
 * (= !up, Modul nicht erreichbar), online -> acUnreachable (= !(up && online), Modul ODER
 * Klimaanlage nicht erreichbar, siehe unerreichbarWerte). Die alten Datenpunkte bleiben
 * (Skripte und vis haengen daran; sie zu entfernen waere ein Breaking Change).
 * Geschrieben werden die Begleiter in main.js (unerreichbarSetzen) direkt nach dem Ausgangswert und
 * nur fuer echte Wahrheitswerte (die Firmware meldet up/online als boolean).
 */

/** Feld mit Rolle indicator.reachable -> Feld seiner Umkehrung (aus [FELDER] abgeleitet). */
const UNERREICHBAR = Object.fromEntries(
    Object.entries(FELDER)
        .filter(([, d]) => d.unerreichbar)
        .map(([feld, d]) => [feld, d.unerreichbar]),
);

/**
 * Werte der Begleiter aus up und online (Review 1.2.10): `unreachable` = !up,
 * `acUnreachable` = !(up && online). Ist das Modul weg (up false), ist auch die Klimaanlage nicht
 * erreichbar - `online` behaelt dann nur seinen letzten Wert. Der Type-Detector nimmt beim Einstieg
 * ueber den Kanal `control` den Datenpunkt `acUnreachable`, der muss deshalb auch ein totes Modul
 * anzeigen. Unbekannte Werte (nie gemeldet) ergeben keinen Eintrag.
 *
 * @param {boolean|undefined} up      Modul am Broker
 * @param {boolean|undefined} online  Klimaanlage am Modul
 * @returns {{unreachable?: boolean, acUnreachable?: boolean}} zu schreibende Werte
 */
function unerreichbarWerte(up, online) {
    const werte = {};
    if (typeof up === 'boolean') {
        werte.unreachable = !up;
    }
    if (up === false) {
        werte.acUnreachable = true;
    } else if (typeof online === 'boolean') {
        werte.acUnreachable = !online;
    }
    return werte;
}

/**
 * Text fuer das Kommandotopic aus einem geschriebenen Zahl-Datenpunkt. Angenommen werden die
 * Zahl (auch als Text "2", wie manche Oberflaechen sie schicken), die Beschriftung ("vertical")
 * und der Modultext selbst ("V").
 *
 * @param {string} feld  Feldname des Zahl-Datenpunkts (z. B. "modeNum")
 * @param {string|number|boolean} wert  geschriebener Wert
 * @returns {string|null} Text fuer das Modul oder null, wenn der Wert nicht passt
 */
function zahlZuText(feld, wert) {
    const def = FELDER[feld];
    const z = def && def.zahlZu && ZAHL_ZWILLINGE[def.zahlZu];
    if (!z) {
        return null;
    }
    if (typeof wert === 'number' || (typeof wert === 'string' && /^\s*\d+\s*$/.test(wert))) {
        const n = Number(wert);
        return Number.isInteger(n) && n >= 0 && n < z.werte.length ? z.werte[n] : null;
    }
    if (typeof wert === 'string') {
        if (z.werte.includes(wert)) {
            return wert;
        }
        const i = Object.values(def.states).indexOf(wert);
        return i >= 0 ? z.werte[i] : null;
    }
    return null;
}

/** Felder, die der Adapter nie als Datenpunkt anlegt (Struktur statt Wert). */
const UEBERSPRINGEN = new Set(['ble']);

/**
 * Beschreibung eines Feldes - bekannt aus [FELDER], sonst aus dem Wert abgeleitet.
 * Damit landet auch ein Feld im Baum, das eine kuenftige Firmware neu einfuehrt.
 *
 * @param {string} feld   Feldname aus der Modulnachricht
 * @param {string|number|boolean} wert  gemeldeter Wert, wenn das Feld unbekannt ist
 * @returns {object} Beschreibung des Datenpunkts
 */
function beschreibe(feld, wert) {
    const bekannt = FELDER[feld];
    if (bekannt) {
        return bekannt;
    }
    const type = typeof wert === 'boolean' ? 'boolean' : typeof wert === 'number' ? 'number' : 'string';
    return {
        kanal: 'status',
        type,
        role: type === 'boolean' ? 'indicator' : type === 'number' ? 'value' : 'text',
        // Ein unbekanntes Feld hat keinen beschreibenden Namen - der Feldname selbst steht in
        // allen elf Sprachen, damit die Objektpruefung keinen unvollstaendigen Namen meldet.
        name: Object.fromEntries(SPRACHEN.map(l => [l, feld])),
        unbekannt: true,
    };
}

/**
 * Wh -> kWh, wo die Beschreibung es verlangt. Alles andere unveraendert.
 *
 * @param {object} def   Feldbeschreibung aus [FELDER]
 * @param {string|number|boolean} wert  Rohwert des Moduls
 * @returns {string|number|boolean} umgerechneter Wert
 */
function umrechnen(def, wert) {
    if (def && def.wh && typeof wert === 'number') {
        return Math.round(wert / 10) / 100;
    }
    return wert;
}

/**
 * Platzhalterwert der Luftfeuchte.
 *
 * Anlagen ohne Feuchtesensor melden dauerhaft `hum: 50` - das ist kein Messwert, sondern der
 * Ersatzwert. Ein blindes Uebernehmen taeuscht eine Messung vor, die es nicht gibt (am
 * Wohnzimmer-Geraet des Nutzers genau so aufgetreten).
 */
const FEUCHTE_PLATZHALTER = 50;

/**
 * Entscheidet, ob ein Feuchtewert echt ist.
 *
 * Solange nur 50 kommt, gilt er als Platzhalter und wird verworfen. Sobald das Geraet EINMAL
 * etwas anderes gemeldet hat, ist ein Sensor da - ab dann zaehlt auch die 50 als gueltiger
 * Messwert. Der Merker muss deshalb dauerhaft am Geraet haengen, nicht nur zur Laufzeit.
 *
 * @param {number} wert       gemeldete Luftfeuchte
 * @param {boolean} bekannt   hat dieses Geraet frueher schon einen anderen Wert als 50 gemeldet?
 * @returns {{nehmen: boolean, echtAbJetzt: boolean}} ob der Wert zaehlt und ob der Sensor ab jetzt als vorhanden gilt
 */
function feuchteBewerten(wert, bekannt) {
    if (bekannt) {
        return { nehmen: true, echtAbJetzt: true };
    }
    const echt = typeof wert === 'number' && wert !== FEUCHTE_PLATZHALTER;
    return { nehmen: echt, echtAbJetzt: echt };
}

/**
 * Objekt-ID eines Feldes; Bindestriche taugen nicht als ioBroker-ID-Bestandteil.
 *
 * @param {string} feld   Feldname aus der Modulnachricht
 * @returns {string} ID-taugliche Schreibweise
 */
function objektId(feld) {
    const def = FELDER[feld];
    if (def && def.id) {
        return def.id;
    }
    return feld.replace(/-/g, '_');
}

/**
 * Wertet eine HA-Discovery-Nachricht fuer einen Sensor aus und liefert die Einheit eines Feldes,
 * dessen Einheit je Modul verschieden sein kann (`einheiten` in [FELDER]).
 *
 * Das Modul veroeffentlicht je Messwert `homeassistant/sensor/<id><feld>/config` mit
 * `stat_t` = "state/<Name>", `val_tpl` = "{{value_json.<feld>}}" (je nach Firmware auch
 * "{{value_json.get('<feld>','')}}" oder mit "| default('')") und `unit_of_meas`. Fuer
 * `comp` und `fanfreq` steht dort "Hz" oder "rpm" - genau passend zu dem, was das Modul im
 * Statuswert sendet (beides haengt an derselben Einstellung ha.comprpm/ha.fanrpm).
 *
 * @param {string} topic  MQTT-Topic der Nachricht
 * @param {string} text   Nutzlast (JSON)
 * @returns {{geraet: string, feld: string, einheit: string}|null} erkannte Einheit oder null
 */
function haSensorAuswerten(topic, text) {
    if (!/^homeassistant\/sensor\/[^/]+\/config$/.test(topic)) {
        return null;
    }
    let c;
    try {
        c = JSON.parse(text);
    } catch {
        return null;
    }
    if (!c || typeof c !== 'object') {
        return null;
    }
    const m = /value_json(?:\.get\(\s*['"]|\[\s*['"]|\.)([A-Za-z0-9_-]+)/.exec(String(c.val_tpl || ''));
    const feld = m && m[1];
    const def = feld && FELDER[feld];
    if (!def || !def.einheiten || !def.einheiten.includes(c.unit_of_meas)) {
        return null;
    }
    const geraet = String(c.stat_t || c.avty_t || '').replace(/^state\//, '');
    if (!geraet || geraet.includes('/')) {
        return null;
    }
    return { geraet, feld, einheit: c.unit_of_meas };
}

/** Felder, deren Einheit am Modul umgestellt werden kann (ha.comprpm, ha.fanrpm). */
const DREHZAHLEN = ['comp', 'compfreq', 'fanfreq'];
/** Kein Verdichter dreht schneller (Hz); ein groesserer Wert ist sicher 1/min. */
const VERDICHTER_HZ_MAX = 200;
/** Kein Luefter dreht schneller (Hz = 6000 1/min); ein groesserer Wert ist sicher 1/min. */
const LUEFTER_HZ_MAX = 100;

/**
 * Einheit, die der Wert selbst beweist - weil er in der anderen Einheit nicht vorkommen kann.
 *
 * Quelltext der Firmware (revk_state_extra): Der Verdichter kommt als ganze Zahl in Hz bzw. mit ha.comprpm als
 * Hz * 60, also immer als Vielfaches von 60. Der Luefter kommt in Hz mit einer Nachkommastelle, in 1/min ganz.
 * Was uebrig bleibt (0, 60, 120, 180; ganze Luefterwerte bis 100), sagt nichts.
 *
 * @param {string} feld   Feldname
 * @param {unknown} wert  gemeldeter Wert
 * @returns {'Hz'|'rpm'|null} bewiesene Einheit oder null
 */
function einheitAusWert(feld, wert) {
    if (!DREHZAHLEN.includes(feld) || typeof wert !== 'number' || !Number.isFinite(wert) || wert <= 0) {
        return null;
    }
    const luefter = feld === 'fanfreq';
    if (wert > (luefter ? LUEFTER_HZ_MAX : VERDICHTER_HZ_MAX)) {
        return 'rpm';
    }
    return !Number.isInteger(wert) || (!luefter && wert % 60 !== 0) ? 'Hz' : null;
}

/**
 * Drehzahl von einer Einheit in die andere.
 *
 * @param {number} wert  Drehzahl
 * @param {string} von   'Hz' oder 'rpm'
 * @param {string} nach  'Hz' oder 'rpm'
 * @returns {number} umgerechneter Wert (Hz auf zwei Stellen, 1/min ganz); gleiche Einheit: unveraendert
 */
function drehzahlUmrechnen(wert, von, nach) {
    if (von === nach) {
        return wert;
    }
    return nach === 'rpm' ? Math.round(wert * 60) : Math.round((wert / 60) * 100) / 100;
}

/**
 * Erkennt ein Modul, bei dem die Einstellung ha.enable aus ist.
 *
 * Die Statusmeldung `state/<Name>` stammt aus der RevK-Bibliothek (id, up, uptime, ...); die
 * Klimawerte haengt revk_state_extra() an - aber nur mit ha.enable. Mit ha.enable fehlt
 * `target` nie (es wird ohne Bedingung gesendet). Eine Meldung mit `up: true` ohne `target`
 * heisst deshalb: ha.enable ist aus. Die Last-Will-Nachricht ({"up":false,...}) zaehlt nicht.
 *
 * @param {object} daten  gemeldete Felder aus state/<Name>
 * @returns {boolean} true, wenn ha.enable erkennbar aus ist
 */
function ohneHaEnable(daten) {
    return !!daten && daten.up === true && !Object.prototype.hasOwnProperty.call(daten, 'target');
}

/**
 * Wertet die Meldung `error/<Name>/failed-set` eines Moduls aus.
 *
 * Das Modul schickt eine Einstellung per S21 an die Klimaanlage und liest sie danach zurueck.
 * Meldet die Anlage nach `s21.tries` Runden (ab Werk 10) immer noch ihren alten Wert, gibt das
 * Modul auf, verwirft die Aenderung und veroeffentlicht die nicht uebernommenen Felder mit dem
 * VERLANGTEN Wert als JSON, z. B. {"demand":90} (Faikout.c: revk_error ("failed-set", &j)).
 * Bis dahin zeigt es den verlangten Wert schon an - ohne diese Meldung saehe es so aus, als
 * haette jemand den Wert zurueckgestellt.
 *
 * Gemessen am 05.11.2026 mit `demand` (S21-Mitschnitt): Die Anlage quittiert den Befehl D7,
 * meldet in G7 aber weiter 100 % - nach 12 Versuchen kommt failed-set {"demand":90}. Enum-Felder
 * stehen im nativen Format des Moduls darin (mode "H", fan "3"), nicht im Klartext von state/.
 *
 * Verschachtelte Angaben zaehlen nicht als Einstellung: Sie werden als `details` durchgereicht,
 * falls eine kuenftige Firmware dort Naeheres zur Ablehnung mitgibt.
 *
 * @param {string} unter  Unterpfad des Topics hinter dem Geraetenamen ("failed-set")
 * @param {string} text   Nutzlast der Meldung (JSON)
 * @returns {{settings: object, text: string, details?: object}|null} abgelehnte Felder und Klartext ("demand=90"), sonst null
 */
function abgelehntAuswerten(unter, text) {
    if (unter !== 'failed-set') {
        return null;
    }
    let daten;
    try {
        daten = JSON.parse(text);
    } catch {
        return null;
    }
    if (!daten || typeof daten !== 'object' || Array.isArray(daten)) {
        return null;
    }
    const settings = {};
    const details = {};
    for (const [name, wert] of Object.entries(daten)) {
        (wert !== null && typeof wert === 'object' ? details : settings)[name] = wert;
    }
    const namen = Object.keys(settings);
    if (!namen.length) {
        return null;
    }
    const ergebnis = { settings, text: namen.map(n => `${n}=${JSON.stringify(settings[n])}`).join(', ') };
    if (Object.keys(details).length) {
        ergebnis.details = details;
    }
    return ergebnis;
}

/** Betriebsart im nativen Format des Moduls (FHCA456D) -> Klartext wie in state/. */
const MODUS_NATIV = { F: 'fan_only', H: 'heat', C: 'cool', A: 'heat_cool', D: 'dry' };

/**
 * Die gewaehlte Betriebsart (Feld selectedMode) aus einer Meldung des Moduls - also die
 * Betriebsart ohne "off".
 *
 * - state/<Name> (Klartext): bei laufender Anlage die gemeldete Betriebsart. Ist sie aus, steht
 *   dort nur "off" (Faikout.c: mode = power ? ... : "off") - dann nichts.
 * - state/<Name>/status (nativ, z. B. {"power":false,"mode":"H"}): nur bei AUSGESCHALTETER
 *   Anlage. Bei laufender gilt state/: im Faikout-Automatikbetrieb meldet es "heat_cool",
 *   waehrend nativ die tatsaechliche Betriebsart der Anlage ("H") steht.
 * Am 12.11.2026 an beiden Anlagen gemessen: aus -> state/ "off", status "H"; status ist retained.
 *
 * @param {object} daten   gemeldete Felder
 * @param {boolean} nativ  true fuer state/<Name>/status
 * @returns {string|null} Betriebsart oder null
 */
function gewaehlteBetriebsart(daten, nativ) {
    if (!daten || typeof daten.mode !== 'string') {
        return null;
    }
    if (nativ) {
        return daten.power === false ? MODUS_NATIV[daten.mode] || null : null;
    }
    return daten.mode !== 'off' && MODES.includes(daten.mode) ? daten.mode : null;
}

/** Luefterstufe im nativen Format des Moduls (A12345Q) -> Klartext wie in state/. */
const FAN_NATIV = { A: 'auto', 1: 'low', 2: 'lowMedium', 3: 'medium', 4: 'mediumHigh', 5: 'high', Q: 'night' };

/**
 * Uebersetzt die native Statusmeldung `state/<Name>/status` in die Felder, wie sie sonst der
 * HA-Klartext `state/<Name>` liefert (revk_state_extra). Fuer den Betrieb OHNE ha.enable: dann
 * traegt `state/<Name>` keine Klimawerte, `state/<Name>/status` aber dieselben im Nativformat.
 *
 * Namensfalle: nativ heisst `env` die Raumtemperatur (Adapter-Feld `temp`) und `temp` der Sollwert
 * (`actarget`, bzw. `target` als Regelziel - im Faikout-Auto `autot`). Energiezaehler heissen nativ
 * Whoutside/Whheating/Whcooling, Betriebsart und Luefter stehen als Kuerzel (MODUS_NATIV/FAN_NATIV),
 * die Luftverteilung ergibt sich aus swingh/swingv/comfort - genau wie in revk_state_extra.
 *
 * Nicht aus `state/<Name>/status` ableitbar und daher nur mit ha.enable vorhanden: Sollbereich und
 * Schrittweite (aus der HA-Discovery), die Einheit rpm von `comp`/`fanfreq` (hier immer Hz, fanfreq =
 * fanrpm / 60; stand der Datenpunkt schon auf rpm, rechnet werteUebernehmen um) und das Feld `action`
 * (HVAC-Aktion).
 *
 * @param {object} daten  native Felder aus state/<Name>/status
 * @returns {object} Felder im Klartext mit den Adapter-Feldnamen (fuer werteUebernehmen/meldung)
 */
function nativUebersetzen(daten) {
    const out = {};
    const hat = f => Object.prototype.hasOwnProperty.call(daten, f);
    const zahl = (ziel, wert) => {
        if (typeof wert === 'number' && Number.isFinite(wert)) {
            out[ziel] = wert;
        }
    };
    const roh = (ziel, f) => {
        if (hat(f) && daten[f] !== null && daten[f] !== undefined) {
            out[ziel] = daten[f];
        }
    };
    // Schaltzustand und Schalter
    roh('power', 'power');
    roh('online', 'online');
    roh('control', 'control');
    roh('heat', 'heat');
    roh('antifreeze', 'antifreeze');
    roh('flap', 'flap');
    roh('slave', 'slave');
    for (const b of ['econo', 'powerful', 'comfort', 'streamer', 'sensor', 'led', 'quiet']) {
        roh(b, b);
    }
    // Temperaturen (Namensfalle env/temp)
    zahl('temp', hat('env') ? daten.env : hat('home') ? daten.home : daten.inlet);
    zahl('achome', daten.home);
    if (hat('home') && hat('inlet')) {
        zahl('inlet', daten.inlet);
    }
    zahl('outside', daten.outside);
    zahl('liquid', daten.liquid);
    zahl('hum', daten.hum);
    // Sollwert: actarget = Sollwert der Anlage, target = Regelziel (im Faikout-Auto autot)
    zahl('actarget', daten.temp);
    zahl('target', daten.autoe && Number(daten.autor) ? daten.autot : daten.temp);
    // Energie und Leistung
    zahl('energy', daten.Whoutside);
    zahl('energyheat', daten.Whheating);
    zahl('energycool', daten.Whcooling);
    zahl('consumption', daten.consumption);
    zahl('comp', daten.comp);
    if (hat('fanrpm') && typeof daten.fanrpm === 'number' && Number.isFinite(daten.fanrpm)) {
        out.fanfreq = daten.fanrpm / 60;
    }
    roh('anglev', 'anglev');
    roh('demand', 'demand');
    roh('model', 'model');
    // Betriebsart (Kuerzel -> Klartext): mode "off" wenn aus, selectedMode immer die gewaehlte
    if (typeof daten.mode === 'string' && MODUS_NATIV[daten.mode]) {
        out.selectedMode = MODUS_NATIV[daten.mode];
        out.mode = daten.power === false ? 'off' : MODUS_NATIV[daten.mode];
    }
    if (typeof daten.fan === 'string' && FAN_NATIV[daten.fan]) {
        out.fan = FAN_NATIV[daten.fan];
    }
    // Luftverteilung aus swingh/swingv/comfort (wie revk_state_extra)
    if (hat('swingh') || hat('swingv') || hat('comfort')) {
        const beide = hat('swingh') && hat('swingv');
        out.swing = daten.comfort
            ? hat('swingh') && daten.swingh
                ? 'H+C'
                : 'C'
            : beide && daten.swingh && daten.swingv
              ? 'H+V'
              : daten.swingh
                ? hat('swingv')
                    ? 'H'
                    : 'on'
                : daten.swingv
                  ? hat('swingh')
                      ? 'V'
                      : 'on'
                  : 'off';
    }
    // Voreinstellung
    if (hat('econo') || hat('powerful')) {
        out.preset = daten.econo ? 'eco' : daten.powerful ? 'boost' : 'home';
    }
    return out;
}

/**
 * Stufe des WLAN-Signals fuer die Geraetekarte: s4 (>= -55 dBm), s3 (>= -65), s2 (>= -75),
 * s1 (schwaecher) oder "off", wenn das Modul nicht am Broker haengt (up = false).
 *
 * @param {number|undefined} rssi  letzte Signalstaerke in dBm
 * @param {boolean|undefined} up   Modul am Broker (Last Will)
 * @returns {string|null} Stufe oder null, solange nichts bekannt ist
 */
function wlanStufe(rssi, up) {
    if (up === false) {
        return 'off';
    }
    if (typeof rssi !== 'number' || !Number.isFinite(rssi)) {
        return null;
    }
    return rssi >= -55 ? 's4' : rssi >= -65 ? 's3' : rssi >= -75 ? 's2' : 's1';
}

module.exports = {
    SPRACHEN,
    wlanStufe,
    gewaehlteBetriebsart,
    nativUebersetzen,
    FELDER,
    MODES,
    FAN_MODES,
    HVAC_ACTIONS,
    UEBERSPRINGEN,
    FEUCHTE_PLATZHALTER,
    beschreibe,
    umrechnen,
    objektId,
    feuchteBewerten,
    haSensorAuswerten,
    DREHZAHLEN,
    einheitAusWert,
    drehzahlUmrechnen,
    ohneHaEnable,
    abgelehntAuswerten,
    ZAHL_ZWILLINGE,
    zahlZwillingeErgaenzen,
    zahlZuText,
    UNERREICHBAR,
    unerreichbarWerte,
};
