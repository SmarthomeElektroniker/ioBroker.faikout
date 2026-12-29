'use strict';

/*
 * Zugang zu passwortgeschuetzten Modulen.
 *
 * Die Firmware kennt zwei Passwoerter (RevK/ESP32-RevK, Stand 17fad0a):
 *
 *  WEB-PASSWORT (`cookie`, seit 01.09.2026, Commit 01c8d75) - sperrt alle Seiten ausser /login.
 *   - revk.c revk_web_auth()/revk_ws_auth(): Der Cookie `Faikout=<Passwort>` wird woertlich mit der
 *     Einstellung verglichen. Fehlt er oder ist er falsch, kommt statt der Seite mit Status 200 ein
 *     Skript `document.location="/login"` ("Login required") - ohne Name oder Kennung des Moduls.
 *   - /login (revk_web_login) setzt genau diesen Cookie. Der Adapter schickt ihn deshalb gleich mit;
 *     das erspart einen Schritt, und der Vergleich in /login (jo_strcmp) scheitert an manchen Zeichen.
 *   - Ein Strichpunkt beendet den Wert (ESP-IDF httpd_parse.c, httpd_cookie_key_value): Ein solches
 *     Web-Passwort laesst sich auch im Browser nicht benutzen.
 *
 *  SETTINGS-PASSWORT (`password`, seit 06.02.2024, Commit dec71c4) - sperrt nur die Einstellungen.
 *   - revk.c revk_web_settings(): Die Seite zeigt nur ein Passwortfeld. Ein POST mit `password` als
 *     ERSTEM Feld meldet fuer diese eine Antwort an; `_page` waehlt den Reiter, gespeichert wird nichts.
 *   - settings_lib.c revk_settings_store(): sonst "Password required to change settings" bzw.
 *     "Wrong password". Das gilt ebenso fuer MQTT `setting/<Name>`. Der Adapter schreibt an solche
 *     Module deshalb per POST: Ueber MQTT laesen alle Teilnehmer am Broker das Passwort mit.
 *   - An ein Modul OHNE Settings-Passwort geschickt, wuerde `password` als neues Passwort gespeichert.
 *     Es geht darum nur hinaus, wenn die Seite unmittelbar vorher danach gefragt hat.
 *
 * WOHIN EIN GESPEICHERTES PASSWORT DARF: Es gehoert zur Kennung (Hardware-ID) eines Moduls, nicht zu
 * einer Adresse. Vor dem Senden muss feststehen, dass unter der Adresse dieses Modul antwortet
 * (kennung()). Geht das nicht, wird nichts gesendet und das Passwort neu verlangt.
 *
 * GEHEIMHALTUNG: Passwoerter stehen in keinem Ergebnis fuer den Admin, in keinem Log und in keiner
 * Fehlermeldung. `zugang` im Ergebnis von oeffnen() ist nur fuer den direkt folgenden POST gedacht.
 */

const discovery = require('./discovery');

/** Nach einem abgelehnten gespeicherten Passwort so lange nicht erneut versuchen. */
const SPERRE_MS = 10 * 60 * 1000;

/** So lange gilt nach einer gelungenen Anmeldung: unter dieser Adresse antwortet dieses Modul. */
const VERTRAUEN_MS = 15 * 60 * 1000;

/** Name des Cookies (revk_app). Das Web-Passwort gibt es erst, seit die Firmware so heisst. */
const COOKIE = 'Faikout';

/** Texte - alle elf Sprachen. Platzhalter {name}. */
const TEXTE = {
    passwortNoetig: {
        en: 'Password required: this module is protected. Enter the password in the field that is shown and check it.',
        de: 'Passwort nötig: Dieses Modul ist geschützt. Bitte das Passwort in das angezeigte Feld eingeben und prüfen.',
        ru: 'Нужен пароль: этот модуль защищён. Введите пароль в показанное поле и проверьте его.',
        pt: 'Palavra-passe necessária: este módulo está protegido. Introduza a palavra-passe no campo apresentado e verifique-a.',
        nl: 'Wachtwoord nodig: deze module is beveiligd. Vul het wachtwoord in het getoonde veld in en controleer het.',
        fr: 'Mot de passe requis : ce module est protégé. Saisissez le mot de passe dans le champ affiché et vérifiez-le.',
        it: 'Password necessaria: questo modulo è protetto. Inserisci la password nel campo mostrato e verificala.',
        es: 'Se necesita contraseña: este módulo está protegido. Introduce la contraseña en el campo mostrado y compruébala.',
        pl: 'Wymagane hasło: ten moduł jest chroniony. Wpisz hasło w wyświetlonym polu i sprawdź je.',
        uk: 'Потрібен пароль: цей модуль захищено. Введіть пароль у показане поле й перевірте його.',
        'zh-cn': '需要密码：此模块受保护。请在显示的输入框中输入密码并检查。',
    },
    passwortNoetigEinst: {
        en: 'Password required: the settings of this module have their own password (“Settings password”). Enter it as well and check it.',
        de: 'Passwort nötig: Die Einstellungen dieses Moduls haben ein eigenes Passwort („Settings password“). Bitte auch dieses eingeben und prüfen.',
        ru: 'Нужен пароль: у настроек этого модуля отдельный пароль («Settings password»). Введите и его и проверьте.',
        pt: 'Palavra-passe necessária: as definições deste módulo têm uma palavra-passe própria («Settings password»). Introduza-a também e verifique-a.',
        nl: 'Wachtwoord nodig: de instellingen van deze module hebben een eigen wachtwoord (“Settings password”). Vul dit ook in en controleer het.',
        fr: 'Mot de passe requis : les réglages de ce module ont leur propre mot de passe (« Settings password »). Saisissez-le aussi et vérifiez-le.',
        it: 'Password necessaria: le impostazioni di questo modulo hanno una password propria («Settings password»). Inserisci anche questa e verificala.',
        es: 'Se necesita contraseña: los ajustes de este módulo tienen su propia contraseña («Settings password»). Introdúcela también y compruébala.',
        pl: 'Wymagane hasło: ustawienia tego modułu mają własne hasło („Settings password”). Wpisz także je i sprawdź.',
        uk: 'Потрібен пароль: налаштування цього модуля мають власний пароль («Settings password»). Введіть і його та перевірте.',
        'zh-cn': '需要密码：此模块的设置有单独的密码（“Settings password”）。请一并输入并检查。',
    },
    passwortFalsch: {
        en: 'Wrong password: the module rejected it. It is not tried again automatically. Enter the right password and check it.',
        de: 'Passwort falsch: Das Modul hat es abgelehnt. Es wird nicht von selbst erneut versucht. Bitte das richtige Passwort eingeben und prüfen.',
        ru: 'Неверный пароль: модуль его отклонил. Автоматических повторных попыток не будет. Введите правильный пароль и проверьте его.',
        pt: 'Palavra-passe errada: o módulo rejeitou-a. Não é tentada de novo automaticamente. Introduza a palavra-passe correta e verifique-a.',
        nl: 'Wachtwoord onjuist: de module heeft het geweigerd. Het wordt niet vanzelf opnieuw geprobeerd. Vul het juiste wachtwoord in en controleer het.',
        fr: 'Mot de passe incorrect : le module l’a refusé. Il n’est pas réessayé automatiquement. Saisissez le bon mot de passe et vérifiez-le.',
        it: 'Password errata: il modulo l’ha rifiutata. Non viene riprovata automaticamente. Inserisci la password corretta e verificala.',
        es: 'Contraseña incorrecta: el módulo la rechazó. No se vuelve a intentar automáticamente. Introduce la contraseña correcta y compruébala.',
        pl: 'Błędne hasło: moduł je odrzucił. Nie będzie automatycznie próbowane ponownie. Wpisz właściwe hasło i sprawdź je.',
        uk: 'Неправильний пароль: модуль його відхилив. Автоматичних повторних спроб не буде. Введіть правильний пароль і перевірте його.',
        'zh-cn': '密码错误：模块拒绝了该密码。不会自动重试。请输入正确的密码并检查。',
    },
    nichtErkannt: {
        en: 'Password required: without signing in it cannot be told for certain which module answers here. To keep a saved password from reaching the wrong device, please enter it again and check it.',
        de: 'Passwort nötig: Ohne Anmeldung lässt sich nicht sicher erkennen, welches Modul hier antwortet. Damit ein gespeichertes Passwort nicht an ein falsches Gerät geht, bitte noch einmal eingeben und prüfen.',
        ru: 'Нужен пароль: без входа нельзя точно определить, какой модуль здесь отвечает. Чтобы сохранённый пароль не попал на чужое устройство, введите его ещё раз и проверьте.',
        pt: 'Palavra-passe necessária: sem iniciar sessão não é possível saber com certeza que módulo responde aqui. Para que uma palavra-passe guardada não chegue ao dispositivo errado, introduza-a novamente e verifique-a.',
        nl: 'Wachtwoord nodig: zonder aanmelding is niet zeker welke module hier antwoordt. Om te voorkomen dat een opgeslagen wachtwoord bij het verkeerde apparaat komt, vul het opnieuw in en controleer het.',
        fr: 'Mot de passe requis : sans connexion, impossible de savoir avec certitude quel module répond ici. Pour qu’un mot de passe enregistré ne parvienne pas au mauvais appareil, saisissez-le à nouveau et vérifiez-le.',
        it: 'Password necessaria: senza accesso non è possibile sapere con certezza quale modulo risponde qui. Per evitare che una password salvata arrivi al dispositivo sbagliato, inseriscila di nuovo e verificala.',
        es: 'Se necesita contraseña: sin iniciar sesión no se puede saber con certeza qué módulo responde aquí. Para que una contraseña guardada no llegue al dispositivo equivocado, introdúcela de nuevo y compruébala.',
        pl: 'Wymagane hasło: bez logowania nie da się z pewnością ustalić, który moduł tu odpowiada. Aby zapisane hasło nie trafiło do niewłaściwego urządzenia, wpisz je ponownie i sprawdź.',
        uk: 'Потрібен пароль: без входу не можна напевно визначити, який модуль тут відповідає. Щоб збережений пароль не потрапив на чужий пристрій, введіть його ще раз і перевірте.',
        'zh-cn':
            '需要密码：未登录时无法确定此处应答的是哪个模块。为避免已保存的密码发送到错误的设备，请重新输入并检查。',
    },
    passwortZeichen: {
        en: 'A web password with a semicolon or control characters cannot work: the module cuts it off there, in the browser too. Choose another web password on the module.',
        de: 'Ein Web-Passwort mit Strichpunkt oder Steuerzeichen kann nicht funktionieren: Das Modul schneidet es dort ab, auch im Browser. Bitte am Modul ein anderes Web-Passwort wählen.',
        ru: 'Веб-пароль с точкой с запятой или управляющими символами работать не может: модуль обрезает его в этом месте, в браузере тоже. Задайте в модуле другой веб-пароль.',
        pt: 'Uma palavra-passe web com ponto e vírgula ou caracteres de controlo não pode funcionar: o módulo corta-a nesse ponto, também no navegador. Escolha outra palavra-passe web no módulo.',
        nl: 'Een webwachtwoord met een puntkomma of stuurtekens kan niet werken: de module kapt het daar af, ook in de browser. Kies op de module een ander webwachtwoord.',
        fr: 'Un mot de passe web avec un point-virgule ou des caractères de contrôle ne peut pas fonctionner : le module le coupe à cet endroit, dans le navigateur aussi. Choisissez un autre mot de passe web sur le module.',
        it: 'Una password web con punto e virgola o caratteri di controllo non può funzionare: il modulo la tronca in quel punto, anche nel browser. Scegli un’altra password web sul modulo.',
        es: 'Una contraseña web con punto y coma o caracteres de control no puede funcionar: el módulo la corta ahí, también en el navegador. Elige otra contraseña web en el módulo.',
        pl: 'Hasło WWW ze średnikiem lub znakami sterującymi nie może działać: moduł ucina je w tym miejscu, także w przeglądarce. Ustaw w module inne hasło WWW.',
        uk: 'Вебпароль із крапкою з комою або керівними символами працювати не може: модуль обрізає його в цьому місці, у браузері також. Задайте в модулі інший вебпароль.',
        'zh-cn':
            '网页密码不能包含分号或控制字符：模块会在该处截断密码，在浏览器中也是如此。请在模块上设置其他网页密码。',
    },
    nichtErreicht: {
        en: 'The module at {ip} cannot be reached ({grund}).',
        de: 'Das Modul unter {ip} ist nicht erreichbar ({grund}).',
        ru: 'Модуль по адресу {ip} недоступен ({grund}).',
        pt: 'O módulo em {ip} não está acessível ({grund}).',
        nl: 'De module op {ip} is niet bereikbaar ({grund}).',
        fr: 'Le module à l’adresse {ip} est injoignable ({grund}).',
        it: 'Il modulo all’indirizzo {ip} non è raggiungibile ({grund}).',
        es: 'No se puede acceder al módulo en {ip} ({grund}).',
        pl: 'Moduł pod adresem {ip} jest nieosiągalny ({grund}).',
        uk: 'Модуль за адресою {ip} недоступний ({grund}).',
        'zh-cn': '无法访问 {ip} 上的模块（{grund}）。',
    },
    keinFaikout: {
        en: 'No faikout module answers at {ip}.',
        de: 'Unter {ip} antwortet kein faikout-Modul.',
        ru: 'По адресу {ip} модуль faikout не отвечает.',
        pt: 'Nenhum módulo faikout responde em {ip}.',
        nl: 'Op {ip} antwoordt geen faikout-module.',
        fr: 'Aucun module faikout ne répond à {ip}.',
        it: 'Nessun modulo faikout risponde a {ip}.',
        es: 'Ningún módulo faikout responde en {ip}.',
        pl: 'Pod {ip} nie odpowiada żaden moduł faikout.',
        uk: 'За адресою {ip} модуль faikout не відповідає.',
        'zh-cn': '{ip} 上没有 faikout 模块应答。',
    },
    passwortStimmt: {
        en: 'The password is right. Click “Save” so that the adapter keeps it.',
        de: 'Das Passwort stimmt. Damit der Adapter es behält, bitte auf „Speichern“ klicken.',
        ru: 'Пароль верный. Чтобы адаптер его запомнил, нажмите «Сохранить».',
        pt: 'A palavra-passe está correta. Clique em «Guardar» para que o adaptador a mantenha.',
        nl: 'Het wachtwoord klopt. Klik op “Opslaan” zodat de adapter het bewaart.',
        fr: 'Le mot de passe est correct. Cliquez sur « Enregistrer » pour que l’adaptateur le conserve.',
        it: 'La password è corretta. Fai clic su «Salva» affinché l’adattatore la conservi.',
        es: 'La contraseña es correcta. Haz clic en «Guardar» para que el adaptador la conserve.',
        pl: 'Hasło jest poprawne. Kliknij „Zapisz”, aby adapter je zachował.',
        uk: 'Пароль правильний. Щоб адаптер його запам’ятав, натисніть «Зберегти».',
        'zh-cn': '密码正确。请点击“保存”，以便适配器保留该密码。',
    },
    keinSchutz: {
        en: 'This module has no password. Nothing was sent.',
        de: 'Dieses Modul hat kein Passwort. Es wurde nichts gesendet.',
        ru: 'У этого модуля нет пароля. Ничего не отправлялось.',
        pt: 'Este módulo não tem palavra-passe. Nada foi enviado.',
        nl: 'Deze module heeft geen wachtwoord. Er is niets verzonden.',
        fr: 'Ce module n’a pas de mot de passe. Rien n’a été envoyé.',
        it: 'Questo modulo non ha password. Non è stato inviato nulla.',
        es: 'Este módulo no tiene contraseña. No se envió nada.',
        pl: 'Ten moduł nie ma hasła. Nic nie wysłano.',
        uk: 'Цей модуль не має пароля. Нічого не надсилалося.',
        'zh-cn': '此模块没有密码。未发送任何内容。',
    },
};

/** Ergebnisse, bei denen ein Passwort fehlt oder nicht stimmt. */
const PASSWORT_ARTEN = ['passwortNoetig', 'passwortFalsch', 'nichtErkannt', 'passwortZeichen'];

/**
 * Text in der gewuenschten Sprache, Rueckfall Englisch.
 *
 * @param {string} schluessel Eintrag in TEXTE
 * @param {string} sprache Sprachkuerzel
 * @param {Record<string, string|number>} [werte] Platzhalter
 * @returns {string} Text
 */
function t(schluessel, sprache, werte = {}) {
    const e = TEXTE[schluessel];
    return ((e && (e[sprache] || e.en)) || schluessel).replace(/\{(\w+)\}/g, (_, k) => String(werte[k] ?? ''));
}

/**
 * Meldung zu einem Ergebnis von oeffnen() oder pruefen().
 *
 * @param {{art: string, schutz?: string, webOk?: boolean, fehler?: string}} g Ergebnis
 * @param {string} ip Adresse
 * @param {string} sprache Sprachkuerzel
 * @returns {string} Text, '' wenn die Seite offen ist
 */
function meldung(g, ip, sprache) {
    if (g.art === 'seite') {
        return '';
    }
    const schluessel = g.art === 'passwortNoetig' && g.schutz === 'einst' && g.webOk ? 'passwortNoetigEinst' : g.art;
    return t(schluessel, sprache, { ip, grund: g.fehler || '-' });
}

/**
 * Angabe fuer die Einstellungsseite, die dort das Passwortfeld des Moduls einblendet.
 *
 * @param {{art: string, schutz?: string, webOk?: boolean, fp: object}} g Ergebnis von oeffnen()
 * @param {string} ip Adresse
 * @returns {string} JSON {ip, name, schutz, webOk} oder '' (kein Passwort noetig)
 */
function schutzAngabe(g, ip) {
    return PASSWORT_ARTEN.includes(g.art)
        ? JSON.stringify({ ip, name: g.fp.titel || '', schutz: g.schutz, webOk: g.webOk })
        : '';
}

/**
 * Passwort unveraendert uebernehmen - Leerzeichen am Rand gehoeren dazu.
 *
 * @param {unknown} v Wert
 * @returns {string} Passwort oder ''
 */
function passwortText(v) {
    return typeof v === 'string' ? v : '';
}

/**
 * Hardware-ID in Grossbuchstaben.
 *
 * @param {unknown} v Wert
 * @returns {string} ID oder ''
 */
function idText(v) {
    return /^[0-9a-f]{12}$/i.test(String(v || '')) ? String(v).toUpperCase() : '';
}

/**
 * Gespeicherte Passwoerter aus der Instanzkonfiguration (`modulPasswoerter`). Das Feld ist EIN Text
 * (JSON), weil js-controller und Admin ueber encryptedNative Textfelder der obersten Ebene in allen
 * Versionen ver- und entschluesseln; Tabellenspalten erst in neuen.
 *
 * @param {unknown} text Inhalt des Felds
 * @returns {Array<{id: string, name: string, web: string, einst: string}>} Eintraege, je Modul einer
 */
function listeLesen(text) {
    let roh;
    try {
        roh = JSON.parse(passwortText(text) || '[]');
    } catch {
        roh = []; // nichts melden: der Text koennte ein Passwort enthalten
    }
    const nachId = new Map();
    for (const e of Array.isArray(roh) ? roh : []) {
        const id = idText(e && e.id);
        const web = passwortText(e && e.web);
        const einst = passwortText(e && e.einst);
        if (id && (web || einst)) {
            nachId.set(id, { id, name: String(e.name || ''), web, einst });
        }
    }
    return [...nachId.values()];
}

/**
 * Cookie-Kopf fuer das Web-Passwort. Node schreibt Kopfzeilen als Latin-1; das Modul vergleicht die
 * UTF-8-Bytes - deshalb jedes Byte als eigenes Zeichen.
 *
 * @param {string} passwort Web-Passwort
 * @returns {string} Kopfzeile oder '' (Zeichen, die in keinem Cookie stehen koennen)
 */
function cookieKopf(passwort) {
    // eslint-disable-next-line no-control-regex
    if (/[;\x00-\x1f\x7f]/.test(passwort)) {
        return '';
    }
    // Leerzeichen am Ende einer Kopfzeile gehen verloren - der Strichpunkt beendet den Wert vorher
    const ende = passwort.endsWith(' ') ? ';' : '';
    return `${COOKIE}=${Buffer.from(passwort, 'utf8').toString('latin1')}${ende}`;
}

/**
 * Oeffnet eine Seite der Einstellungen und meldet sich an, wenn das Modul danach fragt.
 *
 * @param {string} ip Adresse ("host" oder "host:port")
 * @param {object} opt Optionen, dazu alles fuer discovery.seiteHolen
 * @param {number} [opt.seite] Reiter (`_page`); fehlt = Basic
 * @param {(schutz: 'web'|'einst', fp: object, cookie: string) => Promise<{wert?: string, grund?: string}>} opt.geheimnis
 *        liefert das Passwort oder den Grund, warum keines gesendet wird
 * @param {{cookie?: string, einst?: string}} [opt.vorher] Zugang aus dem vorigen Reiter desselben Lesens
 * @returns {Promise<{art: string, schutz?: 'web'|'einst', webOk: boolean, fp: object, html: string, fehler?: string,
 *   zugang: {cookie: string, einst: string}}>} art: seite|nichtErreicht|keinFaikout oder eine aus PASSWORT_ARTEN
 */
async function oeffnen(ip, opt) {
    const { seite, geheimnis, vorher, methode: _m, koerper: _k, ...http } = opt;
    const zugang = { cookie: (vorher && vorher.cookie) || '', einst: '' };
    const holen = () => discovery.seiteHolen(ip, { ...http, seite, cookie: zugang.cookie, methode: 'GET' });
    let r = await holen();
    let fp = discovery.antwortAuswerten(ip, r);
    let webOk = false;
    const ende = (art, mehr = {}) => ({ art, fp, html: r.html || '', zugang, webOk, ...mehr });

    if (fp.art === 'weblogin' && !fp.umleitung) {
        const g = await geheimnis('web', fp, '');
        if (!g.wert) {
            return ende(g.grund || 'passwortNoetig', { schutz: 'web' });
        }
        zugang.cookie = cookieKopf(g.wert);
        if (!zugang.cookie) {
            return ende('passwortZeichen', { schutz: 'web' });
        }
        r = await holen();
        const neu = discovery.antwortAuswerten(ip, r);
        if (neu.art === 'weblogin') {
            return ende('passwortFalsch', { schutz: 'web' });
        }
        fp = neu;
        webOk = fp.faikout;
    }
    if (!fp.ok) {
        return ende('nichtErreicht', { fehler: fp.fehler || 'no answer' });
    }
    if (!fp.faikout) {
        return ende('keinFaikout');
    }
    if (fp.art === 'passwort') {
        const g = vorher && vorher.einst ? { wert: vorher.einst } : await geheimnis('einst', fp, zugang.cookie);
        if (!g.wert) {
            return ende(g.grund || 'passwortNoetig', { schutz: 'einst' });
        }
        const p = new URLSearchParams({ password: g.wert }); // muss das erste Feld sein
        if (seite !== undefined) {
            p.append('_page', String(seite));
        }
        r = await discovery.seiteHolen(ip, {
            ...http,
            cookie: zugang.cookie,
            methode: 'POST',
            koerper: p.toString(),
        });
        const neu = discovery.antwortAuswerten(ip, r);
        if (!neu.ok) {
            return ende('nichtErreicht', { fehler: neu.fehler || 'no answer' });
        }
        if (!neu.faikout) {
            return ende('keinFaikout');
        }
        if (neu.art === 'passwort') {
            return ende('passwortFalsch', { schutz: 'einst' });
        }
        fp = neu;
        zugang.einst = g.wert;
    }
    return ende('seite');
}

/** Passwoerter der Module einer Instanz: gespeicherte und in dieser Laufzeit gepruefte. */
class Modulzugang {
    /**
     * @param {object} adapter Adapter (config, geraete, modulVerbunden, modulClientAdresse, getStateAsync)
     * @param {object} [opt] Optionen
     * @param {() => number} [opt.jetzt] Uhr (Tests)
     */
    constructor(adapter, opt = {}) {
        this.adapter = adapter;
        this.jetzt = opt.jetzt || (() => Date.now());
        /** Kennung -> gepruefte, vielleicht noch nicht gespeicherte Passwoerter */
        this.geprueft = new Map();
        /** "<Kennung>|<web|einst>" -> Zeitpunkt der Ablehnung */
        this.abgelehnt = new Map();
        /** Adresse -> {id, zeit} der letzten gelungenen Anmeldung */
        this.vertraut = new Map();
    }

    /**
     * Bekannte Passwoerter; gepruefte gehen vor.
     *
     * @returns {Array<{id: string, name: string, web: string, einst: string}>} Eintraege
     */
    liste() {
        const gespeichert = listeLesen(this.adapter.config && this.adapter.config.modulPasswoerter);
        return [...new Map([...gespeichert.map(e => [e.id, e]), ...this.geprueft]).values()];
    }

    /**
     * Welches Modul antwortet unter dieser Adresse? Nur mit Mitteln, die kein Passwort brauchen.
     *
     * @param {string} ip Adresse
     * @param {object} fp Fingerprint der gesperrten Seite
     * @param {string} cookie Cookie, wenn die Web-Anmeldung schon gelungen ist
     * @param {object} http Optionen fuer discovery.seiteHolen
     * @returns {Promise<string>} Hardware-ID oder ''
     */
    async kennung(ip, fp, cookie, http) {
        if (fp.art === 'passwort') {
            // Das Settings-Passwort laesst die Daikin-Schnittstelle offen (Faikout.c, legacy_get_basic_info):
            // sie nennt die Hardware-ID als `mac`. Fehlt sie (webcontrol aus), geht es unten weiter.
            const r = await discovery.seiteHolen(ip, { ...http, cookie, pfad: '/common/basic_info', methode: 'GET' });
            const m = r.ok && r.status === 200 ? /(?:^|,)mac=([0-9A-F]{12})(?:,|$)/i.exec(String(r.html).trim()) : null;
            if (m) {
                return m[1].toUpperCase();
            }
        }
        const amBroker = await this.kennungAmBroker(ip);
        if (amBroker) {
            return amBroker;
        }
        if (fp.art === 'passwort') {
            // Die gesperrte Seite nennt den Namen des Moduls
            const gleich = this.liste().filter(e => e.name && e.name === fp.titel);
            return gleich.length === 1 ? gleich[0].id : '';
        }
        const v = this.vertraut.get(ip);
        return v && this.jetzt() - v.zeit < VERTRAUEN_MS ? v.id : '';
    }

    /**
     * Kennung des Moduls, das gerade von dieser Adresse aus am Broker haengt.
     *
     * @param {string} ip Adresse
     * @returns {Promise<string>} Hardware-ID oder '' (keines oder nicht eindeutig, z. B. hinter Docker-NAT)
     */
    async kennungAmBroker(ip) {
        const a = this.adapter;
        const { host, port } = discovery.zielZerlegen(ip);
        if (port !== 80) {
            return ''; // Portweiterleitung: die Adresse gehoert nicht dem Modul allein
        }
        const ids = new Set();
        for (const [objekt, g] of a.geraete || []) {
            const id = idText(g && g.modulId);
            if (!id || !a.modulVerbunden(g.name)) {
                continue;
            }
            const absender = a.modulClientAdresse(g.name).replace(/^::ffff:/i, '');
            // Externer Broker: kein Absender sichtbar - dann zaehlt die Adresse, die das Modul selbst meldet
            const st = absender ? null : await a.getStateAsync(`${objekt}.info.ipv4`);
            if ((absender || (st && st.val)) === host) {
                ids.add(id);
            }
        }
        return ids.size === 1 ? [...ids][0] : '';
    }

    /**
     * Bekanntes Passwort fuer das Modul unter dieser Adresse - nur, wenn es sicher dieses Modul ist und
     * das Passwort nicht gerade erst abgelehnt wurde.
     *
     * @param {string} ip Adresse
     * @param {'web'|'einst'} schutz Art des Passworts
     * @param {object} fp Fingerprint der gesperrten Seite
     * @param {string} cookie Cookie, wenn die Web-Anmeldung schon gelungen ist
     * @param {object} http Optionen fuer discovery.seiteHolen
     * @returns {Promise<{id: string, wert?: string, grund?: string}>} Passwort oder Grund
     */
    async bekanntes(ip, schutz, fp, cookie, http) {
        const id = await this.kennung(ip, fp, cookie, http);
        const liste = this.liste();
        if (!id) {
            return { id, grund: liste.some(e => e[schutz]) ? 'nichtErkannt' : 'passwortNoetig' };
        }
        const e = liste.find(x => x.id === id);
        if (!e || !e[schutz]) {
            return { id, grund: 'passwortNoetig' };
        }
        const seit = this.abgelehnt.get(`${id}|${schutz}`);
        if (seit !== undefined && this.jetzt() - seit < SPERRE_MS) {
            return { id, grund: 'passwortFalsch' };
        }
        return { id, wert: e[schutz] };
    }

    /**
     * Wie oeffnen(), mit den bekannten Passwoertern.
     *
     * @param {string} ip Adresse
     * @param {object} [opt] Optionen fuer oeffnen() ohne `geheimnis`
     * @returns {Promise<Awaited<ReturnType<typeof oeffnen>> & {kennung: string}>} Ergebnis
     */
    async oeffnen(ip, opt = {}) {
        const { seite: _s, vorher: _v, ...http } = opt;
        let id = '';
        let gesendet = false;
        const g = await oeffnen(ip, {
            ...opt,
            geheimnis: async (schutz, fp, cookie) => {
                const b = await this.bekanntes(ip, schutz, fp, cookie, http);
                id = b.id;
                gesendet = !!b.wert;
                return b;
            },
        });
        if (g.art === 'passwortFalsch' && gesendet) {
            this.abgelehnt.set(`${id}|${g.schutz}`, this.jetzt());
        }
        if (g.art === 'seite' && id) {
            this.vertraut.set(ip, { id, zeit: this.jetzt() });
        }
        return { ...g, kennung: id };
    }

    /**
     * Fingerprint fuer die Modulsuche: wie discovery.fingerprint, geschuetzte Module mit Anmeldung,
     * soweit das Passwort bekannt ist.
     *
     * @param {string} ip Adresse
     * @param {object} [opt] Optionen fuer discovery.seiteHolen
     * @returns {Promise<object>} Auswertung; `schutz` nennt das Passwort, das fehlt oder falsch ist
     */
    async fingerprint(ip, opt = {}) {
        const g = await this.oeffnen(ip, opt);
        if (!PASSWORT_ARTEN.includes(g.art)) {
            return g.fp;
        }
        return { ...g.fp, kennung: g.kennung, schutz: g.schutz, passwortFalsch: g.art === 'passwortFalsch' };
    }

    /**
     * Prueft ein eingetipptes Passwort an der gewaehlten Adresse. Stimmt es, gilt es sofort; dauerhaft
     * wird es erst, wenn die Einstellungsseite es speichert.
     *
     * @param {string} ip Adresse
     * @param {{pass?: unknown, einst?: unknown}} eingabe `pass`: Web-Passwort oder das einzige Passwort
     *        (leer: das schon bekannte Web-Passwort); `einst`: Settings-Passwort, wenn es ein anderes ist
     * @param {object} [opt] Optionen fuer discovery.seiteHolen
     * @returns {Promise<{ok: boolean, art: string, schutz?: string, webOk?: boolean, fehler?: string, id?: string, name?: string, felder?: string[]}>}
     *          Ergebnis ohne Passwoerter; `felder` nennt, welche Passwoerter das Modul verlangt
     */
    async pruefen(ip, eingabe, opt = {}) {
        const pass = passwortText(eingabe.pass);
        const einst = passwortText(eingabe.einst);
        const benutzt = {};
        const g = await oeffnen(ip, {
            ...opt,
            geheimnis: async (schutz, fp, cookie) => {
                const wert =
                    schutz === 'einst'
                        ? einst || pass
                        : pass || (await this.bekanntes(ip, schutz, fp, cookie, opt)).wert || '';
                benutzt[schutz] = wert;
                return { wert };
            },
        });
        if (g.art !== 'seite') {
            // Web-Passwort richtig, aber fuer die Einstellungen gilt ein zweites, das noch niemand eingegeben hat
            const zweites = g.art === 'passwortFalsch' && g.schutz === 'einst' && g.webOk && !einst;
            return {
                ok: false,
                art: zweites ? 'passwortNoetig' : g.art,
                schutz: g.schutz,
                webOk: g.webOk,
                fehler: g.fehler,
            };
        }
        const felder = Object.keys(benutzt);
        const id = g.fp.revkId || '';
        const name = g.fp.titel || g.fp.hostname || '';
        if (!felder.length) {
            return { ok: true, art: 'keinSchutz', id, name, felder };
        }
        if (!id) {
            return { ok: false, art: 'keinFaikout' };
        }
        this.geprueft.set(id, { id, name, web: benutzt.web || '', einst: benutzt.einst || '' });
        this.abgelehnt.delete(`${id}|web`);
        this.abgelehnt.delete(`${id}|einst`);
        this.vertraut.set(ip, { id, zeit: this.jetzt() });
        return { ok: true, art: 'passwortStimmt', id, name, felder };
    }
}

module.exports = {
    SPERRE_MS,
    VERTRAUEN_MS,
    PASSWORT_ARTEN,
    TEXTE,
    t,
    meldung,
    schutzAngabe,
    listeLesen,
    cookieKopf,
    oeffnen,
    Modulzugang,
};
