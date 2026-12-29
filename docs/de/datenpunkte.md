# Datenpunkte

Alle Datenpunkte, die der Adapter anlegen kann. `<Gerät>` ist der Name des Moduls (so meldet es sich am Broker), `<Anlage>` die Kennung eines Außengeräts aus dem Reiter „Multisplit“. Zugriff: R = nur lesbar, RW = schreibbar. Einen Datenpunkt gibt es erst, wenn die Bedingung unter „Vorhanden, wenn“ erfüllt ist; für Werte, die ein Modul nie meldet, wird nichts angelegt. Die Liste wird aus den Objektdefinitionen des Adapters erzeugt (`node werkzeuge/datenpunkte.js`) und von einem Test abgeglichen.

## Instanz

Vorhanden, wenn: immer

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `info.connection` | Mindestens ein faikout-Modul verbunden | boolean |  | R |
| `info.setupHint` | Hinweis zur Einrichtung (leer = Module liefern Daten) | string |  | R |
| `surplus.enabled` | Solarüberschuss: für alle Geräte freigegeben | boolean |  | RW |
| `info.outdoorUnitsObservation` | Beobachtung für den Multisplit-Vorschlag (JSON) | string |  | R |

## Bedienung (`control`)

Vorhanden, wenn: das Modul den Wert mindestens einmal meldet. Welche eine Anlage hat, hängt vom Modell und von den Moduleinstellungen ab („no…“-Schalter). Die Zahl-Zwillinge (`…Num`) gibt es zusammen mit ihrem Text-Datenpunkt.

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.control.power` | Ein/Aus | boolean |  | RW |
| `<Gerät>.control.mode` | Betriebsart | string |  | RW |
| `<Gerät>.control.selectedMode` | Gewählte Betriebsart | string |  | RW |
| `<Gerät>.control.target` | Solltemperatur | number | °C | RW |
| `<Gerät>.control.fan` | Lüfterstufe | string |  | RW |
| `<Gerät>.control.swing` | Luftverteilung | string |  | RW |
| `<Gerät>.control.swingv` | Lamellen senkrecht | boolean |  | RW |
| `<Gerät>.control.swingh` | Lamellen waagerecht | boolean |  | RW |
| `<Gerät>.control.preset` | Voreinstellung | string |  | RW |
| `<Gerät>.control.demand` | Leistungsbegrenzung | number | % | RW |
| `<Gerät>.control.econo` | Sparbetrieb | boolean |  | RW |
| `<Gerät>.control.powerful` | Turbo | boolean |  | RW |
| `<Gerät>.control.comfort` | Komfortbetrieb | boolean |  | RW |
| `<Gerät>.control.streamer` | Luftreinigung | boolean |  | RW |
| `<Gerät>.control.sensor` | Anwesenheitssensor | boolean |  | RW |
| `<Gerät>.control.led` | Anzeige-LED | boolean |  | RW |
| `<Gerät>.control.quiet` | Leiser Außenbetrieb | boolean |  | RW |
| `<Gerät>.control.humidify` | Befeuchtung | string |  | RW |
| `<Gerät>.control.modeNum` | Betriebsart (Zahl) | number |  | RW |
| `<Gerät>.control.fanNum` | Lüfterstufe (Zahl) | number |  | RW |
| `<Gerät>.control.swingNum` | Luftverteilung (Zahl) | number |  | RW |
| `<Gerät>.control.presetNum` | Voreinstellung (Zahl) | number |  | RW |

## Messwerte (`status`)

Vorhanden, wenn: das Modul den Wert mindestens einmal meldet. `comp` und `fanfreq` kommen ab Werk in Hz, mit den Moduleinstellungen `ha.comprpm` / `ha.fanrpm` in 1/min; die Einheit wird beim Anlegen festgelegt und bleibt, Werte in der anderen Einheit werden umgerechnet. Neuere Firmware meldet `compfreq` statt `comp`; der Adapter führt `comp` dann daraus weiter (bei neuen Geräten in Hz).

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.status.temp` | Raumtemperatur (externer Sensor falls vorhanden) | number | °C | R |
| `<Gerät>.status.achome` | Raumtemperatur (Sensor in der Klimaanlage) | number | °C | R |
| `<Gerät>.status.inlet` | Ansaugtemperatur | number | °C | R |
| `<Gerät>.status.outside` | Außentemperatur | number | °C | R |
| `<Gerät>.status.liquid` | Kältemitteltemperatur | number | °C | R |
| `<Gerät>.status.env` | Externe Referenztemperatur | number | °C | R |
| `<Gerät>.status.hum` | Luftfeuchte innen | number | % | R |
| `<Gerät>.status.actarget` | Sollwert der Anlage | number | °C | R |
| `<Gerät>.status.comp` | Verdichterdrehzahl | number | Hz | R |
| `<Gerät>.status.compfreq` | Verdichterdrehzahl (wie gemeldet) | number | Hz | R |
| `<Gerät>.status.fanfreq` | Lüfterdrehzahl | number | Hz | R |
| `<Gerät>.status.fanrpm` | Lüfterdrehzahl | number | rpm | R |
| `<Gerät>.status.anglev` | Lamellenwinkel | number | ° | R |
| `<Gerät>.status.consumption` | Momentanleistung | number | W | R |
| `<Gerät>.status.energy` | Energie gesamt Außengerät (Zähler des Moduls) | number | kWh | R |
| `<Gerät>.status.energyheat` | Energie Heizen | number | kWh | R |
| `<Gerät>.status.energycool` | Energie Kühlen | number | kWh | R |
| `<Gerät>.status.heat` | Heizt | boolean |  | R |
| `<Gerät>.status.slave` | Von anderer Einheit gesteuert | boolean |  | R |
| `<Gerät>.status.antifreeze` | Frostschutz aktiv | boolean |  | R |
| `<Gerät>.status.flap` | Klappe | boolean |  | R |
| `<Gerät>.status.control` | Automatiksteuerung | boolean |  | R |
| `<Gerät>.status.model` | Modell | string |  | R |
| `<Gerät>.status.protocol` | Protokoll | string |  | R |
| `<Gerät>.status.action` | Aktuelle Tätigkeit | string |  | R |
| `<Gerät>.status.loopback` | Prüfmodus ohne Anlage | boolean |  | R |
| `<Gerät>.status.bletemp` | Temperatur BLE-Sensor | number | °C | R |
| `<Gerät>.status.blehum` | Luftfeuchte BLE-Sensor | number | % | R |
| `<Gerät>.status.blebat` | Batterie BLE-Sensor | number | % | R |
| `<Gerät>.status.autoe` | Faikout-Automatik (Zeit- und Temperaturschaltung) | boolean |  | RW |
| `<Gerät>.status.autop` | Automatik: Schalten nach Temperatur | boolean |  | R |
| `<Gerät>.status.autor` | Automatik: Toleranz um das Ziel (0 = Modul regelt nicht) | number | °C | R |
| `<Gerät>.status.autot` | Automatik: Zieltemperatur | number | °C | R |
| `<Gerät>.status.auto0` | Automatik: Ausschaltzeit (HHMM) | string |  | R |
| `<Gerät>.status.auto1` | Automatik: Einschaltzeit (HHMM) | string |  | R |
| `<Gerät>.status.reason` | Grund der Trennung oder des Neustarts | string |  | R |

## Modul (`info`)

Vorhanden, wenn: das Modul den Wert mindestens einmal meldet. `unreachable` und `acUnreachable` gibt es, sobald es `up` bzw. `online` gibt.

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.info.online` | Klimaanlage erreichbar | boolean |  | R |
| `<Gerät>.info.acUnreachable` | Modul oder Klimaanlage nicht erreichbar | boolean |  | R |
| `<Gerät>.info.ipv4` | IP-Adresse | string |  | R |
| `<Gerät>.info.rssi` | WLAN-Signal | number | dBm | R |
| `<Gerät>.info.ssid` | WLAN-Netz | string |  | R |
| `<Gerät>.info.bssid` | WLAN-BSSID | string |  | R |
| `<Gerät>.info.chan` | WLAN-Kanal | number |  | R |
| `<Gerät>.info.uptime` | Laufzeit | number | s | R |
| `<Gerät>.info.mqttUp` | MQTT-Laufzeit | number | s | R |
| `<Gerät>.info.version` | Firmware-Version | string |  | R |
| `<Gerät>.info.build` | Firmware-Stand | string |  | R |
| `<Gerät>.info.buildSuffix` | Hardware-Variante | string |  | R |
| `<Gerät>.info.app` | Anwendung | string |  | R |
| `<Gerät>.info.id` | Geräte-ID | string |  | R |
| `<Gerät>.info.mem` | Freier Speicher | number | B | R |
| `<Gerät>.info.spi` | Freier SPI-Speicher | number | B | R |
| `<Gerät>.info.flash` | Flash-Größe | number | B | R |
| `<Gerät>.info.rst` | Neustartgrund | number |  | R |
| `<Gerät>.info.dma` | Freier DMA-Speicher | number | B | R |
| `<Gerät>.info.restart` | Neustart in | number | s | R |
| `<Gerät>.info.ipv6` | IPv6-Adresse | string |  | R |
| `<Gerät>.info.secureboot` | Sicherer Start | boolean |  | R |
| `<Gerät>.info.nvsecryption` | Einstellungsspeicher verschlüsselt | boolean |  | R |
| `<Gerät>.info.up` | Modul erreichbar | boolean |  | R |
| `<Gerät>.info.unreachable` | Modul nicht erreichbar | boolean |  | R |
| `<Gerät>.info.ts` | Letzte Meldung | string |  | R |
| `<Gerät>.info.failedSet` | Zuletzt von der Klimaanlage abgelehnte Einstellung | string |  | R |
| `<Gerät>.info.demandCapable` | Leistungsgrenze möglich | string |  | R |

## Verbrauch (`consumption`)

Vorhanden, wenn: das Modul den zugehörigen Energiezähler meldet (`energy`, `energyheat`, `energycool`).

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.consumption.total.currentHour` | Außengerät (Zähler des Moduls): Laufende Stunde | number | kWh | R |
| `<Gerät>.consumption.total.lastHour` | Außengerät (Zähler des Moduls): Letzte volle Stunde | number | kWh | R |
| `<Gerät>.consumption.total.today` | Außengerät (Zähler des Moduls): Heute | number | kWh | R |
| `<Gerät>.consumption.total.yesterday` | Außengerät (Zähler des Moduls): Gestern | number | kWh | R |
| `<Gerät>.consumption.total.thisMonth` | Außengerät (Zähler des Moduls): Dieser Monat | number | kWh | R |
| `<Gerät>.consumption.total.lastMonth` | Außengerät (Zähler des Moduls): Letzter Monat | number | kWh | R |
| `<Gerät>.consumption.total.hoursJson` | Außengerät (Zähler des Moduls): Letzte 48 Stunden (JSON) | string |  | R |
| `<Gerät>.consumption.total.daysJson` | Außengerät (Zähler des Moduls): Letzte 62 Tage (JSON) | string |  | R |
| `<Gerät>.consumption.total.monthsJson` | Außengerät (Zähler des Moduls): Letzte 24 Monate (JSON) | string |  | R |
| `<Gerät>.consumption.heating.currentHour` | Heizen: Laufende Stunde | number | kWh | R |
| `<Gerät>.consumption.heating.lastHour` | Heizen: Letzte volle Stunde | number | kWh | R |
| `<Gerät>.consumption.heating.today` | Heizen: Heute | number | kWh | R |
| `<Gerät>.consumption.heating.yesterday` | Heizen: Gestern | number | kWh | R |
| `<Gerät>.consumption.heating.thisMonth` | Heizen: Dieser Monat | number | kWh | R |
| `<Gerät>.consumption.heating.lastMonth` | Heizen: Letzter Monat | number | kWh | R |
| `<Gerät>.consumption.heating.hoursJson` | Heizen: Letzte 48 Stunden (JSON) | string |  | R |
| `<Gerät>.consumption.heating.daysJson` | Heizen: Letzte 62 Tage (JSON) | string |  | R |
| `<Gerät>.consumption.heating.monthsJson` | Heizen: Letzte 24 Monate (JSON) | string |  | R |
| `<Gerät>.consumption.cooling.currentHour` | Kühlen: Laufende Stunde | number | kWh | R |
| `<Gerät>.consumption.cooling.lastHour` | Kühlen: Letzte volle Stunde | number | kWh | R |
| `<Gerät>.consumption.cooling.today` | Kühlen: Heute | number | kWh | R |
| `<Gerät>.consumption.cooling.yesterday` | Kühlen: Gestern | number | kWh | R |
| `<Gerät>.consumption.cooling.thisMonth` | Kühlen: Dieser Monat | number | kWh | R |
| `<Gerät>.consumption.cooling.lastMonth` | Kühlen: Letzter Monat | number | kWh | R |
| `<Gerät>.consumption.cooling.hoursJson` | Kühlen: Letzte 48 Stunden (JSON) | string |  | R |
| `<Gerät>.consumption.cooling.daysJson` | Kühlen: Letzte 62 Tage (JSON) | string |  | R |
| `<Gerät>.consumption.cooling.monthsJson` | Kühlen: Letzte 24 Monate (JSON) | string |  | R |

## Effizienz (`efficiency`)

Vorhanden, wenn: das Modul die für die Schätzung nötigen Werte meldet (`liquid`, Raumtemperatur, Lüfter). Fehlen sie, gibt es nur `quality` und `missing`. `heatPrice` braucht einen Strompreis in den Einstellungen.

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.efficiency.heatOutput` | Wärmeleistung (geschätzt) | number | kW | R |
| `<Gerät>.efficiency.coolingOutput` | Kälteleistung (geschätzt) | number | kW | R |
| `<Gerät>.efficiency.cop` | COP/EER jetzt (geglättet) | number |  | R |
| `<Gerät>.efficiency.airflow` | Luftstrom | number | m³/h | R |
| `<Gerät>.efficiency.outletTemperature` | Austrittstemperatur (geschätzt) | number | °C | R |
| `<Gerät>.efficiency.defrosting` | Abtauen | boolean |  | R |
| `<Gerät>.efficiency.state` | Was die Anlage gerade tut | string |  | R |
| `<Gerät>.efficiency.quality` | Güte der Werte | string |  | R |
| `<Gerät>.efficiency.uncertainty` | Unsicherheit der Leistung | number | % | R |
| `<Gerät>.efficiency.missing` | Fehlende Werte der Anlage | string |  | R |
| `<Gerät>.efficiency.sharedOutdoorUnit` | Gemeinsames Außengerät (Multisplit) | boolean |  | R |
| `<Gerät>.efficiency.copToday` | COP heute | number |  | R |
| `<Gerät>.efficiency.copYesterday` | COP gestern | number |  | R |
| `<Gerät>.efficiency.copThisMonth` | COP dieser Monat | number |  | R |
| `<Gerät>.efficiency.copLastMonth` | COP letzter Monat | number |  | R |
| `<Gerät>.efficiency.eerToday` | EER heute | number |  | R |
| `<Gerät>.efficiency.eerYesterday` | EER gestern | number |  | R |
| `<Gerät>.efficiency.eerThisMonth` | EER dieser Monat | number |  | R |
| `<Gerät>.efficiency.eerLastMonth` | EER letzter Monat | number |  | R |
| `<Gerät>.efficiency.hoursJson` | Wärme, Kälte und Strom, letzte 48 Stunden (JSON) | string |  | R |
| `<Gerät>.efficiency.daysJson` | Wärme, Kälte und Strom, letzte 62 Tage (JSON) | string |  | R |
| `<Gerät>.efficiency.monthsJson` | Wärme, Kälte und Strom, letzte 24 Monate (JSON) | string |  | R |
| `<Gerät>.efficiency.heat.today` | Wärme: Heute | number | kWh | R |
| `<Gerät>.efficiency.heat.yesterday` | Wärme: Gestern | number | kWh | R |
| `<Gerät>.efficiency.heat.thisMonth` | Wärme: Dieser Monat | number | kWh | R |
| `<Gerät>.efficiency.heat.lastMonth` | Wärme: Letzter Monat | number | kWh | R |
| `<Gerät>.efficiency.cold.today` | Kälte: Heute | number | kWh | R |
| `<Gerät>.efficiency.cold.yesterday` | Kälte: Gestern | number | kWh | R |
| `<Gerät>.efficiency.cold.thisMonth` | Kälte: Dieser Monat | number | kWh | R |
| `<Gerät>.efficiency.cold.lastMonth` | Kälte: Letzter Monat | number | kWh | R |
| `<Gerät>.efficiency.heatPrice` | Kosten je kWh Wärme heute | number | €/kWh | R |

## Abtauphasen (`defrost`)

Vorhanden, wenn: das Modul Messwerte meldet. Bei Innengeräten, die einem Außengerät zugeordnet sind (Reiter „Multisplit“), stehen die Datenpunkte stattdessen unter `outdoorUnits.<Anlage>.defrost`, einmal je Außengerät.

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.defrost.active` | Taut gerade ab | boolean |  | R |
| `<Gerät>.defrost.lastStart` | Letztes Abtauen: Beginn | number |  | R |
| `<Gerät>.defrost.lastDuration` | Letztes Abtauen: Dauer | number | min | R |
| `<Gerät>.defrost.lastOutsideTemperature` | Letztes Abtauen: Außentemperatur | number | °C | R |
| `<Gerät>.defrost.lastInterval` | Letztes Abtauen: Heizzeit seit dem vorigen | number | min | R |
| `<Gerät>.defrost.lastEnergy` | Letztes Abtauen: Strom | number | kWh | R |
| `<Gerät>.defrost.countToday` | Abtauphasen heute | number |  | R |
| `<Gerät>.defrost.countYesterday` | Abtauphasen gestern | number |  | R |
| `<Gerät>.defrost.durationToday` | Abtauzeit heute | number | min | R |
| `<Gerät>.defrost.durationYesterday` | Abtauzeit gestern | number | min | R |
| `<Gerät>.defrost.source` | Abtau-Erkennung (Firmware oder geschätzt) | string |  | R |
| `<Gerät>.defrost.listJson` | Letzte Abtauphasen (JSON) | string |  | R |

## Kälte- und Hitzewächter (`guard`)

Vorhanden, wenn: die Wächter eingeschaltet sind (Reiter „Wächter“) und es für diese Klimaanlage eine Zeile mit Kälte- oder Hitzewächter gibt.

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.guard.cold` | Raum zu kalt | boolean |  | R |
| `<Gerät>.guard.heat` | Raum zu warm | boolean |  | R |
| `<Gerät>.guard.state` | Zustand des Wächters | string |  | R |
| `<Gerät>.guard.message` | Letzte Meldung des Wächters | string |  | R |
| `<Gerät>.guard.lastTrigger` | Wächter zuletzt ausgelöst | number |  | R |
| `<Gerät>.guard.temperature` | Vom Wächter überwachte Temperatur | number | °C | R |

## Regelung (`regulation`)

Vorhanden, wenn: das Modul sich einmal gemeldet hat (für jedes Gerät angelegt; die Regelung selbst bleibt aus, bis sie eingeschaltet wird).

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `<Gerät>.regulation.demand.active` | Bedarfsregelung aktiv | boolean |  | RW |
| `<Gerät>.regulation.demand.capableReason` | Leistungsgrenze möglich: Begründung | string |  | R |
| `<Gerät>.regulation.demand.commandsPerHour` | Befehle in der letzten Stunde | number |  | R |
| `<Gerät>.regulation.demand.curveJson` | Kennlinie und Grenzen dieses Geräts | string |  | R |
| `<Gerät>.regulation.demand.dryRun` | Probelauf wirksam (nur rechnen, nie senden) - Schalter in den Instanzeinstellungen | boolean |  | R |
| `<Gerät>.regulation.demand.outsideMean` | Außentemperatur (Mittel 30 min) | number | °C | R |
| `<Gerät>.regulation.demand.rawValue` | Rohwert vor Stufung und Grenzen | number | % | R |
| `<Gerät>.regulation.demand.reason` | Leistungsgrenze: Begründung | string |  | R |
| `<Gerät>.regulation.demand.setpoint` | Berechnete Leistungsgrenze | number | % | R |
| `<Gerät>.regulation.demand.state` | Leistungsgrenze: Zustand | string |  | R |
| `<Gerät>.regulation.demand.stateJson` | Interner Zustand (neustartfest) | string |  | R |
| `<Gerät>.regulation.demand.strategy` | Strategie | string |  | R |
| `<Gerät>.regulation.demand.wouldSend` | Letzter Befehl (im Probelauf: würde senden) | string |  | R |
| `<Gerät>.regulation.historyJson` | Leistungsgrenze, letzte 24 Stunden | string |  | R |
| `<Gerät>.regulation.humidity.active` | Feuchteregelung aktiv | boolean |  | RW |
| `<Gerät>.regulation.humidity.dewPoint` | Taupunkt | number | °C | R |
| `<Gerät>.regulation.humidity.intervention` | Feuchteeingriff läuft | boolean |  | R |
| `<Gerät>.regulation.humidity.margin` | Abstand zum Taupunkt | number | K | R |
| `<Gerät>.regulation.humidity.reason` | Begründung | string |  | R |
| `<Gerät>.regulation.lastCommand` | Letzter Befehl (im Probelauf: würde senden) | string |  | R |
| `<Gerät>.regulation.manual.locked` | Handeingriff (Automatik wartet) | boolean |  | R |
| `<Gerät>.regulation.manual.resume` | Automatik jetzt fortsetzen | boolean |  | RW |
| `<Gerät>.regulation.manual.until` | Automatik wartet bis | number |  | R |
| `<Gerät>.regulation.mode` | Wer regelt | string |  | R |
| `<Gerät>.regulation.reason` | Regelung: Begründung (gesamt) | string |  | R |
| `<Gerät>.regulation.schedule.absenceJson` | Abwesenheit | string |  | RW |
| `<Gerät>.regulation.schedule.active` | Wochenplan aktiv | boolean |  | RW |
| `<Gerät>.regulation.schedule.level` | Aktuelle Temperaturstufe | string |  | R |
| `<Gerät>.regulation.schedule.missing` | Wochenplan eingeschaltet, aber noch keiner hinterlegt | boolean |  | R |
| `<Gerät>.regulation.schedule.next` | Nächster Schaltpunkt | number |  | R |
| `<Gerät>.regulation.schedule.nextLevel` | Nächste Temperaturstufe | string |  | R |
| `<Gerät>.regulation.schedule.weekJson` | Wochenplan | string |  | RW |
| `<Gerät>.regulation.sensors.correction` | Sensorkorrektur am Sollwert der Anlage | number | K | R |
| `<Gerät>.regulation.sensors.correctionInterval` | Frühestens alle … Minuten nachstellen (gilt sofort) | number | min | RW |
| `<Gerät>.regulation.sensors.correctionStatus` | Sensorkorrektur: was gerade passiert und was als Nächstes kommt | string |  | R |
| `<Gerät>.regulation.sensors.humidity` | Verwendete Luftfeuchte | number | % | R |
| `<Gerät>.regulation.sensors.humidityKind` | Feuchtesensor: Art der Quelle | string |  | R |
| `<Gerät>.regulation.sensors.humiditySource` | Feuchtesensor | string |  | R |
| `<Gerät>.regulation.sensors.humidityStatus` | Zustand Feuchtesensor | string |  | R |
| `<Gerät>.regulation.sensors.note` | Sensoren: Hinweis auf einen fehlenden Datenpunkt | string |  | R |
| `<Gerät>.regulation.sensors.outside` | Verwendete Außentemperatur | number | °C | R |
| `<Gerät>.regulation.sensors.outsideKind` | Außensensor: Art der Quelle | string |  | R |
| `<Gerät>.regulation.sensors.outsideSource` | Außensensor | string |  | R |
| `<Gerät>.regulation.sensors.outsideStatus` | Zustand Außensensor | string |  | R |
| `<Gerät>.regulation.sensors.room` | Verwendete Raumtemperatur | number | °C | R |
| `<Gerät>.regulation.sensors.roomKind` | Raumsensor: Art der Quelle | string |  | R |
| `<Gerät>.regulation.sensors.roomSource` | Raumsensor | string |  | R |
| `<Gerät>.regulation.sensors.roomStatus` | Zustand Raumsensor | string |  | R |
| `<Gerät>.regulation.sensors.target` | Ziel am Raumsensor | number | °C | R |
| `<Gerät>.regulation.state` | Regelung: Zustand (gesamt) | string |  | R |
| `<Gerät>.regulation.surplus.active` | Solarüberschuss aktiv (aus = pausiert) | boolean |  | RW |
| `<Gerät>.regulation.surplus.availableW` | Verfügbarer Überschuss (geglättet) | number | W | R |
| `<Gerät>.regulation.surplus.balancingDue` | Zellausgleich fällig | boolean |  | R |
| `<Gerät>.regulation.surplus.budgetW` | Erlaubte Leistung (Budget) | number | W | R |
| `<Gerät>.regulation.surplus.direction` | Richtung | string |  | R |
| `<Gerät>.regulation.surplus.energyToday` | Energie heute | number | kWh | R |
| `<Gerät>.regulation.surplus.lastFull` | Letzte Vollladung | number |  | R |
| `<Gerät>.regulation.surplus.powerOff` | Ausschalten unter Leistung | number | W | RW |
| `<Gerät>.regulation.surplus.powerOn` | Einschalten ab Leistung | number | W | RW |
| `<Gerät>.regulation.surplus.reason` | Begründung | string |  | R |
| `<Gerät>.regulation.surplus.runtimeToday` | Laufzeit heute | number | min | R |
| `<Gerät>.regulation.surplus.soc` | Verwendeter Akku-SoC | number | % | R |
| `<Gerät>.regulation.surplus.socLock` | Akku: harte Sperre unter | number | % | RW |
| `<Gerät>.regulation.surplus.socRelease` | Akku: frei ab | number | % | RW |
| `<Gerät>.regulation.surplus.socStart` | Akku: Start ab | number | % | RW |
| `<Gerät>.regulation.surplus.socStop` | Akku: Stop unter | number | % | RW |
| `<Gerät>.regulation.surplus.startsToday` | Starts heute | number |  | R |
| `<Gerät>.regulation.surplus.state` | Solarüberschuss-Zustand | string |  | R |
| `<Gerät>.regulation.surplus.targetShift` | Sollwert-Verschiebung | number | K | R |
| `<Gerät>.regulation.surplus.waitingFor` | Solarüberschuss wartet auf | string |  | R |
| `<Gerät>.regulation.target.down` | Solltemperatur einen Schritt kühler | boolean |  | RW |
| `<Gerät>.regulation.target.up` | Solltemperatur einen Schritt wärmer | boolean |  | RW |

## Außengeräte (`outdoorUnits`)

Vorhanden, wenn: im Reiter „Multisplit“ ein Außengerät mit seinen Innengeräten bestätigt ist.

| Datenpunkt | Bedeutung | Typ | Einheit | Zugriff |
| --- | --- | --- | --- | --- |
| `outdoorUnits.<Anlage>.power` | Leistung des Außengeräts | number | W | R |
| `outdoorUnits.<Anlage>.energyToday` | Energie heute | number | kWh | R |
| `outdoorUnits.<Anlage>.energyThisMonth` | Energie diesen Monat | number | kWh | R |
| `outdoorUnits.<Anlage>.otherToday` | Heute von keinem Innengerät gezählt (Bereitschaft, Abtauen) | number | kWh | R |
| `outdoorUnits.<Anlage>.copToday` | System-COP heute (geschätzt) | number |  | R |
| `outdoorUnits.<Anlage>.energyYesterday` | Energie gestern | number | kWh | R |
| `outdoorUnits.<Anlage>.energyLastMonth` | Energie letzten Monat | number | kWh | R |
| `outdoorUnits.<Anlage>.otherYesterday` | Gestern von keinem Innengerät gezählt (Bereitschaft, Abtauen) | number | kWh | R |
| `outdoorUnits.<Anlage>.copYesterday` | System-COP gestern (geschätzt) | number |  | R |
| `outdoorUnits.<Anlage>.indoorUnits` | Innengeräte | string |  | R |
| `outdoorUnits.<Anlage>.sharesJson` | Anteile der Innengeräte heute (JSON) | string |  | R |
| `outdoorUnits.<Anlage>.demand` | Leistungsgrenze der Gruppe (gleicher Wert für alle Innengeräte) | number | % | R |
| `outdoorUnits.<Anlage>.demandReason` | Leistungsgrenze der Gruppe: so entsteht der Wert | string |  | R |
| `outdoorUnits.<Anlage>.leader` | Innengerät, das den Gruppenwert bestimmt | string |  | R |
| `outdoorUnits.<Anlage>.defrost.active` | Taut gerade ab | boolean |  | R |
| `outdoorUnits.<Anlage>.defrost.lastStart` | Letztes Abtauen: Beginn | number |  | R |
| `outdoorUnits.<Anlage>.defrost.lastDuration` | Letztes Abtauen: Dauer | number | min | R |
| `outdoorUnits.<Anlage>.defrost.lastOutsideTemperature` | Letztes Abtauen: Außentemperatur | number | °C | R |
| `outdoorUnits.<Anlage>.defrost.lastInterval` | Letztes Abtauen: Heizzeit seit dem vorigen | number | min | R |
| `outdoorUnits.<Anlage>.defrost.lastEnergy` | Letztes Abtauen: Strom | number | kWh | R |
| `outdoorUnits.<Anlage>.defrost.countToday` | Abtauphasen heute | number |  | R |
| `outdoorUnits.<Anlage>.defrost.countYesterday` | Abtauphasen gestern | number |  | R |
| `outdoorUnits.<Anlage>.defrost.durationToday` | Abtauzeit heute | number | min | R |
| `outdoorUnits.<Anlage>.defrost.durationYesterday` | Abtauzeit gestern | number | min | R |
| `outdoorUnits.<Anlage>.defrost.source` | Abtau-Erkennung (Firmware oder geschätzt) | string |  | R |
| `outdoorUnits.<Anlage>.defrost.listJson` | Letzte Abtauphasen (JSON) | string |  | R |
