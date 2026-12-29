'use strict';

/**
 * Bedienoberflaeche der Klimaregelung - alles, was Einstellungsseite und Geraetekarten vom Adapter
 * brauchen, ohne selbst zu regeln:
 *
 *  - Texte der Oberflaeche in allen elf Sprachen (TEXTE)
 *  - Antworten auf die sendTo-Nachrichten der Einstellungsseite: Geraeteliste, Kennlinienbild,
 *    "Was diese Anlage kann", Modul-Einstellungen lesen/pruefen/schreiben, Wochenplan-Seite
 *  - Umrechnung Wochenplan <-> Raster der Wochenplan-Seite (admin/wochenplan.html)
 *
 * Geregelt wird ausschliesslich in lib/regel. Diese Datei liest dort nur (Szenen, wirksame
 * Kennlinie) und schreibt nie einen Befehl an ein Modul. Modul-Einstellungen werden hier nur
 * GELESEN (GET /revk-settings?_page=N); das Schreiben uebernimmt eine Funktion des Adapters
 * (adapter.modulEinstellungenSchreiben), die es getrennt gibt - fehlt sie, sagt die Oberflaeche das.
 */

const discovery = require('./discovery');
const felder = require('./fields');
const kennlinie = require('./regel/kennlinie');
const wochenplan = require('./regel/wochenplan');
const bild = require('./kennlinienbild');
const moduleinstellungen = require('./moduleinstellungen');
const modulzugang = require('./modulzugang');
const anbinden = require('./anbinden');
const { warten } = require('./zeitgeber');

const SPRACHEN = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'];

/**
 * Text in allen elf Sprachen aus einer Liste in der Reihenfolge von SPRACHEN.
 *
 * @param {...string} t  en, de, ru, pt, nl, fr, it, es, pl, uk, zh-cn
 * @returns {Record<string, string>} Text je Sprache
 */
const L = (...t) => Object.fromEntries(SPRACHEN.map((s, i) => [s, t[i]]));

/** Alle Texte der Regelungs-Oberflaeche. Platzhalter in geschweiften Klammern. */
const TEXTE = {
    // ---- Lesezeilen 1.2.7: Raumtemperatur auf der Gerätekarte, Solarüberschuss im Reiter "Regelung"
    rlRaum: L(
        'Room: {wert} · {quelle}',
        'Raum: {wert} · {quelle}',
        'Помещение: {wert} · {quelle}',
        'Divisão: {wert} · {quelle}',
        'Kamer: {wert} · {quelle}',
        'Pièce : {wert} · {quelle}',
        'Stanza: {wert} · {quelle}',
        'Habitación: {wert} · {quelle}',
        'Pomieszczenie: {wert} · {quelle}',
        'Приміщення: {wert} · {quelle}',
        '房间：{wert} · {quelle}',
    ),
    rlKeinWert: L(
        'Room: no value yet',
        'Raum: noch kein Wert',
        'Помещение: значения ещё нет',
        'Divisão: ainda sem valor',
        'Kamer: nog geen waarde',
        'Pièce : pas encore de valeur',
        'Stanza: ancora nessun valore',
        'Habitación: aún sin valor',
        'Pomieszczenie: jeszcze brak wartości',
        'Приміщення: значення ще немає',
        '房间：暂无数值',
    ),
    rlAendern: L(
        'change the room sensor in the tab “{reiter}”',
        'Raumsensor ändern im Reiter „{reiter}“',
        'датчик помещения меняется на вкладке «{reiter}»',
        'alterar o sensor da divisão no separador «{reiter}»',
        'kamersensor wijzigen op het tabblad ‘{reiter}’',
        'modifier le capteur de pièce dans l’onglet « {reiter} »',
        'cambiare il sensore della stanza nella scheda «{reiter}»',
        'cambiar el sensor de la habitación en la pestaña «{reiter}»',
        'zmiana czujnika pomieszczenia na karcie „{reiter}”',
        'датчик приміщення змінюється на вкладці «{reiter}»',
        '在“{reiter}”选项卡中更改房间传感器',
    ),
    // ---- Geraetekarte: Solarueberschuss (Statuszeile und vierter Schalter)
    solarUeberschuss: L(
        'Solar surplus',
        'Solarüberschuss',
        'Солнечный излишек',
        'Excedente solar',
        'Zonne-overschot',
        'Excédent solaire',
        'Eccedenza solare',
        'Excedente solar',
        'Nadwyżka solarna',
        'Сонячний надлишок',
        '光伏盈余',
    ),
    ueSonneHeizt: L(
        'Sun heats',
        'Sonne heizt',
        'Солнце греет',
        'O sol aquece',
        'Zon verwarmt',
        'Le soleil chauffe',
        'Il sole riscalda',
        'El sol calienta',
        'Słońce grzeje',
        'Сонце гріє',
        '太阳能制热',
    ),
    ueSonneKuehlt: L(
        'Sun cools',
        'Sonne kühlt',
        'Солнце охлаждает',
        'O sol arrefece',
        'Zon koelt',
        'Le soleil refroidit',
        'Il sole raffresca',
        'El sol enfría',
        'Słońce chłodzi',
        'Сонце охолоджує',
        '太阳能制冷',
    ),
    ueWartetSonne: L(
        'waiting for sun',
        'wartet auf Sonne',
        'ждёт солнца',
        'à espera de sol',
        'wacht op zon',
        'attend le soleil',
        'attende il sole',
        'esperando sol',
        'czeka na słońce',
        'чекає на сонце',
        '等待日照',
    ),
    ueWartetAkku: L(
        'waiting for battery',
        'wartet auf Akku',
        'ждёт аккумулятор',
        'à espera da bateria',
        'wacht op accu',
        'attend la batterie',
        'attende la batteria',
        'esperando batería',
        'czeka na akumulator',
        'чекає на акумулятор',
        '等待电池',
    ),
    ueWartetZeitplan: L(
        'waiting for schedule',
        'wartet auf Zeitplan',
        'ждёт расписание',
        'à espera do horário',
        'wacht op schema',
        'attend le programme',
        'attende il programma',
        'esperando horario',
        'czeka na harmonogram',
        'чекає на розклад',
        '等待时间表',
    ),
    ueWartetPause: L(
        'waiting (pause)',
        'wartet (Pause)',
        'ждёт (пауза)',
        'à espera (pausa)',
        'wacht (pauze)',
        'attend (pause)',
        'attende (pausa)',
        'esperando (pausa)',
        'czeka (przerwa)',
        'чекає (пауза)',
        '等待（暂停）',
    ),
    ueRaumPasst: L(
        'room is fine',
        'Raum passt',
        'в помещении комфортно',
        'divisão está bem',
        'kamer is goed',
        'pièce correcte',
        'stanza a posto',
        'habitación bien',
        'pomieszczenie w normie',
        'у приміщенні комфортно',
        '室温合适',
    ),
    ueAkkuVoll: L(
        'battery charges full first',
        'Akku lädt erst voll',
        'сначала полный заряд',
        'bateria carrega primeiro',
        'accu laadt eerst vol',
        'batterie d’abord pleine',
        'prima batteria piena',
        'batería se carga primero',
        'najpierw pełny akumulator',
        'спершу повний заряд',
        '先充满电池',
    ),
    ueAkkuLeer: L(
        'battery too low',
        'Akku zu leer',
        'аккумулятор разряжен',
        'bateria demasiado baixa',
        'accu te leeg',
        'batterie trop faible',
        'batteria troppo scarica',
        'batería demasiado baja',
        'akumulator za słaby',
        'акумулятор розряджений',
        '电池电量过低',
    ),
    ueDatenAlt: L(
        'solar data stale',
        'Solardaten alt',
        'данные солнца устарели',
        'dados solares antigos',
        'zonnegegevens oud',
        'données solaires périmées',
        'dati solari vecchi',
        'datos solares antiguos',
        'stare dane słoneczne',
        'дані сонця застарілі',
        '光伏数据过旧',
    ),
    // ---- Geraetekarte
    regelung: L(
        'Control',
        'Regelung',
        'Регулирование',
        'Regulação',
        'Regeling',
        'Régulation',
        'Regolazione',
        'Regulación',
        'Regulacja',
        'Регулювання',
        '调节',
    ),
    zOk: L(
        'active',
        'aktiv',
        'активно',
        'ativa',
        'actief',
        'active',
        'attiva',
        'activa',
        'aktywna',
        'активне',
        '运行中',
    ),
    zHand: L(
        'manual override',
        'Handeingriff',
        'ручное вмешательство',
        'intervenção manual',
        'handmatige ingreep',
        'intervention manuelle',
        'intervento manuale',
        'intervención manual',
        'ingerencja ręczna',
        'ручне втручання',
        '手动干预',
    ),
    zGestoert: L(
        'fault',
        'gestört',
        'неисправность',
        'avaria',
        'storing',
        'en défaut',
        'anomalia',
        'avería',
        'usterka',
        'несправність',
        '故障',
    ),
    zOffline: L(
        'no connection',
        'keine Verbindung',
        'нет связи',
        'sem ligação',
        'geen verbinding',
        'pas de connexion',
        'nessuna connessione',
        'sin conexión',
        'brak połączenia',
        'немає зв’язку',
        '无连接',
    ),
    zAus: L(
        'switched off',
        'ausgeschaltet',
        'выключено',
        'desligada',
        'uitgeschakeld',
        'désactivée',
        'disattivata',
        'desactivada',
        'wyłączona',
        'вимкнено',
        '已关闭',
    ),
    probelauf: L(
        'Dry run',
        'Probelauf',
        'Пробный режим',
        'Modo de teste',
        'Proefdraai',
        'Marche d’essai',
        'Funzionamento di prova',
        'Modo de prueba',
        'Tryb próbny',
        'Пробний режим',
        '试运行',
    ),
    grenze: L(
        'Power limit',
        'Leistungsgrenze',
        'Ограничение мощности',
        'Limite de potência',
        'Vermogensgrens',
        'Limite de puissance',
        'Limite di potenza',
        'Límite de potencia',
        'Limit mocy',
        'Обмеження потужності',
        '功率上限',
    ),
    nichtGesendet: L(
        'Dry run: not sent',
        'Probelauf: nicht gesendet',
        'Пробный режим: не отправлено',
        'Modo de teste: não enviado',
        'Proefdraai: niet verzonden',
        'Marche d’essai : non envoyé',
        'Prova: non inviato',
        'Modo de prueba: no enviado',
        'Tryb próbny: nie wysłano',
        'Пробний режим: не надіслано',
        '试运行：未发送',
    ),
    nichtUnterstuetzt: L(
        'not supported by this unit',
        'von dieser Anlage nicht unterstützt',
        'не поддерживается этим устройством',
        'não suportado por este aparelho',
        'niet ondersteund door dit toestel',
        'non pris en charge par cet appareil',
        'non supportato da questo apparecchio',
        'no compatible con este equipo',
        'nieobsługiwane przez to urządzenie',
        'не підтримується цим пристроєм',
        '此设备不支持',
    ),
    grenzeAus: L(
        'not limited',
        'nicht begrenzt',
        'без ограничения',
        'sem limite',
        'niet begrensd',
        'non limitée',
        'non limitata',
        'sin límite',
        'bez limitu',
        'без обмеження',
        '不限制',
    ),
    szene: L(
        'Temperature level',
        'Temperaturstufe',
        'Температурный уровень',
        'Nível de temperatura',
        'Temperatuurniveau',
        'Niveau de température',
        'Livello di temperatura',
        'Nivel de temperatura',
        'Poziom temperatury',
        'Температурний рівень',
        '温度档位',
    ),
    naechste: L(
        'Next switch',
        'Nächste Schaltung',
        'След. переключение',
        'Próxima comutação',
        'Volgende schakeling',
        'Prochaine commutation',
        'Prossima commutazione',
        'Próxima conmutación',
        'Następne przełączenie',
        'Наступне перемикання',
        '下次切换',
    ),
    keinPlan: L(
        'no weekly schedule',
        'kein Wochenplan',
        'нет недельного расписания',
        'sem programa semanal',
        'geen weekschema',
        'pas de programme hebdomadaire',
        'nessun programma settimanale',
        'sin programa semanal',
        'brak harmonogramu tygodniowego',
        'немає тижневого розкладу',
        '无周计划',
    ),
    automatik: L(
        'Automation',
        'Automatik',
        'Автоматика',
        'Automatismo',
        'Automatisering',
        'Automatisme',
        'Automatismo',
        'Automatismo',
        'Automatyka',
        'Автоматика',
        '自动功能',
    ),
    automatikSofort: L(
        'Takes effect at once – no saving needed',
        'Wirkt sofort – ohne Speichern',
        'Действует сразу – без сохранения',
        'Efeito imediato – sem guardar',
        'Werkt direct – zonder opslaan',
        'Effet immédiat – sans enregistrer',
        'Effetto immediato – senza salvare',
        'Efecto inmediato – sin guardar',
        'Działa od razu – bez zapisywania',
        'Діє одразу – без збереження',
        '立即生效，无需保存',
    ),
    tipBedarfAn: L(
        'Demand control is on – click to switch it off',
        'Bedarfsregelung ist an – Klick schaltet sie aus',
        'Регулирование по потребности включено – нажмите, чтобы выключить',
        'Regulação por necessidade ligada – clique para desligar',
        'Vraagregeling staat aan – klik om uit te schakelen',
        'Régulation selon le besoin active – cliquer pour la désactiver',
        'Regolazione in base al fabbisogno attiva – clic per disattivarla',
        'Regulación por demanda activada – clic para desactivarla',
        'Regulacja według zapotrzebowania włączona – kliknij, aby wyłączyć',
        'Регулювання за потребою увімкнено – натисніть, щоб вимкнути',
        '按需调节已开启——点击关闭',
    ),
    tipBedarfAus: L(
        'Demand control is off – click to switch it on',
        'Bedarfsregelung ist aus – Klick schaltet sie ein',
        'Регулирование по потребности выключено – нажмите, чтобы включить',
        'Regulação por necessidade desligada – clique para ligar',
        'Vraagregeling staat uit – klik om in te schakelen',
        'Régulation selon le besoin inactive – cliquer pour l’activer',
        'Regolazione in base al fabbisogno disattivata – clic per attivarla',
        'Regulación por demanda desactivada – clic para activarla',
        'Regulacja według zapotrzebowania wyłączona – kliknij, aby włączyć',
        'Регулювання за потребою вимкнено – натисніть, щоб увімкнути',
        '按需调节已关闭——点击开启',
    ),
    tipFeuchteAn: L(
        'Humidity control is on – click to switch it off',
        'Feuchteregelung ist an – Klick schaltet sie aus',
        'Регулирование влажности включено – нажмите, чтобы выключить',
        'Regulação de humidade ligada – clique para desligar',
        'Vochtregeling staat aan – klik om uit te schakelen',
        'Régulation d’humidité active – cliquer pour la désactiver',
        'Regolazione dell’umidità attiva – clic per disattivarla',
        'Regulación de humedad activada – clic para desactivarla',
        'Regulacja wilgotności włączona – kliknij, aby wyłączyć',
        'Регулювання вологості увімкнено – натисніть, щоб вимкнути',
        '湿度调节已开启——点击关闭',
    ),
    tipFeuchteAus: L(
        'Humidity control is off – click to switch it on',
        'Feuchteregelung ist aus – Klick schaltet sie ein',
        'Регулирование влажности выключено – нажмите, чтобы включить',
        'Regulação de humidade desligada – clique para ligar',
        'Vochtregeling staat uit – klik om in te schakelen',
        'Régulation d’humidité inactive – cliquer pour l’activer',
        'Regolazione dell’umidità disattivata – clic per attivarla',
        'Regulación de humedad desactivada – clic para activarla',
        'Regulacja wilgotności wyłączona – kliknij, aby włączyć',
        'Регулювання вологості вимкнено – натисніть, щоб увімкнути',
        '湿度调节已关闭——点击开启',
    ),
    tipPlanAn: L(
        'Weekly schedule is on – click to switch it off',
        'Wochenplan ist an – Klick schaltet ihn aus',
        'Недельное расписание включено – нажмите, чтобы выключить',
        'Programa semanal ligado – clique para desligar',
        'Weekschema staat aan – klik om uit te schakelen',
        'Programme hebdomadaire actif – cliquer pour le désactiver',
        'Programma settimanale attivo – clic per disattivarlo',
        'Programa semanal activado – clic para desactivarlo',
        'Harmonogram tygodniowy włączony – kliknij, aby wyłączyć',
        'Тижневий розклад увімкнено – натисніть, щоб вимкнути',
        '周计划已开启——点击关闭',
    ),
    tipPlanAus: L(
        'Weekly schedule is off – click to switch it on',
        'Wochenplan ist aus – Klick schaltet ihn ein',
        'Недельное расписание выключено – нажмите, чтобы включить',
        'Programa semanal desligado – clique para ligar',
        'Weekschema staat uit – klik om in te schakelen',
        'Programme hebdomadaire inactif – cliquer pour l’activer',
        'Programma settimanale disattivato – clic per attivarlo',
        'Programa semanal desactivado – clic para activarlo',
        'Harmonogram tygodniowy wyłączony – kliknij, aby włączyć',
        'Тижневий розклад вимкнено – натисніть, щоб увімкнути',
        '周计划已关闭——点击开启',
    ),
    handBis: L(
        'Manual override. Schedule and temperature levels wait until',
        'Handeingriff. Plan und Temperaturstufen warten bis',
        'Ручное вмешательство. Расписание и температурные уровни ждут до',
        'Intervenção manual. Programa e níveis de temperatura aguardam até',
        'Handmatige ingreep. Schema en temperatuurniveaus wachten tot',
        'Intervention manuelle. Programme et niveaux de température attendent jusqu’à',
        'Intervento manuale. Programma e livelli di temperatura attendono fino alle',
        'Intervención manual. Programa y niveles de temperatura esperan hasta',
        'Ingerencja ręczna. Harmonogram i poziomy temperatury czekają do',
        'Ручне втручання. Розклад і температурні рівні чекають до',
        '手动干预。计划和温度档位等待至',
    ),
    tipFreigeben: L(
        'Applies the temperature level of the schedule again at once',
        'Setzt sofort wieder die Temperaturstufe des Plans',
        'Сразу снова применяет температурный уровень расписания',
        'Aplica de imediato novamente o nível de temperatura do programa',
        'Stelt meteen weer het temperatuurniveau van het schema in',
        'Applique de nouveau immédiatement le niveau de température du programme',
        'Applica subito di nuovo il livello di temperatura del programma',
        'Aplica de inmediato otra vez el nivel de temperatura del programa',
        'Od razu ponownie ustawia poziom temperatury z harmonogramu',
        'Одразу знову застосовує температурний рівень розкладу',
        '立即重新应用计划中的温度档位',
    ),
    ruht: L(
        'rests (module controls itself)',
        'ruht (Modul regelt selbst)',
        'неактивно (регулирует сам модуль)',
        'em repouso (o módulo regula sozinho)',
        'rust (module regelt zelf)',
        'au repos (le module régule lui-même)',
        'a riposo (il modulo regola da sé)',
        'en reposo (el módulo regula solo)',
        'wstrzymano (reguluje sam moduł)',
        'неактивне (регулює сам модуль)',
        '暂停（模块自行调节）',
    ),
    kopieFehlt: L(
        'Choose two different units that both have an entry.',
        'Zwei verschiedene Geräte wählen, die beide einen Eintrag haben.',
        'Выберите два разных устройства, у каждого из которых есть запись.',
        'Escolha dois aparelhos diferentes que tenham ambos uma entrada.',
        'Kies twee verschillende toestellen die elk een item hebben.',
        'Choisissez deux appareils différents ayant chacun une entrée.',
        'Scegli due dispositivi diversi che abbiano entrambi una voce.',
        'Elige dos equipos distintos que tengan ambos una entrada.',
        'Wybierz dwa różne urządzenia, z których każde ma wpis.',
        'Виберіть два різні пристрої, кожен з яких має запис.',
        '请选择两台不同且都有条目的设备。',
    ),
    fortsetzen: L(
        'End manual override',
        'Handeingriff beenden',
        'Завершить ручное вмешательство',
        'Terminar intervenção manual',
        'Handmatige ingreep beëindigen',
        'Terminer l’intervention manuelle',
        'Termina intervento manuale',
        'Finalizar intervención manual',
        'Zakończ ingerencję ręczną',
        'Завершити ручне втручання',
        '结束手动干预',
    ),
    fuehler: L(
        'Sensors',
        'Sensoren',
        'Датчики',
        'Sensores',
        'Sensoren',
        'Capteurs',
        'Sensori',
        'Sensores',
        'Czujniki',
        'Датчики',
        '传感器',
    ),
    fAussen: L(
        'Outside',
        'Außen',
        'Снаружи',
        'Exterior',
        'Buiten',
        'Extérieur',
        'Esterno',
        'Exterior',
        'Zewnątrz',
        'Зовні',
        '室外',
    ),
    fRaum: L(
        'Room',
        'Raum',
        'Помещение',
        'Divisão',
        'Kamer',
        'Pièce',
        'Ambiente',
        'Habitación',
        'Pomieszczenie',
        'Приміщення',
        '室内',
    ),
    fFeuchte: L(
        'Humidity',
        'Feuchte',
        'Влажность',
        'Humidade',
        'Vochtigheid',
        'Humidité',
        'Umidità',
        'Humedad',
        'Wilgotność',
        'Вологість',
        '湿度',
    ),
    fFehlt: L(
        'missing',
        'fehlt',
        'нет данных',
        'em falta',
        'ontbreekt',
        'manquant',
        'mancante',
        'falta',
        'brak',
        'немає даних',
        '缺失',
    ),
    fRueckfall: L(
        'fallback',
        'Rückfall',
        'резервный датчик',
        'recurso',
        'terugval',
        'repli',
        'ripiego',
        'reserva',
        'zastępczy',
        'резервний датчик',
        '回退',
    ),
    aktWochenplan: L(
        'Weekly schedule',
        'Wochenplan',
        'Расписание',
        'Programa semanal',
        'Weekschema',
        'Programme hebdo',
        'Programma settimanale',
        'Programa semanal',
        'Harmonogram',
        'Розклад',
        '周计划',
    ),
    aktDetails: L(
        'Show how the control decides',
        'Zeigen, wie die Regelung entscheidet',
        'Показать, как принимается решение',
        'Mostrar como a regulação decide',
        'Tonen hoe de regeling beslist',
        'Montrer comment la régulation décide',
        'Mostra come decide la regolazione',
        'Mostrar cómo decide la regulación',
        'Pokaż, jak decyduje regulacja',
        'Показати, як ухвалюється рішення',
        '显示调节的决策过程',
    ),
    // ---- Details-Dialog
    detailsTitel: L(
        'Control of {name}',
        'Regelung von {name}',
        'Регулирование: {name}',
        'Regulação de {name}',
        'Regeling van {name}',
        'Régulation de {name}',
        'Regolazione di {name}',
        'Regulación de {name}',
        'Regulacja: {name}',
        'Регулювання: {name}',
        '{name} 的调节',
    ),
    probeBanner: L(
        'Dry run. The adapter calculates everything but sends nothing to the unit.',
        'Probelauf. Der Adapter rechnet alles mit, sendet aber nichts an die Anlage.',
        'Пробный режим. Адаптер всё рассчитывает, но ничего не отправляет на устройство.',
        'Modo de teste. O adaptador calcula tudo, mas não envia nada para o aparelho.',
        'Proefdraai. De adapter rekent alles mee, maar stuurt niets naar het toestel.',
        'Marche d’essai. L’adaptateur calcule tout mais n’envoie rien à l’appareil.',
        'Funzionamento di prova. L’adattatore calcola tutto ma non invia nulla all’apparecchio.',
        'Modo de prueba. El adaptador lo calcula todo, pero no envía nada al equipo.',
        'Tryb próbny. Adapter wszystko oblicza, ale niczego nie wysyła do urządzenia.',
        'Пробний режим. Адаптер усе розраховує, але нічого не надсилає на пристрій.',
        '试运行。适配器只做计算，不向设备发送任何指令。',
    ),
    rechenweg: L(
        'How the adapter decides right now',
        'So entscheidet der Adapter gerade',
        'Как адаптер решает сейчас',
        'Como o adaptador decide neste momento',
        'Zo beslist de adapter op dit moment',
        'Comment l’adaptateur décide en ce moment',
        'Come decide l’adattatore in questo momento',
        'Cómo decide el adaptador ahora mismo',
        'Jak adapter decyduje w tej chwili',
        'Як адаптер вирішує зараз',
        '适配器当前的决策依据',
    ),
    verlaufTitel: L(
        'Power limit, last 24 hours',
        'Leistungsgrenze, letzte 24 Stunden',
        'Ограничение мощности за последние 24 часа',
        'Limite de potência, últimas 24 horas',
        'Vermogensgrens, laatste 24 uur',
        'Limite de puissance, 24 dernières heures',
        'Limite di potenza, ultime 24 ore',
        'Límite de potencia, últimas 24 horas',
        'Limit mocy, ostatnie 24 godziny',
        'Обмеження потужності за останні 24 години',
        '功率上限，最近 24 小时',
    ),
    kennlinieHeizen: L(
        'Heating curve',
        'Heizkennlinie',
        'Кривая отопления',
        'Curva de aquecimento',
        'Stooklijn',
        'Courbe de chauffe',
        'Curva di riscaldamento',
        'Curva de calefacción',
        'Krzywa grzewcza',
        'Крива опалення',
        '制热曲线',
    ),
    kennlinieKuehlen: L(
        'Cooling curve',
        'Kühlkennlinie',
        'Кривая охлаждения',
        'Curva de arrefecimento',
        'Koelcurve',
        'Courbe de refroidissement',
        'Curva di raffreddamento',
        'Curva de refrigeración',
        'Krzywa chłodzenia',
        'Крива охолодження',
        '制冷曲线',
    ),
    untergrenze: L(
        'Lower limit',
        'Untergrenze',
        'Нижняя граница',
        'Limite inferior',
        'Ondergrens',
        'Limite basse',
        'Limite inferiore',
        'Límite inferior',
        'Dolna granica',
        'Нижня межа',
        '下限',
    ),
    obergrenze: L(
        'Upper limit',
        'Obergrenze',
        'Верхняя граница',
        'Limite superior',
        'Bovengrens',
        'Limite haute',
        'Limite superiore',
        'Límite superior',
        'Górna granica',
        'Верхня межа',
        '上限',
    ),
    wuerdeSenden: L(
        'would send {p} %',
        'würde senden {p} %',
        'отправил бы {p} %',
        'enviaria {p} %',
        'zou {p} % sturen',
        'enverrait {p} %',
        'invierebbe {p} %',
        'enviaría {p} %',
        'wysłałby {p} %',
        'надіслав би {p} %',
        '将发送 {p} %',
    ),
    sendet: L(
        'power limit {p} %',
        'Leistungsgrenze {p} %',
        'ограничение мощности {p} %',
        'limite de potência {p} %',
        'vermogensgrens {p} %',
        'limite de puissance {p} %',
        'limite di potenza {p} %',
        'límite de potencia {p} %',
        'limit mocy {p} %',
        'обмеження потужності {p} %',
        '功率上限 {p} %',
    ),
    unterzeile: L(
        'raw {r} % · outside {t} °C',
        'roh {r} % · außen {t} °C',
        'расчёт {r} % · снаружи {t} °C',
        'bruto {r} % · exterior {t} °C',
        'ruw {r} % · buiten {t} °C',
        'brut {r} % · extérieur {t} °C',
        'grezzo {r} % · esterno {t} °C',
        'bruto {r} % · exterior {t} °C',
        'surowo {r} % · na zewnątrz {t} °C',
        'розрахунок {r} % · зовні {t} °C',
        '原始值 {r} % · 室外 {t} °C',
    ),
    aussenBei: L(
        'outside {t} °C',
        'außen {t} °C',
        'снаружи {t} °C',
        'exterior {t} °C',
        'buiten {t} °C',
        'extérieur {t} °C',
        'esterno {t} °C',
        'exterior {t} °C',
        'na zewnątrz {t} °C',
        'зовні {t} °C',
        '室外 {t} °C',
    ),
    verlaufLeer: L(
        'No power limit in the last 24 hours',
        'Keine Leistungsgrenze in den letzten 24 Stunden',
        'За последние 24 часа ограничений не было',
        'Sem limite de potência nas últimas 24 horas',
        'Geen vermogensgrens in de laatste 24 uur',
        'Aucune limite de puissance ces 24 dernières heures',
        'Nessun limite di potenza nelle ultime 24 ore',
        'Sin límite de potencia en las últimas 24 horas',
        'Brak limitu mocy w ostatnich 24 godzinach',
        'За останні 24 години обмежень не було',
        '最近 24 小时没有功率上限',
    ),
    jetzt: L('now', 'jetzt', 'сейчас', 'agora', 'nu', 'maintenant', 'adesso', 'ahora', 'teraz', 'зараз', '现在'),
    stunde: L('h', 'h', 'ч', 'h', 'u', 'h', 'h', 'h', 'h', 'год', '小时'),
    werRegelt: L(
        'Who controls',
        'Wer regelt',
        'Кто регулирует',
        'Quem regula',
        'Wie regelt',
        'Qui régule',
        'Chi regola',
        'Quién regula',
        'Kto reguluje',
        'Хто регулює',
        '由谁调节',
    ),
    betriebAdapter: L(
        'ioBroker adapter controls',
        'ioBroker-Adapter regelt',
        'Регулирует адаптер ioBroker',
        'O adaptador ioBroker regula',
        'ioBroker-adapter regelt',
        'L’adaptateur ioBroker régule',
        'L’adattatore ioBroker regola',
        'El adaptador ioBroker regula',
        'Reguluje adapter ioBroker',
        'Регулює адаптер ioBroker',
        '由 ioBroker 适配器调节',
    ),
    betriebFaikout: L(
        'Faikout module controls itself',
        'Faikout-Modul regelt selbst',
        'Регулирует сам модуль Faikout',
        'O módulo Faikout regula sozinho',
        'Faikout-module regelt zelf',
        'Le module Faikout régule lui-même',
        'Il modulo Faikout regola da sé',
        'El módulo Faikout regula solo',
        'Reguluje sam moduł Faikout',
        'Регулює сам модуль Faikout',
        '由 Faikout 模块自行调节',
    ),
    keineDaten: L(
        'This unit has not reported since the adapter started.',
        'Diese Anlage hat sich seit dem Start des Adapters noch nicht gemeldet.',
        'Это устройство ещё не выходило на связь после запуска адаптера.',
        'Este aparelho ainda não comunicou desde o arranque do adaptador.',
        'Dit toestel heeft zich sinds de start van de adapter nog niet gemeld.',
        'Cet appareil ne s’est pas encore signalé depuis le démarrage de l’adaptateur.',
        'Questo apparecchio non si è ancora fatto vivo dall’avvio dell’adattatore.',
        'Este equipo aún no se ha comunicado desde el inicio del adaptador.',
        'To urządzenie nie zgłosiło się jeszcze od uruchomienia adaptera.',
        'Цей пристрій ще не виходив на зв’язок після запуску адаптера.',
        '适配器启动后，此设备尚未上报。',
    ),
    qBle: L(
        'BLE sensor on the module',
        'BLE-Sensor am Modul',
        'BLE-датчик на модуле',
        'Sensor BLE no módulo',
        'BLE-sensor aan de module',
        'Capteur BLE sur le module',
        'Sensore BLE sul modulo',
        'Sensor BLE en el módulo',
        'Czujnik BLE przy module',
        'BLE-датчик на модулі',
        '模块上的 BLE 传感器',
    ),
    qDp: L(
        'Data point',
        'Datenpunkt',
        'Точка данных',
        'Ponto de dados',
        'Datapunt',
        'Point de données',
        'Punto dati',
        'Punto de datos',
        'Punkt danych',
        'Точка даних',
        '数据点',
    ),
    qIntern: L(
        'Sensor of the unit',
        'Sensor der Anlage',
        'Датчик устройства',
        'Sensor do aparelho',
        'Sensor van het toestel',
        'Capteur de l’appareil',
        'Sensore dell’apparecchio',
        'Sensor del equipo',
        'Czujnik urządzenia',
        'Датчик пристрою',
        '设备自带传感器',
    ),
    // ---- Wochenplan-Dialog
    planTitel: L(
        'Weekly schedule of {name}',
        'Wochenplan von {name}',
        'Недельное расписание: {name}',
        'Programa semanal de {name}',
        'Weekschema van {name}',
        'Programme hebdomadaire de {name}',
        'Programma settimanale di {name}',
        'Programa semanal de {name}',
        'Harmonogram tygodniowy: {name}',
        'Тижневий розклад: {name}',
        '{name} 的周计划',
    ),
    pTagKopieren: L(
        'Copy day',
        'Tag kopieren',
        'Копировать день',
        'Copiar dia',
        'Dag kopiëren',
        'Copier le jour',
        'Copia giorno',
        'Copiar día',
        'Kopiuj dzień',
        'Копіювати день',
        '复制当天',
    ),
    pTagEinfuegen: L(
        'Paste day',
        'Tag einfügen',
        'Вставить день',
        'Colar dia',
        'Dag plakken',
        'Coller le jour',
        'Incolla giorno',
        'Pegar día',
        'Wklej dzień',
        'Вставити день',
        '粘贴当天',
    ),
    pNeu: L(
        '+ switching time',
        '+ Schaltpunkt',
        '+ точка переключения',
        '+ comutação',
        '+ schakelpunt',
        '+ commutation',
        '+ commutazione',
        '+ conmutación',
        '+ punkt przełączenia',
        '+ точка перемикання',
        '+ 切换点',
    ),
    pNeuUm: L(
        'New switching time at {time}',
        'Neuer Schaltpunkt um {time}',
        'Новая точка переключения в {time}',
        'Nova comutação às {time}',
        'Nieuw schakelpunt om {time}',
        'Nouvelle commutation à {time}',
        'Nuova commutazione alle {time}',
        'Nueva conmutación a las {time}',
        'Nowy punkt przełączenia o {time}',
        'Нова точка перемикання о {time}',
        '在 {time} 新增切换点',
    ),
    pLoeschen: L(
        'Delete',
        'Löschen',
        'Удалить',
        'Eliminar',
        'Verwijderen',
        'Supprimer',
        'Elimina',
        'Eliminar',
        'Usuń',
        'Видалити',
        '删除',
    ),
    pLoeschenFrage: L(
        'Delete the switching time {time}?',
        'Schaltpunkt {time} löschen?',
        'Удалить точку переключения {time}?',
        'Eliminar a comutação {time}?',
        'Schakelpunt {time} verwijderen?',
        'Supprimer la commutation {time} ?',
        'Eliminare la commutazione {time}?',
        '¿Eliminar la conmutación {time}?',
        'Usunąć punkt przełączenia {time}?',
        'Видалити точку перемикання {time}?',
        '删除切换点 {time}？',
    ),
    pAbbrechen: L(
        'Cancel',
        'Abbrechen',
        'Отмена',
        'Cancelar',
        'Annuleren',
        'Annuler',
        'Annulla',
        'Cancelar',
        'Anuluj',
        'Скасувати',
        '取消',
    ),
    pKopiert: L(
        '{tag} copied – now click the paste symbol of another day',
        '{tag} kopiert – jetzt das Einfügen-Symbol eines anderen Tages klicken',
        '{tag}: скопировано – теперь нажмите значок вставки у другого дня',
        '{tag} copiado – clique agora no símbolo de colar de outro dia',
        '{tag} gekopieerd – klik nu op het plaksymbool van een andere dag',
        '{tag} copié – cliquez maintenant sur le symbole coller d’un autre jour',
        '{tag} copiato – ora fai clic sul simbolo incolla di un altro giorno',
        '{tag} copiado – ahora haz clic en el símbolo de pegar de otro día',
        '{tag} skopiowano – teraz kliknij symbol wklejania innego dnia',
        '{tag}: скопійовано – тепер натисніть значок вставлення біля іншого дня',
        '已复制{tag}——现在点击另一天的粘贴图标',
    ),
    pSchaltpunkte: L(
        'switching times',
        'Schaltpunkte',
        'точек переключения',
        'comutações',
        'schakelpunten',
        'commutations',
        'commutazioni',
        'conmutaciones',
        'punktów przełączenia',
        'точок перемикання',
        '个切换点',
    ),
    pHinweis: L(
        'Click into a block: new switching time there. Drag a line: move the switching time (15-minute steps). Click a line: choose another level or delete it.',
        'In einen Block klicken: neuer Schaltpunkt an dieser Stelle. Linie ziehen: Schaltzeit verschieben (15-Minuten-Schritte). Linie anklicken: andere Stufe wählen oder löschen.',
        'Щелчок по блоку: новая точка переключения в этом месте. Перетаскивание линии: сдвиг времени (шаг 15 минут). Щелчок по линии: выбрать другой уровень или удалить.',
        'Clique num bloco: nova comutação nesse ponto. Arraste uma linha: desloca a hora (passos de 15 minutos). Clique numa linha: escolher outro nível ou eliminar.',
        'Klik in een blok: nieuw schakelpunt op die plek. Lijn slepen: schakeltijd verschuiven (stappen van 15 minuten). Lijn aanklikken: ander niveau kiezen of verwijderen.',
        'Cliquer dans un bloc : nouvelle commutation à cet endroit. Faire glisser une ligne : déplacer l’heure (pas de 15 minutes). Cliquer sur une ligne : choisir un autre niveau ou supprimer.',
        'Clic in un blocco: nuova commutazione in quel punto. Trascina una linea: sposta l’orario (passi di 15 minuti). Clic su una linea: scegli un altro livello o elimina.',
        'Clic en un bloque: nueva conmutación en ese punto. Arrastrar una línea: mover la hora (pasos de 15 minutos). Clic en una línea: elegir otro nivel o eliminar.',
        'Kliknij w blok: nowy punkt przełączenia w tym miejscu. Przeciągnij linię: przesuń godzinę (krok 15 minut). Kliknij linię: wybierz inny poziom lub usuń.',
        'Клацання по блоку: нова точка перемикання в цьому місці. Перетягування лінії: зсув часу (крок 15 хвилин). Клацання по лінії: вибрати інший рівень або видалити.',
        '点击色块：在该处新增切换点。拖动分隔线：移动切换时间（15 分钟一档）。点击分隔线：选择其他档位或删除。',
    ),
    pSzeneAb: L(
        'Level from {time}',
        'Stufe ab {time}',
        'Уровень с {time}',
        'Nível a partir das {time}',
        'Niveau vanaf {time}',
        'Niveau à partir de {time}',
        'Livello dalle {time}',
        'Nivel desde las {time}',
        'Poziom od {time}',
        'Рівень з {time}',
        '{time} 起的档位',
    ),
    pVorgabe: L(
        'Load default schedule',
        'Vorgabeplan laden',
        'Загрузить стандартное расписание',
        'Carregar programa predefinido',
        'Standaardschema laden',
        'Charger le programme par défaut',
        'Carica programma predefinito',
        'Cargar programa predeterminado',
        'Wczytaj harmonogram domyślny',
        'Завантажити стандартний розклад',
        '载入默认计划',
    ),
    pAbwesenheit: L(
        'Absence',
        'Abwesenheit',
        'Отсутствие',
        'Ausência',
        'Afwezigheid',
        'Absence',
        'Assenza',
        'Ausencia',
        'Nieobecność',
        'Відсутність',
        '外出',
    ),
    pVon: L('from', 'von', 'с', 'de', 'van', 'du', 'dal', 'desde', 'od', 'з', '从'),
    pBis: L('until', 'bis', 'по', 'até', 'tot', 'au', 'al', 'hasta', 'do', 'по', '到'),
    pSzeneInZeit: L(
        'Temperature level during this time',
        'Temperaturstufe in dieser Zeit',
        'Температурный уровень на это время',
        'Nível de temperatura neste período',
        'Temperatuurniveau in deze periode',
        'Niveau de température pendant cette période',
        'Livello di temperatura in questo periodo',
        'Nivel de temperatura durante este tiempo',
        'Poziom temperatury w tym czasie',
        'Температурний рівень на цей час',
        '此期间的温度档位',
    ),
    pFeiertag: L(
        'On public holidays the Sunday schedule applies.',
        'An Feiertagen gilt der Sonntagsplan.',
        'В праздничные дни действует воскресное расписание.',
        'Nos feriados aplica-se o programa de domingo.',
        'Op feestdagen geldt het zondagsschema.',
        'Les jours fériés, le programme du dimanche s’applique.',
        'Nei giorni festivi vale il programma della domenica.',
        'En festivos se aplica el programa del domingo.',
        'W święta obowiązuje harmonogram niedzielny.',
        'У святкові дні діє недільний розклад.',
        '节假日按周日计划执行。',
    ),
    pPlanAus: L(
        'The weekly schedule of this unit is switched off. It only takes effect once it is switched on.',
        'Der Wochenplan dieser Anlage ist ausgeschaltet. Er wirkt erst, wenn er eingeschaltet wird.',
        'Недельное расписание этого устройства выключено. Оно начнёт действовать только после включения.',
        'O programa semanal deste aparelho está desligado. Só tem efeito depois de ligado.',
        'Het weekschema van dit toestel is uitgeschakeld. Het werkt pas nadat het is ingeschakeld.',
        'Le programme hebdomadaire de cet appareil est désactivé. Il n’agit qu’une fois activé.',
        'Il programma settimanale di questo apparecchio è disattivato. Ha effetto solo dopo l’attivazione.',
        'El programa semanal de este equipo está desactivado. Solo actúa cuando se activa.',
        'Harmonogram tygodniowy tego urządzenia jest wyłączony. Zadziała dopiero po włączeniu.',
        'Тижневий розклад цього пристрою вимкнено. Він почне діяти лише після ввімкнення.',
        '此设备的周计划已关闭，开启后才会生效。',
    ),
    pStufenVorlage: L(
        'Temperature levels from: global template',
        'Temperaturstufen aus: globale Vorlage',
        'Температурные уровни из: общий шаблон',
        'Níveis de temperatura de: modelo global',
        'Temperatuurniveaus uit: globaal sjabloon',
        'Niveaux de température issus de : modèle global',
        'Livelli di temperatura da: modello globale',
        'Niveles de temperatura de: plantilla global',
        'Poziomy temperatury z: szablon globalny',
        'Температурні рівні з: загальний шаблон',
        '温度档位来自：全局模板',
    ),
    pStufenEigen: L(
        'Temperature levels from: own levels of this unit',
        'Temperaturstufen aus: eigene Stufen dieser Anlage',
        'Температурные уровни из: собственные уровни этого устройства',
        'Níveis de temperatura de: níveis próprios deste aparelho',
        'Temperatuurniveaus uit: eigen niveaus van dit toestel',
        'Niveaux de température issus de : niveaux propres à cet appareil',
        'Livelli di temperatura da: livelli propri di questo apparecchio',
        'Niveles de temperatura de: niveles propios de este equipo',
        'Poziomy temperatury z: własne poziomy tego urządzenia',
        'Температурні рівні з: власні рівні цього пристрою',
        '温度档位来自：此设备自己的档位',
    ),
    pStufenNeu: L(
        'The level “{name}” is new and not saved yet. Save the settings first – then you can use it in the schedule of this unit.',
        'Die Stufe „{name}“ ist neu und noch nicht gespeichert. Speichere zuerst die Einstellungen – danach kannst du sie im Plan dieser Anlage verwenden.',
        'Уровень «{name}» новый и ещё не сохранён. Сначала сохраните настройки – после этого его можно использовать в расписании этого устройства.',
        'O nível «{name}» é novo e ainda não foi guardado. Guarde primeiro as definições – depois pode usá-lo no programa deste aparelho.',
        'Het niveau “{name}” is nieuw en nog niet opgeslagen. Sla eerst de instellingen op – daarna kun je het in het schema van dit toestel gebruiken.',
        'Le niveau « {name} » est nouveau et pas encore enregistré. Enregistrez d’abord les réglages – vous pourrez ensuite l’utiliser dans le programme de cet appareil.',
        'Il livello «{name}» è nuovo e non ancora salvato. Salva prima le impostazioni – poi potrai usarlo nel programma di questo apparecchio.',
        'El nivel «{name}» es nuevo y aún no está guardado. Guarda primero los ajustes; después podrás usarlo en el programa de este equipo.',
        'Poziom „{name}” jest nowy i jeszcze niezapisany. Najpierw zapisz ustawienia – potem możesz go użyć w harmonogramie tego urządzenia.',
        'Рівень «{name}» новий і ще не збережений. Спершу збережіть налаштування – після цього його можна використати в розкладі цього пристрою.',
        '档位“{name}”是新建的，尚未保存。请先保存设置，之后才能在此设备的计划中使用。',
    ),
    pStufenNeuMehrere: L(
        'These levels are new and not saved yet: {name}. Save the settings first – then you can use them in the schedule of this unit.',
        'Diese Stufen sind neu und noch nicht gespeichert: {name}. Speichere zuerst die Einstellungen – danach kannst du sie im Plan dieser Anlage verwenden.',
        'Эти уровни новые и ещё не сохранены: {name}. Сначала сохраните настройки – после этого их можно использовать в расписании этого устройства.',
        'Estes níveis são novos e ainda não foram guardados: {name}. Guarde primeiro as definições – depois pode usá-los no programa deste aparelho.',
        'Deze niveaus zijn nieuw en nog niet opgeslagen: {name}. Sla eerst de instellingen op – daarna kun je ze in het schema van dit toestel gebruiken.',
        'Ces niveaux sont nouveaux et pas encore enregistrés : {name}. Enregistrez d’abord les réglages – vous pourrez ensuite les utiliser dans le programme de cet appareil.',
        'Questi livelli sono nuovi e non ancora salvati: {name}. Salva prima le impostazioni – poi potrai usarli nel programma di questo apparecchio.',
        'Estos niveles son nuevos y aún no están guardados: {name}. Guarda primero los ajustes; después podrás usarlos en el programa de este equipo.',
        'Te poziomy są nowe i jeszcze niezapisane: {name}. Najpierw zapisz ustawienia – potem możesz ich użyć w harmonogramie tego urządzenia.',
        'Ці рівні нові й ще не збережені: {name}. Спершу збережіть налаштування – після цього їх можна використати в розкладі цього пристрою.',
        '以下档位是新建的，尚未保存：{name}。请先保存设置，之后才能在此设备的计划中使用。',
    ),
    pStufeNeuMarke: L(
        'new – save first',
        'neu – erst speichern',
        'новый – сначала сохраните',
        'novo – guarde primeiro',
        'nieuw – eerst opslaan',
        'nouveau – enregistrez d’abord',
        'nuovo – salva prima',
        'nuevo – guarda primero',
        'nowy – najpierw zapisz',
        'новий – спершу збережіть',
        '新建——请先保存',
    ),
    pAnlageAus: L(
        'unit off',
        'Anlage aus',
        'устройство выкл.',
        'aparelho desligado',
        'toestel uit',
        'appareil éteint',
        'apparecchio spento',
        'equipo apagado',
        'urządzenie wyłączone',
        'пристрій вимк.',
        '设备关闭',
    ),
    pMax: L('max.', 'max.', 'макс.', 'máx.', 'max.', 'max.', 'max.', 'máx.', 'maks.', 'макс.', '最高'),
    pAbwFehler: L(
        'Absence: the end must be later than the start.',
        'Abwesenheit: Das Ende muss nach dem Beginn liegen.',
        'Отсутствие: окончание должно быть позже начала.',
        'Ausência: o fim tem de ser depois do início.',
        'Afwezigheid: het einde moet na het begin liggen.',
        'Absence : la fin doit être postérieure au début.',
        'Assenza: la fine deve essere successiva all’inizio.',
        'Ausencia: el final debe ser posterior al inicio.',
        'Nieobecność: koniec musi być późniejszy niż początek.',
        'Відсутність: кінець має бути пізніше за початок.',
        '外出：结束时间必须晚于开始时间。',
    ),
    planFehler: L(
        'The weekly schedule was not saved: {grund}',
        'Der Wochenplan wurde nicht gespeichert: {grund}',
        'Недельное расписание не сохранено: {grund}',
        'O programa semanal não foi guardado: {grund}',
        'Het weekschema is niet opgeslagen: {grund}',
        'Le programme hebdomadaire n’a pas été enregistré : {grund}',
        'Il programma settimanale non è stato salvato: {grund}',
        'El programa semanal no se ha guardado: {grund}',
        'Harmonogram tygodniowy nie został zapisany: {grund}',
        'Тижневий розклад не збережено: {grund}',
        '周计划未保存：{grund}',
    ),
    planLeer: L(
        'the schedule has no switching time',
        'der Plan hat keinen Schaltpunkt',
        'в расписании нет ни одной точки переключения',
        'o programa não tem nenhuma comutação',
        'het schema heeft geen schakelpunt',
        'le programme ne contient aucune commutation',
        'il programma non contiene commutazioni',
        'el programa no tiene ninguna conmutación',
        'harmonogram nie ma żadnego punktu przełączenia',
        'у розкладі немає жодної точки перемикання',
        '计划中没有切换点',
    ),
    planEinschaltenFrage: L(
        'The weekly schedule is saved, but it is switched off for {name}. Switch it on now?',
        'Der Wochenplan ist gespeichert, für {name} aber ausgeschaltet. Jetzt einschalten?',
        'Недельное расписание сохранено, но для {name} оно выключено. Включить сейчас?',
        'O programa semanal foi guardado, mas está desligado para {name}. Ligar agora?',
        'Het weekschema is opgeslagen, maar staat uit voor {name}. Nu inschakelen?',
        'Le programme hebdomadaire est enregistré, mais désactivé pour {name}. L’activer maintenant ?',
        'Il programma settimanale è salvato, ma è disattivato per {name}. Attivarlo ora?',
        'El programa semanal se ha guardado, pero está desactivado para {name}. ¿Activarlo ahora?',
        'Harmonogram tygodniowy zapisano, ale dla {name} jest wyłączony. Włączyć teraz?',
        'Тижневий розклад збережено, але для {name} його вимкнено. Увімкнути зараз?',
        '周计划已保存，但 {name} 的周计划处于关闭状态。现在开启吗？',
    ),
    planEinschalten: L(
        'Switch on',
        'Einschalten',
        'Включить',
        'Ligar',
        'Inschakelen',
        'Activer',
        'Attiva',
        'Activar',
        'Włącz',
        'Увімкнути',
        '开启',
    ),
    planNurSpeichern: L(
        'Only save',
        'Nur speichern',
        'Только сохранить',
        'Só guardar',
        'Alleen opslaan',
        'Enregistrer seulement',
        'Salva soltanto',
        'Solo guardar',
        'Tylko zapisz',
        'Лише зберегти',
        '仅保存',
    ),
    // ---- Einstellungsseite: Was diese Anlage kann
    kWaehlen: L(
        'Choose a unit above to see what it supports.',
        'Oben eine Anlage wählen, dann steht hier, was sie kann.',
        'Выберите устройство выше, чтобы увидеть его возможности.',
        'Escolha um aparelho acima para ver o que suporta.',
        'Kies hierboven een toestel om te zien wat het kan.',
        'Choisissez un appareil ci-dessus pour voir ce qu’il sait faire.',
        'Scegli sopra un apparecchio per vedere cosa supporta.',
        'Elige arriba un equipo para ver qué admite.',
        'Wybierz powyżej urządzenie, aby zobaczyć, co obsługuje.',
        'Виберіть пристрій вище, щоб побачити його можливості.',
        '请先在上方选择设备，这里会显示它支持的功能。',
    ),
    kDemandJa: L(
        'Power limit: supported',
        'Leistungsgrenze: unterstützt',
        'Ограничение мощности: поддерживается',
        'Limite de potência: suportado',
        'Vermogensgrens: ondersteund',
        'Limite de puissance : prise en charge',
        'Limite di potenza: supportato',
        'Límite de potencia: compatible',
        'Limit mocy: obsługiwany',
        'Обмеження потужності: підтримується',
        '功率上限：支持',
    ),
    kDemandJaSub: L(
        'The unit reports the set value back.',
        'Die Anlage meldet den gesetzten Wert zurück.',
        'Устройство возвращает установленное значение.',
        'O aparelho devolve o valor definido.',
        'Het toestel meldt de ingestelde waarde terug.',
        'L’appareil renvoie la valeur réglée.',
        'L’apparecchio restituisce il valore impostato.',
        'El equipo devuelve el valor ajustado.',
        'Urządzenie odsyła ustawioną wartość.',
        'Пристрій повертає встановлене значення.',
        '设备会回报所设置的数值。',
    ),
    kDemandNein: L(
        'Power limit: not supported',
        'Leistungsgrenze: nicht unterstützt',
        'Ограничение мощности: не поддерживается',
        'Limite de potência: não suportado',
        'Vermogensgrens: niet ondersteund',
        'Limite de puissance : non prise en charge',
        'Limite di potenza: non supportato',
        'Límite de potencia: no compatible',
        'Limit mocy: nieobsługiwany',
        'Обмеження потужності: не підтримується',
        '功率上限：不支持',
    ),
    kDemandNeinSub: L(
        'The unit does not take a power limit. Demand control rests; weekly schedule and humidity control keep working.',
        'Die Anlage übernimmt keine Leistungsgrenze. Die Bedarfsregelung ruht, Wochenplan und Feuchteregelung arbeiten weiter.',
        'Устройство не принимает ограничение мощности. Регулирование по потребности неактивно; недельное расписание и регулирование влажности продолжают работать.',
        'O aparelho não aceita limite de potência. A regulação por necessidade fica em repouso; o programa semanal e a regulação de humidade continuam a funcionar.',
        'Het toestel neemt geen vermogensgrens over. De vraagregeling rust; schema en vochtregeling werken door.',
        'L’appareil n’accepte pas de limite de puissance. La régulation selon le besoin est au repos ; programme hebdomadaire et régulation d’humidité continuent.',
        'L’apparecchio non accetta un limite di potenza. La regolazione in base al fabbisogno è a riposo; programma e umidità continuano.',
        'El equipo no acepta un límite de potencia. La regulación por demanda queda en reposo; el programa semanal y la regulación de humedad siguen funcionando.',
        'Urządzenie nie przyjmuje limitu mocy. Regulacja według zapotrzebowania jest wstrzymana; harmonogram tygodniowy i regulacja wilgotności działają dalej.',
        'Пристрій не приймає обмеження потужності. Регулювання за потребою неактивне; тижневий розклад і регулювання вологості працюють далі.',
        '设备不接受功率上限。按需调节暂停，周计划和湿度调节继续工作。',
    ),
    kDemandUnb: L(
        'Power limit: not tested yet',
        'Leistungsgrenze: noch nicht geprüft',
        'Ограничение мощности: ещё не проверено',
        'Limite de potência: ainda não verificado',
        'Vermogensgrens: nog niet getest',
        'Limite de puissance : pas encore testée',
        'Limite di potenza: non ancora verificato',
        'Límite de potencia: aún no comprobado',
        'Limit mocy: jeszcze nie sprawdzono',
        'Обмеження потужності: ще не перевірено',
        '功率上限：尚未检测',
    ),
    kDemandUnbSub: L(
        'This shows with the first command outside the dry run.',
        'Das zeigt sich beim ersten Befehl außerhalb des Probelaufs.',
        'Это выяснится при первой команде вне пробного режима.',
        'Isso vê-se com o primeiro comando fora do modo de teste.',
        'Dat blijkt bij het eerste commando buiten de proefdraai.',
        'Cela se verra à la première commande hors marche d’essai.',
        'Si vedrà con il primo comando fuori dal funzionamento di prova.',
        'Se verá con el primer comando fuera del modo de prueba.',
        'Okaże się przy pierwszym poleceniu poza trybem próbnym.',
        'Це з’ясується під час першої команди поза пробним режимом.',
        '退出试运行后发送第一条指令时即可得知。',
    ),
    kBleJa: L(
        'BLE sensor on the module: connected',
        'BLE-Sensor am Modul: verbunden',
        'BLE-датчик на модуле: подключён',
        'Sensor BLE no módulo: ligado',
        'BLE-sensor aan de module: verbonden',
        'Capteur BLE sur le module : connecté',
        'Sensore BLE sul modulo: collegato',
        'Sensor BLE en el módulo: conectado',
        'Czujnik BLE przy module: połączony',
        'BLE-датчик на модулі: під’єднано',
        '模块上的 BLE 传感器：已连接',
    ),
    kBleJaSub: L(
        'It always takes priority over all other room sensors.',
        'Er hat immer Vorrang vor allen anderen Raumsensoren.',
        'Он всегда имеет приоритет перед остальными комнатными датчиками.',
        'Tem sempre prioridade sobre todos os outros sensores da divisão.',
        'Hij heeft altijd voorrang op alle andere kamersensoren.',
        'Il a toujours priorité sur tous les autres capteurs d’ambiance.',
        'Ha sempre la precedenza su tutti gli altri sensori ambiente.',
        'Siempre tiene prioridad sobre los demás sensores de ambiente.',
        'Zawsze ma pierwszeństwo przed innymi czujnikami pomieszczenia.',
        'Він завжди має пріоритет перед іншими кімнатними датчиками.',
        '它始终优先于其他所有室内传感器。',
    ),
    kBleNein: L(
        'BLE sensor on the module: none',
        'BLE-Sensor am Modul: keiner',
        'BLE-датчик на модуле: нет',
        'Sensor BLE no módulo: nenhum',
        'BLE-sensor aan de module: geen',
        'Capteur BLE sur le module : aucun',
        'Sensore BLE sul modulo: nessuno',
        'Sensor BLE en el módulo: ninguno',
        'Czujnik BLE przy module: brak',
        'BLE-датчик на модулі: немає',
        '模块上的 BLE 传感器：无',
    ),
    kBleNeinSub: L(
        'The room sensor is the data point chosen below or the sensor of the unit.',
        'Raumsensor ist der unten gewählte Datenpunkt oder der Sensor der Anlage.',
        'Комнатным датчиком служит выбранная ниже точка данных или датчик устройства.',
        'O sensor da divisão é o ponto de dados escolhido abaixo ou o sensor do aparelho.',
        'Kamersensor is het hieronder gekozen datapunt of de sensor van het toestel.',
        'Le capteur d’ambiance est le point de données choisi ci-dessous ou le capteur de l’appareil.',
        'Il sensore ambiente è il punto dati scelto sotto o il sensore dell’apparecchio.',
        'El sensor de ambiente es el punto de datos elegido abajo o el sensor del equipo.',
        'Czujnikiem pomieszczenia jest wybrany niżej punkt danych lub czujnik urządzenia.',
        'Кімнатним датчиком є вибрана нижче точка даних або датчик пристрою.',
        '室内传感器为下方选择的数据点或设备自带传感器。',
    ),
    kFeuchteJa: L(
        'Humidity value: available',
        'Feuchtewert: vorhanden',
        'Значение влажности: есть',
        'Valor de humidade: disponível',
        'Vochtwaarde: aanwezig',
        'Valeur d’humidité : disponible',
        'Valore di umidità: disponibile',
        'Valor de humedad: disponible',
        'Wartość wilgotności: dostępna',
        'Значення вологості: є',
        '湿度值：可用',
    ),
    kFeuchteJaSub: L(
        'Required for humidity control.',
        'Voraussetzung für die Feuchteregelung.',
        'Необходимо для регулирования влажности.',
        'Necessário para a regulação de humidade.',
        'Voorwaarde voor de vochtregeling.',
        'Nécessaire à la régulation d’humidité.',
        'Necessario per la regolazione dell’umidità.',
        'Necesario para la regulación de humedad.',
        'Wymagane do regulacji wilgotności.',
        'Потрібно для регулювання вологості.',
        '湿度调节的前提条件。',
    ),
    kFeuchteNein: L(
        'Humidity value: missing',
        'Feuchtewert: fehlt',
        'Значение влажности: отсутствует',
        'Valor de humidade: em falta',
        'Vochtwaarde: ontbreekt',
        'Valeur d’humidité : manquante',
        'Valore di umidità: mancante',
        'Valor de humedad: falta',
        'Wartość wilgotności: brak',
        'Значення вологості: відсутнє',
        '湿度值：缺失',
    ),
    kFeuchteNeinSub: L(
        'Humidity control needs a humidity data point – choose one below.',
        'Die Feuchteregelung braucht einen Feuchte-Datenpunkt – unten wählen.',
        'Регулированию влажности нужна точка данных влажности – выберите её ниже.',
        'A regulação de humidade precisa de um ponto de dados de humidade – escolha abaixo.',
        'De vochtregeling heeft een vocht-datapunt nodig – kies het hieronder.',
        'La régulation d’humidité a besoin d’un point de données d’humidité – à choisir ci-dessous.',
        'La regolazione dell’umidità richiede un punto dati di umidità – sceglilo sotto.',
        'La regulación de humedad necesita un punto de datos de humedad – elígelo abajo.',
        'Regulacja wilgotności wymaga punktu danych wilgotności – wybierz go poniżej.',
        'Регулюванню вологості потрібна точка даних вологості – виберіть її нижче.',
        '湿度调节需要湿度数据点——请在下方选择。',
    ),
    // ---- Einstellungsseite: Kennlinie
    fZuWenig: L(
        'At least two points are needed.',
        'Es braucht mindestens zwei Stützpunkte.',
        'Нужно не менее двух точек.',
        'São necessários pelo menos dois pontos.',
        'Er zijn minstens twee punten nodig.',
        'Il faut au moins deux points.',
        'Servono almeno due punti.',
        'Se necesitan al menos dos puntos.',
        'Potrzebne są co najmniej dwa punkty.',
        'Потрібно щонайменше дві точки.',
        '至少需要两个点。',
    ),
    fZahl: L(
        'Point {n} is not a number.',
        'Stützpunkt {n} ist keine Zahl.',
        'Точка {n} – не число.',
        'O ponto {n} não é um número.',
        'Punt {n} is geen getal.',
        'Le point {n} n’est pas un nombre.',
        'Il punto {n} non è un numero.',
        'El punto {n} no es un número.',
        'Punkt {n} nie jest liczbą.',
        'Точка {n} – не число.',
        '第 {n} 个点不是数字。',
    ),
    fBereich: L(
        'Point {n}: the power must be between 0 and 100 %.',
        'Stützpunkt {n}: Die Leistung muss zwischen 0 und 100 % liegen.',
        'Точка {n}: мощность должна быть от 0 до 100 %.',
        'Ponto {n}: a potência tem de estar entre 0 e 100 %.',
        'Punt {n}: het vermogen moet tussen 0 en 100 % liggen.',
        'Point {n} : la puissance doit être comprise entre 0 et 100 %.',
        'Punto {n}: la potenza deve essere compresa tra 0 e 100 %.',
        'Punto {n}: la potencia debe estar entre 0 y 100 %.',
        'Punkt {n}: moc musi mieścić się między 0 a 100 %.',
        'Точка {n}: потужність має бути від 0 до 100 %.',
        '第 {n} 个点：功率必须在 0 到 100 % 之间。',
    ),
    fAufsteigend: L(
        'The temperatures must rise from row to row.',
        'Die Temperaturen müssen von Zeile zu Zeile steigen.',
        'Температуры должны возрастать от строки к строке.',
        'As temperaturas têm de subir de linha para linha.',
        'De temperaturen moeten van rij tot rij stijgen.',
        'Les températures doivent augmenter d’une ligne à l’autre.',
        'Le temperature devono crescere di riga in riga.',
        'Las temperaturas deben aumentar de fila en fila.',
        'Temperatury muszą rosnąć z wiersza na wiersz.',
        'Температури мають зростати від рядка до рядка.',
        '温度必须逐行升高。',
    ),
    fFallend: L(
        'The heating curve must fall: the colder outside, the more power.',
        'Die Heizkennlinie muss fallen: je kälter draußen, desto mehr Leistung.',
        'Кривая отопления должна убывать: чем холоднее снаружи, тем больше мощность.',
        'A curva de aquecimento tem de descer: quanto mais frio lá fora, mais potência.',
        'De stooklijn moet dalen: hoe kouder buiten, hoe meer vermogen.',
        'La courbe de chauffe doit descendre : plus il fait froid dehors, plus de puissance.',
        'La curva di riscaldamento deve scendere: più freddo fuori, più potenza.',
        'La curva de calefacción debe descender: cuanto más frío fuera, más potencia.',
        'Krzywa grzewcza musi opadać: im zimniej na zewnątrz, tym więcej mocy.',
        'Крива опалення має спадати: що холодніше зовні, то більша потужність.',
        '制热曲线必须下降：室外越冷，功率越高。',
    ),
    fSteigend: L(
        'The cooling curve must rise: the warmer outside, the more power.',
        'Die Kühlkennlinie muss steigen: je wärmer draußen, desto mehr Leistung.',
        'Кривая охлаждения должна возрастать: чем теплее снаружи, тем больше мощность.',
        'A curva de arrefecimento tem de subir: quanto mais calor lá fora, mais potência.',
        'De koelcurve moet stijgen: hoe warmer buiten, hoe meer vermogen.',
        'La courbe de refroidissement doit monter : plus il fait chaud dehors, plus de puissance.',
        'La curva di raffreddamento deve salire: più caldo fuori, più potenza.',
        'La curva de refrigeración debe ascender: cuanto más calor fuera, más potencia.',
        'Krzywa chłodzenia musi rosnąć: im cieplej na zewnątrz, tym więcej mocy.',
        'Крива охолодження має зростати: що тепліше зовні, то більша потужність.',
        '制冷曲线必须上升：室外越热，功率越高。',
    ),
    fGrenzen: L(
        'The lower limit must be at least 30 % and not above the upper limit; the upper limit at most 100 %.',
        'Die Untergrenze muss mindestens 30 % betragen und darf nicht über der Obergrenze liegen; die Obergrenze höchstens 100 %.',
        'Нижняя граница – не менее 30 % и не выше верхней; верхняя граница – не более 100 %.',
        'O limite inferior tem de ser pelo menos 30 % e não superior ao limite superior; este no máximo 100 %.',
        'De ondergrens moet minstens 30 % zijn en niet boven de bovengrens liggen; de bovengrens hoogstens 100 %.',
        'La limite basse doit être d’au moins 30 % sans dépasser la limite haute ; celle-ci au plus 100 %.',
        'Il limite inferiore deve essere almeno 30 % e non superare quello superiore; quest’ultimo al massimo 100 %.',
        'El límite inferior debe ser al menos 30 % y no superar el superior; este como máximo 100 %.',
        'Dolna granica musi wynosić co najmniej 30 % i nie przekraczać górnej; górna najwyżej 100 %.',
        'Нижня межа – щонайменше 30 % і не вище верхньої; верхня межа – щонайбільше 100 %.',
        '下限至少为 30 % 且不得高于上限；上限最高为 100 %。',
    ),
    // ---- Modul-Einstellungen
    mAdresseFehlt: L(
        'Choose a module first.',
        'Zuerst ein Modul wählen.',
        'Сначала выберите модуль.',
        'Escolha primeiro um módulo.',
        'Kies eerst een module.',
        'Choisissez d’abord un module.',
        'Scegli prima un modulo.',
        'Elige primero un módulo.',
        'Najpierw wybierz moduł.',
        'Спочатку виберіть модуль.',
        '请先选择模块。',
    ),
    mNichtErreicht: L(
        'The module at {ip} did not answer ({grund}).',
        'Das Modul unter {ip} hat nicht geantwortet ({grund}).',
        'Модуль по адресу {ip} не ответил ({grund}).',
        'O módulo em {ip} não respondeu ({grund}).',
        'De module op {ip} antwoordde niet ({grund}).',
        'Le module à l’adresse {ip} n’a pas répondu ({grund}).',
        'Il modulo all’indirizzo {ip} non ha risposto ({grund}).',
        'El módulo en {ip} no respondió ({grund}).',
        'Moduł pod adresem {ip} nie odpowiedział ({grund}).',
        'Модуль за адресою {ip} не відповів ({grund}).',
        '位于 {ip} 的模块没有应答（{grund}）。',
    ),
    mKeinFaikout: L(
        'There is no faikout module at {ip}.',
        'Unter {ip} antwortet kein Faikout-Modul.',
        'По адресу {ip} нет модуля faikout.',
        'Nenhum módulo Faikout responde em {ip}.',
        'Op {ip} antwoordt geen faikout-module.',
        'Aucun module faikout ne répond à l’adresse {ip}.',
        'All’indirizzo {ip} non risponde alcun modulo Faikout.',
        'En {ip} no responde ningún módulo faikout.',
        'Pod adresem {ip} nie odpowiada żaden moduł Faikout.',
        'За адресою {ip} немає модуля faikout.',
        '{ip} 上没有 Faikout 模块应答。',
    ),
    mVerbunden: L(
        'connected',
        'verbunden',
        'подключён',
        'ligado',
        'verbonden',
        'connecté',
        'connesso',
        'conectado',
        'połączony',
        'під’єднано',
        '已连接',
    ),
    mGelesen: L(
        'Read from {name} at {zeit}. Change values below, then check.',
        'Gelesen von {name} um {zeit} Uhr. Werte unten ändern, dann prüfen.',
        'Прочитано с {name} в {zeit}. Измените значения ниже, затем проверьте.',
        'Lido de {name} às {zeit}. Altere os valores abaixo e depois verifique.',
        'Gelezen van {name} om {zeit}. Wijzig de waarden hieronder en controleer daarna.',
        'Lu depuis {name} à {zeit}. Modifiez les valeurs ci-dessous, puis vérifiez.',
        'Letto da {name} alle {zeit}. Modifica i valori qui sotto, poi verifica.',
        'Leído de {name} a las {zeit}. Cambia los valores abajo y después comprueba.',
        'Odczytano z {name} o {zeit}. Zmień wartości poniżej, a potem sprawdź.',
        'Прочитано з {name} о {zeit}. Змініть значення нижче, потім перевірте.',
        '已于 {zeit} 从 {name} 读取。请在下方修改数值，然后检查。',
    ),
    mKeineAenderung: L(
        'Nothing changed – the form matches the module.',
        'Nichts geändert – das Formular stimmt mit dem Modul überein.',
        'Изменений нет – форма совпадает с модулем.',
        'Nada alterado – o formulário coincide com o módulo.',
        'Niets gewijzigd – het formulier komt overeen met de module.',
        'Rien de modifié – le formulaire correspond au module.',
        'Nessuna modifica – il formulario coincide con il modulo.',
        'Nada ha cambiado – el formulario coincide con el módulo.',
        'Nic nie zmieniono – formularz zgadza się z modułem.',
        'Змін немає – форма збігається з модулем.',
        '没有更改——表单与模块一致。',
    ),
    mAenderungen: L(
        'Changes for {name} (nothing has been written yet):',
        'Änderungen für {name} (noch nichts geschrieben):',
        'Изменения для {name} (пока ничего не записано):',
        'Alterações para {name} (ainda nada foi escrito):',
        'Wijzigingen voor {name} (er is nog niets geschreven):',
        'Modifications pour {name} (rien n’a encore été écrit) :',
        'Modifiche per {name} (non è ancora stato scritto nulla):',
        'Cambios para {name} (aún no se ha escrito nada):',
        'Zmiany dla {name} (nic jeszcze nie zapisano):',
        'Зміни для {name} (ще нічого не записано):',
        '{name} 的更改（尚未写入）：',
    ),
    mErstLesen: L(
        'Read the settings from the module first.',
        'Zuerst die Einstellungen aus dem Modul lesen.',
        'Сначала прочитайте настройки из модуля.',
        'Leia primeiro as definições do módulo.',
        'Lees eerst de instellingen uit de module.',
        'Lisez d’abord les réglages du module.',
        'Leggi prima le impostazioni dal modulo.',
        'Lee primero los ajustes del módulo.',
        'Najpierw odczytaj ustawienia z modułu.',
        'Спочатку прочитайте налаштування з модуля.',
        '请先从模块读取设置。',
    ),
    mErstPruefen: L(
        'Check the changes first.',
        'Zuerst die Änderungen prüfen.',
        'Сначала проверьте изменения.',
        'Verifique primeiro as alterações.',
        'Controleer eerst de wijzigingen.',
        'Vérifiez d’abord les modifications.',
        'Verifica prima le modifiche.',
        'Comprueba primero los cambios.',
        'Najpierw sprawdź zmiany.',
        'Спочатку перевірте зміни.',
        '请先检查更改。',
    ),
    mAn: L('on', 'an', 'вкл.', 'ligado', 'aan', 'activé', 'attivo', 'activado', 'wł.', 'увімк.', '开'),
    mAus: L('off', 'aus', 'выкл.', 'desligado', 'uit', 'désactivé', 'disattivo', 'desactivado', 'wył.', 'вимк.', '关'),
    mNichtVerbunden: L(
        'The module “{name}” is not connected to the broker of this adapter. Nothing was written.',
        'Das Modul „{name}“ ist nicht mit dem Broker dieses Adapters verbunden. Es wurde nichts geschrieben.',
        'Модуль «{name}» не подключён к брокеру этого адаптера. Ничего не записано.',
        'O módulo «{name}» não está ligado ao broker deste adaptador. Nada foi escrito.',
        'De module “{name}” is niet verbonden met de broker van deze adapter. Er is niets geschreven.',
        'Le module « {name} » n’est pas connecté au broker de cet adaptateur. Rien n’a été écrit.',
        'Il modulo «{name}» non è connesso al broker di questo adattatore. Nulla è stato scritto.',
        'El módulo «{name}» no está conectado al broker de este adaptador. No se ha escrito nada.',
        'Moduł „{name}” nie jest połączony z brokerem tego adaptera. Niczego nie zapisano.',
        'Модуль «{name}» не під’єднано до брокера цього адаптера. Нічого не записано.',
        '模块“{name}”未连接到此适配器的代理，未写入任何内容。',
    ),
    mNichtGesendet: L(
        'The message could not be sent. Nothing was written.',
        'Die Nachricht konnte nicht gesendet werden. Es wurde nichts geschrieben.',
        'Сообщение не удалось отправить. Ничего не записано.',
        'Não foi possível enviar a mensagem. Nada foi escrito.',
        'Het bericht kon niet worden verzonden. Er is niets geschreven.',
        'Le message n’a pas pu être envoyé. Rien n’a été écrit.',
        'Impossibile inviare il messaggio. Nulla è stato scritto.',
        'No se pudo enviar el mensaje. No se ha escrito nada.',
        'Nie udało się wysłać wiadomości. Niczego nie zapisano.',
        'Повідомлення не вдалося надіслати. Нічого не записано.',
        '消息无法发送，未写入任何内容。',
    ),
    mUngueltig: L(
        'Nothing was written: {grund}',
        'Es wurde nichts geschrieben: {grund}',
        'Ничего не записано: {grund}',
        'Nada foi escrito: {grund}',
        'Er is niets geschreven: {grund}',
        'Rien n’a été écrit : {grund}',
        'Nulla è stato scritto: {grund}',
        'No se ha escrito nada: {grund}',
        'Niczego nie zapisano: {grund}',
        'Нічого не записано: {grund}',
        '未写入任何内容：{grund}',
    ),
    mEingabe: L(
        'Invalid value for “{feld}”.',
        'Ungültiger Wert für „{feld}“.',
        'Недопустимое значение для «{feld}».',
        'Valor inválido para «{feld}».',
        'Ongeldige waarde voor “{feld}”.',
        'Valeur non valide pour « {feld} ».',
        'Valore non valido per «{feld}».',
        'Valor no válido para «{feld}».',
        'Nieprawidłowa wartość dla „{feld}”.',
        'Неприпустиме значення для «{feld}».',
        '“{feld}”的值无效。',
    ),
    mErgebnisOk: L(
        'Written to {name} and read back – everything was applied:',
        'In {name} geschrieben und zurückgelesen – alles übernommen:',
        'Записано в {name} и прочитано обратно – всё принято:',
        'Escrito em {name} e lido de volta – tudo foi aplicado:',
        'Naar {name} geschreven en teruggelezen – alles overgenomen:',
        'Écrit dans {name} et relu – tout a été appliqué :',
        'Scritto in {name} e riletto – tutto applicato:',
        'Escrito en {name} y leído de vuelta – todo aplicado:',
        'Zapisano w {name} i odczytano ponownie – wszystko przyjęto:',
        'Записано в {name} і прочитано назад – усе прийнято:',
        '已写入 {name} 并回读——全部生效：',
    ),
    mErgebnisTeil: L(
        'Written to {name}, but not everything was applied:',
        'In {name} geschrieben, aber nicht alles wurde übernommen:',
        'Записано в {name}, но принято не всё:',
        'Escrito em {name}, mas nem tudo foi aplicado:',
        'Naar {name} geschreven, maar niet alles is overgenomen:',
        'Écrit dans {name}, mais tout n’a pas été appliqué :',
        'Scritto in {name}, ma non tutto è stato applicato:',
        'Escrito en {name}, pero no todo se ha aplicado:',
        'Zapisano w {name}, ale nie wszystko przyjęto:',
        'Записано в {name}, але прийнято не все:',
        '已写入 {name}，但并非全部生效：',
    ),
    mZeit: L(
        'Sent to {name}, but the module did not answer within {s} s. It may still be restarting – read again later.',
        'An {name} gesendet, aber das Modul hat innerhalb von {s} s nicht geantwortet. Es startet vielleicht noch neu – später erneut lesen.',
        'Отправлено на {name}, но модуль не ответил в течение {s} с. Возможно, он ещё перезапускается – прочитайте позже ещё раз.',
        'Enviado para {name}, mas o módulo não respondeu em {s} s. Talvez ainda esteja a reiniciar – leia de novo mais tarde.',
        'Naar {name} verzonden, maar de module antwoordde niet binnen {s} s. Mogelijk herstart hij nog – lees later opnieuw.',
        'Envoyé à {name}, mais le module n’a pas répondu en {s} s. Il redémarre peut-être encore – relisez plus tard.',
        'Inviato a {name}, ma il modulo non ha risposto entro {s} s. Forse si sta ancora riavviando – rileggi più tardi.',
        'Enviado a {name}, pero el módulo no respondió en {s} s. Quizá aún se esté reiniciando – vuelve a leer más tarde.',
        'Wysłano do {name}, ale moduł nie odpowiedział w ciągu {s} s. Być może jeszcze się uruchamia – odczytaj ponownie później.',
        'Надіслано на {name}, але модуль не відповів протягом {s} с. Можливо, він ще перезапускається – прочитайте пізніше ще раз.',
        '已发送到 {name}，但模块在 {s} 秒内没有应答。它可能仍在重启——请稍后再读取。',
    ),
    mFeldOk: L(
        'applied',
        'übernommen',
        'принято',
        'aplicado',
        'overgenomen',
        'appliqué',
        'applicato',
        'aplicado',
        'przyjęto',
        'прийнято',
        '已生效',
    ),
    mFeldNicht: L(
        'not applied (module reports: {ist})',
        'nicht übernommen (im Modul steht: {ist})',
        'не принято (в модуле: {ist})',
        'não aplicado (no módulo: {ist})',
        'niet overgenomen (in de module staat: {ist})',
        'non appliqué (dans le module : {ist})',
        'non applicato (nel modulo: {ist})',
        'no aplicado (en el módulo: {ist})',
        'nie przyjęto (w module: {ist})',
        'не прийнято (у модулі: {ist})',
        '未生效（模块中为：{ist}）',
    ),
    mSicherungFehlt: L(
        'Choose a saved state first.',
        'Zuerst einen gesicherten Stand wählen.',
        'Сначала выберите сохранённое состояние.',
        'Escolha primeiro um estado guardado.',
        'Kies eerst een opgeslagen stand.',
        'Choisissez d’abord un état sauvegardé.',
        'Scegli prima uno stato salvato.',
        'Elige primero un estado guardado.',
        'Najpierw wybierz zapisany stan.',
        'Спочатку виберіть збережений стан.',
        '请先选择已保存的状态。',
    ),
    mSicherungGeladen: L(
        'Saved state of {zeit} loaded into the form.',
        'Gesicherter Stand vom {zeit} in das Formular übernommen.',
        'Сохранённое состояние от {zeit} загружено в форму.',
        'Estado guardado de {zeit} carregado no formulário.',
        'Opgeslagen stand van {zeit} in het formulier geladen.',
        'État sauvegardé du {zeit} chargé dans le formulaire.',
        'Stato salvato del {zeit} caricato nel formulario.',
        'Estado guardado del {zeit} cargado en el formulario.',
        'Zapisany stan z {zeit} wczytano do formularza.',
        'Збережений стан від {zeit} завантажено у форму.',
        '已将 {zeit} 保存的状态载入表单。',
    ),
    kDaikin: L(
        'For the power limit to work on Daikin units: 1. the original Daikin Wi-Fi module must be switched on (remote control: hold “Powerful” for 5 s until “SP 1” appears); 2. demand control in the Daikin app (Onecta) must not be set to “Auto”. Details in the guide.',
        'Damit die Leistungsgrenze bei Daikin wirkt: 1. Das originale Daikin-WLAN-Modul muss eingeschaltet sein (Fernbedienung: „Powerful“ 5 s halten, bis „SP 1“ erscheint); 2. die Bedarfssteuerung in der Daikin-App (Onecta) darf nicht auf „Auto“ stehen. Mehr in der Anleitung.',
        'Чтобы ограничение мощности у Daikin действовало: 1. оригинальный Wi-Fi-модуль Daikin должен быть включён (пульт: удерживать «Powerful» 5 с, пока не появится «SP 1»); 2. управление мощностью в приложении Daikin (Onecta) не должно стоять на «Авто». Подробнее в руководстве.',
        'Para o limite de potência atuar na Daikin: 1. o módulo Wi-Fi original da Daikin tem de estar ligado (comando: manter «Powerful» 5 s até aparecer «SP 1»); 2. o controlo de potência na app Daikin (Onecta) não pode estar em «Automático». Mais no guia.',
        'Zodat de vermogensgrens bij Daikin werkt: 1. de originele Daikin-wifimodule moet zijn ingeschakeld (afstandsbediening: “Powerful” 5 s ingedrukt houden tot “SP 1” verschijnt); 2. de vermogensregeling in de Daikin-app (Onecta) mag niet op “Auto” staan. Meer in de handleiding.',
        'Pour que la limite de puissance agisse chez Daikin : 1. le module Wi-Fi Daikin d’origine doit être activé (télécommande : maintenir « Powerful » 5 s jusqu’à l’affichage de « SP 1 ») ; 2. le contrôle de la puissance dans l’application Daikin (Onecta) ne doit pas être sur « Auto ». Plus de détails dans le guide.',
        'Perché il limite di potenza agisca con Daikin: 1. il modulo Wi-Fi Daikin originale deve essere acceso (telecomando: tieni premuto «Powerful» per 5 s finché compare «SP 1»); 2. il controllo della potenza nell’app Daikin (Onecta) non deve essere su «Automatico». Dettagli nella guida.',
        'Para que el límite de potencia actúe en Daikin: 1. el módulo Wi-Fi original de Daikin debe estar encendido (mando: mantener «Powerful» 5 s hasta que aparezca «SP 1»); 2. el control de potencia en la app de Daikin (Onecta) no debe estar en «Automático». Más en la guía.',
        'Aby limit mocy działał w Daikin: 1. oryginalny moduł Wi-Fi Daikin musi być włączony (pilot: przytrzymać „Powerful” 5 s, aż pojawi się „SP 1”); 2. sterowanie mocą w aplikacji Daikin (Onecta) nie może być ustawione na „Auto”. Więcej w instrukcji.',
        'Щоб обмеження потужності в Daikin діяло: 1. оригінальний Wi-Fi-модуль Daikin має бути ввімкнений (пульт: утримувати «Powerful» 5 с, доки не з’явиться «SP 1»); 2. керування потужністю в застосунку Daikin (Onecta) не повинно стояти на «Авто». Докладніше в посібнику.',
        '要让 Daikin 的功率上限生效：1. 原装 Daikin Wi-Fi 模块必须开启（遥控器：按住“Powerful”5 秒直到显示“SP 1”）；2. Daikin 应用（Onecta）中的功率控制不能设为“自动”。详见说明。',
    ),
    kFaikoutPlan: L(
        '“Faikout module controls itself”: the weekly schedule changes the target {n} times on one day. In this mode every change of the target is stored in the module (flash memory). Recommendation: choose “ioBroker adapter controls”.',
        '„Faikout-Modul regelt selbst“: Der Wochenplan ändert das Ziel an einem Tag {n}-mal. In dieser Betriebsart wird jede Zieländerung im Modul gespeichert (Flash-Speicher). Empfehlung: „ioBroker-Adapter regelt“ wählen.',
        '«Регулирует сам модуль Faikout»: недельное расписание меняет цель несколько раз за день (изменений: {n}). В этом режиме каждое изменение цели сохраняется в модуле (флеш-память). Рекомендация: выбрать «Регулирует адаптер ioBroker».',
        '«O módulo Faikout regula sozinho»: o programa semanal altera o alvo {n} vezes num dia. Neste modo, cada alteração do alvo é guardada no módulo (memória flash). Recomendação: escolher «O adaptador ioBroker regula».',
        '“Faikout-module regelt zelf”: het weekschema wijzigt het doel {n} keer op één dag. In deze modus wordt elke doelwijziging in de module opgeslagen (flashgeheugen). Advies: kies “ioBroker-adapter regelt”.',
        '« Le module Faikout régule lui-même » : le programme hebdomadaire modifie la cible {n} fois en une journée. Dans ce mode, chaque changement de cible est enregistré dans le module (mémoire flash). Recommandation : choisir « L’adaptateur ioBroker régule ».',
        '«Il modulo Faikout regola da sé»: il programma settimanale cambia l’obiettivo {n} volte in un giorno. In questa modalità ogni cambio di obiettivo viene salvato nel modulo (memoria flash). Consiglio: scegli «L’adattatore ioBroker regola».',
        '«El módulo Faikout regula solo»: el programa semanal cambia el objetivo {n} veces en un día. En este modo cada cambio de objetivo se guarda en el módulo (memoria flash). Recomendación: elegir «El adaptador ioBroker regula».',
        '„Reguluje sam moduł Faikout”: harmonogram tygodniowy zmienia cel w ciągu dnia (liczba zmian: {n}). W tym trybie każda zmiana celu jest zapisywana w module (pamięć flash). Zalecenie: wybierz „Reguluje adapter ioBroker”.',
        '«Регулює сам модуль Faikout»: тижневий розклад змінює ціль {n} разів за день. У цьому режимі кожна зміна цілі зберігається в модулі (флеш-пам’ять). Рекомендація: вибрати «Регулює адаптер ioBroker».',
        '“由 Faikout 模块自行调节”：周计划在一天内更改目标 {n} 次。此模式下每次目标变更都会保存到模块（闪存）。建议：选择“由 ioBroker 适配器调节”。',
    ),
    fuehlerKorrektur: L(
        'Sensor correction',
        'Sensorkorrektur',
        'Поправка датчика',
        'Correção do sensor',
        'Sensorcorrectie',
        'Correction du capteur',
        'Correzione del sensore',
        'Corrección del sensor',
        'Korekta czujnika',
        'Корекція датчика',
        '传感器修正',
    ),
    zielKurz: L('target', 'Ziel', 'цель', 'alvo', 'doel', 'cible', 'obiettivo', 'objetivo', 'cel', 'ціль', '目标'),
    mFehlt: L(
        'Not available on this module (depends on firmware and unit): {felder}',
        'Bei diesem Modul nicht vorhanden (hängt von Firmware und Anlage ab): {felder}',
        'На этом модуле отсутствует (зависит от прошивки и устройства): {felder}',
        'Não disponível neste módulo (depende do firmware e do aparelho): {felder}',
        'Niet aanwezig op deze module (hangt af van firmware en toestel): {felder}',
        'Absent sur ce module (dépend du firmware et de l’appareil) : {felder}',
        'Non presente su questo modulo (dipende da firmware e apparecchio): {felder}',
        'No disponible en este módulo (depende del firmware y del equipo): {felder}',
        'Niedostępne w tym module (zależy od oprogramowania i urządzenia): {felder}',
        'На цьому модулі відсутнє (залежить від прошивки та пристрою): {felder}',
        '此模块不提供（取决于固件和设备）：{felder}',
    ),
    brokerFehler: L(
        'Connection failed: {grund}',
        'Verbindung fehlgeschlagen: {grund}',
        'Не удалось подключиться: {grund}',
        'A ligação falhou: {grund}',
        'Verbinding mislukt: {grund}',
        'Échec de la connexion : {grund}',
        'Connessione non riuscita: {grund}',
        'La conexión falló: {grund}',
        'Połączenie nie powiodło się: {grund}',
        'Не вдалося під’єднатися: {grund}',
        '连接失败：{grund}',
    ),
    mLeer: L(
        '(empty)',
        '(leer)',
        '(пусто)',
        '(vazio)',
        '(leeg)',
        '(vide)',
        '(vuoto)',
        '(vacío)',
        '(puste)',
        '(порожньо)',
        '（空）',
    ),
    mAdresseUnbekannt: L(
        'address not known yet',
        'Adresse noch unbekannt',
        'адрес пока неизвестен',
        'endereço ainda desconhecido',
        'adres nog onbekend',
        'adresse pas encore connue',
        'indirizzo non ancora noto',
        'dirección aún desconocida',
        'adres jeszcze nieznany',
        'адреса ще невідома',
        '地址尚未获知',
    ),
    mAdresseNoetig: L(
        'The address of {name} is not known yet. The module reports it with its next status message (up to 1 minute) – then simply click again. If it does not arrive: run a search in the tab “Find modules” or enter the address in the field “Address”.',
        'Die Adresse von {name} ist noch nicht bekannt. Das Modul meldet sie mit seiner nächsten Statusmeldung (bis zu 1 Minute) – dann einfach noch einmal klicken. Kommt sie nicht: im Reiter „Module suchen“ suchen oder die Adresse im Feld „Adresse“ eintragen.',
        'Адрес {name} пока неизвестен. Модуль сообщит его в следующем сообщении о состоянии (до 1 минуты) – затем просто нажмите ещё раз. Если адрес не появится: выполните поиск на вкладке «Поиск модулей» или укажите адрес в поле «Адрес».',
        'O endereço de {name} ainda não é conhecido. O módulo comunica-o na próxima mensagem de estado (até 1 minuto) – depois basta clicar de novo. Se não chegar: procure no separador «Procurar módulos» ou introduza o endereço no campo «Endereço».',
        'Het adres van {name} is nog niet bekend. De module meldt het met het volgende statusbericht (tot 1 minuut) – klik dan gewoon nog een keer. Komt het niet: zoek in het tabblad “Modules zoeken” of vul het adres in het veld “Adres” in.',
        'L’adresse de {name} n’est pas encore connue. Le module la communique avec son prochain message d’état (jusqu’à 1 minute) – il suffit alors de cliquer à nouveau. Si elle n’arrive pas : lancez une recherche dans l’onglet « Rechercher des modules » ou saisissez l’adresse dans le champ « Adresse ».',
        'L’indirizzo di {name} non è ancora noto. Il modulo lo comunica con il prossimo messaggio di stato (fino a 1 minuto) – poi basta fare di nuovo clic. Se non arriva: cerca nella scheda «Cerca moduli» o inserisci l’indirizzo nel campo «Indirizzo».',
        'La dirección de {name} aún no se conoce. El módulo la comunica con su próximo mensaje de estado (hasta 1 minuto); después basta con volver a hacer clic. Si no llega: busca en la pestaña «Buscar módulos» o introduce la dirección en el campo «Dirección».',
        'Adres {name} nie jest jeszcze znany. Moduł poda go w następnym komunikacie o stanie (do 1 minuty) – wtedy po prostu kliknij ponownie. Jeśli się nie pojawi: wyszukaj na karcie „Szukaj modułów” albo wpisz adres w polu „Adres”.',
        'Адреса {name} ще невідома. Модуль повідомить її в наступному повідомленні про стан (до 1 хвилини) – тоді просто натисніть ще раз. Якщо вона не з’явиться: виконайте пошук на вкладці «Пошук модулів» або вкажіть адресу в полі «Адреса».',
        '{name} 的地址尚未获知。模块会在下一条状态消息中上报（最多 1 分钟）——届时再点一次即可。如果仍未出现：请在“搜索模块”选项卡中搜索，或在“地址”栏中填写地址。',
    ),
    zEinrichten: L(
        'not set up',
        'nicht eingerichtet',
        'не настроено',
        'não configurada',
        'niet ingericht',
        'non configurée',
        'non configurata',
        'sin configurar',
        'nieskonfigurowana',
        'не налаштовано',
        '未设置',
    ),
    planAnlegen: L(
        'Create schedule',
        'Plan anlegen',
        'Создать расписание',
        'Criar programa',
        'Schema aanmaken',
        'Créer le programme',
        'Crea programma',
        'Crear programa',
        'Utwórz harmonogram',
        'Створити розклад',
        '创建计划',
    ),
    tipPlanAnlegen: L(
        'The weekly schedule is switched on, but none is stored yet – create one here',
        'Der Wochenplan ist eingeschaltet, aber noch keiner hinterlegt – hier anlegen',
        'Недельное расписание включено, но ещё не задано – создайте его здесь',
        'O programa semanal está ligado, mas ainda não existe nenhum – crie-o aqui',
        'Het weekschema is ingeschakeld, maar er is er nog geen – maak het hier aan',
        'Le programme hebdomadaire est activé, mais aucun n’est enregistré – créez-le ici',
        'Il programma settimanale è attivo, ma non ne esiste ancora uno – crealo qui',
        'El programa semanal está activado, pero aún no hay ninguno – créalo aquí',
        'Harmonogram tygodniowy jest włączony, ale jeszcze go nie ma – utwórz go tutaj',
        'Тижневий розклад увімкнено, але його ще немає – створіть його тут',
        '周计划已开启，但尚未保存任何计划——在此创建',
    ),
    volleLeistungK: L(
        'full power ({k} K short of target)',
        'volle Leistung ({k} K unter Ziel)',
        'полная мощность (до цели {k} K)',
        'potência total ({k} K abaixo do alvo)',
        'vol vermogen ({k} K onder doel)',
        'pleine puissance ({k} K sous la consigne)',
        'piena potenza ({k} K sotto l’obiettivo)',
        'plena potencia ({k} K por debajo del objetivo)',
        'pełna moc ({k} K poniżej celu)',
        'повна потужність ({k} K до цілі)',
        '全功率（距目标 {k} K）',
    ),
    volleLeistungOhneK: L(
        'full power (room far from target)',
        'volle Leistung (Raum weit vom Ziel)',
        'полная мощность (комната далеко от цели)',
        'potência total (divisão longe do alvo)',
        'vol vermogen (kamer ver van doel)',
        'pleine puissance (pièce loin de la consigne)',
        'piena potenza (ambiente lontano dall’obiettivo)',
        'plena potencia (ambiente lejos del objetivo)',
        'pełna moc (pomieszczenie daleko od celu)',
        'повна потужність (кімната далеко від цілі)',
        '全功率（房间距目标较远）',
    ),
    unterzeileVoll: L(
        'otherwise at most {o} % · outside {t} °C',
        'sonst höchstens {o} % · außen {t} °C',
        'иначе не более {o} % · снаружи {t} °C',
        'caso contrário no máximo {o} % · exterior {t} °C',
        'anders hoogstens {o} % · buiten {t} °C',
        'sinon au plus {o} % · extérieur {t} °C',
        'altrimenti al massimo {o} % · esterno {t} °C',
        'en otro caso como máximo {o} % · exterior {t} °C',
        'w innym razie najwyżej {o} % · na zewnątrz {t} °C',
        'інакше не більше {o} % · зовні {t} °C',
        '否则最多 {o} % · 室外 {t} °C',
    ),
    fwLeer: L(
        'no data point chosen yet',
        'noch kein Datenpunkt gewählt',
        'точка данных ещё не выбрана',
        'ainda sem ponto de dados',
        'nog geen datapunt gekozen',
        'aucun point de données choisi',
        'nessun punto dati scelto',
        'aún sin punto de datos',
        'nie wybrano jeszcze punktu danych',
        'точку даних ще не вибрано',
        '尚未选择数据点',
    ),
    fwFehlt: L(
        'Data point does not exist',
        'Datenpunkt existiert nicht',
        'Точка данных не существует',
        'O ponto de dados não existe',
        'Datapunt bestaat niet',
        'Le point de données n’existe pas',
        'Il punto dati non esiste',
        'El punto de datos no existe',
        'Punkt danych nie istnieje',
        'Точка даних не існує',
        '数据点不存在',
    ),
    fwKeinWert: L(
        'Data point exists, but has no value yet',
        'Datenpunkt existiert, hat aber noch keinen Wert',
        'Точка данных существует, но значения ещё нет',
        'O ponto de dados existe, mas ainda não tem valor',
        'Datapunt bestaat, maar heeft nog geen waarde',
        'Le point de données existe, mais n’a pas encore de valeur',
        'Il punto dati esiste, ma non ha ancora un valore',
        'El punto de datos existe, pero aún no tiene valor',
        'Punkt danych istnieje, ale nie ma jeszcze wartości',
        'Точка даних існує, але значення ще немає',
        '数据点存在，但尚无数值',
    ),
    fwKeineZahl: L(
        'Not a number: {wert}',
        'Kein Zahlenwert: {wert}',
        'Не число: {wert}',
        'Não é um número: {wert}',
        'Geen getal: {wert}',
        'Pas un nombre : {wert}',
        'Non è un numero: {wert}',
        'No es un número: {wert}',
        'To nie liczba: {wert}',
        'Не число: {wert}',
        '不是数字：{wert}',
    ),
    fwAusserhalb: L(
        'implausible for this sensor',
        'für diesen Sensor unplausibel',
        'неправдоподобно для этого датчика',
        'implausível para este sensor',
        'onaannemelijk voor deze sensor',
        'invraisemblable pour ce capteur',
        'non plausibile per questo sensore',
        'inverosímil para este sensor',
        'nieprawdopodobne dla tego czujnika',
        'неправдоподібно для цього датчика',
        '对该传感器不合理',
    ),
    fwAktuell: L(
        'now: {wert} · {alter} ago',
        'jetzt: {wert} · vor {alter}',
        'сейчас: {wert} · {alter} назад',
        'agora: {wert} · há {alter}',
        'nu: {wert} · {alter} geleden',
        'maintenant : {wert} · il y a {alter}',
        'ora: {wert} · {alter} fa',
        'ahora: {wert} · hace {alter}',
        'teraz: {wert} · {alter} temu',
        'зараз: {wert} · {alter} тому',
        '当前：{wert} · {alter}前',
    ),
    fwAlt: L(
        'value is old – the control will fall back',
        'Wert ist alt – die Regelung weicht dann aus',
        'значение устарело – регулирование перейдёт на резерв',
        'valor antigo – a regulação recorre à alternativa',
        'waarde is oud – de regeling wijkt dan uit',
        'valeur ancienne – la régulation passe alors en repli',
        'valore vecchio – la regolazione ripiega',
        'valor antiguo – la regulación recurrirá a la alternativa',
        'wartość jest stara – regulacja użyje zastępczej',
        'значення застаріле – регулювання перейде на резерв',
        '数值已过期——调节将改用备用来源',
    ),
    schliessen: L(
        'Close',
        'Schließen',
        'Закрыть',
        'Fechar',
        'Sluiten',
        'Fermer',
        'Chiudi',
        'Cerrar',
        'Zamknij',
        'Закрити',
        '关闭',
    ),
    tipWaermer: L(
        'one step warmer',
        'einen Schritt wärmer',
        'на шаг теплее',
        'um passo mais quente',
        'één stap warmer',
        'un cran plus chaud',
        'un passo più caldo',
        'un paso más cálido',
        'o krok cieplej',
        'на крок тепліше',
        '调高一档',
    ),
    tipKuehler: L(
        'one step cooler',
        'einen Schritt kühler',
        'на шаг холоднее',
        'um passo mais frio',
        'één stap koeler',
        'un cran plus frais',
        'un passo più fresco',
        'un paso más fresco',
        'o krok chłodniej',
        'на крок холодніше',
        '调低一档',
    ),
    esZumReiter: L(
        'Open tab “{reiter}”',
        'Reiter „{reiter}“ öffnen',
        'Открыть вкладку «{reiter}»',
        'Abrir o separador «{reiter}»',
        'Tabblad “{reiter}” openen',
        'Ouvrir l’onglet « {reiter} »',
        'Apri la scheda «{reiter}»',
        'Abrir la pestaña «{reiter}»',
        'Otwórz kartę „{reiter}”',
        'Відкрити вкладку «{reiter}»',
        '打开“{reiter}”选项卡',
    ),
    esImReiter: L(
        'Continue in the tab “{reiter}”',
        'Weiter im Reiter „{reiter}“',
        'Далее на вкладке «{reiter}»',
        'Continue no separador «{reiter}»',
        'Ga verder op het tabblad “{reiter}”',
        'Continuez dans l’onglet « {reiter} »',
        'Continua nella scheda «{reiter}»',
        'Continúa en la pestaña «{reiter}»',
        'Dalej na karcie „{reiter}”',
        'Далі на вкладці «{reiter}»',
        '请在“{reiter}”选项卡中继续',
    ),
    esBrokerIntern: L(
        'Own MQTT broker is running on port {port}',
        'Eigener MQTT-Broker läuft auf Port {port}',
        'Собственный MQTT-брокер работает на порту {port}',
        'O broker MQTT próprio corre na porta {port}',
        'Eigen MQTT-broker draait op poort {port}',
        'Le broker MQTT intégré écoute sur le port {port}',
        'Il broker MQTT integrato è attivo sulla porta {port}',
        'El broker MQTT propio funciona en el puerto {port}',
        'Własny broker MQTT działa na porcie {port}',
        'Власний MQTT-брокер працює на порту {port}',
        '内置 MQTT 代理运行在端口 {port}',
    ),
    esBrokerAus: L(
        'MQTT broker is not running – check the log',
        'MQTT-Broker läuft nicht – Protokoll prüfen',
        'MQTT-брокер не работает – проверьте журнал',
        'O broker MQTT não está a correr – verifique o registo',
        'MQTT-broker draait niet – controleer het logboek',
        'Le broker MQTT ne tourne pas – consultez le journal',
        'Il broker MQTT non è attivo – controlla il registro',
        'El broker MQTT no funciona – revisa el registro',
        'Broker MQTT nie działa – sprawdź dziennik',
        'MQTT-брокер не працює – перевірте журнал',
        'MQTT 代理未运行——请检查日志',
    ),
    esBrokerExtern: L(
        'Connected to the external broker {ziel}',
        'Mit dem externen Broker {ziel} verbunden',
        'Подключено к внешнему брокеру {ziel}',
        'Ligado ao broker externo {ziel}',
        'Verbonden met de externe broker {ziel}',
        'Connecté au broker externe {ziel}',
        'Collegato al broker esterno {ziel}',
        'Conectado al broker externo {ziel}',
        'Połączono z zewnętrznym brokerem {ziel}',
        'Підключено до зовнішнього брокера {ziel}',
        '已连接到外部代理 {ziel}',
    ),
    esBrokerExternAus: L(
        'No connection to the external broker {ziel} – check the tab “MQTT broker”',
        'Keine Verbindung zum externen Broker {ziel} – Reiter „MQTT-Broker“ prüfen',
        'Нет связи с внешним брокером {ziel} – проверьте вкладку «MQTT-брокер»',
        'Sem ligação ao broker externo {ziel} – verifique o separador «Broker MQTT»',
        'Geen verbinding met de externe broker {ziel} – controleer het tabblad “MQTT-broker”',
        'Pas de connexion au broker externe {ziel} – vérifiez l’onglet « Broker MQTT »',
        'Nessuna connessione al broker esterno {ziel} – controlla la scheda «Broker MQTT»',
        'Sin conexión con el broker externo {ziel} – revisa la pestaña «Broker MQTT»',
        'Brak połączenia z zewnętrznym brokerem {ziel} – sprawdź kartę „Broker MQTT”',
        'Немає зв’язку із зовнішнім брокером {ziel} – перевірте вкладку «MQTT-брокер»',
        '未连接到外部代理 {ziel}——请检查“MQTT 代理”选项卡',
    ),
    esModule: L(
        'Modules that have reported: {n} ({namen})',
        'Module, die sich gemeldet haben: {n} ({namen})',
        'Модули, вышедшие на связь: {n} ({namen})',
        'Módulos que já comunicaram: {n} ({namen})',
        'Modules die zich gemeld hebben: {n} ({namen})',
        'Modules qui se sont annoncés : {n} ({namen})',
        'Moduli che si sono annunciati: {n} ({namen})',
        'Módulos que se han anunciado: {n} ({namen})',
        'Moduły, które się zgłosiły: {n} ({namen})',
        'Модулі, що вийшли на зв’язок: {n} ({namen})',
        '已上报的模块：{n}（{namen}）',
    ),
    esKeinModul: L(
        'No module has reported yet',
        'Noch hat sich kein Modul gemeldet',
        'Ни один модуль ещё не вышел на связь',
        'Ainda nenhum módulo comunicou',
        'Er heeft zich nog geen module gemeld',
        'Aucun module ne s’est encore annoncé',
        'Nessun modulo si è ancora annunciato',
        'Aún no se ha anunciado ningún módulo',
        'Żaden moduł się jeszcze nie zgłosił',
        'Жоден модуль ще не вийшов на зв’язок',
        '尚无模块上报',
    ),
    esRegel: L(
        'Control set up for {n} of {m} units',
        'Regelung für {n} von {m} Anlagen eingerichtet',
        'Регулирование настроено для {n} из {m} устройств',
        'Regulação configurada para {n} de {m} aparelhos',
        'Regeling ingericht voor {n} van {m} toestellen',
        'Régulation configurée pour {n} appareil(s) sur {m}',
        'Regolazione configurata per {n} di {m} apparecchi',
        'Regulación configurada para {n} de {m} equipos',
        'Regulacja skonfigurowana dla {n} z {m} urządzeń',
        'Регулювання налаштовано для {n} з {m} пристроїв',
        '已为 {m} 台设备中的 {n} 台设置调节',
    ),
    esRegelKeine: L(
        'No unit set up yet – the units run without the control',
        'Noch keine Anlage eingerichtet – die Anlagen laufen ohne Regelung',
        'Устройства ещё не настроены – они работают без регулирования',
        'Ainda nenhum aparelho configurado – os aparelhos funcionam sem regulação',
        'Nog geen toestel ingericht – de toestellen werken zonder regeling',
        'Aucun appareil configuré – les appareils fonctionnent sans régulation',
        'Nessun apparecchio configurato – gli apparecchi funzionano senza regolazione',
        'Aún ningún equipo configurado – los equipos funcionan sin regulación',
        'Nie skonfigurowano jeszcze żadnego urządzenia – urządzenia działają bez regulacji',
        'Пристрої ще не налаштовано – вони працюють без регулювання',
        '尚未设置任何设备——设备在没有调节的情况下运行',
    ),
    hKeinHistory: L(
        'No history adapter is installed. The adapter still keeps the last hours, days and months itself. For long-term charts install “history” (or sql / influxdb) and choose the instance here.',
        'Es ist kein History-Adapter installiert. Die letzten Stunden, Tage und Monate führt der Adapter trotzdem selbst. Für Langzeit-Diagramme installiere „history“ (oder sql / influxdb) und wähle die Instanz hier aus.',
        'Адаптер истории не установлен. Последние часы, дни и месяцы адаптер всё равно хранит сам. Для долгосрочных графиков установите «history» (или sql / influxdb) и выберите экземпляр здесь.',
        'Não há nenhum adaptador de histórico instalado. O adaptador guarda na mesma as últimas horas, dias e meses. Para gráficos de longo prazo instale «history» (ou sql / influxdb) e escolha aqui a instância.',
        'Er is geen history-adapter geïnstalleerd. De laatste uren, dagen en maanden houdt de adapter toch zelf bij. Installeer voor langetermijngrafieken “history” (of sql / influxdb) en kies de instantie hier.',
        'Aucun adaptateur d’historique n’est installé. L’adaptateur conserve tout de même lui-même les dernières heures, jours et mois. Pour des graphiques à long terme, installez « history » (ou sql / influxdb) et choisissez l’instance ici.',
        'Non è installato alcun adattatore di cronologia. L’adattatore conserva comunque da sé le ultime ore e gli ultimi giorni e mesi. Per grafici a lungo termine installa «history» (o sql / influxdb) e scegli qui l’istanza.',
        'No hay ningún adaptador de historial instalado. El adaptador guarda igualmente las últimas horas, días y meses. Para gráficos a largo plazo instala «history» (o sql / influxdb) y elige aquí la instancia.',
        'Nie zainstalowano adaptera historii. Ostatnie godziny, dni i miesiące adapter i tak przechowuje sam. Do wykresów długoterminowych zainstaluj „history” (lub sql / influxdb) i wybierz tutaj instancję.',
        'Адаптер історії не встановлено. Останні години, дні й місяці адаптер усе одно зберігає сам. Для довгострокових графіків встановіть «history» (або sql / influxdb) і виберіть екземпляр тут.',
        '未安装历史适配器。适配器仍会自行保存最近的小时、日和月数据。如需长期图表，请安装“history”（或 sql / influxdb）并在此选择实例。',
    ),
    hInstanzStandard: L(
        'The chosen instance {inst} does not exist (any more) – the adapter uses the default history of the system, {std}. Choose an instance here to change that.',
        'Die gewählte Instanz {inst} gibt es nicht (mehr) – der Adapter nimmt die Standard-History des Systems, {std}. Wähle hier eine Instanz, um das zu ändern.',
        'Выбранный экземпляр {inst} (больше) не существует – адаптер использует историю системы по умолчанию, {std}. Выберите здесь экземпляр, чтобы изменить это.',
        'A instância escolhida {inst} (já) não existe – o adaptador usa o histórico predefinido do sistema, {std}. Escolha aqui uma instância para alterar isso.',
        'De gekozen instantie {inst} bestaat niet (meer) – de adapter gebruikt de standaard-history van het systeem, {std}. Kies hier een instantie om dat te wijzigen.',
        'L’instance choisie {inst} n’existe pas (plus) – l’adaptateur utilise l’historique par défaut du système, {std}. Choisissez ici une instance pour changer cela.',
        'L’istanza scelta {inst} non esiste (più) – l’adattatore usa la cronologia predefinita del sistema, {std}. Scegli qui un’istanza per cambiarla.',
        'La instancia elegida {inst} (ya) no existe: el adaptador usa el historial predeterminado del sistema, {std}. Elige aquí una instancia para cambiarlo.',
        'Wybrana instancja {inst} (już) nie istnieje – adapter używa domyślnej historii systemu, {std}. Wybierz tutaj instancję, aby to zmienić.',
        'Вибраного екземпляра {inst} (більше) не існує – адаптер використовує типову історію системи, {std}. Виберіть тут екземпляр, щоб змінити це.',
        '所选实例 {inst}（已）不存在——适配器使用系统默认历史 {std}。如需更改，请在此选择实例。',
    ),
    hInstanzFehlt: L(
        'The chosen instance {inst} does not exist (any more). Choose another one or install it.',
        'Die gewählte Instanz {inst} gibt es nicht (mehr). Wähle eine andere oder installiere sie.',
        'Выбранный экземпляр {inst} (больше) не существует. Выберите другой или установите его.',
        'A instância escolhida {inst} (já) não existe. Escolha outra ou instale-a.',
        'De gekozen instantie {inst} bestaat niet (meer). Kies een andere of installeer deze.',
        'L’instance choisie {inst} n’existe pas (plus). Choisissez-en une autre ou installez-la.',
        'L’istanza scelta {inst} non esiste (più). Scegline un’altra o installala.',
        'La instancia elegida {inst} (ya) no existe. Elige otra o instálala.',
        'Wybrana instancja {inst} (już) nie istnieje. Wybierz inną lub ją zainstaluj.',
        'Вибраного екземпляра {inst} (більше) не існує. Виберіть інший або встановіть його.',
        '所选实例 {inst}（已）不存在。请选择其他实例或安装它。',
    ),
    sucheLaeuft: L(
        'A search is already running – please wait a moment.',
        'Es läuft schon eine Suche – bitte einen Moment warten.',
        'Поиск уже выполняется – подождите немного.',
        'Já está a decorrer uma pesquisa – aguarde um momento.',
        'Er loopt al een zoekopdracht – even geduld.',
        'Une recherche est déjà en cours – patientez un instant.',
        'È già in corso una ricerca – attendi un momento.',
        'Ya hay una búsqueda en curso – espera un momento.',
        'Wyszukiwanie już trwa – poczekaj chwilę.',
        'Пошук уже виконується – зачекайте трохи.',
        '搜索已在进行——请稍候。',
    ),
    anbindenLaeuft: L(
        'Another module is being changed right now – please wait a moment.',
        'Gerade wird ein anderes Modul umgestellt – bitte einen Moment warten.',
        'Сейчас перенастраивается другой модуль – подождите немного.',
        'Outro módulo está a ser alterado neste momento – aguarde um momento.',
        'Er wordt net een andere module omgezet – even geduld.',
        'Un autre module est en cours de modification – patientez un instant.',
        'In questo momento viene modificato un altro modulo – attendi un momento.',
        'Ahora mismo se está cambiando otro módulo – espera un momento.',
        'Właśnie zmieniany jest inny moduł – poczekaj chwilę.',
        'Зараз переналаштовується інший модуль – зачекайте трохи.',
        '正在更改另一个模块——请稍候。',
    ),
    mErkannt: L(
        '{n} of {m} settings recognised',
        '{n} von {m} Einstellungen erkannt',
        'распознано настроек: {n} из {m}',
        '{n} de {m} definições reconhecidas',
        '{n} van {m} instellingen herkend',
        '{n} réglages reconnus sur {m}',
        '{n} di {m} impostazioni riconosciute',
        '{n} de {m} ajustes reconocidos',
        'rozpoznano ustawień: {n} z {m}',
        'розпізнано налаштувань: {n} з {m}',
        '已识别 {m} 项设置中的 {n} 项',
    ),
    mqttWertFehlt: L(
        'first enter the “Address for modules” in the tab “Find modules”',
        'erst die „Adresse für Module“ im Reiter „Module suchen“ eintragen',
        'сначала укажите «Адрес для модулей» на вкладке «Поиск модулей»',
        'introduza primeiro o «Endereço para módulos» no separador «Procurar módulos»',
        'vul eerst het “Adres voor modules” in het tabblad “Modules zoeken” in',
        'saisissez d’abord l’« Adresse pour les modules » dans l’onglet « Rechercher des modules »',
        'inserisci prima l’«Indirizzo per i moduli» nella scheda «Cerca moduli»',
        'introduce primero la «Dirección para los módulos» en la pestaña «Buscar módulos»',
        'najpierw wpisz „Adres dla modułów” na karcie „Szukaj modułów”',
        'спочатку вкажіть «Адресу для модулів» на вкладці «Пошук модулів»',
        '请先在“搜索模块”选项卡中填写“模块使用的地址”',
    ),
    mqttWertFehltExtern: L(
        'first enter the address of the external broker in the tab “MQTT broker”',
        'erst die Adresse des externen Brokers im Reiter „MQTT-Broker“ eintragen',
        'сначала укажите адрес внешнего брокера на вкладке «MQTT-брокер»',
        'introduza primeiro o endereço do broker externo no separador «Broker MQTT»',
        'vul eerst het adres van de externe broker in het tabblad “MQTT-broker” in',
        'saisissez d’abord l’adresse du broker externe dans l’onglet « Broker MQTT »',
        'inserisci prima l’indirizzo del broker esterno nella scheda «Broker MQTT»',
        'introduce primero la dirección del broker externo en la pestaña «Broker MQTT»',
        'najpierw wpisz adres zewnętrznego brokera na karcie „Broker MQTT”',
        'спочатку вкажіть адресу зовнішнього брокера на вкладці «MQTT-брокер»',
        '请先在“MQTT 代理”选项卡中填写外部代理的地址',
    ),
    esPlanTitel: L(
        '3 · Create a schedule (optional)',
        '3 · Zeitplan anlegen (freiwillig)',
        '3 · Создать расписание (необязательно)',
        '3 · Criar um programa (opcional)',
        '3 · Schema aanmaken (optioneel)',
        '3 · Créer un programme (facultatif)',
        '3 · Creare un programma (facoltativo)',
        '3 · Crear un programa (opcional)',
        '3 · Utwórz harmonogram (opcjonalnie)',
        '3 · Створити розклад (необов’язково)',
        '3 · 创建计划（可选）',
    ),
    esPlan: L(
        'Weekly schedule stored for {n} of {m} units',
        'Wochenplan für {n} von {m} Anlagen hinterlegt',
        'Недельное расписание задано для {n} из {m} устройств',
        'Programa semanal guardado para {n} de {m} aparelhos',
        'Weekschema opgeslagen voor {n} van {m} toestellen',
        'Programme hebdomadaire enregistré pour {n} appareil(s) sur {m}',
        'Programma settimanale salvato per {n} di {m} apparecchi',
        'Programa semanal guardado para {n} de {m} equipos',
        'Harmonogram tygodniowy zapisany dla {n} z {m} urządzeń',
        'Тижневий розклад збережено для {n} з {m} пристроїв',
        '已为 {m} 台设备中的 {n} 台保存周计划',
    ),
    esPlanKeiner: L(
        'No weekly schedule stored yet – the units keep the target set by hand',
        'Noch kein Wochenplan hinterlegt – die Anlagen bleiben bei dem von Hand eingestellten Ziel',
        'Недельное расписание ещё не задано – устройства остаются на цели, заданной вручную',
        'Ainda sem programa semanal – os aparelhos mantêm o alvo definido à mão',
        'Nog geen weekschema opgeslagen – de toestellen blijven op het met de hand ingestelde doel',
        'Aucun programme hebdomadaire enregistré – les appareils gardent la consigne réglée à la main',
        'Nessun programma settimanale salvato – gli apparecchi mantengono l’obiettivo impostato a mano',
        'Aún sin programa semanal – los equipos mantienen el objetivo ajustado a mano',
        'Nie zapisano jeszcze harmonogramu tygodniowego – urządzenia pozostają przy celu ustawionym ręcznie',
        'Тижневий розклад ще не збережено – пристрої залишаються на цілі, заданій вручну',
        '尚未保存周计划——设备保持手动设定的目标',
    ),
    esPlanText: L(
        'Tab “Rooms & schedules”: set the temperature levels (comfort, setback …) and create the weekly schedule per unit. The weekly schedule is also on the device card (button “Weekly schedule”); it takes effect at once, without “Save”.',
        'Reiter „Räume & Zeitpläne“: Temperaturstufen (Komfort, Absenken …) festlegen und je Anlage den Wochenplan anlegen. Der Wochenplan steht auch auf der Gerätekarte (Knopf „Wochenplan“); er wirkt sofort, ohne „Speichern“.',
        'Вкладка «Помещения и расписания»: задайте температурные уровни (комфорт, понижение …) и создайте недельное расписание для каждого устройства. Недельное расписание есть и на карточке устройства (кнопка «Расписание»); оно действует сразу, без «Сохранить».',
        'Separador «Divisões e horários»: defina os níveis de temperatura (conforto, redução …) e crie o programa semanal de cada aparelho. O programa semanal também está no cartão do aparelho (botão «Programa semanal»); tem efeito de imediato, sem «Guardar».',
        'Tabblad “Kamers & schema’s”: stel de temperatuurniveaus in (Comfort, Verlaging …) en maak per toestel het weekschema aan. Het weekschema staat ook op de toestelkaart (knop “Weekschema”); het werkt meteen, zonder “Opslaan”.',
        'Onglet « Pièces et programmes » : définissez les niveaux de température (confort, réduit …) et créez le programme hebdomadaire de chaque appareil. Le programme hebdomadaire se trouve aussi sur la carte de l’appareil (bouton « Programme hebdo ») ; il agit immédiatement, sans « Enregistrer ».',
        'Scheda «Stanze e programmi»: imposta i livelli di temperatura (comfort, riduzione…) e crea il programma settimanale per ogni apparecchio. Il programma settimanale si trova anche sulla scheda del dispositivo (pulsante «Programma settimanale»); ha effetto subito, senza «Salva».',
        'Pestaña «Habitaciones y horarios»: define los niveles de temperatura (confort, reducción …) y crea el programa semanal de cada equipo. El programa semanal también está en la tarjeta del equipo (botón «Programa semanal»); actúa de inmediato, sin «Guardar».',
        'Karta „Pomieszczenia i harmonogramy”: ustaw poziomy temperatury (komfort, obniżenie …) i utwórz harmonogram tygodniowy dla każdego urządzenia. Harmonogram tygodniowy jest też na karcie urządzenia (przycisk „Harmonogram”); działa od razu, bez „Zapisz”.',
        'Вкладка «Приміщення й розклади»: задайте температурні рівні (комфорт, зниження …) і створіть тижневий розклад для кожного пристрою. Тижневий розклад є й на картці пристрою (кнопка «Розклад»); він діє одразу, без «Зберегти».',
        '“房间与时间表”选项卡：设置温度档位（舒适、节能等）并为每台设备创建周计划。周计划也在设备卡片上（“周计划”按钮）；无需“保存”，立即生效。',
    ),
    reiterZeitplaene: L(
        'Rooms & schedules',
        'Räume & Zeitpläne',
        'Помещения и расписания',
        'Divisões e horários',
        'Kamers & schema’s',
        'Pièces et programmes',
        'Stanze e programmi',
        'Habitaciones y horarios',
        'Pomieszczenia i harmonogramy',
        'Приміщення й розклади',
        '房间与时间表',
    ),
    zpUnbekannt: L(
        'Unknown unit “{name}”.',
        'Unbekannte Anlage „{name}“.',
        'Неизвестное устройство «{name}».',
        'Aparelho desconhecido «{name}».',
        'Onbekend toestel “{name}”.',
        'Appareil inconnu « {name} ».',
        'Apparecchio sconosciuto «{name}».',
        'Equipo desconocido «{name}».',
        'Nieznane urządzenie „{name}”.',
        'Невідомий пристрій «{name}».',
        '未知设备“{name}”。',
    ),
    zpKeinEntwurf: L(
        'This editing session is unknown or has expired – open the weekly schedule again.',
        'Diese Bearbeitung ist unbekannt oder abgelaufen – den Wochenplan bitte neu öffnen.',
        'Этот сеанс редактирования неизвестен или истёк – откройте недельное расписание заново.',
        'Esta sessão de edição é desconhecida ou expirou – abra o programa semanal de novo.',
        'Deze bewerking is onbekend of verlopen – open het weekschema opnieuw.',
        'Cette session d’édition est inconnue ou a expiré – rouvrez le programme hebdomadaire.',
        'Questa sessione di modifica è sconosciuta o scaduta – riapri il programma settimanale.',
        'Esta sesión de edición es desconocida o ha caducado – vuelve a abrir el programa semanal.',
        'Ta sesja edycji jest nieznana lub wygasła – otwórz harmonogram tygodniowy ponownie.',
        'Цей сеанс редагування невідомий або минув – відкрийте тижневий розклад знову.',
        '此编辑会话未知或已过期——请重新打开周计划。',
    ),
    zpStufeNeu: L(
        'Save the settings first – the temperature level “{name}” is new and only applies after that. The schedule was not written.',
        'Speichere zuerst die Einstellungen – die Temperaturstufe „{name}“ ist neu und gilt erst danach. Der Plan wurde nicht geschrieben.',
        'Сначала сохраните настройки – температурный уровень «{name}» новый и действует только после этого. Расписание не записано.',
        'Guarde primeiro as definições – o nível de temperatura «{name}» é novo e só vale depois disso. O programa não foi escrito.',
        'Sla eerst de instellingen op – het temperatuurniveau “{name}” is nieuw en geldt pas daarna. Het schema is niet geschreven.',
        'Enregistrez d’abord les réglages – le niveau de température « {name} » est nouveau et ne s’applique qu’ensuite. Le programme n’a pas été écrit.',
        'Salva prima le impostazioni – il livello di temperatura «{name}» è nuovo e vale solo dopo. Il programma non è stato scritto.',
        'Guarda primero los ajustes: el nivel de temperatura «{name}» es nuevo y solo vale después. El programa no se ha escrito.',
        'Najpierw zapisz ustawienia – poziom temperatury „{name}” jest nowy i obowiązuje dopiero potem. Harmonogram nie został zapisany.',
        'Спершу збережіть налаштування – температурний рівень «{name}» новий і діє лише після цього. Розклад не записано.',
        '请先保存设置——温度档位“{name}”是新建的，保存后才生效。计划未写入。',
    ),
    zpStufenFehler: L(
        'The temperature levels in the form are not valid ({grund}). Correct them there first.',
        'Die Temperaturstufen im Formular sind fehlerhaft ({grund}). Berichtige sie zuerst dort.',
        'Температурные уровни в форме заданы неверно ({grund}). Сначала исправьте их там.',
        'Os níveis de temperatura no formulário não são válidos ({grund}). Corrija-os primeiro aí.',
        'De temperatuurniveaus in het formulier zijn niet geldig ({grund}). Corrigeer ze eerst daar.',
        'Les niveaux de température du formulaire ne sont pas valides ({grund}). Corrigez-les d’abord à cet endroit.',
        'I livelli di temperatura nel formulario non sono validi ({grund}). Correggili prima lì.',
        'Los niveles de temperatura del formulario no son válidos ({grund}). Corrígelos primero allí.',
        'Poziomy temperatury w formularzu są nieprawidłowe ({grund}). Najpierw popraw je tam.',
        'Температурні рівні у формі задано неправильно ({grund}). Спершу виправте їх там.',
        '表单中的温度档位无效（{grund}）。请先在那里更正。',
    ),
    zpVorlageNicht: L(
        'The schedule of the template is a value of the settings form – it is read and written there, not through this command.',
        'Der Plan der Vorlage ist ein Wert des Einstellungsformulars – er wird dort gelesen und geschrieben, nicht über diesen Befehl.',
        'Расписание шаблона – это значение формы настроек: оно читается и записывается там, а не этой командой.',
        'O programa do modelo é um valor do formulário de definições – é lido e escrito aí, não através deste comando.',
        'Het schema van het sjabloon is een waarde van het instellingenformulier – het wordt daar gelezen en geschreven, niet via dit commando.',
        'Le programme du modèle est une valeur du formulaire de réglages – il y est lu et écrit, pas par cette commande.',
        'Il programma del modello è un valore del formulario delle impostazioni – viene letto e scritto lì, non tramite questo comando.',
        'El programa de la plantilla es un valor del formulario de ajustes – se lee y se escribe allí, no mediante este comando.',
        'Harmonogram szablonu jest wartością formularza ustawień – tam jest odczytywany i zapisywany, nie tym poleceniem.',
        'Розклад шаблону – це значення форми налаштувань: він читається й записується там, а не цією командою.',
        '模板的计划是设置表单中的一个值——在那里读写，而不是通过此命令。',
    ),
    zpKeinDatenpunkt: L(
        '{name} has no data points of the control yet – the module has to report once first.',
        '{name} hat noch keine Datenpunkte der Regelung – das Modul muss sich erst einmal melden.',
        'У {name} ещё нет точек данных регулирования – модуль должен сначала один раз выйти на связь.',
        '{name} ainda não tem pontos de dados da regulação – o módulo tem de comunicar uma vez primeiro.',
        '{name} heeft nog geen datapunten van de regeling – de module moet zich eerst één keer melden.',
        '{name} n’a pas encore de points de données de la régulation – le module doit d’abord se signaler une fois.',
        '{name} non ha ancora punti dati della regolazione – il modulo deve prima comunicare una volta.',
        '{name} aún no tiene puntos de datos de la regulación – el módulo debe comunicarse una vez primero.',
        '{name} nie ma jeszcze punktów danych regulacji – moduł musi się najpierw raz zgłosić.',
        '{name} ще не має точок даних регулювання – модуль має спершу один раз вийти на зв’язок.',
        '{name} 还没有调节的数据点——模块需要先上报一次。',
    ),
    zpSchaltpunkt: L(
        'Switching time {zeile} is invalid.',
        'Schaltpunkt {zeile} ungültig.',
        'Точка переключения {zeile} недопустима.',
        'A comutação {zeile} é inválida.',
        'Schakelpunt {zeile} is ongeldig.',
        'La commutation {zeile} n’est pas valide.',
        'La commutazione {zeile} non è valida.',
        'La conmutación {zeile} no es válida.',
        'Punkt przełączenia {zeile} jest nieprawidłowy.',
        'Точка перемикання {zeile} недійсна.',
        '切换点 {zeile} 无效。',
    ),
    planVerweis: L(
        'Change times: button “Weekly schedule” at the bottom of the card',
        'Zeiten ändern: Knopf „Wochenplan“ unten auf der Karte',
        'Изменить время: кнопка «Расписание» внизу карточки',
        'Alterar as horas: botão «Programa semanal» na parte inferior do cartão',
        'Tijden wijzigen: knop “Weekschema” onderaan de kaart',
        'Modifier les horaires : bouton « Programme hebdo » en bas de la carte',
        'Modifica orari: pulsante «Programma settimanale» in fondo alla scheda',
        'Cambiar las horas: botón «Programa semanal» en la parte inferior de la tarjeta',
        'Zmiana godzin: przycisk „Harmonogram” na dole karty',
        'Змінити час: кнопка «Розклад» унизу картки',
        '修改时间：卡片底部的“周计划”按钮',
    ),
    tipWochenplan: L(
        'Open and edit the weekly schedule of this unit',
        'Wochenplan dieser Anlage öffnen und bearbeiten',
        'Открыть и изменить недельное расписание этого устройства',
        'Abrir e editar o programa semanal deste aparelho',
        'Weekschema van dit toestel openen en bewerken',
        'Ouvrir et modifier le programme hebdomadaire de cet appareil',
        'Apri e modifica il programma settimanale di questo apparecchio',
        'Abrir y editar el programa semanal de este equipo',
        'Otwórz i edytuj harmonogram tygodniowy tego urządzenia',
        'Відкрити й змінити тижневий розклад цього пристрою',
        '打开并编辑此设备的周计划',
    ),
    planUebernehmen: L(
        'Apply schedule',
        'Plan übernehmen',
        'Применить расписание',
        'Aplicar programa',
        'Schema overnemen',
        'Appliquer le programme',
        'Applica programma',
        'Aplicar programa',
        'Zastosuj harmonogram',
        'Застосувати розклад',
        '应用计划',
    ),
    planVerwerfen: L(
        'Discard changes',
        'Änderungen verwerfen',
        'Отменить изменения',
        'Descartar alterações',
        'Wijzigingen verwerpen',
        'Abandonner les modifications',
        'Scarta modifiche',
        'Descartar cambios',
        'Odrzuć zmiany',
        'Скасувати зміни',
        '放弃更改',
    ),
};

/**
 * Text in einer Sprache mit eingesetzten Werten.
 *
 * @param {string} schluessel  Schluessel in TEXTE
 * @param {string} sprache  Sprache
 * @param {Record<string, string|number>} [werte]  Platzhalter
 * @returns {string} Text
 */
function t(schluessel, sprache, werte = {}) {
    const e = TEXTE[schluessel] || {};
    let s = e[sprache] || e.en || schluessel;
    for (const [k, v] of Object.entries(werte)) {
        s = s.split(`{${k}}`).join(String(v));
    }
    // Texte der Oberflaeche: Zahl und Einheit bleiben zusammen (geschuetztes Leerzeichen, "21,5 °C")
    return bild.einheitFest(s);
}

/**
 * Text in allen Sprachen mit eingesetzten Werten.
 *
 * @param {string} schluessel  Schluessel in TEXTE
 * @param {Record<string, string|number>} [werte]  Platzhalter
 * @returns {Record<string, string>} Text je Sprache
 */
function alle(schluessel, werte = {}) {
    return Object.fromEntries(SPRACHEN.map(s => [s, t(schluessel, s, werte)]));
}

const esc = bild.esc;
const text = v => String(v === undefined || v === null ? '' : v).trim();

/** Farben fuer Meldungen: gruen/gelb/grau, auf hellem und dunklem Grund lesbar. */
const AMPEL = { gut: '#3d9a50', warn: '#d98a00', aus: '#8a8a8a', fehler: '#d9534f' };

// ------------------------------------------------------------------ Zugriff auf den Adapter

/**
 * Wert eines Datenpunkts dieses Adapters oder null.
 *
 * @param {object} adapter  Adapter
 * @param {string} rel  ID ohne Namensraum
 * @returns {Promise<unknown>} Wert
 */
async function lies(adapter, rel) {
    try {
        const s = await adapter.getStateAsync(rel);
        return s ? s.val : null;
    } catch {
        return null;
    }
}

/**
 * Sprache des Systems.
 *
 * @param {object} adapter  Adapter
 * @returns {Promise<string>} Sprachkuerzel
 */
async function sprache(adapter) {
    if (typeof adapter.sprache === 'function') {
        const s = await adapter.sprache();
        return SPRACHEN.includes(s) ? s : 'en';
    }
    return 'en';
}

/**
 * Geraete-ID zu dem, was in einer Zeile der Einstellungen steht (ID oder Name).
 *
 * @param {object} adapter  Adapter
 * @param {unknown} wert  ID oder Name
 * @returns {string} ID, wenn bekannt, sonst der Wert selbst
 */
function geraetId(adapter, wert) {
    const w = text(wert);
    if (!w || !adapter.geraete || adapter.geraete.has(w)) {
        return w;
    }
    for (const [id, g] of adapter.geraete) {
        if (g && g.name === w) {
            return id;
        }
    }
    return w;
}

/**
 * Zeile eines Geraets in den Instanzeinstellungen (regelGeraete), gesucht ueber ID oder Name.
 *
 * @param {object} adapter  Adapter
 * @param {string} [id]  Geraete-ID
 * @returns {object} Zeile oder leeres Objekt
 */
function geraeteZeile(adapter, id) {
    const liste = adapter.config && Array.isArray(adapter.config.regelGeraete) ? adapter.config.regelGeraete : [];
    const g = id && adapter.geraete && adapter.geraete.get(id);
    return liste.find(z => z && id && (text(z.geraet) === id || (g && text(z.geraet) === g.name))) || {};
}

/**
 * Temperaturstufen eines Geraets (ID -> Stufe). Die Regelung kennt sie (szenenVon); ohne laufende
 * Regelung aus der Konfiguration - die eigenen Stufen des Geraets, wenn es welche hat, sonst die der
 * Vorlage, sonst die Werksstufen (dieselbe Regel wie in lib/regel: geraeteKonfig).
 *
 * @param {object} adapter  Adapter
 * @param {string} [id]  Geraete-ID; ohne ID die Stufen der Vorlage
 * @returns {Map<string, object>} Temperaturstufen
 */
function szenen(adapter, id) {
    const r = adapter.regelung;
    if (id && r && typeof r.szenenVon === 'function') {
        const m = r.szenenVon(id);
        if (m instanceof Map && m.size) {
            return m;
        }
    }
    const c = adapter.config || {};
    const zeile = id ? geraeteZeile(adapter, id) : {};
    const eigen = Array.isArray(zeile.stufen) && zeile.stufen.length;
    // fehlerhafte Liste: Vorlage, sonst Werksstufen - die Oberflaeche braucht immer eine Auswahl
    for (const liste of [eigen ? zeile.stufen : null, c.regelStufen]) {
        const gelesen = wochenplan.szenenLesen(liste);
        if (liste && !gelesen.fehler && gelesen.szenen.size) {
            return gelesen.szenen;
        }
    }
    return wochenplan.szenenLesen([]).szenen;
}

/**
 * Wirksame Einstellung der Bedarfsregelung eines Geraets (Instanzvorgabe oder eigene Kennlinie).
 *
 * @param {object} adapter  Adapter
 * @param {string} id  Geraete-ID
 * @returns {{heizen: number[][], kuehlen: number[][], untergrenze: number, obergrenze: number, strategie: string}} Einstellung
 */
function bedarfKonfig(adapter, id) {
    const c = adapter.config || {};
    const zahl = (v, d) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
    let k = null;
    try {
        const e = adapter.regelung && adapter.regelung.einstellung;
        const r = adapter.regelung && adapter.regelung.geraete && adapter.regelung.geraete.get(id);
        const g = adapter.geraete && adapter.geraete.get(id);
        const je = e && typeof e.fuer === 'function' ? e.fuer(id, g ? g.name : id) : null;
        k = r && r.konfig && r.konfig.bedarf ? r.konfig.bedarf : je && je.konfig ? je.konfig.bedarf : e && e.konfig;
    } catch {
        k = null;
    }
    if (k && Array.isArray(k.heizen) && Array.isArray(k.kuehlen)) {
        return {
            heizen: k.heizen,
            kuehlen: k.kuehlen,
            untergrenze: k.untergrenze,
            obergrenze: k.obergrenze,
            strategie: k.strategie,
        };
    }
    const lesen = (roh, vorgabe) => {
        const p = kennlinie.lesen(text(roh) || Array.isArray(roh) ? roh : vorgabe);
        return p.punkte.length ? p.punkte : vorgabe;
    };
    return {
        heizen: lesen(c.regelKennlinieHeizen, kennlinie.VORGABE_HEIZEN),
        kuehlen: lesen(c.regelKennlinieKuehlen, kennlinie.VORGABE_KUEHLEN),
        untergrenze: zahl(c.regelUntergrenze, 40),
        obergrenze: zahl(c.regelObergrenze, 100),
        strategie: c.regelStrategie === 'vortag' ? 'vortag' : 'kennlinie',
    };
}

/**
 * Gilt fuer dieses Geraet der Probelauf? Instanz-Einstellung ODER Schalter der Geraetezeile in den
 * Einstellungen - dieselbe Regel wie in der Regelung (lib/regel probelaufWirksam). Der Datenpunkt
 * regulation.demand.dryRun zeigt denselben Wert nur an.
 *
 * @param {object} adapter  Adapter
 * @param {string} id  Geraete-ID
 * @returns {Promise<boolean>} Probelauf
 */
async function probelauf(adapter, id) {
    try {
        // spaet laden: lib/regel braucht diese Datei nicht, aber der Kreis soll gar nicht erst entstehen
        const regel = require('./regel');
        const e = (adapter.regelung && adapter.regelung.einstellung) || regel.konfigAusInstanz(adapter.config || {});
        const g = adapter.geraete && adapter.geraete.get(id);
        return regel.probelaufWirksam(e, id, g ? g.name : id);
    } catch {
        return true;
    }
}

/**
 * Arbeitspunkt eines Geraets aus den Datenpunkten der Regelung.
 *
 * @param {object} adapter  Adapter
 * @param {string} id  Geraete-ID
 * @returns {Promise<{x: number|null, wert: number|null, roh: number|null, richtung: 'heizen'|'kuehlen'|null, probelauf: boolean, aktiv: boolean}>} Arbeitspunkt
 */
async function arbeitspunkt(adapter, id) {
    const feld = f => `${id}.${felder.FELDER[f].kanal}.${felder.objektId(f)}`;
    const mittel = await lies(adapter, `${id}.regulation.demand.outsideMean`);
    const aussen =
        Number.isFinite(mittel) && mittel !== null ? mittel : await lies(adapter, `${id}.regulation.sensors.outside`);
    const an = (await lies(adapter, feld('power'))) === true;
    const modus = await lies(adapter, feld('mode'));
    const taetigkeit = await lies(adapter, feld('action'));
    let richtung = null;
    if (an && modus === 'heat') {
        richtung = 'heizen';
    } else if (an && modus === 'cool') {
        richtung = 'kuehlen';
    } else if (an && modus === 'heat_cool') {
        richtung = taetigkeit === 'cooling' ? 'kuehlen' : 'heizen';
    }
    const aktiv = (await lies(adapter, `${id}.regulation.demand.active`)) === true;
    const soll = await lies(adapter, `${id}.regulation.demand.setpoint`);
    const roh = await lies(adapter, `${id}.regulation.demand.rawValue`);
    return {
        x: typeof aussen === 'number' && Number.isFinite(aussen) ? aussen : null,
        wert: aktiv && typeof soll === 'number' ? soll : null,
        roh: typeof roh === 'number' ? roh : null,
        // Schwelle der vollen Freigabe (K unter Ziel) - fuer das Etikett "volle Leistung"
        vollAbK: require('./regel/bedarf').VORGABEN.vollAbK,
        richtung,
        probelauf: await probelauf(adapter, id),
        aktiv,
        // Rechenweg des letzten Durchlaufs (lib/regel/bedarf.js `weg`, ergaenzt vom Koordinator): Daten,
        // aus denen die Einstellungsseite "So entsteht der Wert gerade" in ihrer Sprache schreibt.
        // null, solange die Regelung fuer dieses Geraet noch nicht gerechnet hat.
        weg: rechenweg(adapter, id),
    };
}

/**
 * Rechenweg der Leistungsgrenze aus dem letzten Durchlauf der Regelung.
 *
 * @param {object} adapter  Adapter
 * @param {string} id  Geraete-ID
 * @returns {object|null} Rechenweg (Kopie) oder null
 */
function rechenweg(adapter, id) {
    const lauf = adapter.regelung && adapter.regelung.geraete && adapter.regelung.geraete.get(id);
    return lauf && lauf.weg && typeof lauf.weg === 'object' ? JSON.parse(JSON.stringify(lauf.weg)) : null;
}

const bedarfVorgaben = () => require('./regel/bedarf').VORGABEN;

// ------------------------------------------------------------------ Kennlinie

/**
 * Prueft Stuetzpunkte und nennt den Fehler als Schluessel in TEXTE (uebersetzbar).
 *
 * @param {unknown} roh  Text "x:y, x:y", [[x, y], ...] oder [{x, y}, ...]
 * @param {'heizen'|'kuehlen'} richtung  Richtung
 * @returns {{punkte: number[][], fehler: {schluessel: string, werte: object}|null}} Punkte und Fehler
 */
function kennliniePruefen(roh, richtung) {
    const gelesen = kennlinie.lesen(typeof roh === 'string' || Array.isArray(roh) ? roh : '');
    const punkte = gelesen.punkte || [];
    const fehler = (schluessel, werte = {}) => ({ punkte, fehler: { schluessel, werte } });
    if (punkte.length < 2) {
        return fehler('fZuWenig');
    }
    for (let i = 0; i < punkte.length; i++) {
        const [x, y] = punkte[i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            return fehler('fZahl', { n: i + 1 });
        }
        if (y < 0 || y > 100) {
            return fehler('fBereich', { n: i + 1 });
        }
        if (i > 0) {
            if (x <= punkte[i - 1][0]) {
                return fehler('fAufsteigend');
            }
            if (richtung === 'heizen' && y > punkte[i - 1][1]) {
                return fehler('fFallend');
            }
            if (richtung === 'kuehlen' && y < punkte[i - 1][1]) {
                return fehler('fSteigend');
            }
        }
    }
    return { punkte, fehler: null };
}

/**
 * Kennlinienbild mit Beschriftung in einer Sprache.
 *
 * @param {object} o  Angaben
 * @param {number[][]} o.punkte  Stuetzpunkte
 * @param {'heizen'|'kuehlen'} o.richtung  Richtung
 * @param {number} o.untergrenze  Untergrenze
 * @param {number} o.obergrenze  Obergrenze
 * @param {object|null} [o.punkt]  Arbeitspunkt aus arbeitspunkt()
 * @param {string} o.sprache  Sprache
 * @param {boolean} [o.ohneTitel]  keine Ueberschrift im Bild
 * @param {number} [o.breite]  Breite
 * @param {number} [o.hoehe]  Hoehe
 * @returns {string} SVG
 */
function kennlinieSvg(o) {
    const s = o.sprache;
    const ap = arbeitspunktEtikett(o.punkt, o.richtung, o.obergrenze, s);
    return bild.kennlinie({
        punkte: o.punkte,
        richtung: o.richtung,
        untergrenze: o.untergrenze,
        obergrenze: o.obergrenze,
        arbeitspunkt: ap,
        sprache: s,
        breite: o.breite,
        hoehe: o.hoehe,
        texte: {
            titel: o.ohneTitel ? '' : t(o.richtung === 'kuehlen' ? 'kennlinieKuehlen' : 'kennlinieHeizen', s),
            untergrenze: t('untergrenze', s),
            obergrenze: t('obergrenze', s),
            leer: t('fZuWenig', s),
        },
    });
}

/**
 * Arbeitspunkt mit fertiger Beschriftung fuer das Bild einer Richtung (Heizen oder Kuehlen).
 *
 * @param {object|null|undefined} p  Arbeitspunkt aus arbeitspunkt()
 * @param {'heizen'|'kuehlen'} richtung  Richtung des Bildes
 * @param {number} obergrenze  Obergrenze in %
 * @param {string} s  Sprache
 * @returns {{x: number, wert: number|null, text: string, unterzeile?: string}|null} Arbeitspunkt oder null
 */
function arbeitspunktEtikett(p, richtung, obergrenze, s) {
    let ap = null;
    const o = { richtung, obergrenze };
    if (p && p.x !== null) {
        const meine = p.richtung === o.richtung;
        ap = { x: p.x, wert: meine ? p.wert : null };
        if (meine && p.wert !== null && p.wert >= 100 && Number(o.obergrenze) < 100) {
            // Ueber der Obergrenze kann der Wert nur durch die volle Freigabe liegen (Raum weit unter
            // bzw. ueber dem Ziel). "100 % · roh 102,5 %" neben "Obergrenze 95 %" las sich wie ein
            // Widerspruch (UX-Fund 21.11.2026) - deshalb ein eigenes Etikett.
            ap.text = Number.isFinite(p.vollAbK)
                ? t('volleLeistungK', s, { k: bild.zahl(p.vollAbK, 0, s) })
                : t('volleLeistungOhneK', s);
            ap.unterzeile = t('unterzeileVoll', s, { o: bild.zahl(o.obergrenze, 0, s), t: bild.zahl(p.x, 1, s) });
        } else if (meine && p.wert !== null) {
            ap.text = t(p.probelauf ? 'wuerdeSenden' : 'sendet', s, { p: bild.zahl(p.wert, 0, s) });
            ap.unterzeile =
                p.roh !== null
                    ? t('unterzeile', s, { r: bild.zahl(p.roh, 1, s), t: bild.zahl(p.x, 1, s) })
                    : t('aussenBei', s, { t: bild.zahl(p.x, 1, s) });
        } else {
            ap.text = t('aussenBei', s, { t: bild.zahl(p.x, 1, s) });
        }
    }
    return ap;
}

/**
 * Antwort auf "regelArbeitspunkt": der Arbeitspunkt eines Geraets als Daten, dazu die fertige
 * Beschriftung je Richtung - fuer die ziehbare Kennlinie der Einstellungsseite, die ihr Bild im
 * Browser zeichnet. Ohne (bekanntes) Geraet gibt es keinen Arbeitspunkt.
 *
 * @param {object} adapter  Adapter
 * @param {object} msg  {geraet, obergrenze} - Obergrenze aus dem (ungespeicherten) Formular
 * @returns {Promise<object>} {geraet, x, wert, roh, richtung, probelauf, aktiv, vollAbK, weg, raumkorrektur, etikett: {heizen, kuehlen}}
 */
async function arbeitspunktDaten(adapter, msg) {
    const id = geraetId(adapter, msg.geraet);
    if (!id || !adapter.geraete || !adapter.geraete.has(id)) {
        return { geraet: null, etikett: { heizen: null, kuehlen: null } };
    }
    const s = await sprache(adapter);
    const c = adapter.config || {};
    const zahl = (v, d) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? d : Number(v));
    const ober = zahl(msg.obergrenze, zahl(c.regelObergrenze, 100));
    const p = await arbeitspunkt(adapter, id);
    return {
        geraet: id,
        ...p,
        // womit die Regelung gerade rechnet (gespeicherter Stand): Punkte je Kelvin und Totband
        raumkorrektur: {
            prozentProK: zahl(c.regelProzentProK, bedarfVorgaben().prozentProK),
            totband: zahl(c.regelTotband, bedarfVorgaben().totband),
        },
        etikett: {
            heizen: arbeitspunktEtikett(p, 'heizen', ober, s),
            kuehlen: arbeitspunktEtikett(p, 'kuehlen', ober, s),
        },
    };
}

/**
 * Antwort auf "regelKennlinieBild": das Bild als HTML fuer ein textSendTo-Element der
 * Einstellungsseite. Die Werte kommen aus dem (ungespeicherten) Formular.
 *
 * @param {object} adapter  Adapter
 * @param {object} msg  {richtung, punkte, untergrenze, obergrenze, geraet}
 * @returns {Promise<string>} HTML
 */
async function kennlinieHtml(adapter, msg) {
    const s = await sprache(adapter);
    const richtung = msg.richtung === 'kuehlen' ? 'kuehlen' : 'heizen';
    const c = adapter.config || {};
    const leer = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    const roh = leer(msg.punkte)
        ? richtung === 'kuehlen'
            ? kennlinie.VORGABE_KUEHLEN
            : kennlinie.VORGABE_HEIZEN
        : msg.punkte;
    const zahl = (v, d) => (leer(v) || !Number.isFinite(Number(v)) ? d : Number(v));
    const unter = zahl(msg.untergrenze, zahl(c.regelUntergrenze, 40));
    const ober = zahl(msg.obergrenze, zahl(c.regelObergrenze, 100));
    const pruefung = kennliniePruefen(roh, richtung);
    const id = geraetId(adapter, msg.geraet);
    const punkt = id && adapter.geraete && adapter.geraete.has(id) ? await arbeitspunkt(adapter, id) : null;
    const meldungen = [];
    if (pruefung.fehler) {
        meldungen.push(t(pruefung.fehler.schluessel, s, pruefung.fehler.werte));
    }
    if (!(unter >= 30 && unter <= ober && ober <= 100)) {
        meldungen.push(t('fGrenzen', s));
    }
    const svg = kennlinieSvg({
        punkte: pruefung.punkte,
        richtung,
        untergrenze: unter,
        obergrenze: ober,
        punkt: pruefung.fehler ? null : punkt,
        sprache: s,
    });
    const warnung = meldungen
        .map(
            m =>
                `<div style="margin-top:6px;padding:6px 10px;border-radius:6px;border:1px solid ${AMPEL.fehler};color:${AMPEL.fehler};font-size:0.9em">${esc(m)}</div>`,
        )
        .join('');
    return `<div style="max-width:640px">${svg}${warnung}</div>`;
}

// ------------------------------------------------------------------ Was diese Anlage kann

/**
 * Antwort auf "regelKann": Faehigkeiten einer Anlage als HTML.
 *
 * @param {object} adapter  Adapter
 * @param {object} msg  {geraet}
 * @returns {Promise<string>} HTML
 */
async function kannHtml(adapter, msg) {
    const s = await sprache(adapter);
    const id = geraetId(adapter, msg.geraet);
    const blass = 'opacity:0.75;font-size:0.9em';
    if (!id) {
        return `<div style="${blass}">${esc(t('kWaehlen', s))}</div>`;
    }
    if (!adapter.geraete || !adapter.geraete.has(id)) {
        return `<div style="${blass}">${esc(t('keineDaten', s))}</div>`;
    }
    const hinweis = text =>
        `<div style="margin-top:10px;padding:8px 12px;border-radius:6px;border:1px solid ${AMPEL.warn};background:rgba(217,138,0,0.12)">${esc(text)}</div>`;
    const hinweise = [];
    const faehig = await lies(adapter, `${id}.info.demandCapable`);
    const raumQuelle = text(await lies(adapter, `${id}.regulation.sensors.roomSource`));
    const feuchte = await lies(adapter, `${id}.regulation.sensors.humidity`);
    // Art des Raumfuehlers aus dem eigenen Datenpunkt; aeltere Geraete ohne ihn: am Quellentext
    const raumArt = await lies(adapter, `${id}.regulation.sensors.roomKind`);
    const ble = typeof raumArt === 'string' ? raumArt === 'ble' : raumQuelle.startsWith('BLE');
    const punkte = [
        faehig === 'yes'
            ? ['gut', 'kDemandJa', 'kDemandJaSub']
            : faehig === 'no'
              ? ['warn', 'kDemandNein', 'kDemandNeinSub']
              : ['aus', 'kDemandUnb', 'kDemandUnbSub'],
        ble ? ['gut', 'kBleJa', 'kBleJaSub'] : ['aus', 'kBleNein', 'kBleNeinSub'],
        typeof feuchte === 'number'
            ? ['gut', 'kFeuchteJa', 'kFeuchteJaSub']
            : ['warn', 'kFeuchteNein', 'kFeuchteNeinSub'],
    ];
    const eintrag = ([farbe, titel, unter]) => {
        const [vorn, hinten] = t(titel, s).split(/[:：]\s*/);
        return (
            '<div style="display:flex;gap:10px;align-items:flex-start;flex:1 1 240px;min-width:220px">' +
            `<span style="flex:none;width:10px;height:10px;border-radius:50%;margin-top:6px;background:${AMPEL[farbe]}"></span>` +
            `<div><div>${esc(vorn)}: <b>${esc(hinten || '')}</b></div><div style="${blass}">${esc(t(unter, s))}</div></div></div>`
        );
    };
    if (faehig === 'no') {
        // Begruendung der Regelung (wenn sie eine liefert), darunter der Hinweis fuer Daikin-Anlagen
        const grund = text(await lies(adapter, `${id}.regulation.demand.capableReason`));
        if (grund) {
            hinweise.push(`<div style="margin-top:10px;${blass}">${esc(grund)}</div>`);
        }
        hinweise.push(hinweis(t('kDaikin', s)));
    }
    // Faikout-Auto speichert jede Zielaenderung im Modul: bei vielen Schaltpunkten am Tag warnen.
    // `betrieb` kommt aus dem (ungespeicherten) Formular.
    if (msg.betrieb === 'faikout') {
        const sz = szenen(adapter, id);
        const plan = wochenplan.planLesen((await lies(adapter, `${id}.regulation.schedule.weekJson`)) || '', sz).plan;
        const n = zielwechselMax(plan, sz);
        if (n >= ZIELWECHSEL_WARNUNG) {
            hinweise.push(hinweis(t('kFaikoutPlan', s, { n })));
        }
    }
    return `<div style="display:flex;flex-wrap:wrap;gap:12px 24px">${punkte.map(eintrag).join('')}</div>${hinweise.join('')}`;
}

/** Ab so vielen Zielaenderungen an einem Tag warnt die Oberflaeche bei Faikout-Auto (Flash im Modul). */
const ZIELWECHSEL_WARNUNG = 6;

/**
 * Hoechste Zahl der Schaltpunkte MIT Zielaenderung an einem Tag: gezaehlt wird ein Schaltpunkt,
 * dessen Szene eine andere Zieltemperatur (oder Ein/Aus) hat als die davor geltende.
 *
 * @param {Array<Array<{t: number, s: string}>>|null} plan  Wochenplan
 * @param {Map<string, object>} sz  Szenen
 * @returns {number} Hoechstwert ueber die sieben Tage
 */
function zielwechselMax(plan, sz) {
    if (!Array.isArray(plan) || plan.length !== 7) {
        return 0;
    }
    const ziel = id => {
        const e = sz.get(id);
        return e ? (e.power ? `an:${e.soll}` : 'aus') : '';
    };
    // Szene, die vor Montag 00:00 gilt: die letzte der Woche
    let davor = '';
    for (const tag of plan) {
        if (tag.length) {
            davor = ziel(tag[tag.length - 1].s);
        }
    }
    let max = 0;
    for (const tag of plan) {
        let n = 0;
        for (const e of tag) {
            const z = ziel(e.s);
            if (z !== davor) {
                n++;
            }
            davor = z;
        }
        max = Math.max(max, n);
    }
    return max;
}

// ------------------------------------------------------------------ Wochenplan-Seite

/** Tageskuerzel der Wochenplan-Seite (Index 0 = Montag). */
const TAGE = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Farben der Szenen: bekannte Namen fest, weitere der Reihe nach. Hell: weisse Schrift, dunkel: dunkle Schrift. */
const SZENEN_FARBEN = {
    hell: { komfort: '#a3492f', absenken: '#4a7350', abwesend: '#3e5c8a', aus: '#6b6b6b' },
    dunkel: { komfort: '#d4896b', absenken: '#8fb391', abwesend: '#8ea6cf', aus: '#a0a0a0' },
    weitereHell: ['#7a4a8c', '#2f7a7a', '#8a6a1f', '#8c2336', '#55687a'],
    weitereDunkel: ['#c09ad0', '#7fc4c4', '#d3b56a', '#dd8fa0', '#9eacb9'],
};

/**
 * Farbe je Szene fuer hell und dunkel.
 *
 * @param {Map<string, object>} sz  Szenen
 * @returns {{hell: Record<string, string>, dunkel: Record<string, string>}} Farben nach Szenen-ID
 */
function szenenFarben(sz) {
    const hell = {};
    const dunkel = {};
    let n = 0;
    for (const id of sz.keys()) {
        if (SZENEN_FARBEN.hell[id]) {
            hell[id] = SZENEN_FARBEN.hell[id];
            dunkel[id] = SZENEN_FARBEN.dunkel[id];
        } else {
            hell[id] = SZENEN_FARBEN.weitereHell[n % SZENEN_FARBEN.weitereHell.length];
            dunkel[id] = SZENEN_FARBEN.weitereDunkel[n % SZENEN_FARBEN.weitereDunkel.length];
            n++;
        }
    }
    return { hell, dunkel };
}

const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * Wochenplan der Regelung -> Zeilen der Wochenplan-Seite.
 *
 * @param {Array<Array<{t: number, s: string}>>|null} plan  Plan (7 Tage) oder null
 * @returns {Array<{day: string, time: string, type: string}>} Zeilen
 */
function planZuProgramm(plan) {
    const zeilen = [];
    (Array.isArray(plan) ? plan : []).forEach((tag, d) => {
        for (const e of Array.isArray(tag) ? tag : []) {
            zeilen.push({ day: TAGE[d], time: hhmm(e.t), type: e.s });
        }
    });
    return zeilen;
}

/**
 * Zeilen der Wochenplan-Seite -> geprufter Wochenplan.
 *
 * @param {unknown} zeilen  [{day, time, type}, ...]
 * @param {Map<string, object>} sz  Temperaturstufen
 * @param {string} [s]  Sprache fuer den Fehlertext einer unlesbaren Zeile (ohne: Deutsch wie bisher)
 * @returns {{plan: Array<Array<{t: number, s: string}>>|null, fehler: string|null}} Plan oder Fehler (Text der Regelung)
 */
function programmZuPlan(zeilen, sz, s) {
    const plan = [[], [], [], [], [], [], []];
    for (const z of Array.isArray(zeilen) ? zeilen : []) {
        const d = TAGE.indexOf(z && z.day);
        const m = /^(\d{1,2}):(\d{2})$/.exec(String((z && z.time) || ''));
        if (d < 0 || !m) {
            return { plan: null, fehler: t('zpSchaltpunkt', s || 'de', { zeile: JSON.stringify(z) }) };
        }
        plan[d].push({ t: Number(m[1]) * 60 + Number(m[2]), s: String(z.type || '') });
    }
    return wochenplan.planLesen(plan, sz);
}

const z2 = n => String(n).padStart(2, '0');

/**
 * Zeitstempel -> "YYYY-MM-DDTHH:MM" in Ortszeit des Adapters (fuer <input type=datetime-local>).
 *
 * @param {number} ms  Zeitstempel
 * @returns {string} Text
 */
function ortszeitText(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${z2(d.getMonth() + 1)}-${z2(d.getDate())}T${z2(d.getHours())}:${z2(d.getMinutes())}`;
}

/**
 * "YYYY-MM-DDTHH:MM" (Ortszeit des Adapters) -> Zeitstempel oder NaN.
 *
 * @param {unknown} s  Text
 * @returns {number} ms
 */
function ortszeitLesen(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(s || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : NaN;
}

/**
 * Texte der Wochenplan-Seite in einer Sprache.
 *
 * @param {string} s  Sprache
 * @returns {Record<string, string>} Texte
 */
function planTexte(s) {
    const schluessel = [
        'pTagKopieren',
        'pTagEinfuegen',
        'pNeu',
        'pNeuUm',
        'pLoeschen',
        'pLoeschenFrage',
        'pAbbrechen',
        'pSchaltpunkte',
        'pKopiert',
        'pHinweis',
        'pSzeneAb',
        'pVorgabe',
        'pAbwesenheit',
        'pVon',
        'pBis',
        'pSzeneInZeit',
        'pFeiertag',
        'pPlanAus',
        'pAbwFehler',
        'kFaikoutPlan',
        // Seitentitel von admin/wochenplan.html
        'aktWochenplan',
    ];
    return Object.fromEntries(schluessel.map(k => [k, t(k, s)]));
}

/**
 * Szenen als Auswahl fuer die Wochenplan-Seite.
 *
 * @param {Map<string, object>} sz  Szenen
 * @param {string} s  Sprache
 * @returns {Array<{type: string, label: string, info: string}>} Auswahl
 */
function planTypen(sz, s) {
    return [...sz.values()].map(e => ({
        type: e.id,
        label: e.name,
        // Ziel der Szene: daran erkennt die Wochenplan-Seite Schaltpunkte mit Zielaenderung
        ziel: e.power ? `an:${e.soll}` : 'aus',
        info: e.power
            ? bild.einheitFest(
                  `${bild.zahl(e.soll, Number.isInteger(e.soll) ? 0 : 1, s)} °C${e.deckel < 100 ? ` · ${t('pMax', s)} ${e.deckel} %` : ''}`,
              )
            : t('pAnlageAus', s),
    }));
}

// ------------------------------------------------------------------ Modul-Einstellungen

/** Einstellungen, die die Oberflaeche zeigt und schreibt (feste Liste, siehe lib/moduleinstellungen.js). */
const MODUL_FELDER = moduleinstellungen.FELDER;

/** Reiter der Einstellungsseite des Moduls: Basic, Faikout, Extra, Library. */
const MODUL_SEITEN = [-1, 0, -2, -3];

/**
 * Liest alle Eingabefelder einer Einstellungsseite des Moduls.
 *
 * @param {string} html  Seiteninhalt
 * @returns {Record<string, string|boolean>} Feld -> Wert (Schalter als boolean)
 */
function modulSeiteLesen(html) {
    const werte = {};
    const attribute = tag => {
        const a = {};
        const re = /([a-zA-Z_][\w-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
        let m;
        while ((m = re.exec(tag))) {
            a[m[1].toLowerCase()] = discovery.entmaskieren(m[2] ?? m[3] ?? m[4] ?? '');
        }
        return a;
    };
    for (const m of String(html || '').matchAll(/<input\b([^>]*)>/g)) {
        const a = attribute(m[1]);
        const name = String(a.name || '');
        // "_feld" = unveraendert, "__feld" = verstecktes Begleitfeld eines Schalters
        if (!name.startsWith('_') || name.startsWith('__')) {
            continue;
        }
        const feld = name.slice(1);
        // Zugangsdaten nie uebernehmen - manche Firmware zeigt Passwortfelder als gewoehnliche Textfelder
        if (/pass|password|cookie/i.test(feld)) {
            continue;
        }
        if (!feld || feld in werte || a.type === 'submit' || a.type === 'radio' || a.type === 'password') {
            continue;
        }
        werte[feld] = a.type === 'checkbox' ? 'checked' in a : a.value || '';
    }
    return werte;
}

/**
 * Liest die Einstellungen eines Moduls. Fragt die vier Reiter nacheinander ab - per GET; nur ein Modul
 * mit Settings-Passwort verlangt dafuer je Reiter eine Anmeldung (lib/modulzugang.js).
 *
 * @param {string} ip  Adresse des Moduls
 * @param {object} [opt]  {request, timer, timeoutMs} wie discovery.seiteHolen
 * @param {{oeffnen: (ip: string, opt: object) => Promise<object>}} [opt.zugang]  Zugang zu geschuetzten Modulen
 * @returns {Promise<{ok: boolean, art?: string, fehler?: string, schutz?: string, webOk?: boolean, fp?: object, name?: string,
 *   geschuetzt?: boolean, werte?: Record<string, string|boolean>}>} Ergebnis; `geschuetzt` = mit Settings-Passwort
 */
async function modulLesen(ip, opt = {}) {
    const { zugang = new modulzugang.Modulzugang({ config: {} }), ...http } = opt;
    const werte = {};
    let name = '';
    let vorher;
    for (const seite of MODUL_SEITEN) {
        // Dieselbe gepruefte Leseroutine wie die Modulsuche, nur mit dem Reiter in der Adresse
        const g = await zugang.oeffnen(ip, { ...http, timeoutMs: opt.timeoutMs || 4000, seite, vorher });
        if (g.art !== 'seite') {
            return { ok: false, art: g.art, fehler: g.fehler, schutz: g.schutz, webOk: g.webOk, fp: g.fp };
        }
        vorher = g.zugang;
        name = name || g.fp.titel || g.fp.hostname || '';
        // Behalten wird NUR, was die Oberflaeche zeigt und schreiben darf (feste Liste). Alles andere -
        // Netz, Broker, Zugangsdaten - verlaesst den Adapter nicht und landet in keiner Sicherung.
        const seiteWerte = modulSeiteLesen(g.html);
        for (const f of MODUL_FELDER) {
            if (f.feld in seiteWerte && !(f.feld in werte)) {
                werte[f.feld] = seiteWerte[f.feld];
            }
        }
    }
    return { ok: true, name: name || ip, geschuetzt: !!vorher.einst, werte };
}

/**
 * Meldung, wenn das Lesen gescheitert ist.
 *
 * @param {{art?: string, schutz?: string, webOk?: boolean, fehler?: string}} r  Ergebnis von modulLesen()
 * @param {string} ip  Adresse
 * @param {string} s  Sprache
 * @returns {string} Text
 */
function modulLesefehler(r, ip, s) {
    if (r.schutz) {
        return modulzugang.meldung(r, ip, s);
    }
    return t(r.art === 'keinFaikout' ? 'mKeinFaikout' : 'mNichtErreicht', s, { ip, grund: r.fehler || '' });
}

/**
 * Schreibt Einstellungen per POST an ein Modul mit Settings-Passwort. Direkt davor wird die Seite frisch
 * geoeffnet: Sie muss nach dem Passwort fragen, und es muss dasselbe Modul sein.
 *
 * @param {object} adapter  Adapter
 * @param {string} ip  Adresse
 * @param {string} name  Name des Moduls aus dem gelesenen Stand
 * @param {Record<string, unknown>} felder  gepruefte Felder aus moduleinstellungen.nachricht()
 * @returns {Promise<boolean>} true = vom Modul angenommen
 */
async function modulPosten(adapter, ip, name, felder) {
    const g = await adapter.modulzugang.oeffnen(ip, { timer: adapter, timeoutMs: 4000 });
    if (g.art !== 'seite' || !g.zugang.einst || (g.fp.titel || g.fp.hostname) !== name) {
        return false;
    }
    const p = new URLSearchParams({ password: g.zugang.einst });
    for (const [feld, wert] of Object.entries(felder)) {
        p.append(feld, String(wert));
    }
    return (await anbinden.posten(ip, p.toString(), { timer: adapter, cookie: g.zugang.cookie })).ok;
}

/**
 * Anzeige eines Werts in der Vorschau.
 *
 * @param {{art: string}} f  Feldbeschreibung
 * @param {unknown} v  Wert
 * @param {string} s  Sprache
 * @returns {string} Text
 */
function modulWertText(f, v, s) {
    if (f.art === 'bool') {
        return t(moduleinstellungen.wandeln('bool', v).wert ? 'mAn' : 'mAus', s);
    }
    return text(v) === '' ? t('mLeer', s) : text(v);
}

/**
 * Vergleicht Formular und gelesenen Stand.
 *
 * @param {Record<string, unknown>} gelesen  Stand aus dem Modul (Feldnamen des Moduls)
 * @param {Record<string, unknown>} formular  Formularwerte (Feldnamen `form`)
 * @returns {Array<{feld: string, form: string, art: string, alt: unknown, neu: unknown}>} Aenderungen
 */
function modulAenderungen(gelesen, formular) {
    return modulUnterschied(gelesen, formular).aenderungen;
}

/**
 * Wie modulAenderungen, zusaetzlich mit den abgewiesenen Eingaben.
 *
 * @param {Record<string, unknown>} gelesen  Stand aus dem Modul
 * @param {Record<string, unknown>} formular  Formularwerte (Feldnamen `form`)
 * @returns {{aenderungen: object[], fehler: Array<{feld: string, grund: string}>}} Unterschied
 */
function modulUnterschied(gelesen, formular) {
    const wunsch = {};
    for (const f of MODUL_FELDER) {
        if (formular && formular[f.form] !== undefined && formular[f.form] !== null) {
            wunsch[f.feld] = formular[f.form];
        }
    }
    const u = moduleinstellungen.unterschied(gelesen, wunsch);
    return {
        aenderungen: u.aenderungen.map(a => ({ ...a, form: MODUL_FELDER.find(f => f.feld === a.feld).form })),
        fehler: u.fehler,
    };
}

/**
 * Formularfelder aus einem Stand des Moduls.
 *
 * @param {Record<string, unknown>} werte  Stand (Feldnamen des Moduls)
 * @returns {Record<string, unknown>} Formularwerte
 */
function modulFormular(werte) {
    const native = {};
    for (const f of MODUL_FELDER) {
        const v = werte ? werte[f.feld] : undefined;
        const w = v === undefined ? {} : moduleinstellungen.wandeln(f.art, v);
        native[f.form] = v === undefined || w.fehler ? null : w.wert;
    }
    return native;
}

/**
 * Einstellungen der Liste, die dieses Modul nicht anbietet.
 *
 * @param {Record<string, unknown>} werte  gelesener Stand
 * @returns {string[]} Feldnamen
 */
function modulFehlend(werte) {
    return MODUL_FELDER.filter(f => !werte || !(f.feld in werte)).map(f => f.feld);
}

/** Beschriftungen der Einstellungsseite je Sprache (admin/i18n), nur bei Bedarf geladen. */
const I18N = {};

/**
 * Text der Einstellungsseite (admin/i18n/<Sprache>.json), Rueckfall Englisch, dann der Schluessel.
 *
 * @param {string} schluessel  Schluessel
 * @param {string} s  Sprache
 * @returns {string} Text
 */
function seitenText(schluessel, s) {
    for (const l of [s, 'en']) {
        if (!(l in I18N)) {
            try {
                I18N[l] = require(`../admin/i18n/${l}.json`);
            } catch {
                I18N[l] = {};
            }
        }
        if (I18N[l][schluessel]) {
            return I18N[l][schluessel];
        }
    }
    return schluessel;
}

/**
 * Verstaendlicher Name einer Modul-Einstellung, der Schluessel des Moduls klein dahinter:
 * "Statusmeldungen in Echtzeit (livestatus)".
 *
 * @param {string} feld  Feldname des Moduls
 * @param {string} s  Sprache
 * @returns {string} Name
 */
function modulFeldName(feld, s) {
    const f = moduleinstellungen.feldVon(feld);
    const name = f ? seitenText(`labelMod${f.form.slice(4)}`, s) : '';
    return name && !name.startsWith('labelMod') ? `${name} (${feld})` : feld;
}

/**
 * Vorschau "alt -> neu" und der Plan, fuer den sie gilt.
 *
 * @param {object[]} aenderungen  Aenderungen
 * @param {string} name  Geraetename
 * @param {string} s  Sprache
 * @returns {{_modPlan: string, _modVorschau: string}} Formularwerte
 */
function modulVorschau(aenderungen, name, s) {
    if (!aenderungen.length) {
        return { _modPlan: '', _modVorschau: t('mKeineAenderung', s) };
    }
    const zeilen = aenderungen.map(a => {
        const f = moduleinstellungen.feldVon(a.feld);
        return `• ${modulFeldName(a.feld, s)}: ${modulWertText(f, a.alt, s)} → ${modulWertText(f, a.neu, s)}`;
    });
    return {
        _modPlan: JSON.stringify(aenderungen.map(a => [a.feld, a.neu])),
        _modVorschau: [t('mAenderungen', s, { name }), ...zeilen].join('\n'),
    };
}

/**
 * Geraet dieses Adapters zu einem Modulnamen (so meldet sich das Modul am Broker).
 *
 * @param {object} adapter  Adapter
 * @param {string} name  Name des Moduls
 * @returns {string|null} Geraete-ID oder null
 */
function geraetZuName(adapter, name) {
    for (const [id, g] of adapter.geraete || []) {
        if (g && g.name === name) {
            return id;
        }
    }
    return null;
}

/**
 * Sicherungen eines Geraets (native.modulSicherung im Geraeteobjekt), neueste zuletzt.
 *
 * @param {object} adapter  Adapter
 * @param {string|null} id  Geraete-ID
 * @returns {Promise<Array<{zeit: number, werte: Record<string, unknown>}>>} Sicherungen
 */
async function modulSicherungen(adapter, id) {
    if (!id) {
        return [];
    }
    try {
        const o = await adapter.getObjectAsync(id);
        const liste = o && o.native && o.native.modulSicherung;
        return Array.isArray(liste) ? liste.filter(x => x && typeof x.zeit === 'number' && x.werte) : [];
    } catch {
        return [];
    }
}

/** Wert der Auswahl fuer ein Geraet, dessen Adresse der Adapter (noch) nicht kennt. */
const OHNE_ADRESSE = 'geraet:';

/**
 * Adresse eines Geraets: aus der Statusmeldung (info.ipv4), sonst die zuletzt erfolgreich gelesene
 * (native.modulAdresse im Geraeteobjekt - z. B. hinter einer Portweiterleitung oder im Simulator).
 *
 * @param {object} adapter  Adapter
 * @param {string} id  Geraete-ID
 * @returns {Promise<string>} Adresse oder ''
 */
async function modulAdresse(adapter, id) {
    const gemeldet = text(await lies(adapter, `${id}.info.ipv4`));
    if (gemeldet) {
        return gemeldet;
    }
    try {
        const o = await adapter.getObjectAsync(id);
        return text(o && o.native && o.native.modulAdresse);
    } catch {
        return '';
    }
}

/**
 * Auswahl "Modul": ALLE Geraete des Adapters, dazu die Module der letzten Suche. Ein Geraet ohne
 * bekannte Adresse steht trotzdem in der Liste (Wert "geraet:<ID>") - die Seite verlangt dann die
 * Adresse im Feld daneben. Frueher fehlten solche Geraete, und die Liste war leer (Nutzerfund 21.11.2026).
 *
 * @param {object} adapter  Adapter
 * @param {string} s  Sprache
 * @param {boolean} nurMitAdresse  true: nur Eintraege, die eine Adresse haben (Anbinden)
 * @returns {Promise<Array<{label: string, value: string}>>} Auswahl
 */
async function modulListe(adapter, s, nurMitAdresse) {
    const liste = [];
    const gesehen = new Set();
    for (const [id, g] of adapter.geraete || []) {
        const name = (g && g.name) || id;
        // Adresse aus Meldung oder Geraeteobjekt, sonst aus einem Treffer der Suche mit demselben Namen
        const treffer = (adapter.letzteSuche || []).find(m => m.ip && m.name === name);
        const adresse = (await modulAdresse(adapter, id)) || (treffer ? treffer.ip : '');
        if (adresse && !gesehen.has(adresse)) {
            gesehen.add(adresse);
            liste.push({ label: `${name} (${adresse})`, value: adresse });
        } else if (!adresse && !nurMitAdresse) {
            // Ohne gemeldete Adresse bleibt das Geraet waehlbar: beim Lesen versucht der Adapter die
            // Absenderadresse der Broker-Verbindung und prueft, ob dort wirklich dieses Modul antwortet.
            const kandidat = typeof adapter.modulClientAdresse === 'function' ? adapter.modulClientAdresse(name) : '';
            liste.push({
                label: kandidat ? name : `${name} – ${t('mAdresseUnbekannt', s)}`,
                value: `${OHNE_ADRESSE}${id}`,
            });
        }
    }
    for (const m of adapter.letzteSuche || []) {
        if (m.ip && !gesehen.has(m.ip)) {
            gesehen.add(m.ip);
            // angebundene Module tragen den Zusatz "verbunden" (frueher ein unerklaertes Haekchen)
            const zusatz = m.status === 'verbunden' ? ` – ${t('mVerbunden', s)}` : '';
            liste.push({ label: `${m.name} (${m.ip})${zusatz}`, value: m.ip });
        }
    }
    return liste;
}

/**
 * Datum und Uhrzeit mit Sekunden - zwei gesicherte Staende derselben Minute bleiben unterscheidbar.
 *
 * @param {number} ms  Zeitstempel
 * @param {string} s  Sprache
 * @returns {string} z. B. "21.11.2026, 14:03:27"
 */
const zeitText = (ms, s) =>
    new Date(ms).toLocaleString(s, {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    });

/**
 * Antwort auf modulEinstellungen{Liste,Lesen,Pruefen,Schreiben,Sicherungen,Wiederherstellen}.
 *
 * Lesen: fuellt die Formularfelder (`native`) und merkt den gelesenen Stand als JSON in `_modStand`.
 * Pruefen: nennt die Unterschiede; `_modPlan` haelt fest, wofuer die Vorschau gilt.
 * Schreiben: sichert den gelesenen Stand im Geraeteobjekt, sendet EINE Nachricht setting/<Name>
 *   ueber den eigenen Broker, liest per HTTP GET zurueck und nennt das Ergebnis je Feld.
 * Wiederherstellen: laedt eine Sicherung in das Formular und zeigt den Unterschied - geschrieben
 *   wird danach mit demselben Knopf und derselben Rueckfrage.
 *
 * @param {object} adapter  Adapter
 * @param {string} befehl  Befehl
 * @param {object} msg  Nachricht
 * @returns {Promise<object>} Antwort fuer die Einstellungsseite
 */
async function modulEinstellungen(adapter, befehl, msg) {
    const s = await sprache(adapter);
    let ip = text(msg.ip);
    if (befehl === 'modulEinstellungenListe' || befehl === 'modulAuswahlListe') {
        return modulListe(adapter, s, befehl === 'modulAuswahlListe');
    }
    let stand = null;
    try {
        stand = JSON.parse(text(msg.stand) || 'null');
    } catch {
        stand = null;
    }
    if (befehl === 'modulEinstellungenSicherungen') {
        // selectSendTo: gesicherte Staende des gelesenen Moduls, neueste zuerst
        const liste = stand && stand.name ? await modulSicherungen(adapter, geraetZuName(adapter, stand.name)) : [];
        return liste
            .slice()
            .reverse()
            .map(x => ({ label: zeitText(x.zeit, s), value: String(x.zeit) }));
    }
    if (!ip) {
        return { error: t('mAdresseFehlt', s) };
    }
    if (ip.startsWith(OHNE_ADRESSE)) {
        // Geraet ohne gemeldete Adresse: Der Adapter sucht sie selbst - erst der schon gelesene Stand,
        // dann Statusmeldung/Geraeteobjekt (inzwischen eingetroffen?), zuletzt die Absenderadresse der
        // Broker-Verbindung. Letztere gilt nur, wenn dort wirklich das Modul mit diesem Namen antwortet.
        const id = ip.slice(OHNE_ADRESSE.length);
        const g = adapter.geraete && adapter.geraete.get(id);
        const name = (g && g.name) || id;
        let gefunden = stand && stand.name === name && stand.ip ? text(stand.ip) : await modulAdresse(adapter, id);
        if (!gefunden && typeof adapter.modulClientAdresse === 'function') {
            const kandidat = text(adapter.modulClientAdresse(name));
            const probe = kandidat
                ? await modulLesen(kandidat, { timer: adapter, timeoutMs: 2500, zugang: adapter.modulzugang })
                : null;
            // Fehlt nur das Passwort, zeigt das Lesen gleich die passende Meldung samt Feld
            if (probe && (probe.schutz || (probe.ok && probe.name === name))) {
                gefunden = kandidat;
            }
        }
        if (!gefunden) {
            return { error: t('mAdresseNoetig', s, { name }) };
        }
        ip = gefunden;
    }
    const lesen = () =>
        typeof adapter.modulEinstellungenLesen === 'function'
            ? adapter.modulEinstellungenLesen({ ip })
            : modulLesen(ip, { timer: adapter, zugang: adapter.modulzugang });
    if (befehl === 'modulEinstellungenLesen') {
        const r = await lesen();
        if (!r.ok) {
            // Kein `error`: der Admin uebernimmt dann keine Formularwerte, und die Erfolgszeile eines
            // frueheren Lesens bliebe samt den alten Werten stehen. Stattdessen den alten Stand
            // zuruecksetzen und den Fehler als eigene Zeile zeigen.
            return {
                native: {
                    _modStand: '',
                    _modPlan: '',
                    _modVorschau: '',
                    _modSicherung: '',
                    _modFehlt: '',
                    _modHinweis: '',
                    _modSchutz: r.schutz ? modulzugang.schutzAngabe(r, ip) : '',
                    _modFehler: `${modulLesefehler(r, ip, s)} (${new Date().toLocaleTimeString(s, { hour: '2-digit', minute: '2-digit', second: '2-digit' })})`,
                },
            };
        }
        adapter.log.info(`Module settings read from ${r.name} (${Object.keys(r.werte).length} fields)`);
        // Adresse am Geraet merken: beim naechsten Mal steht das Modul mit Adresse in der Auswahl
        const bekannt = geraetZuName(adapter, r.name);
        if (bekannt && (await modulAdresse(adapter, bekannt)) !== ip) {
            await adapter.extendObject(bekannt, { native: { modulAdresse: ip } });
        }
        return {
            native: {
                _modStand: JSON.stringify({
                    ip,
                    name: r.name,
                    geschuetzt: r.geschuetzt,
                    zeit: Date.now(),
                    werte: r.werte,
                }),
                _modPlan: '',
                _modVorschau: '',
                _modSicherung: '',
                _modFehler: '',
                _modSchutz: '',
                // Der Feldumfang haengt von Firmware und Anlage ab: was das Modul nicht anbietet, wird
                // genannt, bleibt im Formular ausgeblendet und wird nie geschrieben.
                _modFehlt: modulFehlend(r.werte).length
                    ? t('mFehlt', s, {
                          felder: modulFehlend(r.werte)
                              .map(f => modulFeldName(f, s))
                              .join(', '),
                      })
                    : '',
                _modHinweis: `✓ ${t('mGelesen', s, {
                    name: r.name,
                    zeit: new Date().toLocaleTimeString(s, { hour: '2-digit', minute: '2-digit' }),
                })} ${t('mErkannt', s, { n: Object.keys(r.werte).length, m: MODUL_FELDER.length })}.`,
                ...modulFormular(r.werte),
            },
        };
    }
    if (!stand || stand.ip !== ip || !stand.werte) {
        return { error: t('mErstLesen', s) };
    }
    if (befehl === 'modulEinstellungenWiederherstellen') {
        const liste = await modulSicherungen(adapter, geraetZuName(adapter, stand.name));
        const sicherung = liste.find(x => String(x.zeit) === text(msg.zeit));
        if (!sicherung) {
            return { error: t('mSicherungFehlt', s) };
        }
        const formular = { ...modulFormular(stand.werte) };
        for (const [k, v] of Object.entries(modulFormular(sicherung.werte))) {
            if (v !== null) {
                formular[k] = v;
            }
        }
        const v = modulVorschau(modulUnterschied(stand.werte, formular).aenderungen, stand.name, s);
        return {
            native: {
                ...formular,
                ...v,
                _modVorschau: `${t('mSicherungGeladen', s, { zeit: zeitText(sicherung.zeit, s) })}\n${v._modVorschau}`,
            },
        };
    }
    const u = modulUnterschied(stand.werte, msg.formular || {});
    if (u.fehler.length) {
        return { error: t('mEingabe', s, { feld: u.fehler[0].feld }) };
    }
    const aenderungen = u.aenderungen;
    if (befehl === 'modulEinstellungenPruefen') {
        return { native: modulVorschau(aenderungen, stand.name, s) };
    }
    if (befehl === 'modulEinstellungenSchreiben') {
        if (!aenderungen.length || text(msg.plan) !== JSON.stringify(aenderungen.map(a => [a.feld, a.neu]))) {
            return { error: t('mErstPruefen', s) };
        }
        const id = geraetZuName(adapter, stand.name);
        if (!id || !adapter.broker || typeof adapter.broker.publish !== 'function') {
            return { error: t('mNichtVerbunden', s, { name: stand.name }) };
        }
        // Sicherung des gelesenen Stands VOR dem Schreiben (hoechstens die letzten fuenf)
        const sicherungen = moduleinstellungen.sicherungAnhaengen(
            await modulSicherungen(adapter, id),
            stand.werte,
            Date.now(),
        );
        await adapter.extendObject(id, { native: { modulSicherung: sicherungen } });
        const zeitlimitMs = Number(msg.zeitlimitMs) > 0 ? Number(msg.zeitlimitMs) : moduleinstellungen.RUECKLESEN_MS;
        const r = await moduleinstellungen.schreiben({
            name: stand.name,
            aenderungen,
            // Mit Settings-Passwort nimmt das Modul auch ueber MQTT nur Einstellungen mit Passwort an - am
            // Broker laesen es alle Teilnehmer mit. Dann geht es per POST nur an das Modul selbst.
            senden: (topic, nutzlast) =>
                stand.geschuetzt
                    ? modulPosten(adapter, ip, stand.name, JSON.parse(nutzlast))
                    : adapter.broker.publish(topic, nutzlast),
            lesen,
            warten: ms => warten(adapter, ms),
            zeitlimitMs,
            abstandMs: Number(msg.abstandMs) > 0 ? Number(msg.abstandMs) : undefined,
        });
        adapter.log.info(
            `Module settings written to ${stand.name}: ${aenderungen.map(a => a.feld).join(', ')} - ${r.art}`,
        );
        if (r.art === 'ungueltig') {
            return { error: t('mUngueltig', s, { grund: r.fehler }) };
        }
        if (r.art === 'nichtGesendet') {
            return { error: t('mNichtGesendet', s) };
        }
        if (r.art === 'zugang') {
            // Das Passwort wurde seit dem Lesen gesetzt oder geaendert
            const jetzt = await lesen();
            return {
                native: {
                    _modPlan: '',
                    _modStand: '',
                    _modVorschau: '',
                    _modSchutz: jetzt.schutz ? modulzugang.schutzAngabe(jetzt, ip) : '',
                    _modFehler: jetzt.ok ? t('mErstLesen', s) : modulLesefehler(jetzt, ip, s),
                },
            };
        }
        if (r.art === 'zeit') {
            return {
                native: {
                    _modPlan: '',
                    _modStand: '',
                    _modVorschau: t('mZeit', s, { name: stand.name, s: Math.round(zeitlimitMs / 1000) }),
                },
            };
        }
        const zeilen = r.felder.map(f => {
            const d = moduleinstellungen.feldVon(f.feld);
            const ergebnis = f.ok ? t('mFeldOk', s) : t('mFeldNicht', s, { ist: modulWertText(d, f.ist, s) });
            return `${f.ok ? '✓' : '✗'} ${modulFeldName(f.feld, s)} = ${modulWertText(d, f.soll, s)}: ${ergebnis}`;
        });
        return {
            native: {
                ...modulFormular(r.werte),
                _modStand: JSON.stringify({
                    ip,
                    name: stand.name,
                    geschuetzt: stand.geschuetzt,
                    zeit: Date.now(),
                    werte: r.werte,
                }),
                _modPlan: '',
                _modSicherung: '',
                _modHinweis: t('mGelesen', s, {
                    name: stand.name,
                    zeit: new Date().toLocaleTimeString(s, { hour: '2-digit', minute: '2-digit' }),
                }),
                _modVorschau: [t(r.ok ? 'mErgebnisOk' : 'mErgebnisTeil', s, { name: stand.name }), ...zeilen].join(
                    '\n',
                ),
            },
        };
    }
    return { error: `unknown command ${befehl}` };
}

// ------------------------------------------------------------------ Nachrichten

/** Felder einer Geraetezeile, die "Uebernehmen" kopiert. */
const KOPIE_FELDER = {
    szenen: ['stufen'],
    kennlinie: [
        'strategie',
        'kennlinieHeizen',
        'kennlinieKuehlen',
        'untergrenze',
        'obergrenze',
        'vortagBezug',
        'vortagZuschlag',
        'vortagReferenzW',
    ],
};

/**
 * "Werte eines anderen Geraets uebernehmen": kopiert Szenen und/oder Kennlinie mit Grenzen von einer
 * Zeile der (ungespeicherten) Liste regelGeraete in eine andere. Aendert nichts im Adapter - die
 * Einstellungsseite bekommt die neue Liste zurueck, wirksam wird sie erst mit dem Speichern.
 *
 * @param {unknown} zeilen  regelGeraete aus dem Formular
 * @param {string} von  Geraet der Quellzeile
 * @param {string} nach  Geraet der Zielzeile
 * @param {string} was  'stufen' (frueher 'szenen') | 'kennlinie' | 'beides'
 * @returns {object[]|null} neue Liste oder null, wenn Quelle/Ziel fehlen
 */
function zeilenUebernehmen(zeilen, von, nach, was) {
    const liste = JSON.parse(JSON.stringify(Array.isArray(zeilen) ? zeilen : []));
    const quelle = liste.find(z => z && text(z.geraet) === text(von));
    const ziel = liste.find(z => z && text(z.geraet) === text(nach));
    if (!quelle || !ziel || quelle === ziel) {
        return null;
    }
    const feldListe = [
        ...(was !== 'kennlinie' ? KOPIE_FELDER.szenen : []),
        ...(was !== 'szenen' && was !== 'stufen' ? KOPIE_FELDER.kennlinie : []),
    ];
    for (const f of feldListe) {
        if (quelle[f] === undefined) {
            delete ziel[f];
        } else {
            ziel[f] = JSON.parse(JSON.stringify(quelle[f]));
        }
    }
    return liste;
}

/**
 * Ergebnis des Verbindungstests (lib/brokerextern.testen) als Formularwerte: `_brokerTest` nennt die
 * Art - dazu zeigt die Einstellungsseite den uebersetzten Text - und `_brokerTestText` die Meldung
 * fuer den Fall "fehler" (Text des Brokers bzw. der Verbindung, nicht uebersetzbar).
 *
 * @param {{ok?: boolean, art?: string, fehler?: string}|null} r  Ergebnis des Tests
 * @param {string} s  Sprache
 * @param {string} [ziel]  wofuer getestet wurde (Adresse:Port:TLS:Benutzer)
 * @returns {{native: {_brokerTest: string, _brokerTestZiel: string, _brokerTestText: string}}} Antwort fuer den Knopf
 */
function brokerTestAntwort(r, s, ziel = '') {
    const bekannt = ['ok', 'anmeldung', 'nichtErreichbar', 'zeit', 'eingabe', 'fehler'];
    const art = r && r.ok ? 'ok' : r && bekannt.includes(r.art) && r.art !== 'ok' ? r.art : 'fehler';
    return {
        native: {
            _brokerTest: art,
            // wofuer das Ergebnis gilt - aendert der Nutzer Adresse, Port, TLS oder Benutzer, blendet
            // die Seite das alte Ergebnis aus (Broker-Bericht 21.11.2026)
            _brokerTestZiel: text(ziel),
            _brokerTestText: art === 'fehler' ? t('brokerFehler', s, { grund: text(r && r.fehler) || '?' }) : '',
        },
    };
}

// ------------------------------------------------------------------ Fuehler: Live-Wert neben dem Feld

/**
 * Alter als kurzer Text ("12 s", "3 min", "2 h", "4 d").
 *
 * @param {number} ms  Dauer
 * @returns {string} Text
 */
function alterText(ms) {
    const sek = Math.max(0, Math.round(ms / 1000));
    if (sek < 90) {
        return `${sek} s`;
    }
    if (sek < 5400) {
        return `${Math.round(sek / 60)} min`;
    }
    return sek < 172800 ? `${Math.round(sek / 3600)} h` : `${Math.round(sek / 86400)} d`;
}

/** Plausible Bereiche und Hoechstalter wie in der Regelung (lib/regel/fuehler.js, quellen.js). */
const FUEHLER_ART = {
    aussen: { ...require('./regel/fuehler').AUSSEN, einheit: '°C' },
    raum: { ...require('./regel/fuehler').RAUM, einheit: '°C' },
    feuchte: { ...require('./regel/quellen').FEUCHTE, einheit: '%' },
};

/**
 * Antwort auf "fuehlerWert": prueft einen Fuehler-Datenpunkt SOFORT (ohne Speichern) und zeigt den
 * Live-Wert neben dem Feld - oder in Rot, dass es den Datenpunkt nicht gibt.
 *
 * @param {object} adapter  Adapter
 * @param {{id?: string, art?: string, alter?: unknown}} msg  Datenpunkt-ID, Art (aussen | raum | feuchte) und
 *   eingestellte Gueltigkeit in Minuten (leer = Vorgabe der Art)
 * @returns {Promise<string>} HTML
 */
async function fuehlerWertHtml(adapter, msg) {
    const s = await sprache(adapter);
    const id = text(msg.id);
    const art = FUEHLER_ART[msg.art] || FUEHLER_ART.raum;
    const zeile = (farbe, symbol, inhalt) =>
        `<div style="display:flex;align-items:center;gap:6px;min-height:48px;color:${farbe}">` +
        `<span style="font-weight:700">${symbol}</span><span>${esc(inhalt)}</span></div>`;
    if (!id) {
        return zeile(AMPEL.aus, '○', t('fwLeer', s));
    }
    let obj = null;
    let st = null;
    try {
        obj = await adapter.getForeignObjectAsync(id);
        st = await adapter.getForeignStateAsync(id);
    } catch {
        obj = null;
    }
    if (!obj) {
        return zeile(AMPEL.fehler, '✗', `${t('fwFehlt', s)}: ${id}`);
    }
    if (!st || st.val === null || st.val === undefined || st.val === '') {
        return zeile(AMPEL.warn, '!', t('fwKeinWert', s));
    }
    const zahl = typeof st.val === 'number' ? st.val : Number(String(st.val).replace(',', '.'));
    if (!Number.isFinite(zahl) || typeof st.val === 'boolean') {
        return zeile(AMPEL.fehler, '✗', t('fwKeineZahl', s, { wert: String(st.val).slice(0, 30) }));
    }
    const wert = `${bild.zahl(zahl, 1, s)}\u00a0${art.einheit}`;
    const alter = Date.now() - (Number(st.ts) || 0);
    const stand = t('fwAktuell', s, { wert, alter: alterText(alter) });
    if (zahl < art.min || zahl > art.max) {
        return zeile(AMPEL.warn, '!', `${stand} – ${t('fwAusserhalb', s)}`);
    }
    const eigen = text(msg.alter) ? Number(msg.alter) : NaN;
    if (alter > (eigen > 0 ? eigen * 60000 : art.hoechstalterMs)) {
        return zeile(AMPEL.warn, '!', `${stand} – ${t('fwAlt', s)}`);
    }
    return zeile(AMPEL.gut, '✓', stand);
}

/**
 * Verweis auf einen Reiter der Einstellungsseite (wie in der Schrittliste der Einrichtung).
 *
 * @param {object} adapter  Adapter
 * @param {string} reiter  Schluessel des Reiters in admin/jsonConfig.json (= Schluessel seines Namens in admin/i18n)
 * @param {string} inhalt  sichtbarer Text (schon eingesetzt, noch nicht maskiert)
 * @returns {string} HTML
 */
function reiterVerweis(adapter, reiter, inhalt) {
    const instanz = text(adapter.namespace) || 'faikout.0';
    return `<a href="#tab-instances/config/system.adapter.${esc(instanz)}/${reiter}" style="color:inherit;font-weight:600">→ ${esc(inhalt)}</a>`;
}

/**
 * Antwort auf "raumLesezeile": die Raumtemperatur auf der Gerätekarte der Regelung - nur lesen; eingestellt
 * wird der Raumsensor im Reiter "Räume & Zeitpläne".
 *
 * @param {object} adapter  Adapter
 * @param {{geraet?: string}} msg  Gerät (ID oder Name aus der Zeile)
 * @returns {Promise<string>} HTML
 */
async function raumLesezeileHtml(adapter, msg) {
    const s = await sprache(adapter);
    const id = geraetId(adapter, msg && msg.geraet);
    const wert = id ? await lies(adapter, `${id}.regulation.sensors.room`) : null;
    const quelle = id ? text(await lies(adapter, `${id}.regulation.sensors.roomSource`)) : '';
    const stand =
        typeof wert === 'number' && Number.isFinite(wert)
            ? t('rlRaum', s, { wert: `${bild.zahl(wert, 1, s)} °C`, quelle: quelle || '–' })
            : t('rlKeinWert', s);
    return (
        `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;min-height:40px;opacity:.85">` +
        `<span>${esc(stand)}</span>${reiterVerweis(adapter, 'tabZeitplaene', t('rlAendern', s, { reiter: seitenText('tabZeitplaene', s) }))}</div>`
    );
}

// ------------------------------------------------------------------ Einrichtung: Stand

/** So lange nach dem Start wartet "einrichtungStand" auf das erste Modul, bevor es "kein Modul" meldet. */
const START_WARTEN_MS = 12000;

/**
 * Ob der Sprung zu einem Reiter als Link angeboten wird. Der Admin fuehrt den gewaehlten Reiter im
 * Hash der Adresse (#tab-instances/config/system.adapter.<Instanz>/<Reiter>) und folgt einem Klick auf
 * einen solchen Link auch bei offener Seite (geprueft im Test-Admin 7.x, 21.11.2026). Faellt das in
 * einem spaeteren Admin weg, nennt die Schrittliste mit `false` den Reiter fett statt zu verlinken.
 */
const REITER_LINK = true;

/** Schluessel des Reiters "Zeitplaene" in admin/jsonConfig.json (zugleich der Schluessel seines Namens in admin/i18n). */
const REITER_ZEITPLAENE = 'tabZeitplaene';

/**
 * Antwort auf "einrichtungStand": die Schritte der Einrichtung als Liste. Jeder Schritt traegt
 * seinen Stand IN SEINER ZEILE: erledigt = gruener Haken mit kurzem Stand, offen = neutraler Kreis
 * mit Handlungsanweisung und dem Reiter, in dem es weitergeht.
 *
 * @param {object} adapter  Adapter
 * @param {{warte?: (ms: number) => Promise<void>, jetzt?: () => number}} [opt]  nur fuer Tests
 * @returns {Promise<string>} HTML
 */
async function einrichtungStandHtml(adapter, opt = {}) {
    const s = await sprache(adapter);
    // Die Einstellungsseite fragt nur einmal - und zwar sofort, wenn der Adapter (wieder) lebt, also
    // auch direkt nach jedem "Speichern" (Neustart). Dann haben sich die Module noch nicht gemeldet und
    // die Seite zeigte dauerhaft "kein Modul" (Volltest 21.11.2026). Deshalb kurz nach dem Start
    // warten, bis sich ein Modul meldet - hoechstens bis START_WARTEN_MS nach dem Start.
    const start = Number(adapter.startZeit) || 0;
    const warte = opt.warte || (ms => warten(adapter, ms));
    const uhr = opt.jetzt || Date.now;
    while (start && uhr() - start < START_WARTEN_MS && !(adapter.geraete && adapter.geraete.size)) {
        await warte(500);
    }
    const instanz = text(adapter.namespace) || 'faikout.0';
    const zumReiter = reiter => {
        // der Reiter "Zeitplaene" traegt seinen Namen hier, solange ihn admin/i18n noch nicht kennt
        const eigen = seitenText(reiter, s);
        const name = eigen === reiter && reiter === REITER_ZEITPLAENE ? t('reiterZeitplaene', s) : eigen;
        return REITER_LINK
            ? `<a href="#tab-instances/config/system.adapter.${esc(instanz)}/${reiter}" style="color:inherit;font-weight:600">→ ${esc(t('esZumReiter', s, { reiter: name }))}</a>`
            : `→ ${esc(t('esImReiter', s, { reiter: '\u0001' })).replace('\u0001', `<b>${esc(name)}</b>`)}`;
    };
    const zeilen = [];
    /**
     * @param {boolean} ok  Schritt erledigt
     * @param {string} titel  Ueberschrift mit Nummer
     * @param {string} stand  kurzer Stand
     * @param {string} [anweisung]  was zu tun ist (offen) bzw. Zusatzinfo (erledigt, blass)
     * @param {string} [reiter]  Reiter, in dem es weitergeht (nur bei offenem Schritt)
     */
    const schritt = (ok, titel, stand, anweisung, reiter) =>
        zeilen.push(
            `<div data-schritt="${ok ? 'erledigt' : 'offen'}" style="display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-top:1px solid rgba(128,128,128,0.3)">` +
                `<span style="flex:none;width:1.3em;text-align:center;font-size:1.35em;line-height:1.15;font-weight:700;color:${ok ? AMPEL.gut : 'inherit'};opacity:${ok ? 1 : 0.6}">${ok ? '✓' : '○'}</span>` +
                `<div style="min-width:0;flex:1">` +
                `<div style="font-weight:600;font-size:1.1em">${esc(titel)}</div>` +
                `<div style="color:${ok ? AMPEL.gut : 'inherit'};font-weight:${ok ? 600 : 400}">${esc(stand)}</div>${
                    anweisung ? `<div style="margin-top:4px;opacity:${ok ? 0.7 : 1}">${esc(anweisung)}</div>` : ''
                }${reiter && !ok ? `<div style="margin-top:4px">${zumReiter(reiter)}</div>` : ''}</div></div>`,
        );
    // 1 · MQTT-Broker
    const ziel = typeof adapter.brokerZiel === 'function' ? adapter.brokerZiel() : { extern: false, port: 1888 };
    if (ziel.extern) {
        const an = !!(adapter.broker && adapter.broker.verbunden);
        schritt(
            an,
            seitenText('headerSchritt1', s),
            t(an ? 'esBrokerExtern' : 'esBrokerExternAus', s, { ziel: `${ziel.adresse}:${ziel.port}` }),
            '',
            'tabBroker',
        );
    } else {
        const an = !!adapter.broker;
        schritt(
            an,
            seitenText('headerSchritt1', s),
            t(an ? 'esBrokerIntern' : 'esBrokerAus', s, { port: ziel.port }),
            seitenText('textSchritt1', s),
        );
    }
    // 2 · Modul verbinden
    const geraete = [...(adapter.geraete || new Map())];
    const namen = geraete.map(([id, g]) => (g && g.name) || id);
    schritt(
        geraete.length > 0,
        seitenText('headerSchritt2', s),
        geraete.length ? t('esModule', s, { n: geraete.length, namen: namen.join(', ') }) : t('esKeinModul', s),
        geraete.length ? '' : seitenText(ziel.extern ? 'textSchritt2Extern' : 'textSchritt2', s),
        'tabSearch',
    );
    // 3 · Zeitplan anlegen (freiwillig): erledigt, sobald ein Geraet einen lesbaren Wochenplan hat
    let mitPlan = 0;
    for (const [id] of geraete) {
        const roh = await lies(adapter, `${id}.regulation.schedule.weekJson`);
        if (roh && wochenplan.planLesen(roh, szenen(adapter, id)).plan) {
            mitPlan++;
        }
    }
    schritt(
        mitPlan > 0,
        t('esPlanTitel', s),
        mitPlan ? t('esPlan', s, { n: mitPlan, m: geraete.length }) : t('esPlanKeiner', s),
        t('esPlanText', s),
        REITER_ZEITPLAENE,
    );
    // 4 · Regelung einrichten (freiwillig) - nach dem Zeitplan, in der Reihenfolge der Reiter
    const eingerichtet = geraete.filter(([id]) => Object.keys(geraeteZeile(adapter, id)).length > 0).length;
    schritt(
        eingerichtet > 0,
        seitenText('headerSchritt3', s),
        eingerichtet ? t('esRegel', s, { n: eingerichtet, m: geraete.length }) : t('esRegelKeine', s),
        seitenText('textSchritt3', s),
        'tabRegelung',
    );
    return `<div style="max-width:820px;border-bottom:1px solid rgba(128,128,128,0.3)">${zeilen.join('')}</div>`;
}

/**
 * Antwort auf "historyHinweis": Hinweis, wenn kein History-Adapter installiert ist oder die
 * gewaehlte Instanz fehlt; sonst leer.
 *
 * @param {object} adapter  Adapter
 * @param {{instanz?: string, an?: boolean}} msg  gewaehlte Instanz, Haken "aufzeichnen"
 * @returns {Promise<string>} HTML (leer = alles in Ordnung)
 */
async function historyHinweisHtml(adapter, msg) {
    if (msg.an === false) {
        return '';
    }
    const s = await sprache(adapter);
    let vorhanden = [];
    try {
        const sicht = await adapter.getObjectViewAsync('system', 'instance', {
            startkey: 'system.adapter.',
            endkey: 'system.adapter.\u9999',
        });
        vorhanden = (sicht.rows || [])
            .filter(z => z.value && z.value.common && z.value.common.getHistory)
            .map(z => z.id.slice('system.adapter.'.length));
    } catch {
        return '';
    }
    const instanz = text(msg.instanz);
    let standard = '';
    try {
        const sys = await adapter.getForeignObjectAsync('system.config');
        standard = text(sys && sys.common && sys.common.defaultHistory);
    } catch {
        // ohne Standard-History
    }
    let meldung = '';
    if (!vorhanden.length) {
        meldung = t('hKeinHistory', s);
    } else if (instanz && !vorhanden.includes(instanz)) {
        // wie lib/aufzeichnung.waehlen(): fehlt die gewaehlte, gilt die Standard-History des Systems
        meldung =
            standard && vorhanden.includes(standard)
                ? t('hInstanzStandard', s, { inst: instanz, std: standard })
                : t('hInstanzFehlt', s, { inst: instanz });
    }
    return meldung
        ? `<div style="border:1px solid ${AMPEL.warn};border-radius:6px;padding:8px 12px;background:rgba(217,138,0,0.12)">${esc(meldung)}</div>`
        : '';
}

/** Befehle, die diese Datei beantwortet. */
const BEFEHLE = new Set([
    'brokerVerbindungTesten',
    'regelGeraeteListe',
    'regelZeilenListe',
    'regelUebernehmen',
    'regelKennlinieBild',
    'regelArbeitspunkt',
    'regelKann',
    'modulEinstellungenListe',
    'modulAuswahlListe',
    'fuehlerWert',
    'raumLesezeile',
    'clientIdStandard',
    'einrichtungStand',
    'historyHinweis',
    'modulEinstellungenLesen',
    'modulEinstellungenPruefen',
    'modulEinstellungenSchreiben',
    'modulEinstellungenSicherungen',
    'modulEinstellungenWiederherstellen',
    // Zeitplaene (lib/zeitplaene.js): Wochenplan-Seite, Reiter "Zeitplaene", Uebersicht fuer die Komponenten
    ...require('./zeitplaene').BEFEHLE,
    'verbrauchDaten',
    // Reiter "Effizienz" (lib/effizienz/index.js)
    ...require('./effizienz').BEFEHLE,
    // Aussengeraete / Multisplit (lib/verbundlauf.js)
    ...require('./verbundlauf').BEFEHLE,
]);

/**
 * Befehle der Auswahlfelder (selectSendTo). Ihre Antwort MUSS ein Array von {label, value} sein -
 * auch im Fehlerfall: die Formularkomponente des Admins laeuft sonst in einen Konsolenfehler
 * ("Cannot send command: TypeError ...") und zeigt den Ladekreis fuer immer.
 */
const LISTEN_BEFEHLE = new Set([
    'regelGeraeteListe',
    'regelZeilenListe',
    'modulEinstellungenListe',
    'modulAuswahlListe',
    'modulEinstellungenSicherungen',
]);

/**
 * Antwort eines Auswahlfelds absichern: immer ein Array von Objekten mit label und value.
 *
 * @param {unknown} antwort  Antwort des Befehls
 * @returns {Array<{label: string, value: string}>} Liste (leer, wenn die Antwort keine war)
 */
function alsListe(antwort) {
    return (Array.isArray(antwort) ? antwort : [])
        .filter(x => x && typeof x === 'object' && !Array.isArray(x))
        .map(x => ({ ...x, label: String(x.label ?? x.value ?? ''), value: String(x.value ?? '') }));
}

/**
 * Beantwortet die Nachrichten der Regelungs-Oberflaeche.
 *
 * @param {object} adapter  Adapter
 * @param {ioBroker.Message} obj  Nachricht
 * @returns {Promise<boolean>} true, wenn die Nachricht hier erledigt wurde
 */
async function nachricht(adapter, obj) {
    if (!obj || !BEFEHLE.has(obj.command)) {
        return false;
    }
    const msg = obj.message && typeof obj.message === 'object' ? obj.message : {};
    let antwort;
    try {
        switch (obj.command) {
            case 'brokerVerbindungTesten': {
                // Werte aus dem (ungespeicherten) Formular; das gespeicherte Passwort nur, wenn die Seite
                // "unveraendert" meldet (passUnveraendert) - siehe brokerextern.testPasswort()
                const c = adapter.config || {};
                const testen = adapter.brokerTestFunktion || require('./brokerextern').testen;
                const r = await testen({
                    host: text(msg.host),
                    port: Number(msg.port) || (msg.tls ? 8883 : 1883),
                    tls: msg.tls === true,
                    user: text(msg.user),
                    pass: require('./brokerextern').testPasswort(text(msg.pass), msg.passUnveraendert, c.externPass),
                    clientId: text(msg.clientId) || require('./brokerextern').standardClientId(adapter.instance ?? 0),
                });
                antwort = brokerTestAntwort(
                    r,
                    await sprache(adapter),
                    `${text(msg.host)}:${text(msg.port)}:${msg.tls === true}:${text(msg.user)}`,
                );
                break;
            }
            case 'regelGeraeteListe':
                // Wert = Name des Geraets: so steht er lesbar im Titel des Eintrags (die Regelung findet
                // die Zeile ueber ID oder Name). Alte Eintraege mit der ID bleiben gueltig.
                antwort = [...(adapter.geraete || new Map())].map(([id, g]) => ({
                    label: g.name || id,
                    value: g.name || id,
                }));
                break;
            case 'regelZeilenListe':
                // Geraete, die in der (ungespeicherten) Liste einen Eintrag haben
                antwort = (Array.isArray(msg.zeilen) ? msg.zeilen : [])
                    .map(text)
                    .filter(Boolean)
                    .map(w => {
                        const g = adapter.geraete && adapter.geraete.get(geraetId(adapter, w));
                        return { label: (g && g.name) || w, value: w };
                    });
                break;
            case 'regelUebernehmen': {
                // Die neue Liste wird SOFORT gespeichert und die Seite neu geladen: Tabellen innerhalb
                // eines Eintrags (Szenen, Stuetzpunkte) lesen ihre Zeilen nur beim Aufbau der Seite -
                // eine nur ins Formular gelegte Liste zeigten sie nicht an (im Admin 8.3.5 geprueft).
                const s = await sprache(adapter);
                const liste = zeilenUebernehmen(msg.zeilen, msg.von, msg.nach, msg.was);
                if (!liste) {
                    antwort = { error: t('kopieFehlt', s) };
                    break;
                }
                await adapter.extendForeignObjectAsync(`system.adapter.${adapter.namespace}`, {
                    native: { regelGeraete: liste },
                });
                adapter.log.info(`Settings of "${text(msg.von)}" copied to "${text(msg.nach)}" (${text(msg.was)})`);
                antwort = { reloadBrowser: true };
                break;
            }
            case 'regelKennlinieBild':
                antwort = await kennlinieHtml(adapter, msg);
                break;
            case 'regelArbeitspunkt':
                antwort = await arbeitspunktDaten(adapter, msg);
                break;
            case 'clientIdStandard':
                // Knopf "Standard wiederherstellen": der einmal erzeugte Wert der Instanz zurueck ins Feld
                antwort = {
                    native: {
                        externClientId:
                            text(msg.standard) ||
                            text(adapter.config && adapter.config.externClientIdStandard) ||
                            require('./brokerextern').standardClientId(adapter.instance ?? 0),
                    },
                };
                break;
            case 'fuehlerWert':
                antwort = await fuehlerWertHtml(adapter, msg);
                break;
            case 'raumLesezeile':
                antwort = await raumLesezeileHtml(adapter, msg);
                break;
            case 'einrichtungStand':
                antwort = await einrichtungStandHtml(adapter);
                break;
            case 'historyHinweis':
                antwort = await historyHinweisHtml(adapter, msg);
                break;
            case 'regelKann':
                antwort = await kannHtml(adapter, msg);
                break;
            case 'verbrauchDaten':
                // Verbrauchsansicht (admin/verbrauch.html): ein gestapeltes Diagramm, je Geraet eine Farbe
                antwort = await require('./verbrauchbild').antwort(adapter, msg);
                break;
            case 'effizienzStand':
            case 'effizienzMessung':
            case 'effizienzKalibrierung':
            case 'effizienzHand':
                antwort = adapter.effizienz ? await adapter.effizienz.befehl(obj.command, msg) : { error: 'not ready' };
                break;
            case 'verbundStand':
                antwort = adapter.verbund ? await adapter.verbund.befehl(msg) : { error: 'not ready' };
                break;
            case 'regelUebersicht':
            case 'zeitplaeneListe':
            case 'ueberschussQuellen':
            case 'wochenplanInfo':
            case 'wochenplanEntwurf':
            case 'wochenplanVorgabe':
            case 'wochenplanOeffnen':
            case 'wochenplanSpeichern':
            case 'wochenplanSchalten':
            case 'wochenplanKopie':
            case 'wochenplanEinfuegen':
                antwort = await require('./zeitplaene').befehl(adapter, obj.command, msg);
                break;
            default:
                antwort = await modulEinstellungen(adapter, obj.command, msg);
        }
    } catch (e) {
        adapter.log.warn(`${obj.command}: ${e.message}`);
        antwort = { error: e.message };
    }
    if (LISTEN_BEFEHLE.has(obj.command)) {
        antwort = alsListe(antwort);
    }
    if (obj.callback) {
        adapter.sendTo(obj.from, obj.command, antwort, obj.callback);
    }
    return true;
}

module.exports = {
    REITER_ZEITPLAENE,
    SPRACHEN,
    TEXTE,
    AMPEL,
    TAGE,
    MODUL_FELDER,
    BEFEHLE,
    t,
    alle,
    lies,
    sprache,
    szenen,
    szenenFarben,
    geraeteZeile,
    brokerTestAntwort,
    geraetId,
    zielwechselMax,
    ZIELWECHSEL_WARNUNG,
    modulUnterschied,
    modulFehlend,
    zeilenUebernehmen,
    KOPIE_FELDER,
    bedarfKonfig,
    probelauf,
    arbeitspunkt,
    kennliniePruefen,
    kennlinieSvg,
    kennlinieHtml,
    arbeitspunktEtikett,
    arbeitspunktDaten,
    kannHtml,
    planZuProgramm,
    programmZuPlan,
    planTexte,
    planTypen,
    ortszeitText,
    ortszeitLesen,
    modulSeiteLesen,
    modulLesen,
    modulAenderungen,
    modulEinstellungen,
    modulListe,
    modulAdresse,
    modulFeldName,
    fuehlerWertHtml,
    raumLesezeileHtml,
    einrichtungStandHtml,
    START_WARTEN_MS,
    historyHinweisHtml,
    alterText,
    nachricht,
};
